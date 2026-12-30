import { isWorkRequestPost } from '../agent-work-presentation.js';
import { discordUserInput } from './user-input.js';
import { isSecretSession, parseSecretCommand } from '../secret.js';
import { handleSecretConversationCommand } from '../secret-conversation-command.js';
import { relayDedicatedWorkInput } from '../agent-connection-work.js';
import { findAgentWork, submitAgentWork } from '../agent-work.js';
import { registerDiscordAgentWork } from './agent-work.js';
import {
  Events,
  Message,
  Client,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
} from 'discord.js';
import type { Config } from '../config.js';
import type { AgentRunner, AgentTraceEvent, RunResult } from '../agent-runner.js';
import {
  AntigravityTimeoutError,
  formatAgentErrorForUser,
  formatAntigravityTimeoutWithPartial,
  truncateAgentErrorDisplay,
} from '../errors.js';
import { consumeRestartNote } from '../restart-note.js';
import { ClaudeCodeRunner } from '../claude-code.js';
import { runWithBubbleEvents } from '../bubble-events-runner.js';
import { threadIdFor, turnIdFor } from '../events-emitter.js';
import { downloadFile, buildAttachmentResult, buildPromptWithAttachments } from '../file-utils.js';
import { recoverAttachmentOnce } from '../attachment-recovery.js';
import { normalizeDiscordLinks } from './masked-links.js';
import { splitDiscordMessage } from '../message-split.js';
import { DEFAULT_TIMEOUT_MS, DISCORD_MAX_LENGTH, DISCORD_SAFE_LENGTH } from '../constants.js';
import { StreamSession } from '../stream-session.js';
import { registerStreamFinalizer } from '../stream-finalizer.js';
import { buildCompletionNotification } from './completion-notify.js';
import { DEFAULT_COMPLETION_DISPLAY } from '../completion-summary.js';
import {
  getChannelAutoReplyWithParent,
  getChannelCompletionNotifyMode,
  getChannelThreadMode,
  loadReplySuggestionsEnabled,
  loadSettings,
} from '../settings.js';
import { waitBeforeFollowupDiscordSend } from './send-delay.js';
import { TurnLatencyRecorder } from '../turn-latency.js';
import {
  getSession,
  setSession,
  incrementMessageCount,
  getActiveSessionId,
  getSessionEntry,
  createSession,
  activateSession,
  updateSessionTitle,
} from '../sessions.js';
import { stripPromptMetadata, truncateSessionTitle } from '../session-title.js';
import { prependReferencedMessages } from '../session-reference.js';
import { deriveThreadTitle } from './thread-title.js';
import {
  buildDiscordChannelContextLine,
  getDiscordChannelTopic,
  prependDiscordTimestamp,
  resolveConversationChannelId,
  resolveDiscordSettingsChannelId,
} from './thread-context.js';
import {
  attachPlatformMessageIdToLast,
  ensureVisibleAssistantResponse,
  findEntryByPlatformMessageId,
  updateMessageContent as updateTranscriptContent,
  deleteMessage as deleteTranscriptMessage,
} from '../transcript-logger.js';
import {
  createProcessingButtons,
  prepareDiscordCompletion,
  getDiscordTimeoutInfoFor,
  discordProcessingMessages,
  discordToolHistoryByMessageId,
  discordReplySuggestionsByMessageId,
} from './ui.js';
import {
  appendReplySuggestionInstruction,
  fallbackReplySuggestions,
  resolveReplySuggestionSkipPermissions,
  sanitizeReplySuggestionOutput,
  stripReplySuggestionMarkup,
} from '../reply-suggestions.js';
import { appendToolHistory, addToolHistory } from '../tool-history.js';
import {
  fetchDiscordLinkContent,
  fetchReplyContent,
  fetchThreadStarterContent,
  fetchChannelMessages,
  annotateChannelMentions,
  prefetchDiscordHistory,
} from './message-utils.js';
import { buildPrefetchedHistoryBlock } from '../prefetched-history.js';
import type { WorkspaceRegistry } from '../workspace-registry.js';
import type { SharedProject } from '../project-catalog.js';
import { ensureSessionWithWorkspace } from '../session-workspace.js';
import { DiscordTurnCoordinator } from './turn-coordinator.js';
import { DiscordPendingMessages, PENDING_MESSAGE_PREFIX } from './pending-messages.js';
import { startAiSessionTitle } from '../ai-session-title.js';

export function shouldProcessDiscordMessage(input: { system?: boolean }): boolean {
  return !input.system;
}

/**
 * `DISCORD_SESSION_TITLE_AI_ONCE=true` では、xangiが今作ったスレッドだけを
 * AI命名対象にする。既存スレッドや /new 後の後続セッションを再命名しない。
 */
export function shouldStartDiscordAiSessionTitle(input: {
  mode?: 'prefix' | 'ai';
  aiOnce: boolean;
  createdThreadName: string | null;
}): boolean {
  if (input.mode !== 'ai') return false;
  return !input.aiOnce || input.createdThreadName !== null;
}

export function shouldApplyDiscordAiSessionTitle(input: {
  aiOnce: boolean;
  appSessionId: string;
  activeSessionId?: string;
  createdThreadName: string | null;
  currentThreadName: string | null;
}): boolean {
  if (!input.aiOnce) return true;
  return (
    input.activeSessionId === input.appSessionId &&
    input.createdThreadName !== null &&
    input.currentThreadName === input.createdThreadName
  );
}

export interface DiscordMessageTarget {
  conversationChannelId: string;
  settingsChannelId: string;
  createdThreadName: string | null;
  threadName: string | null;
  parentChannelName: string | null;
  isThread: boolean;
  outputChannel: {
    send: (options: unknown) => Promise<Message>;
  };
  sendInitial: (options: Parameters<Message['reply']>[0]) => Promise<Message>;
  getCurrentThreadName?: () => Promise<string | null>;
  renameThread?: (title: string) => Promise<void>;
}

export async function sendDiscordCompletedResult(options: {
  replyMessage: Message;
  outputChannel: DiscordMessageTarget['outputChannel'];
  messageParts: string[];
  completedButtons?: ActionRowBuilder<ButtonBuilder>;
}): Promise<Message> {
  const chunks = options.messageParts.flatMap((part) =>
    splitDiscordMessage(part, DISCORD_SAFE_LENGTH)
  );
  if (chunks.length === 0) chunks.push('✅');

  const completedComponents = options.completedButtons ? [options.completedButtons] : [];
  await options.replyMessage.edit({
    content: chunks[0] || '✅',
    components: chunks.length === 1 ? completedComponents : [],
  });

  let finalMessage = options.replyMessage;
  for (let index = 1; index < chunks.length; index++) {
    await waitBeforeFollowupDiscordSend();
    const isFinal = index === chunks.length - 1;
    finalMessage = await options.outputChannel.send(
      isFinal && completedComponents.length > 0
        ? { content: chunks[index], components: completedComponents }
        : chunks[index]
    );
  }
  return finalMessage;
}

function discordSecretControlText(message: Message): string | undefined {
  if (message.attachments?.size) return;
  const botId = message.client?.user?.id;
  return message.content?.replaceAll(`<@${botId}>`, '').replaceAll(`<@!${botId}>`, '').trim();
}

export async function resolveDiscordMessageTarget(
  message: Message,
  channelId: string,
  config: Config,
  settings: ReturnType<typeof loadSettings>
): Promise<DiscordMessageTarget> {
  let newThread: {
    id: string;
    name?: string;
    send: (options: unknown) => Promise<Message>;
    setName?: (title: string) => Promise<unknown>;
  } | null = null;
  const replyInThread = getChannelThreadMode(
    settings,
    channelId,
    config.discord.replyInThread ?? false
  );

  // Capture privacy before awaiting Discord: a newly created thread has its own
  // context key and must not briefly open an ordinary, persisted session.
  const sourceSessionId = getActiveSessionId(channelId);
  const secretSource = isSecretSession(sourceSessionId)
    ? getSessionEntry(sourceSessionId!)
    : undefined;
  // Controls apply to the conversation where they were sent, not a new thread.
  if (replyInThread && !parseSecretCommand(discordSecretControlText(message))) {
    const ch = message.channel as unknown as { isThread?: () => boolean };
    const alreadyThread = typeof ch.isThread === 'function' && ch.isThread();
    const canStartThread =
      typeof (message as unknown as { startThread?: unknown }).startThread === 'function';
    if (!alreadyThread && canStartThread) {
      try {
        const threadName = secretSource ? 'シークレット' : deriveThreadTitle(message.content);
        newThread = (await (
          message as unknown as {
            startThread: (opts: { name: string }) => Promise<unknown>;
          }
        ).startThread({ name: threadName })) as {
          id: string;
          name?: string;
          send: (options: unknown) => Promise<Message>;
          setName?: (title: string) => Promise<unknown>;
        };
      } catch (err) {
        console.warn(
          '[xangi] Failed to start thread, falling back to channel:',
          (err as Error)?.message
        );
      }
    }
  }

  if (newThread && secretSource) {
    createSession(newThread.id, {
      platform: 'discord',
      secret: true,
      title: 'シークレット',
      workspaceId: secretSource.workspaceId,
      workspacePath: secretSource.workspacePath,
      projectId: secretSource.projectId,
      selectedAgentId: secretSource.selectedAgentId,
      selectedAgentConfig: secretSource.selectedAgentConfig,
      agentBindingKey: secretSource.agentBindingKey,
    });
  }

  const conversationChannelId = resolveConversationChannelId(channelId, newThread?.id);
  const settingsChannelId = resolveDiscordSettingsChannelId(channelId, message.channel);
  const outputChannel = (newThread ?? (message.channel as unknown)) as {
    send: (options: unknown) => Promise<Message>;
  };
  const sourceChannel = message.channel as unknown as { isThread?: () => boolean };
  const isThread =
    newThread !== null ||
    (typeof sourceChannel.isThread === 'function' && sourceChannel.isThread());
  const sourceChannelDetails = message.channel as unknown as {
    name?: string;
    parent?: { name?: string } | null;
  };
  const sourceChannelName = sourceChannelDetails.name ?? null;
  const threadName = isThread ? (newThread?.name ?? sourceChannelName) : null;
  const parentChannelName = isThread
    ? newThread
      ? sourceChannelName
      : (sourceChannelDetails.parent?.name ?? null)
    : null;
  const threadChannel = (newThread ?? sourceChannel) as {
    name?: string;
    fetch?: () => Promise<{ name?: string }>;
    setName?: (title: string) => Promise<unknown>;
  };

  return {
    conversationChannelId,
    settingsChannelId,
    createdThreadName: newThread?.name ?? null,
    threadName,
    parentChannelName,
    isThread,
    outputChannel,
    sendInitial: (options: Parameters<Message['reply']>[0]) =>
      newThread ? newThread.send(options) : message.reply(options),
    getCurrentThreadName: isThread
      ? async () => {
          const current =
            typeof threadChannel.fetch === 'function' ? await threadChannel.fetch() : threadChannel;
          return current.name ?? null;
        }
      : undefined,
    renameThread:
      isThread && typeof threadChannel.setName === 'function'
        ? async (title: string) => {
            await threadChannel.setName?.(title);
          }
        : undefined,
  };
}

export async function processPrompt(
  message: Message,
  agentRunner: AgentRunner,
  prompt: string,
  skipPermissions: boolean,
  channelId: string,
  config: Config,
  target: DiscordMessageTarget,
  actor?: {
    id: string;
    name: string;
    messageId: string;
    react?: boolean;
    userText?: string;
    completionUserId?: string | null;
  },
  workspaceRegistry?: WorkspaceRegistry,
  newThreadTitleSource?: { request: string; reply?: string }
): Promise<string | null> {
  const startedAt = Date.now();
  let reactionDone: Promise<unknown> = Promise.resolve();
  let replyMessage: Message | null = null;
  const toolHistory: string[] = []; // 完了後に表示する短いツール履歴
  // 表示状態のコア。エラー時に途中テキスト・ツール行を残すため関数スコープに置く
  let streamSession: StreamSession | null = null;
  // プロセス終了時に実行中表示を「中断」表示で確定させる finalizer の登録解除関数 (issue #293)
  let unregisterStreamFinalizer: ReturnType<typeof registerStreamFinalizer> | undefined;
  const sourceMessageId = actor?.messageId ?? message.id;
  const turnId = turnIdFor('discord', sourceMessageId);
  const channelName = 'name' in message.channel ? (message.channel as { name: string }).name : null;
  const threadLabel = channelName ? `#${channelName}` : 'DM';
  // MessageCreate 側でスレッド作成を済ませ、確定済みの runKey を渡す。
  // 以降のセッション / runner / timeout UI / Stop はこのキーに揃える。
  const conversationChannelId = target.conversationChannelId;
  const settingsChannelId = target.settingsChannelId;
  let resolvedSessionWorkspace: Awaited<ReturnType<typeof ensureSessionWithWorkspace>>;
  try {
    const controlText = actor?.userText ?? discordSecretControlText(message);
    const controlResult = await handleSecretConversationCommand({
      registry: workspaceRegistry,
      platform: 'discord',
      contextKey: conversationChannelId,
      bindingKey: settingsChannelId,
      userText: controlText,
    });
    if (controlResult) {
      if (parseSecretCommand(controlText) !== 'status')
        agentRunner.destroy?.(conversationChannelId);
      await target.sendInitial({ content: controlResult.result });
      return controlResult.result;
    }
    resolvedSessionWorkspace = await ensureSessionWithWorkspace({
      registry: workspaceRegistry,
      platform: 'discord',
      contextKey: conversationChannelId,
      bindingKey: settingsChannelId,
    });
  } catch (error) {
    await target.sendInitial({ content: formatAgentErrorForUser(error) }).catch(() => undefined);
    return null;
  }
  const { appSessionId, workspace } = resolvedSessionWorkspace;
  const existingProviderSessionId = getSession(conversationChannelId);
  const sessionEntry = getSessionEntry(appSessionId);
  if (
    config.discord.sessionTitleAiOnce === true &&
    target.isThread &&
    target.createdThreadName === null &&
    target.threadName?.trim() &&
    sessionEntry &&
    !sessionEntry.title
  ) {
    updateSessionTitle(appSessionId, truncateSessionTitle(target.threadName.trim()));
  }
  const sessionWorkdir = workspace?.path ?? config.agent.config.workdir ?? process.cwd();
  const latency = new TurnLatencyRecorder({
    platform: 'discord',
    turnId,
    threadId: threadIdFor('discord', conversationChannelId),
    configuredBackend: config.agent.backend,
    configuredModel: config.agent.config.model,
    firstTurn: !existingProviderSessionId,
    receivedAt: message.createdTimestamp,
    workdir: sessionWorkdir,
  });
  try {
    console.log(
      `[xangi] Processing message in channel ${channelId}, runKey ${conversationChannelId}`
    );
    if (actor?.react !== false) reactionDone = message.react('👀').catch(() => {});

    const useStreaming = config.discord.streaming ?? true;
    const showThinking = config.discord.showThinking ?? true;
    const toolHistoryMode =
      config.discord.toolHistoryMode ?? ((config.discord.showToolUse ?? true) ? 'inline' : 'off');
    const captureToolUse = toolHistoryMode !== 'off';
    const showLiveToolUse = captureToolUse && (config.discord.showLiveToolUse ?? true);

    // 起動時設定より強い権限が明示された内部呼び出しではワンショットランナーを使用
    // （persistent-runner はプロセス起動時の権限設定を変えられないため）
    const defaultSkip = config.agent.config.skipPermissions ?? false;
    const needsSkipRunner = skipPermissions && !defaultSkip && !isSecretSession(appSessionId);
    const runner: AgentRunner = needsSkipRunner
      ? new ClaudeCodeRunner({ ...config.agent.config, workdir: sessionWorkdir })
      : agentRunner;

    if (needsSkipRunner) {
      console.log(`[xangi] Using one-shot skip runner for channel ${channelId}`);
    }

    const showButtons = config.discord.showButtons ?? true;

    // ストリーミング表示のプラットフォーム非依存コア (stream-session.ts)。
    // Discord 固有の描画 (message.edit / ボタン行 / 文字数制限) はこの render に集約する
    const session = new StreamSession({
      formatToolLine: showLiveToolUse
        ? (toolName, toolInput) => {
            const lines: string[] = [];
            addToolHistory(lines, toolName, toolInput);
            return lines[0] ?? null;
          }
        : undefined,
      render: async (view) => {
        if (!replyMessage) return;
        const content =
          view.phase === 'thinking'
            ? `${view.toolLines.length > 0 ? `${view.toolLines.join('\n')}\n\n` : ''}${view.statusLine}`
            : `${view.statusLine ? `${view.statusLine}\n\n` : ''}${appendToolHistory(stripReplySuggestionMarkup(view.text), view.toolLines, ' ▌')}`.slice(
                0,
                DISCORD_MAX_LENGTH
              );
        const payload: { content: string; components?: ActionRowBuilder<ButtonBuilder>[] } = {
          content: normalizeDiscordLinks(content),
        };
        if (showButtons && !needsSkipRunner) {
          payload.components = [
            createProcessingButtons(getDiscordTimeoutInfoFor(agentRunner, conversationChannelId)),
          ];
        }
        await replyMessage.edit(payload).catch((err) => {
          console.error('[xangi] Failed to edit message:', err?.message);
        });
      },
    });
    streamSession = session;

    // Start independent history I/O alongside the initial reply; await it before the runner.
    const historyPromise =
      !sessionEntry?.skipHistoryPrefetch &&
      !existingProviderSessionId &&
      config.historyPrefetch?.enabled
        ? target.createdThreadName
          ? Promise.resolve(buildPrefetchedHistoryBlock('Discord', []))
          : prefetchDiscordHistory(message, config.historyPrefetch.count)
        : undefined;

    // 以降の追加投稿（続きチャンク・ファイル・完了通知）の送信先。
    const outputChannel = target.outputChannel;

    // 最初のメッセージを送信
    const firstPayload = {
      content: session.view().statusLine,
      ...(showButtons && { components: [createProcessingButtons()] }),
    };
    replyMessage = await target.sendInitial(firstPayload);
    latency.markInitialReply();

    // プロセス再起動 (SIGTERM) で turn が中断されたとき、ストリーミング表示
    // (ツール行 + ▌ / スピナー) を放置せず「中断」表示で確定させる (issue #293)
    unregisterStreamFinalizer = registerStreamFinalizer(async () => {
      session.finish();
      if (!replyMessage) return;
      const view = session.view();
      const note = '⏸ プロセス再起動により中断されました';
      const visibleText = stripReplySuggestionMarkup(view.text);
      const body = visibleText ? `${visibleText}\n\n${note}` : note;
      const content = appendToolHistory(body, view.toolLines).slice(0, DISCORD_MAX_LENGTH);
      const updated = await replyMessage
        .edit({ content, components: [] })
        .then(() => true)
        .catch(() => false);
      if (!updated) return;
      const tWorkdir = sessionWorkdir;
      attachPlatformMessageIdToLast(tWorkdir, appSessionId, 'user', sourceMessageId);
      ensureVisibleAssistantResponse(
        tWorkdir,
        appSessionId,
        replyMessage.id,
        content,
        replyMessage.createdAt?.toISOString()
      );
    });

    const settings = loadSettings();

    if (historyPromise) {
      prompt = `${await historyPromise}\n\n${prompt}`;
    }
    if (unregisterStreamFinalizer.isFinalized()) {
      latency.finish('cancelled');
      return null;
    }

    // タイムアウト UI の自動更新対象として登録 (runner.timeout-* で edit される)
    // runner が agentRunner (DynamicRunnerManager) 経由のときのみ — needsSkipRunner で
    // 別個に作った ClaudeCodeRunner には timeout イベントが流れないのでスキップ
    if (showButtons && !needsSkipRunner) {
      discordProcessingMessages.set(conversationChannelId, { message: replyMessage });
    }

    prompt = prependReferencedMessages(prompt, sessionWorkdir);

    // チャンネル・ユーザー情報をプロンプトに付与
    const actorName = actor?.name ?? message.author.displayName ?? message.author.username;
    const actorId = actor?.id ?? message.author.id;
    const userInfo = `[発言者: ${actorName} (ID: ${actorId})]`;
    const channelContextLine = buildDiscordChannelContextLine({
      channelName,
      conversationChannelId,
      settingsChannelId,
      threadName: target.threadName,
      parentChannelName: target.parentChannelName,
    });
    if (channelContextLine) {
      prompt = `[プラットフォーム: Discord]\n${channelContextLine}\n${userInfo}\n${prompt}`;
    } else {
      prompt = `${userInfo}\n${prompt}`;
    }

    // xangi-events 用 ID（fire-and-forget なのでエラーで本業を止めない）
    const threadId = threadIdFor('discord', conversationChannelId);
    const eventCtx = {
      threadId,
      turnId,
      threadLabel,
      platform: 'discord' as const,
      userText: actor?.userText ?? (message.content || undefined),
      isShutdownInterrupted: () => unregisterStreamFinalizer?.isFinalized() ?? false,
    };

    const sessionId = existingProviderSessionId;
    // 再起動直後の resume では、直前の未完了 tool 呼び出しが 'rejected' として
    // 記録されている（ユーザー拒否ではない）。誤解釈防止の注記を一度だけ注入する
    const restartNote = consumeRestartNote(conversationChannelId, !!sessionId);
    if (restartNote) {
      prompt = `${restartNote}\n${prompt}`;
    }

    const replySuggestionCount = config.discord.replySuggestionCount ?? 3;
    const replySuggestionsEnabled =
      showButtons && loadReplySuggestionsEnabled(config.discord.replySuggestions !== false);
    if (replySuggestionsEnabled) {
      prompt = appendReplySuggestionInstruction(prompt, replySuggestionCount);
    }

    let result: string;
    let newSessionId: string;
    let structuredAttachments: string[] | undefined;

    let aiTitleStarted = false;
    const prefixTitle = truncateSessionTitle(
      stripPromptMetadata(
        newThreadTitleSource
          ? newThreadTitleSource.request || target.createdThreadName || ''
          : prompt
      )
    );
    const startTitleIfNeeded = () => {
      if (
        aiTitleStarted ||
        !shouldStartDiscordAiSessionTitle({
          mode: config.sessionTitle?.mode,
          aiOnce: config.discord.sessionTitleAiOnce === true,
          createdThreadName: target.createdThreadName,
        })
      )
        return;
      const entry = getSessionEntry(appSessionId);
      if (!entry || entry.title) return;
      aiTitleStarted = startAiSessionTitle({
        runner: agentRunner,
        appSessionId,
        userText: newThreadTitleSource
          ? [
              newThreadTitleSource.request,
              newThreadTitleSource.reply &&
                `[Direct reply context, use only if relevant]\n${newThreadTitleSource.reply}`,
            ]
              .filter(Boolean)
              .join('\n\n')
          : prompt,
        runOptions: {
          settingsChannelId: target.settingsChannelId,
          platform: 'discord',
          workdir: sessionWorkdir,
        },
        onTitle: async (title) => {
          const aiOnce = config.discord.sessionTitleAiOnce === true;
          let currentThreadName = target.createdThreadName;
          if (aiOnce && target.getCurrentThreadName) {
            try {
              currentThreadName = await target.getCurrentThreadName();
            } catch (error) {
              console.warn(
                `[session-title] Failed to verify Discord thread name for ${appSessionId}: ${error instanceof Error ? error.message : String(error)}`
              );
              return;
            }
          }
          // The thread-name fetch above yields control. Re-read the session immediately before
          // applying the result so a manual title change during that fetch is preserved.
          const current = getSessionEntry(appSessionId);
          if (!current || (current.title && current.title !== prefixTitle)) return;
          if (
            !shouldApplyDiscordAiSessionTitle({
              aiOnce,
              appSessionId,
              activeSessionId: getActiveSessionId(target.conversationChannelId),
              createdThreadName: target.createdThreadName,
              currentThreadName,
            })
          )
            return;
          updateSessionTitle(appSessionId, title);
          if (target.renameThread) {
            try {
              await target.renameThread(title);
            } catch (error) {
              console.warn(
                `[session-title] Failed to rename Discord thread for ${appSessionId}: ${error instanceof Error ? error.message : String(error)}`
              );
            }
          }
        },
      });
    };

    // 完了後ツール履歴の蓄積（表示は StreamSession 側、こちらは完了後の inline/button 表示用）
    const captureCallbacks = {
      onUserInput: discordUserInput(conversationChannelId, actorId, (payload) =>
        target.outputChannel.send(payload)
      ),
      onBackendReady: () => {
        latency.markBackendReady();
        startTitleIfNeeded();
      },
      onToolUse: (toolName: string, toolInput: Record<string, unknown>) => {
        latency.markActivity();
        if (captureToolUse) addToolHistory(toolHistory, toolName, toolInput);
      },
      onText: () => {
        latency.markText();
        startTitleIfNeeded();
      },
      onTraceEvent: (event: AgentTraceEvent) => latency.markTraceEvent(event),
    };

    if (useStreaming && showThinking && !needsSkipRunner) {
      // ストリーミング + 思考表示モード（persistent-runner のみ）
      session.start();
      latency.markAgentStart();
      let streamResult: RunResult;
      try {
        streamResult = await runWithBubbleEvents(
          agentRunner,
          prompt,
          eventCtx,
          session.callbacks(captureCallbacks),
          {
            skipPermissions,
            sessionId,
            channelId: conversationChannelId,
            settingsChannelId,
            appSessionId,
            workdir: sessionWorkdir,
          }
        );
      } finally {
        session.finish();
      }
      result = streamResult.result;
      newSessionId = streamResult.sessionId;
      structuredAttachments = streamResult.attachments;
      latency.markAgentComplete();
    } else {
      // 非ストリーミング or ワンショットskipランナー
      // useStreaming=false の意図（本文の逐次表示をしない）を保つため onText は渡さず、
      // 思考中アニメーションとツール行だけ更新する
      session.start();
      latency.markAgentStart();
      const sessionCallbacks = session.callbacks(captureCallbacks);
      try {
        const runResult = await runWithBubbleEvents(
          runner,
          prompt,
          eventCtx,
          {
            onUserInput: sessionCallbacks.onUserInput,
            onBackendReady: sessionCallbacks.onBackendReady,
            onToolUse: sessionCallbacks.onToolUse,
            onTraceEvent: sessionCallbacks.onTraceEvent,
          },
          {
            skipPermissions,
            sessionId,
            channelId: conversationChannelId,
            settingsChannelId,
            appSessionId,
            workdir: sessionWorkdir,
          }
        );
        result = runResult.result;
        newSessionId = runResult.sessionId;
        structuredAttachments = runResult.attachments;
        latency.markAgentComplete();
      } finally {
        session.finish();
      }
    }

    if (unregisterStreamFinalizer.isFinalized()) {
      latency.finish('cancelled');
      return null;
    }

    const attachmentRecovery = await recoverAttachmentOnce(
      runner,
      { result, sessionId: newSessionId, attachments: structuredAttachments },
      {
        skipPermissions,
        channelId: conversationChannelId,
        settingsChannelId,
        appSessionId,
        workdir: sessionWorkdir,
        platform: 'discord',
      },
      sessionWorkdir
    );
    result = attachmentRecovery.runResult.result;
    newSessionId = attachmentRecovery.runResult.sessionId;
    structuredAttachments = attachmentRecovery.runResult.attachments;

    if (unregisterStreamFinalizer.isFinalized()) {
      latency.finish('cancelled');
      return null;
    }

    setSession(conversationChannelId, newSessionId);
    incrementMessageCount(appSessionId);
    // transcript の最後の user / assistant エントリに Discord の messageId を
    // 紐付ける。これがあれば後で messageUpdate / messageDelete から jsonl を
    // 逆引きできる。runner 側を触らず post-hoc で attach する戦略。
    try {
      const tWorkdir = sessionWorkdir;
      attachPlatformMessageIdToLast(tWorkdir, appSessionId, 'user', sourceMessageId);
      if (replyMessage) {
        attachPlatformMessageIdToLast(tWorkdir, appSessionId, 'assistant', replyMessage.id);
      }
    } catch (err) {
      console.warn('[xangi] Failed to attach platform message ids:', err);
    }
    // 最初のメッセージでタイトル自動設定（既にタイトル付き or 抽出できなければ何もしない）
    const existingEntry = getSessionEntry(appSessionId);
    if (existingEntry && !existingEntry.title) {
      if (prefixTitle) {
        updateSessionTitle(appSessionId, prefixTitle);
      }
    }
    console.log(
      `[xangi] Response length: ${result.length}, session: ${newSessionId.slice(0, 8)}...`
    );

    // ファイルパスを抽出して添付送信（テキスト由来 + 構造化 attachments を合算・重複排除）
    const extracted = sanitizeReplySuggestionOutput(
      result,
      replySuggestionsEnabled,
      replySuggestionCount
    );
    if (replySuggestionsEnabled && extracted.suggestions.length === 0) {
      extracted.suggestions = fallbackReplySuggestions(replySuggestionCount);
    }
    const { filePaths, displayText } = buildAttachmentResult(
      extracted.text,
      structuredAttachments,
      sessionWorkdir
    );
    const displayTextWithTools =
      toolHistoryMode === 'inline' ? appendToolHistory(displayText, toolHistory) : displayText;
    // === セパレータで明示的に分割（content-digest等で複数投稿を1応答に含める用途）
    // LLMが前後に空白や余分な改行を入れることがあるため、正規表現で緩くマッチ
    const SEPARATOR_REGEX = /\n\s*===\s*\n/;
    const messageParts = SEPARATOR_REGEX.test(displayTextWithTools)
      ? displayTextWithTools
          .split(SEPARATOR_REGEX)
          .map((p) => p.trim())
          .filter(Boolean)
      : [displayTextWithTools];

    const completion = prepareDiscordCompletion({
      historyContext: { threadId: eventCtx.threadId, turnId: eventCtx.turnId },
      finalResponse: result,
      historyEnabled: toolHistoryMode === 'button' && (config.discord.showToolButton ?? true),
      showLeave: target.isThread,
      showReplySuggestions: extracted.suggestions.length > 0,
    });
    const completedButtons = showButtons ? completion.buttons : undefined;
    const finalReplyMessage = await sendDiscordCompletedResult({
      replyMessage: replyMessage!,
      outputChannel,
      messageParts,
      completedButtons,
    });

    discordToolHistoryByMessageId.delete(replyMessage!.id);
    discordReplySuggestionsByMessageId.delete(replyMessage!.id);
    if (showButtons) completion.bind(finalReplyMessage.id);
    if (showButtons && extracted.suggestions.length > 0) {
      discordReplySuggestionsByMessageId.set(finalReplyMessage.id, extracted.suggestions);
    }

    if (filePaths.length > 0 && 'send' in outputChannel) {
      try {
        await (
          outputChannel as unknown as {
            send: (options: { files: { attachment: string }[] }) => Promise<unknown>;
          }
        ).send({
          files: filePaths.map((fp) => ({ attachment: fp })),
        });
        console.log(`[xangi] Sent ${filePaths.length} file(s) to Discord`);
      } catch (err) {
        console.error('[xangi] Failed to send files:', err);
      }
    }

    const configuredCompletionMode = getChannelCompletionNotifyMode(
      settings,
      settingsChannelId,
      config.discord.completionNotifyMode ?? 'message'
    );
    const completionUserId =
      actor?.completionUserId === undefined ? message.author.id : actor.completionUserId;
    const completionNotification = buildCompletionNotification({
      mode:
        configuredCompletionMode === 'mention' && completionUserId === null
          ? 'message'
          : configuredCompletionMode,
      elapsedMs: Date.now() - startedAt,
      thresholdMs: config.discord.completionNotifyAfterMs ?? 10_000,
      userId: completionUserId ?? '',
      display: config.completion ?? DEFAULT_COMPLETION_DISPLAY,
    });
    if (completionNotification && 'send' in outputChannel) {
      await (
        outputChannel as unknown as {
          send: (options: {
            content: string;
            allowedMentions: { parse: []; users?: string[] };
          }) => Promise<unknown>;
        }
      ).send(completionNotification);
    }

    latency.finish('complete');

    return extracted.text;
  } catch (error) {
    latency.markAgentComplete();
    streamSession?.finish();
    if (unregisterStreamFinalizer?.isFinalized()) {
      console.log('[xangi] Request interrupted by shutdown');
      latency.finish('cancelled');
      return null;
    }
    if (error instanceof Error && error.message === 'Request cancelled by user') {
      console.log('[xangi] Request cancelled by user');
      const lastStreamedText = streamSession?.lastText ?? '';
      const prefix = lastStreamedText ? lastStreamedText + '\n\n' : '';
      const stoppedText = appendToolHistory(
        `${prefix}🛑 停止しました`,
        streamSession?.currentToolLines ?? []
      );
      attachPlatformMessageIdToLast(sessionWorkdir, appSessionId, 'user', sourceMessageId);
      ensureVisibleAssistantResponse(
        sessionWorkdir,
        appSessionId,
        replyMessage?.id,
        stoppedText.slice(0, DISCORD_MAX_LENGTH),
        replyMessage?.createdAt?.toISOString()
      );
      await replyMessage
        ?.edit({
          content: stoppedText.slice(0, DISCORD_MAX_LENGTH),
          components: [],
        })
        .catch(() => {});
      latency.finish('cancelled');
      return null;
    }
    console.error('[xangi] Error:', error);

    // エラーの種類を判別して詳細メッセージを生成（分類ロジックは errors.ts に共通化）
    const errorDetail = formatAgentErrorForUser(error, {
      timeoutMs: config.agent.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });

    // エラー詳細を表示（途中のテキスト・ツール履歴を残す）
    const lastStreamedText = streamSession?.lastText ?? '';
    const prefix =
      lastStreamedText && !(error instanceof AntigravityTimeoutError)
        ? lastStreamedText + '\n\n'
        : '';
    const errorContent = appendToolHistory(
      error instanceof AntigravityTimeoutError
        ? formatAntigravityTimeoutWithPartial(error)
        : `${prefix}${errorDetail}`,
      streamSession?.currentToolLines ?? []
    );
    const errorMessage =
      error instanceof AntigravityTimeoutError
        ? truncateAgentErrorDisplay(errorContent, DISCORD_MAX_LENGTH)
        : errorContent.slice(0, DISCORD_MAX_LENGTH);
    if (replyMessage) {
      await replyMessage.edit({ content: errorMessage, components: [] }).catch(() => {});
    } else {
      await message.reply(errorMessage).catch(() => {});
    }

    // Do not start another agent turn to report an error. A reporting prompt still
    // permits tool execution and can hold the conversation busy indefinitely.
    latency.finish('error');

    return null;
  } finally {
    // 正常完了・エラー処理後は shutdown finalizer の対象から外す
    unregisterStreamFinalizer?.();
    // Cosmetic reaction I/O must not hold the conversation busy. If addition finishes
    // after the turn, remove it afterwards so a late 👀 is not left behind.
    void reactionDone
      .then(() =>
        message.reactions.cache
          .find((r) => r.emoji.name === '👀')
          ?.users.remove(message.client.user?.id)
      )
      .catch((err) => {
        console.error('[xangi] Failed to remove 👀 reaction:', err.message || err);
      });
  }
}

export async function processReplySuggestion(
  interaction: ButtonInteraction,
  agentRunner: AgentRunner,
  config: Config,
  suggestion: string,
  workspaceRegistry?: WorkspaceRegistry
): Promise<void> {
  const channel = interaction.channel;
  if (!channel || !('send' in channel)) throw new Error('返信先チャンネルを取得できません');

  const selectedMessage = await channel.send({
    content: `↪ ${suggestion}`,
    allowedMentions: { parse: [] },
  });
  const sourceChannel = channel as unknown as {
    isThread?: () => boolean;
    parentId?: string | null;
    name?: string;
    parent?: { name?: string } | null;
  };
  const isThread = typeof sourceChannel.isThread === 'function' && sourceChannel.isThread();
  const target: DiscordMessageTarget = {
    conversationChannelId: interaction.channelId,
    settingsChannelId: resolveDiscordSettingsChannelId(interaction.channelId, sourceChannel),
    createdThreadName: null,
    threadName: isThread ? (sourceChannel.name ?? null) : null,
    parentChannelName: isThread ? (sourceChannel.parent?.name ?? null) : null,
    isThread,
    outputChannel: channel as unknown as DiscordMessageTarget['outputChannel'],
    sendInitial: (options) => selectedMessage.reply(options),
  };
  await processPrompt(
    selectedMessage,
    agentRunner,
    suggestion,
    resolveReplySuggestionSkipPermissions(config.agent.config.skipPermissions),
    interaction.channelId,
    config,
    target,
    {
      id: interaction.user.id,
      name: interaction.user.displayName ?? interaction.user.username,
      messageId: selectedMessage.id,
      react: false,
    },
    workspaceRegistry
  );
}

export interface MessageHandlerDeps {
  client: Client;
  config: Config;
  agentRunner: AgentRunner;
  workdir: string;
  workspaceRegistry: WorkspaceRegistry;
  turnCoordinator?: DiscordTurnCoordinator;
  acceptWorkChannelMessage?: (channelId: string) => boolean;
}

export interface DiscordRemoteInput {
  attachments?: string[];
  appSessionId: string;
  message: string;
}

export interface DiscordRemoteInputBridge {
  showAgentReview?(contextKey: string): (completed: boolean) => void;
  /** Capture first-thread eligibility before the shared Web turn starts. */
  prepareSessionTitle?(input: {
    appSessionId: string;
    prefixTitle: string;
  }): Promise<{ onTitle: (title: string) => Promise<void> } | undefined>;
  deliverResult?(input: {
    appSessionId: string;
    text: string;
    attachments: string[];
    webInput?: { message: string; attachments: string[] };
    assistantName?: string;
  }): Promise<string[]>;
  createSession?(
    channelId: string,
    title: string,
    project?: SharedProject
  ): Promise<{ sessionId: string }>;

  continueSession(input: DiscordRemoteInput): Promise<{ response: string | null }>;
}

/**
 * Discord のメッセージ系イベントハンドラを client に登録する。
 * - MessageCreate: メンション / DM / チャンネル別メンションなし応答設定のメッセージを processPrompt に流す
 * - MessageUpdate / MessageDelete: ユーザ操作を transcript jsonl に同期する
 */
export function registerDiscordMessageHandlers(deps: MessageHandlerDeps): DiscordRemoteInputBridge {
  const { client, config, agentRunner, workdir, workspaceRegistry } = deps;
  const turnCoordinator = deps.turnCoordinator ?? new DiscordTurnCoordinator();
  const pendingThreadTitles = new Map<string, string>();
  const pendingMessages = new DiscordPendingMessages(turnCoordinator);
  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isButton() || !interaction.customId.startsWith(PENDING_MESSAGE_PREFIX)) return;
    const allowed =
      config.discord.allowedUsers?.includes('*') ||
      config.discord.allowedUsers?.includes(interaction.user.id) ||
      false;
    try {
      await pendingMessages.handle(interaction, allowed);
    } catch (error) {
      console.error('[xangi] Pending message interaction failed:', error);
    }
  });

  // 同じ bot からの連続返信を制限するためのカウンタ (channelId → {lastBotId, count})。
  // 別 bot や人間のメッセージが入ったらリセット。RESPOND_TO_BOTS_MAX_CONSECUTIVE で上限制御。
  registerDiscordAgentWork(client, agentRunner, config.discord);
  const consecutiveBotResponses = new Map<string, { lastBotId: string; count: number }>();

  // Discord でユーザがメッセージを編集 → transcript jsonl にも反映する。
  // 対象は active session の jsonl のみ。古いセッションの履歴は対象外
  // (パフォーマンスとマルチセッション衝突回避のため、active のみ)。
  client.on(Events.MessageUpdate, async (_oldMsg, newMsg) => {
    try {
      if (newMsg.partial) {
        try {
          await newMsg.fetch();
        } catch {
          return; // 取得に失敗 (権限不足や削除済み) → 諦める
        }
      }
      if (newMsg.author?.bot) return; // bot 自身の edit (= xangi のストリーム edit) は無視
      const channelId = newMsg.channelId;
      if (!channelId) return;
      const appSessionId = getActiveSessionId(channelId);
      if (!appSessionId) return;

      const entry = findEntryByPlatformMessageId(workdir, appSessionId, newMsg.id);
      if (!entry) return;

      const newContent = newMsg.content ?? '';
      updateTranscriptContent(workdir, appSessionId, entry.id, newContent);
      console.log(
        `[xangi] Synced Discord edit (${newMsg.id}) → transcript ${entry.id} in session ${appSessionId}`
      );
    } catch (err) {
      console.warn('[xangi] Failed to sync Discord edit:', err);
    }
  });

  // Discord でメッセージが削除 → transcript jsonl からも該当行を削除。
  // ユーザの自分メッセージ削除と xangi 自身の bot メッセージ削除の両方に反応
  // (どちらでも platformMessageId が一致すれば削除する)。
  client.on(Events.MessageDelete, async (msg) => {
    try {
      const channelId = msg.channelId;
      if (!channelId) return;
      const appSessionId = getActiveSessionId(channelId);
      if (!appSessionId) return;

      const entry = findEntryByPlatformMessageId(workdir, appSessionId, msg.id);
      if (!entry) return;

      deleteTranscriptMessage(workdir, appSessionId, entry.id);
      console.log(
        `[xangi] Synced Discord delete (${msg.id}) → transcript ${entry.id} in session ${appSessionId}`
      );
    } catch (err) {
      console.warn('[xangi] Failed to sync Discord delete:', err);
    }
  });

  // メッセージ処理
  client.on(Events.MessageCreate, async (message) => {
    if (!shouldProcessDiscordMessage({ system: message.system })) {
      console.log(`[xangi] Skipping Discord system message: ${message.id}`);
      return;
    }

    let isFromAllowedBot = false;
    if (message.author.bot) {
      // 自分自身のメッセージには絶対に反応しない (無限ループ防止)
      if (message.author.id === client.user?.id) return;
      // 機能が OFF なら他 bot メッセージは無視 (既存動作)
      if (!config.discord.respondToBotsEnabled) return;
      // ホワイトリスト判定 (RESPOND_TO_BOTS env / `*` で全許可)
      const allowedBots = config.discord.respondToBots ?? [];
      const allowAll = allowedBots.includes('*');
      const isAllowed = allowAll || allowedBots.includes(message.author.id);
      if (!isAllowed || isWorkRequestPost(message.content)) return;
      // 連続返信制限チェック (default 3 回、0 以下は無制限)
      const maxConsec = config.discord.respondToBotsMaxConsecutive ?? 3;
      if (maxConsec > 0) {
        const counter = consecutiveBotResponses.get(message.channel.id);
        if (counter && counter.lastBotId === message.author.id) {
          if (counter.count >= maxConsec) {
            console.log(
              `[xangi] Consecutive bot response limit reached (${maxConsec}) for bot ${message.author.id} in channel ${message.channel.id}, skipping`
            );
            return;
          }
          counter.count += 1;
        } else {
          consecutiveBotResponses.set(message.channel.id, {
            lastBotId: message.author.id,
            count: 1,
          });
        }
      }
      // bot メッセージだが許可された相手 → 続行 (allowedUsers チェックはバイパス)
      isFromAllowedBot = true;
    } else {
      // 人間のメッセージが入ったら、そのチャンネルの連鎖カウンタをリセット
      consecutiveBotResponses.delete(message.channel.id);
    }

    const isMentioned = message.mentions.has(client.user!);
    const isDM = !message.guild;
    const settings = loadSettings();
    // スレッドは親チャンネルとは別IDを持つため、autoreply 設定はそのままでは継承されない。
    // スレッド自身に設定があればそれを優先し、無ければ親チャンネル (parentId) から継承する。
    const threadCh = message.channel as unknown as {
      isThread?: () => boolean;
      parentId?: string | null;
    };
    const parentChannelId =
      typeof threadCh.isThread === 'function' && threadCh.isThread() ? threadCh.parentId : null;
    const isAutoReplyChannel = getChannelAutoReplyWithParent(
      settings,
      message.channel.id,
      parentChannelId,
      false
    );
    const hasActiveThreadSession =
      parentChannelId !== null && !!getActiveSessionId(message.channel.id);

    const workRun = findAgentWork('discord', message.channel.id);
    if (workRun?.workThread?.connectionId && !workRun.workThread.relayed) return;
    const allowedUser =
      config.discord.allowedUsers?.includes('*') ||
      config.discord.allowedUsers?.includes(message.author.id);
    if (parentChannelId && !message.author.bot && allowedUser) {
      try {
        const route = await relayDedicatedWorkInput({
          action: 'lookup',
          threadId: message.channel.id,
          userId: message.author.id,
        });
        if (route === 'ignore') return;
        if (route === 'accept') {
          const response = await relayDedicatedWorkInput({
            action: 'input',
            threadId: message.channel.id,
            userId: message.author.id,
            messageId: message.id,
            text: message.content,
            hasAttachments: message.attachments.size > 0,
          });
          if (response) await message.reply({ content: response, allowedMentions: { parse: [] } });
          return;
        }
      } catch (error) {
        await message.reply({
          content: formatAgentErrorForUser(error),
          allowedMentions: { parse: [] },
        });
        return;
      }
    }
    if (workRun?.workThread?.relayed) return;
    if (!isMentioned && !isDM && !isAutoReplyChannel && !hasActiveThreadSession && !workRun) return;

    if (!isFromAllowedBot && !allowedUser) {
      console.log(`[xangi] Unauthorized user: ${message.author.id} (${message.author.tag})`);
      return;
    }

    if (workRun) {
      if (message.author.bot) return;
      try {
        if (message.attachments.size)
          throw new Error(
            '作業スレッドの追加指示はテキストで送ってください。添付ファイルには未対応です'
          );
        const response = submitAgentWork(
          'discord',
          message.channel.id,
          message.id,
          message.content
        );
        await message.reply({ content: response, allowedMentions: { parse: [] } });
      } catch (error) {
        await message.reply({ content: String(error), allowedMentions: { parse: [] } });
      }
      return;
    }

    try {
      if (deps.acceptWorkChannelMessage?.(parentChannelId ?? message.channel.id) === false) return;
    } catch (error) {
      console.warn(
        '[discord] Work channel Bot routing failed:',
        error instanceof Error ? error.message : String(error)
      );
      return;
    }

    const requestText = message.content
      .replace(/<@[!&]?\d+>/g, '') // ユーザーメンションのみ削除（チャンネルメンションは残す）
      .replace(/\s+/g, ' ')
      .trim();

    const skipPermissions = config.agent.config.skipPermissions ?? false;

    // These lookups use only the original message and can run independently.
    // Compose in the original order after all results arrive.
    const [linkedPrompt, threadStarterContent, reply] = await Promise.all([
      fetchDiscordLinkContent(client, requestText),
      fetchThreadStarterContent(message),
      fetchReplyContent(message),
    ]);
    let prompt = (reply?.prompt || '') + (threadStarterContent || '') + linkedPrompt;

    // チャンネルメンションにID注釈を追加（展開前に実行）
    prompt = annotateChannelMentions(prompt);

    // チャンネルメンションから最新メッセージを取得
    prompt = await fetchChannelMessages(client, prompt);

    // 今回の添付と、直接返信元の画像を同じ入力経路へ載せる。
    const attachmentPaths: string[] = [];
    const failedReplyImages: string[] = [];
    const attachments = [
      ...Array.from(message.attachments.values(), (attachment) => ({ attachment, isReply: false })),
      ...(reply?.images ?? []).map((attachment) => ({ attachment, isReply: true })),
    ];
    for (const { attachment, isReply } of attachments) {
      const name = attachment.name || 'file';
      try {
        const filename = isReply ? `reply-${attachment.id}-${name}` : name;
        attachmentPaths.push(await downloadFile(attachment.url, filename));
      } catch (err) {
        if (isReply) failedReplyImages.push(name);
        console.error(`[xangi] Failed to download attachment: ${name}`, err);
      }
    }
    if (failedReplyImages.length) {
      prompt += `\n[取得できなかった返信元画像: ${failedReplyImages.join(', ')}]`;
    }

    // テキストも添付もない場合はスキップ
    if (!prompt && attachmentPaths.length === 0) return;

    // 添付ファイル情報をプロンプトに追加
    prompt = buildPromptWithAttachments(prompt || 'Inspect the attached files', attachmentPaths);

    const channelId = message.channel.id;

    // チャンネルトピック（概要）をプロンプトに注入
    if (config.discord.injectChannelTopic !== false) {
      const topic = getDiscordChannelTopic(message.channel);
      if (topic) {
        prompt += `\n\n[チャンネルルール（必ず従うこと）]\n${topic}`;
      }
    }

    // タイムスタンプをプロンプトの先頭に注入
    prompt = prependDiscordTimestamp(prompt, config.discord.injectTimestamp !== false);

    const target = await resolveDiscordMessageTarget(message, channelId, config, settings);
    const runKey = target.conversationChannelId;
    // 命名には展開前の依頼本文と、取得できた直接返信元の本文だけを使う。
    const newThreadTitleSource =
      target.createdThreadName !== null
        ? {
            request: requestText.replace(/<#(\d+)>/g, (mention, id: string) => {
              const channel = message.mentions.channels.get(id);
              return channel && 'name' in channel && channel.name ? `#${channel.name}` : mention;
            }),
            reply: reply?.text,
          }
        : undefined;

    // ここへ到達するのは、メンション / DM / autoreply のいずれかで bot 宛てと
    // 判定済みのメッセージだけ。同じ実行キーが処理中またはqueue待ちなら起動しない。
    const processMessage = () =>
      processPrompt(
        message,
        agentRunner,
        prompt,
        skipPermissions,
        channelId,
        config,
        target,
        undefined,
        workspaceRegistry,
        newThreadTitleSource
      );
    const run = await turnCoordinator.tryRun(runKey, processMessage);
    if (!run.accepted) {
      await pendingMessages.offer({
        ownerId: message.author.id,
        channelId: target.conversationChannelId,
        key: runKey,
        run: processMessage,
        send: target.sendInitial,
      });
    }
  });

  return {
    showAgentReview(contextKey) {
      // Status I/O must never hold up the review or the next turn.
      let finished = false;
      const started = Math.floor(Date.now() / 1000);
      const status = client.channels
        .fetch(contextKey)
        .then(async (channel) => {
          if (finished || !channel || !('send' in channel) || typeof channel.send !== 'function')
            return;
          return channel.send({
            content: `🔒 子エージェントの成果をレビュー中です（<t:${started}:R>に開始）。\nこの会話の次の処理はレビュー後に始まります。追加の投稿は「完了後に送信」で予約できます。`,
            allowedMentions: { parse: [] },
          });
        })
        .catch((error) => console.error('[discord] Failed to show review status:', error));
      return (completed) => {
        finished = true;
        void status
          .then(async (message) =>
            message?.edit(
              completed
                ? '🔓 子エージェントの成果レビューが完了しました。'
                : '🔓 子エージェントの成果レビューは完了せずに終了しました。'
            )
          )
          .catch((error) => console.error('[discord] Failed to end review status:', error));
      };
    },
    async prepareSessionTitle({ appSessionId, prefixTitle }) {
      const entry = getSessionEntry(appSessionId);
      if (!entry || entry.platform !== 'discord') return;
      const createdThreadName = pendingThreadTitles.get(appSessionId) ?? null;
      pendingThreadTitles.delete(appSessionId);
      if (entry.title) return;
      const channel = await client.channels.fetch(entry.contextKey);
      if (!channel) return;
      const thread = channel.isThread() ? channel : undefined;
      const aiOnce = config.discord.sessionTitleAiOnce === true;
      if (aiOnce && !thread) return;
      if (aiOnce && createdThreadName === null) {
        updateSessionTitle(appSessionId, truncateSessionTitle(thread!.name));
      }
      if (
        !shouldStartDiscordAiSessionTitle({
          mode: config.sessionTitle?.mode,
          aiOnce,
          createdThreadName,
        })
      )
        return;
      return {
        onTitle: async (title) => {
          const currentThreadName = thread ? (await thread.fetch()).name : null;
          const current = getSessionEntry(appSessionId);
          if (!current || (current.title && current.title !== prefixTitle)) return;
          if (getActiveSessionId(entry.contextKey) !== appSessionId) return;
          if (
            !shouldApplyDiscordAiSessionTitle({
              aiOnce,
              appSessionId,
              activeSessionId: getActiveSessionId(entry.contextKey),
              createdThreadName,
              currentThreadName,
            })
          )
            return;
          if (thread) await thread.setName(title);
          // Renaming yields; do not overwrite a manual session title or a /new session.
          const latest = getSessionEntry(appSessionId);
          if (
            getActiveSessionId(entry.contextKey) !== appSessionId ||
            !latest ||
            (latest.title && latest.title !== prefixTitle)
          )
            return;
          updateSessionTitle(appSessionId, title);
        },
      };
    },
    async deliverResult({ appSessionId, text, attachments, webInput, assistantName }) {
      const entry = getSessionEntry(appSessionId);
      if (!entry || entry.platform !== 'discord')
        throw new Error('Discordセッションが見つかりません');
      const channel = await client.channels.fetch(entry.contextKey);
      if (!channel || !('send' in channel) || typeof channel.send !== 'function')
        throw new Error('Discordの投稿先を取得できません');
      const inputIds: string[] = [];
      if (webInput) {
        const chunks = splitDiscordMessage(
          `👤 ユーザー（Web）\n${webInput.message}`,
          DISCORD_SAFE_LENGTH
        );
        for (const [index, content] of chunks.entries()) {
          const posted = await channel.send({
            content,
            ...(index === 0 && webInput.attachments.length
              ? { files: webInput.attachments.map((attachment) => ({ attachment })) }
              : {}),
            allowedMentions: { parse: [] },
          });
          inputIds.push(posted.id);
        }
      }
      const name = assistantName
        ?.replace(/[\r\n]/g, ' ')
        .trim()
        .slice(0, 100);
      const answer = webInput ? `🤖 AI${name ? `：${name}` : ''}\n${text || '✅'}` : text || '✅';
      const ids: string[] = [];
      for (const content of splitDiscordMessage(answer, DISCORD_SAFE_LENGTH)) {
        const posted = await channel.send({ content, allowedMentions: { parse: [] } });
        ids.push(posted.id);
      }
      if (attachments.length) {
        const posted = await channel.send({
          files: attachments.map((attachment) => ({ attachment })),
          allowedMentions: { parse: [] },
        });
        ids.push(posted.id);
      }
      // Callers attach ids[0] to the assistant transcript, so keep the answer first.
      return [...ids, ...inputIds];
    },
    async createSession(channelId, title, project) {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !('threads' in channel) || channel.type !== 0)
        throw new Error('Discordのテキストチャンネルを選択してください');
      const thread = await channel.threads.create({
        name: title.slice(0, 100),
        autoArchiveDuration: 1440,
      });
      const result = await ensureSessionWithWorkspace({
        platform: 'discord',
        contextKey: thread.id,
        bindingKey: channelId,
        registry: workspaceRegistry,
        project,
        webLinked: true,
      });
      pendingThreadTitles.set(result.appSessionId, title);
      return { sessionId: result.appSessionId };
    },
    async continueSession({ appSessionId, message: inputMessage, attachments = [] }) {
      const text = inputMessage.trim();
      if (!text && !attachments.length) throw new Error('メッセージを入力してください');

      const entry = getSessionEntry(appSessionId);
      if (!entry || entry.platform !== 'discord') {
        throw new Error('Discordセッションが見つかりません');
      }

      const run = await turnCoordinator.tryRun(entry.contextKey, async () => {
        const channel = await client.channels.fetch(entry.contextKey);
        if (!channel || !('send' in channel) || typeof channel.send !== 'function') {
          throw new Error('Discordの投稿先を取得できません');
        }
        const sourceChannel = channel as unknown as {
          isThread?: () => boolean;
          parentId?: string | null;
          name?: string;
          parent?: { name?: string } | null;
          send: (options: unknown) => Promise<Message>;
          fetch?: () => Promise<{ name?: string }>;
          setName?: (title: string) => Promise<unknown>;
        };
        const isThread = typeof sourceChannel.isThread === 'function' && sourceChannel.isThread();
        const settingsChannelId = resolveDiscordSettingsChannelId(entry.contextKey, sourceChannel);

        activateSession(entry.contextKey, appSessionId);
        const mirroredMessage = await sourceChannel.send({
          content: `🌐 Webから: ${text}`,
          ...(attachments.length
            ? { files: attachments.map((attachment) => ({ attachment })) }
            : {}),
          allowedMentions: { parse: [] },
        });
        let prompt = await fetchDiscordLinkContent(client, text);
        if (attachments.length)
          prompt += '\n' + attachments.map((path) => `[Attachment] ${path}`).join('\n');
        prompt = annotateChannelMentions(prompt);
        prompt = await fetchChannelMessages(client, prompt);
        if (config.discord.injectChannelTopic !== false) {
          const topic = getDiscordChannelTopic(sourceChannel);
          if (topic) prompt += `\n\n[チャンネルルール（必ず従うこと）]\n${topic}`;
        }
        prompt = prependDiscordTimestamp(prompt, config.discord.injectTimestamp !== false);
        const createdThreadName = pendingThreadTitles.get(appSessionId) ?? null;
        pendingThreadTitles.delete(appSessionId);
        const target: DiscordMessageTarget = {
          conversationChannelId: entry.contextKey,
          settingsChannelId,
          createdThreadName,
          getCurrentThreadName: isThread
            ? async () => ((await sourceChannel.fetch?.()) ?? sourceChannel).name ?? null
            : undefined,
          renameThread:
            isThread && sourceChannel.setName
              ? async (title) => {
                  await sourceChannel.setName!(title);
                }
              : undefined,
          threadName: isThread ? (sourceChannel.name ?? null) : null,
          parentChannelName: isThread ? (sourceChannel.parent?.name ?? null) : null,
          isThread,
          outputChannel: sourceChannel,
          sendInitial: (options) => mirroredMessage.reply(options),
        };
        const response = await processPrompt(
          mirroredMessage,
          agentRunner,
          prompt,
          config.agent.config.skipPermissions ?? false,
          entry.contextKey,
          config,
          target,
          {
            id: 'web',
            name: 'Web',
            messageId: mirroredMessage.id,
            react: false,
            userText: [text, ...attachments.map((path) => `[Attachment] ${path}`)]
              .filter(Boolean)
              .join('\n'),
            completionUserId: null,
          },
          workspaceRegistry
        );
        return { response };
      });
      if (!run.accepted) {
        throw new Error('このDiscordセッションは処理中です');
      }
      return run.result!;
    },
  };
}
