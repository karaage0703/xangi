import { relayAgentConnectionSchedule } from '../agent-connection-schedules.js';
import { channelAgentSnapshot, channelAgent } from '../agent-selection.js';
import type { Client, Message } from 'discord.js';
import type { Config } from '../config.js';
import type { AgentRunner } from '../agent-runner.js';
import type { Scheduler } from '../scheduler.js';
import { buildAttachmentResult } from '../file-utils.js';
import { normalizeDiscordLinks } from './masked-links.js';
import { splitDiscordMessage } from '../message-split.js';
import { DISCORD_SAFE_LENGTH } from '../constants.js';
import { formatAgentErrorForUser } from '../errors.js';
import { registerStreamFinalizer } from '../stream-finalizer.js';
import { runWithBubbleEvents } from '../bubble-events-runner.js';
import { appendScheduleRunCompletion, createSchedulerRunId } from '../scheduler-run.js';
import { waitBeforeFollowupDiscordSend } from './send-delay.js';
import { DEFAULT_COMPLETION_DISPLAY } from '../completion-summary.js';
import { createProcessingButtons, discordProcessingMessages } from './ui.js';
import type { WorkspaceRegistry } from '../workspace-registry.js';
import { prependDiscordTimestamp, resolveDiscordSettingsChannelId } from './thread-context.js';
import { TurnLatencyRecorder } from '../turn-latency.js';
import { DiscordTurnCoordinator } from './turn-coordinator.js';
import {
  closeSession,
  createSchedulerSession,
  incrementMessageCount,
  setProviderSessionId,
} from '../sessions.js';

export interface SchedulerBridgeDeps {
  scheduler: Scheduler;
  client: Client;
  config: Config;
  agentRunner: AgentRunner;
  workspaceRegistry?: WorkspaceRegistry;
  turnCoordinator?: DiscordTurnCoordinator;
}

/**
 * スケジューラに Discord 向けの送信関数とエージェント実行関数を登録する。
 * Discord ログイン後に一度だけ呼ぶ。
 */
export function registerDiscordSchedulerBridge(deps: SchedulerBridgeDeps): void {
  const { scheduler, client, config, agentRunner, workspaceRegistry } = deps;
  const turnCoordinator = deps.turnCoordinator ?? new DiscordTurnCoordinator();

  // スケジューラにDiscord送信関数を登録
  scheduler.registerSender('discord', async (channelId, msg) => {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !('send' in channel)) throw new Error(`Channel not found: ${channelId}`);
    await (channel as { send: (content: string) => Promise<unknown> }).send(
      normalizeDiscordLinks(msg)
    );
  });

  // スケジューラにエージェント実行関数を登録
  scheduler.registerAgentRunner('discord', (prompt, channelId, schedule, runContext) =>
    turnCoordinator.enqueue(channelId, async () => {
      const directAgent = channelAgent('discord', channelId);
      const directRelay = relayAgentConnectionSchedule(
        directAgent?.id,
        'discord',
        prompt,
        channelId,
        schedule,
        runContext
      );
      if (directRelay) return await directRelay;
      const startedAt = Date.now();
      const channel = await client.channels.fetch(channelId);
      if (!channel || !('send' in channel)) {
        throw new Error(`Channel not found: ${channelId}`);
      }
      const settingsChannelId = resolveDiscordSettingsChannelId(
        channelId,
        channel as unknown as { isThread?: () => boolean; parentId?: string | null }
      );
      const agentSnapshot = await channelAgentSnapshot(
        'discord',
        settingsChannelId,
        workspaceRegistry
      );
      const relayed = relayAgentConnectionSchedule(
        agentSnapshot.selectedAgentId,
        'discord',
        prompt,
        channelId,
        schedule,
        runContext
      );
      if (relayed) return await relayed;
      runContext?.onStart?.();
      const workspace = agentSnapshot.workspacePath
        ? { id: agentSnapshot.workspaceId, path: agentSnapshot.workspacePath }
        : undefined;
      const freshAppSessionId = createSchedulerRunId('discord');
      createSchedulerSession(freshAppSessionId, channelId, {
        ...agentSnapshot,
        platform: 'discord',
        title: schedule?.label || prompt,
        workspaceId: workspace?.id,
        workspacePath: workspace?.path,
      });
      const latency = new TurnLatencyRecorder({
        platform: 'discord',
        turnId: `discord-schedule:${freshAppSessionId}`,
        threadId: `discord-schedule:${channelId}`,
        configuredBackend: config.agent.backend,
        configuredModel: config.agent.config.model,
        firstTurn: true,
        receivedAt: startedAt,
        workdir: workspace?.path ?? config.agent.config.workdir,
      });

      // 処理中メッセージを送信
      const thinkingMsg = await (
        channel as {
          send: (options: unknown) => Promise<Message>;
        }
      ).send({
        content: '🤔 考え中...',
        components: [createProcessingButtons()],
      });

      discordProcessingMessages.set(channelId, { message: thinkingMsg });
      latency.markInitialReply();

      // プロセス再起動 (SIGTERM) で turn が中断されたとき、「考え中」表示を
      // 放置せず「中断」表示で確定させる (issue #293)。スケジューラ起点ターンは
      // message-handler を通らないため、ここで個別に登録する
      const unregisterStreamFinalizer = registerStreamFinalizer(async () => {
        await thinkingMsg
          .edit({ content: '⏸ プロセス再起動により中断されました', components: [] })
          .catch(() => {});
      });

      try {
        // タイムスタンプをプロンプトの先頭に注入
        const agentPrompt = prependDiscordTimestamp(
          prompt,
          config.discord.injectTimestamp !== false
        );

        // スケジューラーは毎回新規セッション（stateless）
        // - Claude Code 経路: sessionId=undefined で `claude --resume` 無し
        // - Local LLM 経路: appSessionId を cron 発火ごとに unique 化して
        //   transcript jsonl からの restore を回避する（jsonl resume が
        //   cron 文脈で stateful 化してしまう構造バグの修正）。
        // - 通常セッションの activeByContext / updatedAt は触らない。
        const eventCtx = {
          threadId: `discord-schedule:${freshAppSessionId}`,
          turnId: `discord-schedule:${freshAppSessionId}`,
          threadLabel: 'scheduled task',
          platform: 'discord' as const,
          userText: prompt,
        };
        latency.markAgentStart();
        const { result, sessionId, attachments } = await runWithBubbleEvents(
          agentRunner,
          agentPrompt,
          eventCtx,
          {
            onBackendReady: () => latency.markBackendReady(),
            onText: () => latency.markText(),
            onToolUse: () => latency.markActivity(),
            onTraceEvent: (event) => latency.markTraceEvent(event),
          },
          {
            skipPermissions: config.agent.config.skipPermissions ?? false,
            sessionId: undefined,
            channelId,
            runnerKey: `schedule:${channelId}`,
            settingsChannelId,
            appSessionId: freshAppSessionId,
            workdir: workspace?.path,
          }
        );
        latency.markAgentComplete();
        if (sessionId) setProviderSessionId(freshAppSessionId, sessionId);
        incrementMessageCount(freshAppSessionId);

        // 結果を送信（テキスト由来 + 構造化 attachments を合算・重複排除）
        const { filePaths, displayText } = buildAttachmentResult(
          result,
          attachments,
          workspace?.path
        );
        if (!displayText.trim() && filePaths.length === 0) {
          if (!sessionId) {
            throw new Error('Agent process ended without a response or session ID');
          }
          await thinkingMsg.delete().catch(() => {});
          latency.finish('complete');
          return result;
        }

        // === セパレータで明示的に分割（content-digest等で複数投稿を1応答に含める用途）
        // LLMが前後に空白や余分な改行を入れることがあるため、正規表現で緩くマッチ
        const SEPARATOR_REGEX = /\n\s*===\s*\n/;
        const timedDisplayText = appendScheduleRunCompletion(
          displayText || '✅',
          Date.now() - startedAt,
          config.completion ?? DEFAULT_COMPLETION_DISPLAY
        );
        const messageParts = SEPARATOR_REGEX.test(timedDisplayText)
          ? timedDisplayText
              .split(SEPARATOR_REGEX)
              .map((p) => p.trim())
              .filter(Boolean)
          : [timedDisplayText];

        // 最初のパートは既存のthinkingMsgを編集して送信
        const firstChunks = splitDiscordMessage(messageParts[0], DISCORD_SAFE_LENGTH);
        await thinkingMsg.edit({ content: firstChunks[0] || '✅', components: [] });
        const ch = channel as { send: (content: string) => Promise<unknown> };
        // 最初のパートの残りチャンク
        for (let i = 1; i < firstChunks.length; i++) {
          await waitBeforeFollowupDiscordSend();
          await ch.send(firstChunks[i]);
        }
        // 2つ目以降のパートは新規メッセージとして送信
        for (let p = 1; p < messageParts.length; p++) {
          const chunks = splitDiscordMessage(messageParts[p], DISCORD_SAFE_LENGTH);
          for (const chunk of chunks) {
            await waitBeforeFollowupDiscordSend();
            await ch.send(chunk);
          }
        }

        if (filePaths.length > 0) {
          await (
            channel as { send: (options: { files: { attachment: string }[] }) => Promise<unknown> }
          ).send({
            files: filePaths.map((fp) => ({ attachment: fp })),
          });
        }

        runContext?.onDelivery?.({
          platform: 'discord',
          destinationId: channelId,
          messageIds: [thinkingMsg.id],
          sessionId,
        });

        latency.finish('complete');
        return result;
      } catch (error) {
        latency.markAgentComplete();
        const errorDelivered = await thinkingMsg
          .edit({
            content: appendScheduleRunCompletion(
              formatAgentErrorForUser(error),
              Date.now() - startedAt,
              config.completion ?? DEFAULT_COMPLETION_DISPLAY,
              'error'
            ),
            components: [],
          })
          .then(() => true)
          .catch(() => false);
        if (errorDelivered) {
          runContext?.onDelivery?.({
            platform: 'discord',
            destinationId: channelId,
            messageIds: [thinkingMsg.id],
          });
        }
        latency.finish('error');
        throw error;
      } finally {
        closeSession(freshAppSessionId, 'scheduled');
        const entry = discordProcessingMessages.get(channelId);
        if (entry?.intervalId) clearInterval(entry.intervalId);
        discordProcessingMessages.delete(channelId);
        unregisterStreamFinalizer();
      }
    })
  );
}
