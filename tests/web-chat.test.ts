import { changeChannelAgent } from '../src/agent-selection.js';
import type { PlatformCompletionRefs } from '../src/platform-completion.js';
import { registerLineSchedulerBridge, LineChatQueue } from '../src/line.js';
import { registerTelegramSchedulerBridge } from '../src/telegram.js';
// HTTP tests must not discover or probe authenticated CLIs in the developer's home.
vi.mock('../src/backend-auth-status.js', () => ({ backendAuthenticationSnapshot: async () => [] }));
import { requestUserInput, normalizeQuestions } from '../src/user-input.js';
import { instanceCliCommand } from '../src/instance-cli.js';
import { AgentConnectionStore, agentConnectionStatus } from '../src/agent-connections.js';
import { AgentConnectionRuntimes } from '../src/agent-connection-runtime.js';
import {
  receiveConnectionApi,
  removeConnectionApi,
  connectionApiHeader,
} from '../src/agent-connection-http.js';
import { agentConnectionMonitor, connectionSessionId } from '../src/agent-connection-monitor.js';
import { connectionSessionRef } from '../src/connection-session-id.js';
import * as sessionTitle from '../src/session-title.js';
import { registerWorkTransport, submitAgentWork } from '../src/agent-work.js';
import { runTeamTurn } from '../src/team-runner.js';
import { initSettings, clearSettingsCache } from '../src/settings.js';
import {
  executeProjectAgentCommand,
  executeTeamCommand,
  executeWorkspaceCommand,
} from '../src/project-agent-command.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ProjectCatalog } from '../src/project-catalog.js';
import { WorkspaceRegistry } from '../src/workspace-registry.js';
import { ensureSessionWithWorkspace } from '../src/session-workspace.js';
import {
  appendFileSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  existsSync,
  mkdirSync,
  chmodSync,
  writeFileSync,
  utimesSync,
  realpathSync,
  symlinkSync,
} from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'http';
import { startWebChat } from '../src/web-chat.js';
import { reserveConversation } from '../src/conversation-locks.js';
import { DeliveryUnavailable } from '../src/conversation-service.js';
import { WEB_SCHEDULE_NEW_SESSION_ID } from '../src/web-schedules.js';
import { registerDiscordSchedulerBridge } from '../src/discord/scheduler-bridge.js';
import { registerSlackSchedulerBridge } from '../src/slack.js';
import {
  initSessions,
  clearSessions,
  listAllSessions,
  getSessionEntry,
  getActiveSessionId,
  getSessionLifecycle,
  updateSessionTitle,
  createSession,
  createSchedulerSession,
  createWebSession,
  closeSession,
  removeSession,
  archiveSession,
  setProviderSessionId,
  replaceSessionProgressCard,
  WEB_CHAT_CONTEXT_PREFIX,
} from '../src/sessions.js';
import type { AgentRunner, RunOptions, RunResult, StreamCallbacks } from '../src/agent-runner.js';
import {
  clearActivities,
  completeActivity,
  startActivity,
  updateActivityText,
  updateActivityTool,
} from '../src/activity-store.js';
import { events } from '../src/events-emitter.js';
import type { SlackRemoteInputBridge } from '../src/slack.js';
import type { DiscordRemoteInputBridge } from '../src/discord/message-handler.js';
import {
  initTranscriptStorage,
  logError,
  logPrompt,
  logResponse,
  readSessionMessages,
  resetTranscriptStorageForTests,
} from '../src/transcript-logger.js';
import { finalizeActiveStreams } from '../src/stream-finalizer.js';
import { Scheduler } from '../src/scheduler.js';
import { EventTrigger } from '../src/event-trigger.js';
import type { BackendResolver, ChannelOverride } from '../src/backend-resolver.js';
import type { AgentBackend, Config } from '../src/config.js';
import type { BackendModelDiscovery } from '../src/backend-models.js';
import { contextProgressPercent } from '../web-ui/src/chatPresentation.js';
import {
  canComposeInSession,
  formatContextUsage,
  resolveDisplayedSessionTitle,
  shouldShowContinuationActions,
} from '../web-ui/src/Chat.js';
import { linkExtension, stopManagedExtensions } from '../src/extensions.js';
import { installExtensionBackendFixture } from './helpers/extension-backend.js';
import type { ExternalChatUrlResolvers } from '../src/external-chat-link.js';
import { _resetInterChatConfigForTest } from '../src/inter-instance-chat/index.js';

describe('Web Chat continuation actions', () => {
  it('keeps Closed Discord sessions continuable from the original Discord conversation', () => {
    const detail = { lifecycle: 'closed' as const, platform: 'discord' };
    expect(shouldShowContinuationActions(detail)).toBe(true);
    expect(canComposeInSession(detail, false)).toBe(false);
    expect(canComposeInSession(detail, true)).toBe(true);
  });

  it('offers a Web fork for Closed sessions without reopening them for direct Web input', () => {
    const detail = { lifecycle: 'closed' as const, platform: 'web' };
    expect(shouldShowContinuationActions(detail)).toBe(true);
    expect(canComposeInSession(detail, false)).toBe(false);
  });

  it('does not add continuation actions to an open Web session', () => {
    const detail = { lifecycle: 'open' as const, platform: 'web' };
    expect(shouldShowContinuationActions(detail)).toBe(false);
    expect(canComposeInSession(detail, false)).toBe(true);
  });
});

describe('Web Chat live session titles', () => {
  it('prefers the SSE session summary over stale pane detail', () => {
    expect(resolveDisplayedSessionTitle('AIによる新タイトル', '送信前のタイトル')).toBe(
      'AIによる新タイトル'
    );
    expect(resolveDisplayedSessionTitle(undefined, '保存済みタイトル')).toBe('保存済みタイトル');
    expect(resolveDisplayedSessionTitle()).toBeUndefined();
  });
});

describe('Web Chat status line', () => {
  it('formats provider context usage and caps only the displayed percentage', () => {
    expect(formatContextUsage({ usedTokens: 64_000, contextWindow: 128_000 })).toBe(
      '64,000 / 128,000 (50%)'
    );
    expect(formatContextUsage({ usedTokens: 130_000, contextWindow: 128_000 })).toBe(
      '130,000 / 128,000 (100%)'
    );
    expect(formatContextUsage({ usedTokens: 1, contextWindow: 0 })).toBeUndefined();
  });

  it('uses the leading percentage for the bar and labels only Agy data as Agy', () => {
    const agy = { source: 'antigravity-statusline', contextWindow: 1000, providerPercent: 50 };
    expect(formatContextUsage(agy)).toBe('Agy 50%');
    expect(contextProgressPercent(agy)).toBe(50);
    expect(contextProgressPercent({ ...agy, usedTokens: 0 })).toBe(0);
    expect(contextProgressPercent({ ...agy, usedTokens: 400 })).toBe(40);
    expect(formatContextUsage({ ...agy, source: 'other' })).toBe('プロバイダー 50%');
    expect(formatContextUsage({ ...agy, usedTokens: 400 })).toBe(
      `400 / ${(1000).toLocaleString()} (40%) · Agy 50%`
    );
  });

  it('labels the effective runner path as cwd', () => {
    const source = readFileSync(join(process.cwd(), 'web-ui', 'src', 'Chat.tsx'), 'utf8');
    expect(source).toContain('pane-statusline-label">cwd');
    expect(source).toContain('Current runner cwd:');
    expect(source).toContain('pane-statusline-cwd');
  });
});

describe('Web Chat session list actions', () => {
  it('keeps completion separate from closing a pane and destructive deletion', () => {
    const source = readFileSync(join(process.cwd(), 'web-ui', 'src', 'Chat.tsx'), 'utf8');
    expect(source).toContain('完了して閉じる');
    expect(source).toContain('aria-label="完了にする"');
    expect(source).toContain('aria-label="ペインを閉じる"');
    expect(source).toContain('aria-label="削除"');
  });
});

/**
 * 任意のタイミングで完了させられる Fake AgentRunner。
 * runStream() を呼ぶと promise を保留し、release(channelId) で解放できる。
 */
class FakeRunner implements AgentRunner {
  destroyed = new Set<string>();
  activeContexts = new Set<string>();
  pending = new Map<string, () => void>();
  callbacks = new Map<string, StreamCallbacks>();
  callOrder: string[] = [];
  prompts: string[] = [];
  options: RunOptions[] = [];
  nextResult = 'ok';
  nextFailed = false;
  nextError?: Error;
  nextAttachments?: string[];
  persistResults = false;

  async run(prompt: string, options?: RunOptions): Promise<RunResult> {
    const channelId = options?.channelId || 'default';
    this.callOrder.push(channelId);
    this.prompts.push(prompt);
    this.options.push(options ?? {});
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = undefined;
      if (this.persistResults && options?.appSessionId && process.env.WORKSPACE_PATH) {
        logPrompt(process.env.WORKSPACE_PATH, options.appSessionId, prompt);
        logError(process.env.WORKSPACE_PATH, options.appSessionId, error.message);
      }
      throw error;
    }
    const result = {
      result: this.nextResult,
      sessionId: `provider-${channelId}`,
      attachments: this.nextAttachments,
    };
    this.nextAttachments = undefined;
    if (this.persistResults && options?.appSessionId && process.env.WORKSPACE_PATH) {
      const logsDir = join(process.env.WORKSPACE_PATH, 'logs', 'sessions');
      mkdirSync(logsDir, { recursive: true });
      const createdAt = new Date().toISOString();
      appendFileSync(
        join(logsDir, `${options.appSessionId}.jsonl`),
        [
          JSON.stringify({ role: 'user', content: prompt, createdAt }),
          JSON.stringify({ role: 'assistant', content: result.result, createdAt }),
        ].join('\n') + '\n'
      );
    }
    return result;
  }

  async runStream(
    prompt: string,
    callbacks: StreamCallbacks,
    options?: RunOptions
  ): Promise<RunResult> {
    const channelId = options?.channelId || 'default';
    this.callOrder.push(channelId);
    this.prompts.push(prompt);
    this.options.push(options ?? {});
    this.callbacks.set(channelId, callbacks);
    return new Promise<RunResult>((resolve, reject) => {
      this.pending.set(channelId, () => {
        this.callbacks.delete(channelId);
        if (this.nextError) {
          const error = this.nextError;
          this.nextError = undefined;
          callbacks.onError?.(error);
          reject(error);
          return;
        }
        callbacks.onText?.(this.nextResult, this.nextResult);
        const result: RunResult = {
          result: this.nextResult,
          sessionId: `provider-${channelId}`,
          failed: this.nextFailed,
          attachments: this.nextAttachments,
        };
        this.nextFailed = false;
        this.nextAttachments = undefined;
        if (this.persistResults && options?.appSessionId && process.env.WORKSPACE_PATH) {
          const logsDir = join(process.env.WORKSPACE_PATH, 'logs', 'sessions');
          mkdirSync(logsDir, { recursive: true });
          const createdAt = new Date().toISOString();
          appendFileSync(
            join(logsDir, `${options.appSessionId}.jsonl`),
            [
              JSON.stringify({ role: 'user', content: prompt, createdAt }),
              JSON.stringify({
                role: 'assistant',
                content: { ...result, attachments: undefined },
                createdAt,
              }),
            ].join('\n') + '\n'
          );
        }
        callbacks.onComplete?.(result);
        resolve(result);
      });
    });
  }

  emitText(channelId: string, fullText: string): boolean {
    const callbacks = this.callbacks.get(channelId);
    if (!callbacks) return false;
    callbacks.onText?.(fullText, fullText);
    return true;
  }

  release(channelId: string): boolean {
    const fn = this.pending.get(channelId);
    if (!fn) return false;
    this.pending.delete(channelId);
    fn();
    return true;
  }

  cancel(): boolean {
    return false;
  }

  destroy(channelId: string): boolean {
    this.destroyed.add(channelId);
    return true;
  }

  hasRunner(channelId: string): boolean {
    return this.callOrder.includes(channelId) && !this.destroyed.has(channelId);
  }

  getTimeoutState(channelId: string) {
    return { active: this.activeContexts.has(channelId) };
  }
}

/**
 * SSE 応答から `event: done` の data を取り出す簡易パーサ。
 * 取得できなければ undefined。
 */
async function readSSEUntilDone(
  body: ReadableStream<Uint8Array> | null
): Promise<{ events: { event: string; data: any }[] }> {
  const events: { event: string; data: any }[] = [];
  if (!body) return { events };
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    const segments = buf.split('\n\n');
    buf = segments.pop() || '';
    for (const seg of segments) {
      const lines = seg.split('\n');
      let event = '';
      let data: unknown;
      for (const line of lines) {
        if (line.startsWith('event: ')) event = line.slice(7);
        else if (line.startsWith('data: ')) {
          try {
            data = JSON.parse(line.slice(6));
          } catch {
            data = line.slice(6);
          }
        }
      }
      if (event) events.push({ event, data });
      if (event === 'done' || event === 'error') return { events };
    }
  }
  return { events };
}

async function readStreamUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean
): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timed out waiting for SSE event')), 2_000)
      ),
    ]);
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
    if (predicate(text)) return text;
  }
  throw new Error(`SSE predicate not reached: ${text}`);
}

async function freePort(): Promise<number> {
  // 0 を listen させて確保したポートを返す
  const { createServer } = await import('http');
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('failed to allocate port')));
      }
    });
  });
}

describe('web-chat HTTP API', () => {
  let testDir: string;
  let server: Server | null = null;
  let baseUrl = '';
  let runner: FakeRunner;
  let completionBridgeRefs: PlatformCompletionRefs;
  let slackRemoteInputRef: { current?: SlackRemoteInputBridge };
  let discordRemoteInputRef: { current?: DiscordRemoteInputBridge };
  let destinationLabelResolverRef: {
    current?: (
      platform: 'discord' | 'slack' | 'telegram' | 'web',
      destinationId: string
    ) => string | undefined;
  };
  let scheduler: Scheduler;
  let resolver: BackendResolver;
  let externalChatUrlResolvers: ExternalChatUrlResolvers;
  const prevWorkspace = process.env.WORKSPACE_PATH;
  const prevDataDir = process.env.DATA_DIR;
  const prevExtensionManifests = process.env.XANGI_EXTENSION_DEV_MANIFESTS;
  const prevExtensionsFile = process.env.XANGI_EXTENSIONS_FILE;

  let webServer: ReturnType<typeof startWebChat>;
  let webConfig: Config;
  it('includes a dedicated Bot running in a child process in the monitor API', async () => {
    const catalog = new (await import('../src/project-catalog.js')).ProjectCatalog(
      process.env.DATA_DIR!
    );
    const agent = catalog.saveAgent({ name: 'Dedicated worker', workspaceId: 'default' });
    const connection = await new AgentConnectionStore(process.env.DATA_DIR!).save(agent.id, {
      platform: 'discord',
      botToken: 'monitor-fixture-token',
      allowedUsers: '123',
    });
    const fixture = join(testDir, 'monitor-worker.cjs');
    writeFileSync(
      fixture,
      `
      const session = {id:'child-session',title:'Dedicated running turn',platform:'discord',
        contextKey:'same-channel',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
        messageCount:1,isActive:true,isCurrent:true,lifecycle:'open',executionOrigin:'manual',
        origin:{channelId:'test-channel',channelName:'worker-channel'},
        activity:{state:'thinking',active:true,startedAt:Date.now(),updatedAt:Date.now()}};
      process.send({type:'agent-connection-ready'});
      process.send({type:'agent-connection-monitor',sessions:[session]});
      let finished=false;
      setInterval(()=>{
        if(finished || !require('node:fs').existsSync(${JSON.stringify(join(testDir, 'finish-worker'))})) return;
        finished=true; session.isActive=false;session.activity.active=false;session.activity.state='complete';
        session.updatedAt=new Date().toISOString();
        process.send({type:'agent-connection-monitor',sessions:[session]});
      },20);
      process.on('disconnect',()=>process.exit(0));
      process.on('SIGTERM',()=>process.exit(0));
    `
    );
    const registry = await WorkspaceRegistry.open({
      dataDir: process.env.DATA_DIR!,
      defaultWorkspacePath: testDir,
    });
    const runtimes = new AgentConnectionRuntimes(process.env.DATA_DIR!, testDir, registry, {
      entry: fixture,
    });
    const abort = new AbortController();
    let consume: Promise<void> | undefined;
    try {
      await runtimes.start();
      await vi.waitFor(
        async () => {
          const result = await fetch(
            `${baseUrl}/api/sessions?includeConnections=true&agentId=${agent.id}`
          ).then((r) => r.json());
          expect(result.sessions).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                title: 'Dedicated running turn',
                selectedAgentId: agent.id,
                isActive: true,
                connectionId: connection.id,
                origin: { channelId: 'test-channel', channelName: 'worker-channel' },
              }),
            ])
          );
        },
        { timeout: 2000 }
      );
      const ordinary = await fetch(`${baseUrl}/api/sessions?agentId=${agent.id}`).then((r) =>
        r.json()
      );
      expect(ordinary.sessions).toEqual(
        expect.arrayContaining([expect.objectContaining({ connectionId: connection.id })])
      );
      const parentOnly = await fetch(
        `${baseUrl}/api/sessions?includeConnections=false&agentId=${agent.id}`
      ).then((r) => r.json());
      expect(parentOnly.sessions).toEqual([]);
      const response = await fetch(
        `${baseUrl}/api/sessions/stream?mode=changes&agentId=${agent.id}`,
        { signal: abort.signal }
      );
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let frames = '';
      consume = (async () => {
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            frames += decoder.decode(chunk.value, { stream: true });
          }
        } catch (error) {
          if (!abort.signal.aborted) throw error;
        }
      })();
      await vi.waitFor(() => expect(frames).toContain(`"connectionId":"${connection.id}"`));
      writeFileSync(join(testDir, 'finish-worker'), 'finish');
      await vi.waitFor(() => {
        expect(frames).toContain('event: session_changes');
        expect(frames).toContain('"isActive":false');
      });
      await runtimes.stop();
      await vi.waitFor(() =>
        expect(frames).toContain(`"removed":["connection:${connection.id}:child-session"]`)
      );
    } finally {
      abort.abort();
      await consume;
      await runtimes.stop();
    }
    const stopped = await fetch(
      `${baseUrl}/api/sessions?includeConnections=true&agentId=${agent.id}`
    ).then((r) => r.json());
    expect(stopped.sessions).toEqual([]);
  });
  const previousCheckInterval = process.env.AGENT_PARENT_CHECK_INTERVAL_MS;
  it.each(['web', 'discord', 'slack'] as const)(
    'opens history and sends through the owning private %s Bot API from the unified Web UI',
    async (platform) => {
      const agent = { id: 'xangi:default' };
      const rawId =
        platform === 'web'
          ? createWebSession({ title: 'Private Bot history', selectedAgentId: agent.id })
          : createSession('dedicated-' + platform, { platform, selectedAgentId: agent.id });
      const contextKey = getSessionEntry(rawId)!.contextKey;
      const deliverResult = vi.fn().mockResolvedValue(['owning-bot-message']);
      const id = connectionSessionId('private', rawId);
      logPrompt(testDir, rawId, 'previous dedicated message');
      runner.persistResults = true;
      const send = Object.getOwnPropertyDescriptor(process, 'send');
      const connected = Object.getOwnPropertyDescriptor(process, 'connected');
      const ipc: Record<string, unknown>[] = [];
      Object.defineProperty(process, 'connected', { configurable: true, value: true });
      Object.defineProperty(process, 'send', {
        configurable: true,
        value: (message: Record<string, unknown>, done?: () => void) => {
          ipc.push(message);
          receiveConnectionApi('private', message);
          agentConnectionMonitor.receive('private', agent.id, message);
          done?.();
          return true;
        },
      });
      vi.stubEnv('XANGI_AGENT_CONNECTION_ID', 'private');
      const child = startWebChat({
        agentRunner: runner,
        scheduler,
        resolver,
        initializeOnly: true,
        uiEnabled: false,
        discordRemoteInputRef:
          platform === 'discord' ? { current: { continueSession: vi.fn(), deliverResult } } : {},
        slackRemoteInputRef:
          platform === 'slack' ? { current: { continueSession: vi.fn(), deliverResult } } : {},
      });
      try {
        await vi.waitFor(() =>
          expect(ipc.some((m) => m.type === 'agent-connection-api-ready')).toBe(true)
        );
        const endpoint = ipc.find((m) => m.type === 'agent-connection-api-ready')!;
        expect((child.address() as { address: string }).address).toBe('127.0.0.1');
        const privateUrl = `http://127.0.0.1:${endpoint.port}`;
        expect((await fetch(`${privateUrl}/api/sessions/${rawId}`)).status).toBe(403);
        expect(
          (
            await fetch(`${privateUrl}/api/settings`, {
              headers: { [connectionApiHeader]: String(endpoint.key) },
            })
          ).status
        ).toBe(403);
        await vi.waitFor(async () => {
          const response = await fetch(`${baseUrl}/api/sessions?agentId=${agent.id}`);
          const list = await response.json();
          expect(response.status, JSON.stringify(list)).toBe(200);
          expect(list.sessions.some((s: { id: string }) => s.id === id)).toBe(true);
        });
        const detail = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}`).then((r) =>
          r.json()
        );
        expect(detail.id).toBe(id);
        expect(detail.messages).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ content: 'previous dedicated message' }),
          ])
        );
        const submitted = await fetch(
          `${baseUrl}/api/sessions/${encodeURIComponent(id)}/turn-requests`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              requestId: 'unified-request',
              message: 'reply via owning Bot',
              attachments: [],
            }),
          }
        );
        expect(submitted.status).toBe(202);
        expect((await submitted.json()).turn.appSessionId).toBe(id);
        await vi.waitFor(() => expect(runner.pending.has(contextKey)).toBe(true));
        expect(runner.options.at(-1)?.appSessionId).toBe(rawId);
        runner.release(contextKey);
        await vi.waitFor(async () => {
          const receipt = await fetch(
            `${baseUrl}/api/sessions/${encodeURIComponent(id)}/turn-requests/unified-request`
          ).then((r) => r.json());
          expect(receipt.turn.appSessionId).toBe(id);
          expect(receipt.turn.state).toBe('completed');
        });
        const history = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}`).then((r) =>
          r.json()
        );
        expect(history.messages.some((m: { content: string }) => m.content === 'ok')).toBe(true);
        if (platform !== 'web')
          expect(deliverResult).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              appSessionId: rawId,
              ...(platform === 'discord'
                ? { webInput: { message: 'reply via owning Bot', attachments: [] } }
                : { text: 'ok' }),
            })
          );
        const closed = await fetch(`${baseUrl}/api/sessions/close-waiting`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ids: [id] }),
        }).then((r) => r.json());
        expect(closed.results).toEqual([{ id, status: 'closed' }]);
        const command = await fetch(`${baseUrl}/api/web-commands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appSessionId: id, input: '/help' }),
        });
        expect(command.status).toBe(200);
        expect(await command.json()).toMatchObject({ kind: 'message' });
        const resumed = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/resume`, {
          method: 'POST',
        }).then((r) => r.json());
        expect(resumed.sourceId).toBe(id);
        expect(connectionSessionRef(resumed.sessionId)?.connectionId).toBe('private');
        const events = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/events`);
        expect(events.status).toBe(200);
        const reader = events.body!.getReader();
        let ready = '';
        while (!ready.includes('event: ready'))
          ready += new TextDecoder().decode((await reader.read()).value);
        expect(ready).toContain(platform === 'web' ? `web:${rawId}` : `${platform}:${contextKey}`);
        await reader.cancel();
      } finally {
        runner.release(contextKey);
        await new Promise<void>((resolve) => {
          child.closeAllConnections();
          child.close(() => resolve());
        });
        removeConnectionApi('private');
        agentConnectionMonitor.remove('private');
        if (send) Object.defineProperty(process, 'send', send);
        else Reflect.deleteProperty(process, 'send');
        if (connected) Object.defineProperty(process, 'connected', connected);
        else Reflect.deleteProperty(process, 'connected');
        vi.unstubAllEnvs();
      }
    }
  );
  beforeEach(async () => {
    process.env.AGENT_PARENT_CHECK_INTERVAL_MS = '1000';
    clearSessions();
    testDir = mkdtempSync(join(tmpdir(), 'web-chat-test-'));
    process.env.WORKSPACE_PATH = testDir;
    process.env.DATA_DIR = join(testDir, '.xangi');
    delete process.env.XANGI_EXTENSION_DEV_MANIFESTS;
    process.env.XANGI_EXTENSIONS_FILE = join(testDir, '.xangi', 'extensions.json');
    initSessions(testDir);

    runner = new FakeRunner();
    const overrides = new Map<string, ChannelOverride>();
    resolver = {
      resolve: (channelId?: string, requestDefault?: ChannelOverride) =>
        (channelId ? overrides.get(channelId) : undefined) ??
        requestDefault ?? { backend: 'claude-code' },
      getDefault: () => ({ backend: 'claude-code' }),
      getChannelOverride: (channelId: string) => overrides.get(channelId),
      getChannelOverrides: () => new Map(overrides),
      getAllowedBackends: () => ['claude-code', 'codex'] as AgentBackend[],
      getSelectableBackends: () => ['claude-code', 'codex'] as AgentBackend[],
      isBackendAllowed: (backend: AgentBackend) => ['claude-code', 'codex'].includes(backend),
      isBackendSelectable: (backend: AgentBackend) => ['claude-code', 'codex'].includes(backend),
      setChannelOverride: (channelId: string, override: ChannelOverride) => {
        overrides.set(channelId, override);
      },
      clearChannelOverride: (channelId: string) => {
        overrides.delete(channelId);
      },
      setChannelLocalLlmMode: () => {},
    } as unknown as BackendResolver;
    scheduler = new Scheduler(process.env.DATA_DIR, { quiet: true });
    const workspaceRegistry = await WorkspaceRegistry.open({
      dataDir: process.env.DATA_DIR,
      defaultWorkspacePath: testDir,
    });
    discordRemoteInputRef = {};
    slackRemoteInputRef = {};
    completionBridgeRefs = { line: {}, telegram: {} };
    destinationLabelResolverRef = {};
    externalChatUrlResolvers = {};
    const port = await freePort();
    // startWebChat は server を返さないので、内部で動作する http サーバの listen を待つために
    // setTimeout で次のティックを待ち、URL を保持する。
    initSettings(process.env.DATA_DIR!);
    webConfig = {
      features: {},
      discord: {},
      slack: {},
      web: {},
      scheduler: {},
      completion: {},
      sessionTitle: {},
    } as Config;
    webServer = startWebChat({
      config: webConfig,
      agentRunner: runner,
      port,
      replySuggestions: { replySuggestions: true, replySuggestionCount: 3 },
      discordRemoteInputRef,
      slackRemoteInputRef,
      completionBridgeRefs,
      destinationLabelResolverRef,
      settingsChannelListers: {
        discord: async () => [{ id: 'discord-channel-id', name: '#開発', group: 'テストサーバー' }],
        slack: async () => [{ id: 'C123', name: '#general' }],
      },
      scheduler,
      resolver,
      workspaceRegistry,
      externalChatUrlResolvers,
      discoverModels: async (backend): Promise<BackendModelDiscovery> => ({
        backend,
        source: 'web-chat test discovery',
        status: 'available',
        models:
          backend === 'openrouter'
            ? [
                { id: 'vendor/a', supportedEfforts: ['low', 'high', 'max'] },
                { id: 'vendor/b', supportedEfforts: ['low', 'medium', 'high'] },
                { id: 'vendor/no-effort', supportedEfforts: [] },
              ]
            : [
                {
                  id: 'gpt-test',
                  displayName: 'GPT Test',
                  isDefault: true,
                  supportedEfforts: ['high', 'xhigh', 'ultra'],
                },
              ],
      }),
      extensionUpdateRequest: async (id) => ({
        id,
        displayName: 'Demo Extension',
        prompt: `Update ${id} with ${instanceCliCommand} tool extension_update --id ${id} --to ${'b'.repeat(40)}`,
        displayMessage: 'Demo Extension の更新を確認します。',
        info: {
          id,
          displayName: 'Demo Extension',
          currentVersion: '1.0.0',
          currentCommitSha: 'a'.repeat(40),
          targetCommitSha: 'b'.repeat(40),
          repositoryUrl: 'https://github.com/example/demo-extension',
          updateAvailable: true,
        },
      }),
      updateBackend: async (id) => ({
        id,
        label: 'Codex',
        previousVersion: 'codex 1.0',
        version: 'codex 2.0',
        message: 'Codexを更新しました。新しい実行からcodex 2.0を使用します。',
      }),
    });
    baseUrl = `http://127.0.0.1:${port}`;

    // 起動完了を待つ（health チェック）
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`${baseUrl}/health`);
        if (res.ok) {
          server = (await import('http')).Server.prototype as unknown as Server;
          break;
        }
      } catch {
        /* not ready */
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  it('persists explicit automation and inherits it through parent sessions without trusting titles', async () => {
    const create = async (body: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return (await response.json()).sessionId as string;
    };
    const manual = await create({});
    updateSessionTitle(manual, 'Mail: メールチェック');
    const automatic = await create({ executionOrigin: 'automation' });
    const child = await create({ parentAppSessionId: automatic, executionOrigin: 'manual' });
    const grandchild = await create({ parentAppSessionId: child });
    const entries = (await (await fetch(`${baseUrl}/api/sessions`)).json()).sessions;
    expect(entries.find((entry: { id: string }) => entry.id === manual)).toMatchObject({
      executionOrigin: 'manual',
      scope: 'interactive',
    });
    for (const id of [automatic, child, grandchild]) {
      expect(entries.find((entry: { id: string }) => entry.id === id)).toMatchObject({
        executionOrigin: 'automation',
        scope: 'interactive',
      });
    }
    initSessions(testDir);
    expect(getSessionEntry(grandchild)).toMatchObject({
      executionOrigin: 'automation',
      parentAppSessionId: child,
    });
  });

  it('rejects invalid execution origins and unknown parents', async () => {
    for (const body of [
      { executionOrigin: 'cron' },
      { executionOrigin: ['automation'] },
      { parentAppSessionId: 'missing' },
      { parentAppSessionId: 1 },
    ]) {
      const response = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });

  it('answers pending Web questions once and rejects cross-origin or other-session answers', async () => {
    const sessionId = createWebSession({});
    const otherSessionId = createWebSession({});
    const controller = new AbortController();
    const request = normalizeQuestions(
      [{ id: 'q', question: 'Pick', options: [{ label: 'A' }] }],
      'codex'
    );
    const answer = requestUserInput(
      `web:${sessionId}`,
      'web',
      request,
      controller.signal,
      async () => {}
    );
    try {
      const pending = await (await fetch(`${baseUrl}/api/user-input/${sessionId}`)).json();
      expect(pending.questions).toHaveLength(1);
      const body = JSON.stringify({
        id: pending.questions[0].id,
        answer: { answers: { q: ['A'] } },
      });
      const send = (id: string, origin?: string) =>
        fetch(`${baseUrl}/api/user-input/${id}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
          body,
        });
      expect((await send(sessionId, 'https://other.invalid')).status).toBe(403);
      expect((await send(otherSessionId)).status).toBe(409);
      expect((await send(sessionId)).status).toBe(200);
      expect(await answer).toEqual({ answers: { q: ['A'] } });
      expect((await send(sessionId)).status).toBe(409);
      expect(
        (await (await fetch(`${baseUrl}/api/user-input/${sessionId}`)).json()).questions
      ).toEqual([]);
    } finally {
      controller.abort();
      await answer;
    }
  });

  it('persists account display preferences and strips login emails from hidden responses', async () => {
    const url = baseUrl + '/api/ai-accounts';
    const post = (hideAccountEmails: unknown, origin = baseUrl) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ hideAccountEmails }),
      });
    const bin = join(testDir, 'login-bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'codex'),
      `#!/bin/sh
echo '{"id":4,"result":{"account":{"email":"sample@example.invalid"}}}'
`,
      { mode: 0o700 }
    );
    vi.stubEnv('PATH', bin);
    vi.stubEnv('XANGI_BACKEND_EXECUTABLE', '');
    vi.stubEnv('XANGI_ACCOUNTS', '[]');
    vi.stubEnv('XANGI_CONNECTION_AGENT_ID', '');
    vi.stubEnv('ANTHROPIC_API_KEY', 'fixture');
    try {
      expect((await post(true, 'https://example.invalid')).status).toBe(403);
      expect((await post('false')).status).toBe(400);
      const shown = await fetch(url);
      expect(shown.headers.get('cache-control')).toContain('no-store');
      expect(await shown.text()).toContain('sample@example.invalid');
      expect(await (await post(true)).json()).toEqual({ hidden: true });
      clearSettingsCache();
      initSettings(process.env.DATA_DIR!);
      expect(await (await fetch(url + '?preferences')).json()).toEqual({ hidden: true });
      const hidden = await (await fetch(url)).text();
      expect(hidden).toContain('fingerprint');
      expect(hidden).not.toContain('@');
    } finally {
      await post(false);
      vi.unstubAllEnvs();
    }
  });

  it('serves channel names for the settings selector while keeping IDs as values', async () => {
    const response = await fetch(`${baseUrl}/api/runtime-settings/channels?platform=discord`);
    const body = (await response.json()) as {
      status: string;
      channels: Array<{ id: string; name: string; group?: string }>;
    };

    expect(response.status).toBe(200);
    expect(body).toEqual({
      platform: 'discord',
      status: 'available',
      channels: [{ id: 'discord-channel-id', name: '#開発', group: 'テストサーバー' }],
    });
  });

  it('saves and resets channel workspaces with persistence, platform isolation and origin checks', async () => {
    const path = join(testDir, 'channel-workspace');
    mkdirSync(path);
    const post = (body: unknown, origin?: string) =>
      fetch(`${baseUrl}/api/runtime-settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(origin ? { origin } : {}) },
        body: JSON.stringify(body),
      });
    const created = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '開発工房', path }),
    });
    expect(created.status).toBe(201);
    const { workspace } = await created.json();
    const input = {
      name: 'workspace',
      platform: 'discord',
      channelId: 'workspace-channel',
      action: 'set',
      value: workspace.id,
    };
    const snapshot = async (platform = 'discord') =>
      (
        await fetch(
          `${baseUrl}/api/runtime-settings/channel?platform=${platform}&channelId=workspace-channel`
        )
      ).json();
    expect((await post(input, 'https://other.invalid')).status).toBe(403);
    expect((await snapshot()).workspace.value).toBe('inherit');
    expect((await post(input)).status).toBe(200);
    expect((await snapshot()).workspace).toMatchObject({
      enabled: true,
      value: workspace.id,
      effective: { id: workspace.id, name: '開発工房', path: realpathSync(path) },
    });
    const reopened = await WorkspaceRegistry.open({
      dataDir: process.env.DATA_DIR!,
      defaultWorkspacePath: testDir,
    });
    expect(reopened.getBinding('discord', 'workspace-channel')).toBe(workspace.id);
    expect((await snapshot('slack')).workspace.value).toBe('inherit');
    expect((await post({ ...input, value: 'missing' })).status).toBe(400);
    expect((await snapshot()).workspace.value).toBe(workspace.id);
    expect((await post({ ...input, action: 'reset' })).status).toBe(200);
    expect((await snapshot()).workspace).toMatchObject({
      value: 'inherit',
      effective: { id: 'default' },
    });
  });

  it('reads and updates an assigned Agent workspace through channel settings', async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const path = join(testDir, 'agent-workspace');
    mkdirSync(path);
    const { workspace } = await (
      await post('/api/workspaces', { name: 'Agent work', path })
    ).json();
    const { agent } = await (
      await post('/api/agents', { name: 'Worker', workspaceId: workspace.id })
    ).json();
    const binding = {
      name: 'agent',
      action: 'set',
      platform: 'discord',
      channelId: 'workspace-agent',
      value: agent.id,
    };
    expect((await post('/api/runtime-settings', binding)).status).toBe(200);
    const snapshot = await (
      await fetch(
        `${baseUrl}/api/runtime-settings/channel?platform=discord&channelId=workspace-agent`
      )
    ).json();
    expect(snapshot.workspace).toMatchObject({ value: workspace.id, effective: { id: workspace.id } });
    for (const action of ['set', 'reset']) {
      const response = await post('/api/runtime-settings', {
        ...binding,
        name: 'workspace',
        action,
        value: action === 'set' ? 'default' : undefined,
      });
      expect(response.status).toBe(200);
    }
    const { agents } = await (await fetch(`${baseUrl}/api/agents`)).json();
    expect(agents.find((candidate: { id: string }) => candidate.id === agent.id)).toMatchObject({
      workspaceId: 'default',
    });
  });

  it('serves the configured-channel overview separately from initial settings', async () => {
    resolver.setChannelOverride('C123', { backend: 'codex', model: 'saved-model', effort: 'high' });
    const response = await fetch(
      `${baseUrl}/api/runtime-settings/configured-channels?platform=slack`
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.json()).channels).toEqual([
      {
        id: 'C123',
        name: '#general',
        nameAvailable: true,
        override: { backend: 'codex', model: 'saved-model', effort: 'high' },
      },
    ]);
    const invalid = await fetch(`${baseUrl}/api/runtime-settings/configured-channels?platform=web`);
    expect(invalid.status).toBe(400);
  });

  it('lists accounts without exposing credentials and rejects cross-origin edits', async () => {
    const endpoint = baseUrl + '/api/account-settings';
    const response = await fetch(endpoint);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { accounts } = await response.json();
    expect(accounts).toContainEqual({ backend: 'codex', id: 'default', name: 'default' });
    expect(accounts).toContainEqual({ backend: 'claude-code', id: 'default', name: 'default' });
    expect(
      (
        await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'https://example.invalid' },
          body: JSON.stringify({ action: 'rename', backend: 'codex', id: 'default', name: 'A' }),
        })
      ).status
    ).toBe(403);
  });

  it('updates an allowlisted backend tool through a same-origin mutation', async () => {
    const response = await fetch(`${baseUrl}/api/backend-tools/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'codex' }),
    });
    const body = (await response.json()) as { id: string; message: string };
    expect(response.status).toBe(200);
    expect(body.id).toBe('codex');
    expect(body.message).toContain('Codexを更新しました');
  });

  it('rejects a cross-origin backend tool update', async () => {
    const response = await fetch(`${baseUrl}/api/backend-tools/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://example.invalid' },
      body: JSON.stringify({ id: 'codex' }),
    });
    expect(response.status).toBe(403);
  });

  afterEach(async () => {
    webServer?.closeAllConnections();
    if (webServer) await new Promise<void>((resolve) => webServer.close(() => resolve()));
    if (previousCheckInterval === undefined) delete process.env.AGENT_PARENT_CHECK_INTERVAL_MS;
    else process.env.AGENT_PARENT_CHECK_INTERVAL_MS = previousCheckInterval;
    await stopManagedExtensions();
    // 既存テストの後始末: 注意:startWebChat は server を返さないが、各テストごとに別 port を使うので
    // この test ではプロセス終了で OS が掃除する前提。プロセスを汚さないよう pending を解放する。
    for (const ch of Array.from(runner?.pending.keys() ?? [])) {
      runner.release(ch);
    }
    scheduler?.stopAll();
    clearSessions();
    clearActivities();
    clearSettingsCache();
    if (testDir && existsSync(testDir)) {
      rmSync(testDir, { recursive: true });
    }
    if (prevWorkspace == null) delete process.env.WORKSPACE_PATH;
    else process.env.WORKSPACE_PATH = prevWorkspace;
    if (prevDataDir == null) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevExtensionManifests == null) delete process.env.XANGI_EXTENSION_DEV_MANIFESTS;
    else process.env.XANGI_EXTENSION_DEV_MANIFESTS = prevExtensionManifests;
    if (prevExtensionsFile == null) delete process.env.XANGI_EXTENSIONS_FILE;
    else process.env.XANGI_EXTENSIONS_FILE = prevExtensionsFile;
  });

  it('switches Web chat through natural-language requests and returns the resulting session', async () => {
    const created = await fetch(`${baseUrl}/api/sessions`, { method: 'POST' });
    let { sessionId } = await created.json();
    for (const [message, expected] of [
      ['シークレットにして', true],
      ['今シークレット？', true],
      ['シークレットを終了して', false],
    ] as const) {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appSessionId: sessionId, message }),
      });
      const text = await response.text();
      expect(text).toContain('event: secret');
      const data = JSON.parse(
        text
          .split('\n')
          .find((line) => line.startsWith('data: '))!
          .slice(6)
      );
      expect(data.secret).toBe(expected);
      sessionId = data.appSessionId;
      expect(Boolean(getSessionEntry(sessionId)?.secret)).toBe(expected);
    }
  });

  it('keeps secret Web sessions out of persistent storage and forgets on close', async () => {
    const created = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: true }),
    });
    const { sessionId } = await created.json();
    expect(sessionId).toMatch(/^secret_/);
    logPrompt(testDir, sessionId, 'PRIVATE-WEB-MARKER');
    const repeat = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appSessionId: sessionId, message: '/secret on' }),
    });
    expect(await repeat.text()).toContain(`"appSessionId":"${sessionId}"`);
    expect(readSessionMessages(testDir, sessionId)[0].content).toBe('PRIVATE-WEB-MARKER');
    const response = await fetch(`${baseUrl}/api/sessions/${sessionId}`);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.json()).messages[0].content).toBe('PRIVATE-WEB-MARKER');
    expect(readFileSync(join(testDir, 'sessions.json'), 'utf8')).not.toContain(sessionId);
    const closed = await fetch(`${baseUrl}/api/sessions/${sessionId}/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(closed.status).toBe(200);
    expect(getSessionEntry(sessionId)).toBeUndefined();
    expect(readSessionMessages(testDir, sessionId)).toEqual([]);
  });

  it('POST /api/sessions creates a fresh web session without destroying others', async () => {
    const r1 = await fetch(`${baseUrl}/api/sessions`, { method: 'POST' });
    const j1 = await r1.json();
    const r2 = await fetch(`${baseUrl}/api/sessions`, { method: 'POST' });
    const j2 = await r2.json();

    expect(j1.sessionId).toBeTruthy();
    expect(j2.sessionId).toBeTruthy();
    expect(j1.sessionId).not.toBe(j2.sessionId);

    const sessions = listAllSessions().filter((s) => s.platform === 'web');
    expect(sessions.map((s) => s.id).sort()).toEqual([j1.sessionId, j2.sessionId].sort());

    // contextKey が web-chat:<appId> 形式で別々
    const e1 = getSessionEntry(j1.sessionId)!;
    const e2 = getSessionEntry(j2.sessionId)!;
    expect(e1.contextKey).toBe(`${WEB_CHAT_CONTEXT_PREFIX}${j1.sessionId}`);
    expect(e2.contextKey).toBe(`${WEB_CHAT_CONTEXT_PREFIX}${j2.sessionId}`);

    // Runner は destroy されていない（旧実装のように web-chat ランナーを毎回破棄しない）
    expect(runner.destroyed.size).toBe(0);
  });

  it('認証付きinter-chat依頼を通常Webセッションの履歴へ保存する', async () => {
    process.env.INTER_INSTANCE_CHAT_ENABLED = 'true';
    process.env.INTER_INSTANCE_CHAT_TOKEN = 'shared-test-secret';
    process.env.XANGI_INSTANCE_ID = 'instance-b';
    _resetInterChatConfigForTest();
    runner.persistResults = true;

    try {
      const responsePromise = fetch(`${baseUrl}/api/inter-chat/ask`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer shared-test-secret',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'instance-a',
          to: 'instance-b',
          request_id: '123e4567-e89b-42d3-a456-426614174000',
          text: '前回の続きも覚えていて',
        }),
      });

      let contextKey = '';
      await vi.waitFor(() => {
        contextKey =
          Array.from(runner.pending.keys()).find((key) => key.startsWith('web-chat:')) || '';
        expect(contextKey).not.toBe('');
      });
      runner.release(contextKey);

      const response = await responsePromise;
      const body = (await response.json()) as { session_id: string; text: string };
      expect(response.status).toBe(200);
      expect(body.text).toBe('ok');
      expect(getSessionEntry(body.session_id)).toMatchObject({
        platform: 'web',
        scope: 'interactive',
        lifecycle: 'open',
        interAgentPeerId: 'instance-a',
      });
      const history = readSessionMessages(testDir, body.session_id);
      expect(history.some((message) => message.role === 'user')).toBe(true);
      expect(history.some((message) => message.role === 'assistant')).toBe(true);
      const detail = (await (
        await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(body.session_id)}`)
      ).json()) as { messages: Array<{ role: string; content: string }> };
      expect(detail.messages[0]).toMatchObject({
        role: 'user',
        content: '前回の続きも覚えていて',
      });
    } finally {
      delete process.env.INTER_INSTANCE_CHAT_ENABLED;
      delete process.env.INTER_INSTANCE_CHAT_TOKEN;
      delete process.env.XANGI_INSTANCE_ID;
      _resetInterChatConfigForTest();
    }
  });

  it('delegates through the live catalog and run service and returns the result to the parent', async () => {
    const post = async (path: string, body: unknown) =>
      (
        await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json();
    const childPath = mkdtempSync(join(tmpdir(), 'web-chat-child-'));
    const { workspace } = await post('/api/workspaces', {
      name: 'Review workspace',
      path: childPath,
    });
    const { agent } = await post('/api/agents', {
      name: 'Review specialist',
      role: 'Review code',
      prompt: 'Check edge cases',
      backend: 'codex',
      workspaceId: workspace.id,
    });
    const { project } = await post('/api/projects', {
      name: 'Delegation project',
      prompt: 'Shared requirements',
    });
    const { sessionId } = await post('/api/sessions', { projectId: project.id });
    const context = {
      channelId: `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`,
      platform: 'web' as const,
    };
    const list = JSON.parse(await executeProjectAgentCommand({ action: 'list' }, context));
    expect(list.agents.find((entry: { id: string }) => entry.id === agent.id)).toMatchObject({
      id: agent.id,
      description: 'Review code',
    });
    const run = JSON.parse(
      await executeProjectAgentCommand(
        { action: 'run', agent: agent.id, task: 'Inspect this patch' },
        context
      )
    );
    await vi.waitFor(() =>
      expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
    );
    expect(runner.prompts.at(-1)).not.toContain('Shared requirements');
    expect(runner.prompts.at(-1)).toContain('Check edge cases');
    expect(runner.prompts.at(-1)).toContain('Inspect this patch');
    expect(runner.prompts.at(-1)).not.toContain('xangi agent run');
    expect(runner.options.at(-1)).toMatchObject({
      defaultBackend: 'codex',
      appSessionId: run.appSessionId,
    });
    expect(run.appSessionId).not.toBe(sessionId);
    expect(getSessionEntry(run.appSessionId)?.projectId).toBe(project.id);
    expect(run.projectId).toBe(project.id);
    expect(getSessionEntry(run.appSessionId)).toMatchObject({
      selectedAgentId: agent.id,
      workspacePath: realpathSync(childPath),
    });
    await vi.waitFor(() =>
      expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
    );
    runner.callbacks
      .get(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)
      ?.onToolUse?.('Write', { file_path: 'agent-result.html' });
    writeFileSync(join(childPath, 'agent-result.html'), '<h1>Delegated result</h1>');
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
    expect(
      JSON.parse(await executeProjectAgentCommand({ action: 'wait', id: run.id }, context))
    ).toMatchObject({ status: 'succeeded', result: 'ok', parentContextKey: context.channelId });
    const history = await (
      await fetch(`${baseUrl}/api/sessions/${run.appSessionId}/turn-history`)
    ).json();
    expect(history.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fileChanges: expect.objectContaining({
            files: [
              expect.objectContaining({ path: 'agent-result.html', workspaceId: workspace.id }),
            ],
          }),
        }),
      ])
    );
    rmSync(childPath, { recursive: true, force: true });
  });

  it('text-only chat checks the current agent on each request and bypasses the runner', async () => {
    resolver.isBackendSelectable = () => true;
    const { LLMClient } = await import('../src/local-llm/llm-client.js');
    const chat = vi
      .spyOn(LLMClient.prototype, 'chat')
      .mockResolvedValue({ content: 'summary', finishReason: 'stop' });
    const send = (path: string, body: unknown, method = 'POST') =>
      fetch(baseUrl + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    try {
      const { agent } = await (
        await send('/api/agents', {
          name: 'TextOnly',
          backend: 'local-llm',
          localLlmMode: 'chat',
          model: 'gpt-test',
        })
      ).json();
      const { agents } = await (await fetch(baseUrl + '/api/agents')).json();
      expect(agents.find((a: { id: string }) => a.id === agent.id).textOnlyV1).toBe(true);
      const { sessionId } = await (await send('/api/sessions', { agentId: agent.id })).json();
      const body = {
        agentId: agent.id,
        appSessionId: sessionId,
        model: 'gpt-test',
        message: 'synthetic',
      };
      const path = '/api/text-only/chat';
      expect((await send(path, { ...body, model: 'wrong' })).status).toBe(403);
      expect(await (await send(path, body)).text()).toContain('summary');
      expect(chat.mock.calls[0][1]?.toolChoice).toBe('none');
      expect(chat.mock.calls[0][1]?.tools).toBeUndefined();
      expect((await send('/api/agents/' + agent.id, { localLlmMode: 'agent' }, 'PATCH')).ok).toBe(
        true
      );
      expect((await send(path, body)).status).toBe(403);
      expect(chat).toHaveBeenCalledTimes(1);
    } finally {
      chat.mockRestore();
    }
  });

  it('validates OpenRouter effort on create and model-only edits before saving', async () => {
    resolver.isBackendSelectable = () => true;
    const send = (path: string, body: unknown, method = 'POST') =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const create = await send('/api/agents', {
      name: 'Router',
      backend: 'openrouter',
      model: 'vendor/a',
      localLlmReasoningEffort: 'max',
    });
    expect(create.status).toBe(201);
    const { agent } = await create.json();
    expect(agent.localLlmReasoningEffort).toBe('max');
    for (const body of [
      { model: 'vendor/b' }, // inherited max is incompatible with the new model
      { localLlmReasoningEffort: 'none' },
      { model: 'vendor/no-effort' },
      { model: 'vendor/unknown' },
    ]) {
      const response = await send(`/api/agents/${agent.id}`, body, 'PATCH');
      expect(response.status).toBe(400);
    }
    const saved = await (await fetch(`${baseUrl}/api/agents`)).json();
    expect(saved.agents.find((a: { id: string }) => a.id === agent.id)).toMatchObject({
      model: 'vendor/a',
      localLlmReasoningEffort: 'max',
    });
    const cleared = await send(
      `/api/agents/${agent.id}`,
      { model: 'vendor/b', localLlmReasoningEffort: null },
      'PATCH'
    );
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).agent.localLlmReasoningEffort).toBeUndefined();
    expect(
      (
        await send('/api/agents', {
          name: 'Invalid',
          backend: 'openrouter',
          model: 'vendor/a',
          localLlmReasoningEffort: 'medium',
        })
      ).status
    ).toBe(400);
    expect(
      (
        await send('/api/agents', {
          name: 'Default',
          backend: 'openrouter',
          model: 'vendor/no-effort',
        })
      ).status
    ).toBe(201);
  });

  it('creates Teams, rejects channel Team settings and enforces unique Agent assignments', async () => {
    const send = (path: string, body: unknown, method = 'POST') =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent: a } = await (
      await send('/api/agents', { name: 'Leader', backend: 'codex' })
    ).json();
    const { agent: b } = await (
      await send('/api/agents', { name: 'Member', backend: 'codex' })
    ).json();
    const choices = await (await fetch(`${baseUrl}/api/teams`)).json();
    expect(choices.agents[0]).toMatchObject({ id: 'xangi:default', workspaceId: 'default' });
    const created = await send('/api/teams', {
      leadership: 'caller',
      name: 'Engineering',
      members: [
        { agentId: 'xangi:default', role: 'lead' },
        { agentId: a.id, role: 'review' },
        { agentId: b.id, role: 'implement' },
      ],
    });
    expect(created.status).toBe(201);
    const { team } = await created.json();
    expect((await (await fetch(`${baseUrl}/api/teams`)).json()).teams).toHaveLength(1);
    expect(
      (
        await send(
          `/api/teams/${team.id}`,
          {
            members: [
              { agentId: a.id, role: 'lead', reportsTo: b.id },
              { agentId: b.id, role: 'work', reportsTo: a.id },
            ],
          },
          'PATCH'
        )
      ).status
    ).toBe(400);
    expect((await send(`/api/agents/${a.id}`, {}, 'DELETE')).status).toBe(409);
    const binding = {
      name: 'team',
      platform: 'discord',
      channelId: 'test-channel',
      action: 'set',
      value: team.id,
    };
    const saved = await send('/api/runtime-settings', binding);
    expect(saved.status).toBe(400);
    expect((await saved.json()).error).toContain('廃止');
    const agentBinding = { ...binding, name: 'agent', value: a.id };
    expect((await send('/api/runtime-settings', agentBinding)).status).toBe(200);
    expect(
      (
        await send('/api/runtime-settings', {
          ...agentBinding,
          platform: 'slack',
          channelId: 'other',
        })
      ).status
    ).toBe(400);
    const snapshot = await (
      await fetch(`${baseUrl}/api/runtime-settings/channel?platform=discord&channelId=test-channel`)
    ).json();
    expect(snapshot.team).toBeNull();
    expect(snapshot.agent.id).toBe(a.id);
    expect((await send('/api/runtime-settings', { ...agentBinding, action: 'reset' })).status).toBe(
      200
    );
    expect((await send(`/api/teams/${team.id}`, {}, 'DELETE')).status).toBe(200);
    expect((await send(`/api/agents/${a.id}`, {}, 'DELETE')).status).toBe(200);
  });

  it.each(['/api/device/inbox', '/api/pet/inbox', '/api/terminal/inbox'])(
    '%s inherits selected agent execution settings on every send',
    async (endpoint) => {
      const post = async (path: string, body: unknown, method = 'POST') => {
        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(response.ok).toBe(true);
        return response.json();
      };
      resolver.isBackendSelectable = () => true;
      const agentPath = join(testDir, 'inbox-agent');
      mkdirSync(agentPath);
      const { workspace } = await post('/api/workspaces', { name: 'Inbox', path: agentPath });
      const { agent } = await post('/api/agents', {
        name: 'Inbox agent',
        backend: 'local-llm',
        model: 'gpt-test',
        localLlmMode: 'chat',
        localLlmReasoningEffort: 'low',
        prompt: 'Agent instruction marker',
        workspaceId: workspace.id,
      });
      const { project } = await post('/api/projects', {
        name: 'Inbox project',
        prompt: 'Project instruction marker',
      });
      for (const selection of [
        { agentId: agent.id },
        { projectId: project.id, agentId: agent.id },
      ]) {
        const { sessionId } = await post('/api/sessions', selection);
        const before = runner.options.length;
        await post(endpoint, { appSessionId: sessionId, text: 'Hello from avatar' });
        await vi.waitFor(() => expect(runner.options.length).toBe(before + 1));
        expect(runner.options.at(-1)).toMatchObject({
          appSessionId: sessionId,
          defaultBackend: 'local-llm',
          defaultModel: 'gpt-test',
          defaultLocalLlmMode: 'chat',
          defaultLocalLlmReasoningEffort: 'low',
          workdir: realpathSync(agentPath),
        });
        expect(runner.prompts.at(-1)).toContain('Agent instruction marker');
        expect(runner.prompts.at(-1)).toContain('Hello from avatar');
        if ('projectId' in selection)
          expect(runner.prompts.at(-1)).toContain('Project instruction marker');
        runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`);
        await vi.waitFor(() => expect(getSessionEntry(sessionId)?.messageCount).toBe(1));
      }
      // An existing conversation must pick up changed model/mode/prompt/workspace too.
      const { sessionId } = await post('/api/sessions', { agentId: agent.id });
      await post(
        `/api/agents/${agent.id}`,
        {
          backend: 'codex',
          model: 'gpt-test',
          effort: 'high',
          localLlmMode: null,
          localLlmReasoningEffort: null,
          prompt: 'Changed instruction marker',
          workspaceId: 'default',
        },
        'PATCH'
      );
      const before = runner.options.length;
      await post(endpoint, { appSessionId: sessionId, text: 'Changed settings' });
      await vi.waitFor(() => expect(runner.options.length).toBe(before + 1));
      expect(runner.options.at(-1)).toMatchObject({
        defaultBackend: 'codex',
        defaultEffort: 'high',
      });
      expect(runner.options.at(-1)?.defaultLocalLlmMode).toBeUndefined();
      expect(runner.options.at(-1)?.workdir).not.toBe(realpathSync(agentPath));
      expect(runner.prompts.at(-1)).toContain('Changed instruction marker');
      expect(runner.prompts.at(-1)).not.toContain('Agent instruction marker');
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`);
      await vi.waitFor(() => expect(getSessionEntry(sessionId)?.messageCount).toBe(1));
    }
  );

  it('runs direct conversations and delegated Local LLM work in the selected agent workspace', async () => {
    const post = async (path: string, body: unknown, method = 'POST') => {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    resolver.isBackendSelectable = (backend) =>
      ['codex', 'claude-code', 'local-llm'].includes(backend);
    const childPath = mkdtempSync(join(tmpdir(), 'web-chat-child-'));
    const { workspace } = await post('/api/workspaces', { name: 'Child', path: childPath });
    const { agent } = await post('/api/agents', {
      name: 'Child',
      backend: 'local-llm',
      model: 'gpt-test',
      workspaceId: workspace.id,
      localLlmMode: 'chat',
      localLlmReasoningEffort: 'low',
    });
    const { project } = await post('/api/projects', { name: 'Team', agentIds: [agent.id] });
    const { sessionId: parent } = await post('/api/sessions', {
      projectId: project.id,
      workspaceId: 'default',
    });
    const { sessionId } = await post('/api/sessions', {
      agentId: agent.id,
      workspaceId: 'default',
    });
    expect(getSessionEntry(sessionId)?.workspacePath).toBe(realpathSync(childPath));
    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: sessionId, message: 'hello' }),
    });
    await vi.waitFor(() =>
      expect(runner.options.some((o) => o?.appSessionId === sessionId)).toBe(true)
    );
    expect(runner.options.find((o) => o?.appSessionId === sessionId)).toMatchObject({
      workdir: realpathSync(childPath),
      defaultLocalLlmMode: 'chat',
      defaultLocalLlmReasoningEffort: 'low',
    });
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`);
    await readSSEUntilDone((await send).body);
    const context = { channelId: `${WEB_CHAT_CONTEXT_PREFIX}${parent}` };
    const run = JSON.parse(
      await executeProjectAgentCommand({ action: 'run', agent: agent.id, task: 'work' }, context)
    );
    expect(run).toMatchObject({
      workspaceId: workspace.id,
      localLlmMode: 'chat',
      localLlmReasoningEffort: 'low',
    });
    expect(runner.options.at(-1)).toMatchObject({
      workdir: realpathSync(childPath),
      defaultLocalLlmMode: 'chat',
      defaultLocalLlmReasoningEffort: 'low',
    });
    expect(getSessionEntry(parent)?.workspacePath).not.toBe(realpathSync(childPath));
    await vi.waitFor(() =>
      expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
    );
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
    await executeProjectAgentCommand({ action: 'wait', id: run.id }, context);
    await post(
      `/api/agents/${agent.id}`,
      { localLlmMode: 'agent', localLlmReasoningEffort: 'high' },
      'PATCH'
    );
    const changed = await post('/api/agent-runs', {
      agentId: agent.id,
      workspaceId: 'default',
      task: 'again',
    });
    await vi.waitFor(() =>
      expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${changed.run.appSessionId}`)).toBe(true)
    );
    expect(runner.options.at(-1)).toMatchObject({
      workdir: realpathSync(childPath),
      defaultLocalLlmMode: 'agent',
      defaultLocalLlmReasoningEffort: 'high',
    });
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${changed.run.appSessionId}`);
    const invalid = await fetch(`${baseUrl}/api/agents/${agent.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'missing' }),
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toContain('workspace');
    rmSync(childPath, { recursive: true, force: true });
  });

  it('runs three self children with copied parent settings, optional logged history and monitor links', async () => {
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    const { agent } = await post('/api/agents', {
      name: 'Router',
      prompt: 'Parent instruction marker',
      backend: 'codex',
      model: 'caller-model',
    });
    const { sessionId } = await post('/api/sessions', { agentId: agent.id });
    const context = { channelId: WEB_CHAT_CONTEXT_PREFIX + sessionId, platform: 'web' as const };
    mkdirSync(join(testDir, 'logs', 'sessions'), { recursive: true });
    writeFileSync(
      join(testDir, 'logs', 'sessions', sessionId + '.jsonl'),
      [
        { role: 'user', content: 'Completed parent requirement' },
        { role: 'assistant', content: 'Completed parent decision' },
        { role: 'user', content: 'Unfinished current turn' },
      ]
        .map((e, i) => JSON.stringify({ ...e, id: String(i), createdAt: new Date().toISOString() }))
        .join('\n')
    );
    const runs = await Promise.all(
      ['research', 'verify', 'review'].map((task, i) =>
        executeProjectAgentCommand(
          { action: 'run', agent: 'self', task, context: i === 0 ? 'history' : 'fresh' },
          context
        ).then(JSON.parse)
      )
    );
    expect(new Set(runs.map((r) => r.appSessionId)).size).toBe(3);
    await vi.waitFor(() =>
      expect(runs.every((r) => runner.pending.has(WEB_CHAT_CONTEXT_PREFIX + r.appSessionId))).toBe(
        true
      )
    );
    for (const run of runs) {
      expect(run).toMatchObject({
        agentId: agent.id,
        backend: 'codex',
        model: 'caller-model',
        parentAppSessionId: sessionId,
      });
      const index = runner.callOrder.indexOf(WEB_CHAT_CONTEXT_PREFIX + run.appSessionId);
      expect(runner.prompts[index]).toContain('Parent instruction marker');
      if (run.contextMode === 'history') {
        expect(runner.prompts[index]).toContain('Completed parent decision');
        expect(runner.prompts[index]).not.toContain('Unfinished current turn');
      } else expect(runner.prompts[index]).not.toContain('Completed parent decision');
    }
    const listing = await (await fetch(baseUrl + '/api/sessions?limit=200')).json();
    for (const run of runs)
      expect(
        listing.sessions.find((row: { id: string }) => row.id === run.appSessionId)
      ).toMatchObject({
        parentAppSessionId: sessionId,
        agentWork: { runId: run.id, assignment: run.task },
      });
    for (const run of runs) runner.release(WEB_CHAT_CONTEXT_PREFIX + run.appSessionId);
    await Promise.all(
      runs.map((run) => executeProjectAgentCommand({ action: 'wait', id: run.id }, context))
    );
  });

  it.each([false, true])(
    'consults default using instance settings and workspace (self=%s)',
    async (self) => {
      const post = async (path: string, body: unknown) => {
        const response = await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(response.ok).toBe(true);
        return response.json();
      };
      const { agent } = await post('/api/agents', {
        name: 'Questioner',
        backend: 'codex',
        model: 'caller-model',
      });
      const { sessionId } = await post('/api/sessions', self ? {} : { agentId: agent.id });
      const context = {
        channelId: `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`,
        platform: 'web' as const,
      };
      const oldResolve = resolver.resolve;
      resolver.resolve = (channelId, requestDefault) =>
        channelId
          ? oldResolve(channelId, requestDefault)
          : { backend: 'claude-code', model: 'claude-sonnet-4-6', effort: 'high' };
      resolver.setChannelOverride(context.channelId, { backend: 'codex', model: 'caller-model' });
      const run = JSON.parse(
        await executeProjectAgentCommand(
          { action: 'run', agent: 'default', task: 'Find the existing avatar' },
          context
        )
      );
      expect(run.selfDelegation).toBe(self);
      if (self) {
        await expect(
          executeProjectAgentCommand(
            { action: 'run', agent: 'default', task: 'recurse' },
            { channelId: `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`, platform: 'web' }
          )
        ).rejects.toThrow('再委譲');
      }
      expect(run).toMatchObject({
        agentId: 'xangi:default',
        workspaceId: 'default',
        backend: 'claude-code',
        model: 'claude-sonnet-4-6',
        effort: 'high',
      });
      await vi.waitFor(() =>
        expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
      );
      expect(runner.options.find((o) => o?.appSessionId === run.appSessionId)).toMatchObject({
        workdir: realpathSync(testDir),
        defaultBackend: 'claude-code',
        defaultModel: 'claude-sonnet-4-6',
        defaultEffort: 'high',
      });
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
      const answer = JSON.parse(
        await executeProjectAgentCommand({ action: 'wait', id: run.id }, context)
      );
      expect(answer.status).toBe('succeeded');
      expect(answer.result).toBeTruthy();
      await vi.waitFor(() => expect(runner.callOrder).toContain(context.channelId));
    }
  );

  it('resumes a Web parent once after its delegated child finishes', async () => {
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    const childPath = mkdtempSync(join(tmpdir(), 'web-chat-child-'));
    try {
      const { workspace } = await post('/api/workspaces', { name: 'Child', path: childPath });
      const { agent: parentAgent } = await post('/api/agents', {
        name: 'Parent',
        backend: 'codex',
      });
      const { agent: childAgent } = await post('/api/agents', {
        name: 'Child',
        backend: 'codex',
        workspaceId: workspace.id,
      });
      const { project } = await post('/api/projects', {
        name: 'Completion',
      });
      const { sessionId } = await post('/api/sessions', { projectId: project.id });
      const context = {
        channelId: `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`,
        platform: 'web' as const,
      };
      const run = JSON.parse(
        await executeProjectAgentCommand(
          {
            action: 'run',
            agent: childAgent.id,
            task: 'Implement one module',
          },
          context
        )
      );
      await vi.waitFor(() =>
        expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
      );
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
      await vi.waitFor(() =>
        expect(runner.callOrder).toContain(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`)
      );
      const resumed = runner.callOrder.filter(
        (key) => key === `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`
      );
      expect(resumed).toHaveLength(1);
      expect(runner.prompts.at(-1)).toContain(run.id);
      expect(runner.prompts.at(-1)).toContain('succeeded');
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`);
      await vi.waitFor(async () => {
        const detail = await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json();
        expect(detail.run.parentNotifiedAt).toBeTruthy();
      });
    } finally {
      rmSync(childPath, { recursive: true, force: true });
    }
  });

  it('renames default without changing channel identity or allowing deletion', async () => {
    const request = async (path: string, body: unknown, method = 'PUT') =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const endpoint = '/api/agents/xangi%3Adefault';
    const before = await (await fetch(`${baseUrl}/api/agents`)).json();
    expect(before.agents.find((a: { id: string }) => a.id === 'xangi:default')).toMatchObject({
      workspaceId: 'default',
      workChannel: null,
    });
    expect(
      (
        await request(endpoint + '/channel', {
          action: 'set',
          platform: 'discord',
          channelId: 'default-work',
        })
      ).status
    ).toBe(200);
    const after = await (await fetch(`${baseUrl}/api/agents`)).json();
    expect(after.agents.find((a: { id: string }) => a.id === 'xangi:default').workChannel).toEqual({
      platform: 'discord',
      channelId: 'default-work',
    });
    expect((await request(endpoint, { name: 'borot' }, 'PATCH')).status).toBe(200);
    const renamed = await (await fetch(`${baseUrl}/api/agents`)).json();
    expect(renamed.agents.find((a: { id: string }) => a.id === 'xangi:default')).toMatchObject({
      name: 'borot',
      workChannel: { platform: 'discord', channelId: 'default-work' },
    });
    expect((await request(endpoint, { backend: 'codex' }, 'PATCH')).status).toBe(400);
    expect((await request(endpoint, { workspaceId: 'missing' }, 'PATCH')).status).toBe(400);
    expect((await request(endpoint, {}, 'DELETE')).status).toBe(400);
    const create = vi.fn(async (channelId: string) => ({
      platform: 'discord' as const,
      channelId,
      threadId: 'default-thread',
      url: 'https://discord.com/channels/g/default-thread',
    }));
    registerWorkTransport('discord', { create, send: async () => {}, progress: async () => {} });
    const context = { channelId: 'questioner', platform: 'discord' as const };
    const run = JSON.parse(
      await executeProjectAgentCommand(
        { action: 'run', agent: 'default', task: 'answer a question' },
        context
      )
    );
    expect(create.mock.calls[0][0]).toBe('default-work');
    expect(run.workThread).toMatchObject({ channelId: 'default-work', threadId: 'default-thread' });
    await vi.waitFor(() =>
      expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
    );
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
    await executeProjectAgentCommand({ action: 'wait', id: run.id }, context);
    expect((await request(endpoint + '/channel', { action: 'reset' })).status).toBe(200);
  });

  it('uses the edited default workspace for new Web sessions and protects it from removal', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'default-agent-workspace-'));
    try {
      const post = async (path: string, body: unknown, method = 'POST') => {
        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(response.ok).toBe(true);
        return response.json();
      };
      const { sessionId: before } = await post('/api/sessions', {});
      const { workspace } = await post('/api/workspaces', { name: 'Writing', path: directory });
      await post(
        '/api/agents/xangi%3Adefault',
        { name: 'borot', workspaceId: workspace.id },
        'PATCH'
      );
      const { sessionId: after } = await post('/api/sessions', {});
      expect(getSessionEntry(after)?.workspacePath).toBe(realpathSync(directory));
      expect(getSessionEntry(before)?.workspacePath).toBe(realpathSync(testDir));
      const response = await fetch(`${baseUrl}/api/workspaces/${workspace.id}`, {
        method: 'DELETE',
      });
      expect(response.status).toBe(409);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('lists and edits an Agent work channel, preserving the binding on a duplicate attempt', async () => {
    const request = async (path: string, body?: unknown, method = 'POST') =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const { agent } = await (await request('/api/agents', { name: 'channel editor' })).json();
    const endpoint = `/api/agents/${agent.id}/channel`;
    const foreign = await fetch(`${baseUrl}${endpoint}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'https://foreign.test' },
      body: JSON.stringify({ action: 'reset' }),
    });
    expect(foreign.status).toBe(403);
    expect(
      (await request(endpoint, { action: 'set', platform: 'discord', channelId: 'first' }, 'PUT'))
        .status
    ).toBe(200);
    const agents = (await (await fetch(`${baseUrl}/api/agents`)).json()).agents;
    expect(agents.find((a: any) => a.id === agent.id).workChannel).toEqual({
      platform: 'discord',
      channelId: 'first',
    });
    const conflict = await request(
      endpoint,
      { action: 'set', platform: 'slack', channelId: 'second' },
      'PUT'
    );
    expect(conflict.ok).toBe(false);
    expect((await conflict.json()).error).toContain('<#first>');
    expect(
      (await (await request(endpoint, { action: 'reset' }, 'PUT')).json()).workChannel
    ).toBeNull();
    expect(
      (await request(endpoint, { action: 'set', platform: 'slack', channelId: 'second' }, 'PUT'))
        .status
    ).toBe(200);
    const final = (await (await fetch(`${baseUrl}/api/agents`)).json()).agents;
    expect(final.find((a: any) => a.id === agent.id).workChannel).toEqual({
      platform: 'slack',
      channelId: 'second',
    });
    await request(endpoint, { action: 'reset' }, 'PUT');
  });

  it('runs a configured Team leader, dispatches only members, and integrates before notifying the parent', async () => {
    const deliveries: string[] = [];
    discordRemoteInputRef.current = {
      continueSession: vi.fn(),
      deliverResult: async ({ text }) => {
        deliveries.push(text);
        return ['answer'];
      },
    };
    const provider = runner.runStream.bind(runner);
    vi.spyOn(runner, 'runStream').mockImplementation((prompt, callbacks, options) => {
      const snapshot = getSessionEntry(options?.appSessionId || '')?.selectedAgentConfig?.team;
      return snapshot
        ? runTeamTurn(runner, snapshot, prompt, callbacks, options!)
        : provider(prompt, callbacks, options);
    });
    const post = async (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent: leader } = await (
      await post('/api/agents', { name: 'Coordinator', prompt: 'Coordinate carefully' })
    ).json();
    const { agent: worker } = await (await post('/api/agents', { name: 'Worker' })).json();
    const { agent: reviewer } = await (await post('/api/agents', { name: 'Reviewer' })).json();
    const { team } = await (
      await post('/api/teams', {
        name: 'Led team',
        leaderAgentId: leader.id,
        members: [{ agentId: worker.id }, { agentId: reviewer.id }],
        prompt: 'Check evidence',
      })
    ).json();
    createSession('configured-parent', { platform: 'discord' });
    const context = { channelId: 'configured-parent', platform: 'discord' as const };
    const run = JSON.parse(
      await executeTeamCommand(
        { action: 'run', team: team.id, task: 'Complete the project' },
        context
      )
    );
    const leaderKey = `web-chat:${run.appSessionId}`;
    await vi.waitFor(() => expect(runner.pending.has(leaderKey)).toBe(true));
    expect(getSessionEntry(run.appSessionId)?.selectedAgentConfig?.id).toBe(leader.id);
    expect(getSessionEntry(run.appSessionId)?.selectedAgentConfig?.team).toBeUndefined();
    expect(runner.prompts.at(-1)).toContain('Coordinate carefully');
    expect(runner.prompts.at(-1)).toContain('Check evidence');
    const nested = JSON.parse(
      await executeTeamCommand(
        {
          action: 'run',
          team: team.id,
          task: 'Do work',
          'assignments-json': JSON.stringify([{ agentId: worker.id, task: 'Make result' }]),
        },
        { channelId: leaderKey, platform: 'web' }
      )
    );
    await vi.waitFor(() => expect(runner.pending.size).toBe(2));
    runner.release(leaderKey); // premature answer must not complete the Team
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deliveries).toHaveLength(0);
    const workerKey = [...runner.pending.keys()][0];
    runner.nextResult = 'verified work result';
    runner.release(workerKey);
    await vi.waitFor(() => expect(runner.pending.has(leaderKey)).toBe(true));
    expect(runner.prompts.at(-1)).toContain('verified work result');
    expect(deliveries).toHaveLength(0);
    const status = JSON.parse(await executeTeamCommand({ action: 'status', id: run.id }, context));
    expect(status.members).toHaveLength(1);
    expect(status.members[0].agentId).toBe(worker.id);
    expect(
      JSON.parse(
        await executeTeamCommand({ action: 'status', id: nested.id }, { channelId: leaderKey })
      ).status
    ).toBe('succeeded');
    const reviewRun = JSON.parse(
      await executeTeamCommand(
        {
          action: 'run',
          team: team.id,
          task: 'Review completed work',
          'assignments-json': JSON.stringify([{ agentId: reviewer.id, task: 'Review result' }]),
        },
        { channelId: leaderKey, platform: 'web' }
      )
    );
    await vi.waitFor(() => expect(runner.pending.size).toBe(2));
    const reviewKey = [...runner.pending.keys()].find((key) => key !== leaderKey)!;
    runner.nextResult = 'review passed';
    runner.release(reviewKey);
    await vi.waitFor(async () =>
      expect(
        JSON.parse(
          await executeTeamCommand({ action: 'status', id: reviewRun.id }, { channelId: leaderKey })
        ).status
      ).toBe('succeeded')
    );
    const afterReview = JSON.parse(
      await executeTeamCommand({ action: 'status', id: run.id }, context)
    );
    expect(afterReview.members.map((member: { agentId: string }) => member.agentId).sort()).toEqual(
      [worker.id, reviewer.id].sort()
    );
    expect(deliveries).toHaveLength(0);
    runner.nextResult = 'Integrated answer';
    runner.release(leaderKey);
    await vi.waitFor(() => expect(runner.pending.has(context.channelId)).toBe(true));
    runner.release(context.channelId);
    await vi.waitFor(() => expect(deliveries).toHaveLength(1));
    expect(
      JSON.parse(await executeTeamCommand({ action: 'status', id: run.id }, context)).result
    ).toBe('Integrated answer');
  });

  it('dispatches a complete caller-led batch through the API concurrently and notifies the original leader once', async () => {
    const deliveries: string[] = [];
    discordRemoteInputRef.current = {
      continueSession: vi.fn(),
      deliverResult: async ({ text }) => {
        deliveries.push(text);
        return ['answer'];
      },
    };
    const provider = runner.runStream.bind(runner);
    vi.spyOn(runner, 'runStream').mockImplementation((prompt, callbacks, options) => {
      const snapshot = getSessionEntry(options?.appSessionId || '')?.selectedAgentConfig?.team;
      return snapshot
        ? runTeamTurn(runner, snapshot, prompt, callbacks, options!)
        : provider(prompt, callbacks, options);
    });
    const post = async (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const members = [];
    for (const name of ['持ち帰り', '定食', '周辺']) {
      const { agent } = await (await post('/api/agents', { name })).json();
      members.push({ agentId: agent.id, role: name });
    }
    registerWorkTransport('discord', {
      create: async (channelId) => ({
        platform: 'discord',
        channelId,
        threadId: 'member-work',
        url: 'https://discord.com/channels/g/member-work',
      }),
      send: async () => {},
      progress: async () => {},
    });
    expect(
      (
        await post('/api/runtime-settings', {
          name: 'agent',
          platform: 'discord',
          channelId: 'member-channel',
          action: 'set',
          value: members[0].agentId,
        })
      ).status
    ).toBe(200);
    const { team } = await (await post('/api/teams', { name: 'caller-test', members })).json();
    expect(team.leadership).toBe('caller');
    const assignments = members.map((m) => ({ agentId: m.agentId, task: `${m.role}を調査` }));
    createSession('caller-parent', { platform: 'discord' });
    const context = { channelId: 'caller-parent', platform: 'discord' as const };
    await expect(
      executeTeamCommand({ action: 'run', team: team.id, task: '共和周辺' }, context)
    ).rejects.toThrow('assignments-json');
    expect(runner.pending.size).toBe(0);
    const run = JSON.parse(
      await executeTeamCommand(
        {
          action: 'run',
          team: team.id,
          task: '共和周辺',
          'assignments-json': JSON.stringify(assignments),
        },
        context
      )
    );
    await vi.waitFor(() => expect(runner.pending.size).toBe(3));
    expect(getSessionEntry(run.appSessionId)?.selectedAgentConfig?.team?.assignments).toEqual(
      assignments.map((a) => ({ ...a, memberId: a.agentId }))
    );
    expect(runner.prompts.slice(-3).every((p) => p.includes('共和周辺'))).toBe(true);
    for (const prompt of runner.prompts.slice(-3)) {
      expect(prompt).not.toContain('You are the leader');
      expect(prompt).not.toContain(
        'use team run to dispatch independent tasks to all members together'
      );
      expect(prompt).not.toContain('Members: [{');
      expect(prompt).toContain('You are an assigned team member.');
      expect(assignments.filter((a) => prompt.includes(a.task))).toHaveLength(1);
    }
    const progress = JSON.parse(
      await executeTeamCommand({ action: 'status', id: run.id }, context)
    );
    expect(progress.members).toHaveLength(3);
    expect(progress.members.every((m: any) => m.phase === 'work')).toBe(true);
    expect(deliveries).toHaveLength(0);
    runner.nextResult = '調査結果';
    for (const id of [...runner.pending.keys()]) runner.release(id);
    await vi.waitFor(() => expect(runner.pending.has(context.channelId)).toBe(true));
    expect(runner.prompts.at(-1)).toContain(run.id);
    runner.release(context.channelId);
    await vi.waitFor(() => expect(deliveries).toHaveLength(1));
    expect(
      JSON.parse(await executeTeamCommand({ action: 'status', id: run.id }, context)).status
    ).toBe('succeeded');
    const finished = JSON.parse(
      await executeTeamCommand({ action: 'status', id: run.id }, context)
    );
    for (const member of members) {
      expect(deliveries[0]).toContain(member.role + '・');
    }
    const member = finished.members.find((m: any) => m.agentId === members[0].agentId);
    submitAgentWork('discord', 'member-work', 'followup-message', '詳細を追加して');
    await vi.waitFor(() => expect(runner.pending.size).toBe(1));
    const [continued] = runner.pending.keys();
    expect(continued).not.toBe(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
    expect(runner.prompts.at(-1)).toContain('詳細を追加して');
    runner.release(continued);
    await vi.waitFor(() => expect(runner.pending.has(context.channelId)).toBe(true));
    expect(runner.prompts.at(-1)).toContain(member.id);
    runner.release(context.channelId);
    await vi.waitFor(() => expect(deliveries).toHaveLength(2));
    expect(runner.pending.size).toBe(0);
  });

  it.each(['discord', 'slack', 'web', 'line', 'telegram'] as const)(
    'resumes the original %s parent through shared conversation execution',
    async (platform) => {
      webConfig.sessionTitle.mode = 'ai';
      const titleRun = vi.spyOn(runner, 'run');
      const contextKey = platform === 'web' ? undefined : `completion-${platform}`;
      const parentId = contextKey ? createSession(contextKey, { platform }) : createWebSession();
      const parent = getSessionEntry(parentId)!;
      setProviderSessionId(parentId, 'original-provider');
      const deliverResult = vi.fn().mockResolvedValue(['parent-answer']);
      const scheduled = vi.fn().mockResolvedValue('wrong session');
      scheduler.registerAgentRunner(platform, scheduled);
      const finishReview = vi.fn();
      const showAgentReview = vi.fn(() => finishReview);
      const bridge = { continueSession: vi.fn(), deliverResult, showAgentReview };
      if (platform === 'discord') discordRemoteInputRef.current = bridge;
      if (platform === 'slack') slackRemoteInputRef.current = bridge;
      if (platform === 'line' || platform === 'telegram')
        completionBridgeRefs[platform]!.current = {
          isBusy: () => false,
          enqueue: async (_key, execute) => execute(),
          deliverResult,
        };
      const response = await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Completion child' }),
      });
      const { agent } = await response.json();
      const run = JSON.parse(
        await executeProjectAgentCommand(
          {
            action: 'run',
            agent: agent.id,
            task: 'Review one module',
          },
          { channelId: parent.contextKey, platform }
        )
      );
      const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
      await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
      setProviderSessionId(parentId, 'latest-provider');
      runner.release(childKey);
      await vi.waitFor(() => expect(runner.pending.has(parent.contextKey)).toBe(true));
      expect(run.parentAppSessionId).toBe(parentId);
      expect(runner.options.at(-1)).toMatchObject({
        channelId: parent.contextKey,
        appSessionId: parentId,
        sessionId: 'latest-provider',
        workdir: parent.workspacePath || testDir,
      });
      expect(runner.prompts.at(-1)).toContain(run.id);
      expect(runner.prompts.at(-1)).not.toContain('[発言者: Web]');
      expect(scheduled).not.toHaveBeenCalled();
      expect(deliverResult).not.toHaveBeenCalled();
      if (platform === 'discord') expect(showAgentReview).toHaveBeenCalledExactlyOnceWith(contextKey);
      else expect(showAgentReview).not.toHaveBeenCalled();
      expect(finishReview).not.toHaveBeenCalled();
      const concurrent = await fetch(`${baseUrl}/api/sessions/${parentId}/turns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: 'concurrent-user-input', message: 'Continue' }),
      });
      expect(concurrent.status).toBe(platform === 'line' || platform === 'telegram' ? 404 : 409);
      const read = async () =>
        (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run;
      expect((await read()).parentNotifiedAt).toBeUndefined();
      runner.release(parent.contextKey);
      await vi.waitFor(async () => expect((await read()).parentNotifiedAt).toBeTruthy());
      if (platform === 'discord') expect(finishReview).toHaveBeenCalledExactlyOnceWith(true);
      if (platform !== 'web') {
        expect(deliverResult).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ appSessionId: parentId })
        );
        expect(deliverResult.mock.calls[0][0]).not.toHaveProperty('webInput');
        const text = deliverResult.mock.calls[0][0].text;
        if (platform === 'discord') expect(text).toContain('Completion child・Review one module — 完了');
        else expect(text).not.toContain('子Agentの作業時間');
      } else expect(deliverResult).not.toHaveBeenCalled();
      expect(runner.callOrder.filter((key) => key === parent.contextKey)).toHaveLength(1);
      expect(titleRun).not.toHaveBeenCalled();
    }
  );

  it.each(['line', 'telegram'] as const)(
    'waits for an offline %s adapter before executing the parent',
    async (platform) => {
      const key = `offline-${platform}`;
      const parentId = createSession(key, { platform });
      setProviderSessionId(parentId, 'original-provider');
      const wrongRunner = vi.fn();
      scheduler.registerAgentRunner(platform, wrongRunner);
      const { agent } = await (
        await fetch(`${baseUrl}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Child' }),
        })
      ).json();
      const run = JSON.parse(
        await executeProjectAgentCommand(
          { action: 'run', agent: agent.id, task: 'Work' },
          { channelId: key, platform }
        )
      );
      const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
      await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
      runner.release(childKey);
      const read = async () =>
        (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run;
      await vi.waitFor(async () => expect((await read()).parentDeliveryError).toContain('接続'));
      expect(runner.pending.has(key)).toBe(false);
      expect(wrongRunner).not.toHaveBeenCalled();
      const deliverResult = vi.fn().mockResolvedValue(['answer']);
      const enqueue = vi.fn(async (_key, execute) => execute());
      completionBridgeRefs[platform]!.current = { isBusy: () => false, enqueue, deliverResult };
      await vi.waitFor(() => expect(runner.pending.has(key)).toBe(true), { timeout: 3500 });
      runner.release(key);
      await vi.waitFor(async () => expect((await read()).parentNotifiedAt).toBeTruthy());
      expect(runner.callOrder.filter((value) => value === key)).toHaveLength(1);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(deliverResult).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ appSessionId: parentId })
      );
    }
  );

  it.each(
    ['discord', 'slack', 'line', 'telegram'].flatMap((platform) =>
      ['agent', 'team'].flatMap((kind) =>
        [true, false].map((hasInteractive) => ({
          platform: platform as 'discord' | 'slack' | 'line' | 'telegram',
          kind,
          hasInteractive,
        }))
      )
    )
  )(
    'returns scheduled $platform $kind results without changing the interactive session (existing=$hasInteractive)',
    async ({ platform, kind, hasInteractive }) => {
      const key =
        platform === 'discord'
          ? 'scheduled-channel'
          : platform === 'slack'
            ? 'C_SCHEDULE:123.456'
            : platform === 'line'
              ? `line:U${'a'.repeat(32)}`
              : 'telegram:chat:-100123:topic:7';
      const interactive = hasInteractive ? createSession(key, { platform }) : undefined;
      if (interactive) setProviderSessionId(interactive, 'interactive-provider');
      const interactiveBefore = interactive
        ? structuredClone(getSessionEntry(interactive))
        : undefined;
      webConfig.agent = {
        backend: 'codex',
        config: { workdir: testDir, skipPermissions: false },
      } as Config['agent'];
      const thinking = {
        id: 'thinking',
        edit: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
      };
      if (platform === 'discord')
        registerDiscordSchedulerBridge({
          scheduler,
          agentRunner: runner,
          config: webConfig,
          client: { channels: { fetch: async () => ({ send: async () => thinking }) } } as any,
        });
      else if (platform === 'slack')
        registerSlackSchedulerBridge({
          scheduler,
          agentRunner: runner,
          config: webConfig,
          client: {
            chat: {
              postMessage: async () => ({ ts: 'thinking' }),
              update: async () => ({ ok: true }),
            },
          } as any,
        });
      else if (platform === 'line')
        registerLineSchedulerBridge({
          scheduler,
          agentRunner: runner,
          queue: new LineChatQueue(),
          client: { pushMessage: vi.fn().mockResolvedValue({}) } as any,
          allowedUsers: ['*'],
          allowAll: true,
        });
      else {
        webConfig.telegram = {} as Config['telegram'];
        registerTelegramSchedulerBridge({
          scheduler,
          agentRunner: runner,
          config: webConfig,
          bot: {
            api: {
              sendMessage: vi.fn().mockResolvedValue({ chat: { id: -100123 }, message_id: 1 }),
              editMessageText: vi.fn().mockResolvedValue({}),
            },
          } as any,
        });
      }
      const deliver = vi.fn().mockResolvedValue(['scheduled-answer']);
      const bridge = { continueSession: vi.fn(), deliverResult: deliver };
      if (platform === 'discord') discordRemoteInputRef.current = bridge;
      else if (platform === 'slack') slackRemoteInputRef.current = bridge;
      else
        completionBridgeRefs[platform]!.current = {
          isBusy: () => false,
          enqueue: async (_key, execute) => execute(),
          deliverResult: deliver,
        };
      const { agent } = await (
        await fetch(`${baseUrl}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Child' }),
        })
      ).json();
      let team: { id: string } | undefined;
      if (kind === 'team')
        ({ team } = await (
          await fetch(`${baseUrl}/api/teams`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Scheduled team', members: [{ agentId: agent.id }] }),
          })
        ).json());
      const scheduled = scheduler.getAgentRunner(platform)!('Do scheduled work', key);
      await vi.waitFor(() => expect(runner.pending.has(key)).toBe(true));
      const scheduledId = runner.options.at(-1)!.appSessionId!;
      expect(scheduledId).not.toBe(interactive);
      const run = JSON.parse(
        kind === 'team'
          ? await executeTeamCommand(
              {
                action: 'run',
                team: team!.id,
                task: 'Work',
                'assignments-json': JSON.stringify([{ agentId: agent.id, task: 'Work' }]),
              },
              { channelId: key, platform }
            )
          : await executeProjectAgentCommand(
              { action: 'run', agent: agent.id, task: 'Work' },
              { channelId: key, platform }
            )
      );
      expect(run.parentAppSessionId).toBe(scheduledId);
      runner.release(key);
      await scheduled;
      expect(getSessionLifecycle(scheduledId)).toBe('closed');
      const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
      await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
      runner.release(childKey);
      await vi.waitFor(() => expect(runner.pending.has(key)).toBe(true));
      expect(runner.options.at(-1)).toMatchObject({
        appSessionId: scheduledId,
        channelId: key,
        sessionId: `provider-${key}`,
        runnerKey: `scheduled-parent:${scheduledId}`,
      });
      expect(getActiveSessionId(key)).toBe(interactive);
      runner.release(key);
      await vi.waitFor(async () => {
        const detail = (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run;
        expect(detail.parentNotifiedAt).toBeTruthy();
      });
      expect(deliver).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ appSessionId: scheduledId })
      );
      if (interactive) expect(getSessionEntry(interactive)).toEqual(interactiveBefore);
      expect(getSessionLifecycle(scheduledId)).toBe('closed');
    }
  );

  it('attributes scheduled and direct inputs separately in an existing Web conversation', async () => {
    const id = createWebSession();
    const key = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;
    logPrompt(testDir, id, 'Legacy input');

    const run = runner.run.bind(runner);
    const runStream = runner.runStream.bind(runner);
    vi.spyOn(runner, 'run').mockImplementation((prompt, options) => {
      logPrompt(testDir, id, prompt, options?.promptSource);
      return run(prompt, options);
    });
    vi.spyOn(runner, 'runStream').mockImplementation((prompt, callbacks, options) => {
      logPrompt(testDir, id, prompt, options?.promptSource);
      return runStream(prompt, callbacks, options);
    });

    const schedule = scheduler.add({
      type: 'once',
      runAt: new Date(Date.now() + 60_000).toISOString(),
      message: 'Scheduled input',
      channelId: id,
      platform: 'web',
    });
    await scheduler.runNow(schedule.id);
    await scheduler.getAgentRunner('web')!('Event input', id);
    const request = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'Direct input', promptSource: 'schedule' }),
    });
    await vi.waitFor(() => expect(runner.pending.has(key)).toBe(true));
    runner.release(key);
    await readSSEUntilDone((await request).body);

    const shared = await fetch(`${baseUrl}/api/sessions/${id}/turns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'direct-web-input',
        message: 'Shared direct input',
        attachments: [],
        promptSource: 'schedule',
      }),
    });
    expect(shared.status).toBe(202);
    await vi.waitFor(() => expect(runner.pending.has(key)).toBe(true));
    runner.release(key);
    await vi.waitFor(async () => {
      const receipt = await (
        await fetch(`${baseUrl}/api/sessions/${id}/turn-requests/direct-web-input`)
      ).json();
      expect(receipt.turn.state).toBe('completed');
    });

    const detail = await (
      await fetch(`${baseUrl}/api/sessions/${id}?limit=50&cursor=tail`)
    ).json();
    const inputs = detail.messages.filter((message: { role: string }) => message.role === 'user');
    expect(inputs).toHaveLength(5);
    expect(inputs[0]).toMatchObject({ content: 'Legacy input' });
    expect(inputs[0]).not.toHaveProperty('promptSource');
    expect(inputs[1]).toMatchObject({ content: 'Scheduled input', promptSource: 'schedule' });
    expect(inputs[2]).toMatchObject({ content: 'Event input' });
    expect(inputs[2]).not.toHaveProperty('promptSource');
    expect(inputs[3]).toMatchObject({
      content: expect.stringContaining('Direct input'),
      promptSource: 'web-user',
    });
    expect(inputs[4]).toMatchObject({
      content: expect.stringContaining('Shared direct input'),
      promptSource: 'web-user',
    });
  });

  it('returns a scheduled Web child to its new parent session without changing an existing Web conversation', async () => {
    const existing = createWebSession();
    const snapshot = structuredClone(getSessionEntry(existing));
    const { agent } = await (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Child' }),
      })
    ).json();
    const original = runner.run.bind(runner);
    let run: { id: string; appSessionId: string; parentAppSessionId: string };
    let scheduledId: string;
    let key: string;
    vi.spyOn(runner, 'run').mockImplementationOnce(async (prompt, options) => {
      scheduledId = options!.appSessionId!;
      key = options!.channelId!;
      run = JSON.parse(
        await executeProjectAgentCommand(
          { action: 'run', agent: agent.id, task: 'Work' },
          { channelId: key, platform: 'web' }
        )
      );
      return original(prompt, options);
    });
    await scheduler.getAgentRunner('web')!('Scheduled work', WEB_SCHEDULE_NEW_SESSION_ID);
    expect(getSessionEntry(scheduledId!)).toMatchObject({ executionOrigin: 'automation' });
    expect(getSessionEntry(run!.appSessionId)).toMatchObject({
      executionOrigin: 'automation',
      parentAppSessionId: scheduledId!,
    });
    expect(run!.parentAppSessionId).toBe(scheduledId!);
    expect(scheduledId!).not.toBe(existing);
    const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run!.appSessionId}`;
    await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
    runner.release(childKey);
    await vi.waitFor(() => expect(runner.pending.has(key!)).toBe(true));
    expect(runner.options.at(-1)).toMatchObject({
      appSessionId: scheduledId!,
      channelId: key!,
      sessionId: `provider-${key!}`,
    });
    runner.release(key!);
    await vi.waitFor(async () => {
      expect(
        (await (await fetch(`${baseUrl}/api/agent-runs/${run!.id}`)).json()).run.parentNotifiedAt
      ).toBeTruthy();
    });
    expect(getSessionEntry(existing)).toEqual(snapshot);
  });

  it.each(['explicit-close', 'archived', 'missing-provider'] as const)(
    'does not resume a scheduled parent after %s',
    async (condition) => {
      const key = 'scheduled-stop';
      const interactive = createSession(key, { platform: 'discord' });
      const snapshot = structuredClone(getSessionEntry(interactive));
      webConfig.agent = { backend: 'codex', config: { workdir: testDir } } as Config['agent'];
      const thinking = { id: 'thinking', edit: async () => {}, delete: async () => {} };
      registerDiscordSchedulerBridge({
        scheduler,
        config: webConfig,
        agentRunner: runner,
        client: { channels: { fetch: async () => ({ send: async () => thinking }) } } as any,
      });
      const deliver = vi.fn().mockResolvedValue(['answer']);
      discordRemoteInputRef.current = { continueSession: vi.fn(), deliverResult: deliver };
      const { agent } = await (
        await fetch(`${baseUrl}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Child' }),
        })
      ).json();
      const scheduled = scheduler.getAgentRunner('discord')!('Scheduled work', key);
      await vi.waitFor(() => expect(runner.pending.has(key)).toBe(true));
      const scheduledId = runner.options.at(-1)!.appSessionId!;
      const run = JSON.parse(
        await executeProjectAgentCommand(
          { action: 'run', agent: agent.id, task: 'Work' },
          { channelId: key, platform: 'discord' }
        )
      );
      runner.release(key);
      await scheduled;
      if (condition === 'explicit-close') closeSession(scheduledId, 'monitor');
      if (condition === 'archived') archiveSession(scheduledId);
      if (condition === 'missing-provider') setProviderSessionId(scheduledId, '');
      const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
      await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
      runner.release(childKey);
      await vi.waitFor(async () => {
        const detail = (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run;
        expect(detail.parentDeliveryError).toContain('no longer active');
        expect(detail.parentNotifiedAt).toBeUndefined();
      });
      expect(runner.callOrder.filter((k) => k === key)).toHaveLength(1);
      expect(deliver).not.toHaveBeenCalled();
      expect(getSessionEntry(interactive)).toEqual(snapshot);
    }
  );

  it.each(
    ['discord', 'slack', 'web', 'line', 'telegram'].flatMap((platform) =>
      ['switched', 'closed', 'deleted', 'missing'].map((condition) => ({
        platform: platform as 'discord' | 'slack' | 'web' | 'line' | 'telegram',
        condition,
      }))
    )
  )(
    'does not resume a $condition $platform parent or fall back to a schedule',
    async ({ platform, condition }) => {
      const parentId = createSession('completion-stale', { platform });
      if (condition === 'missing') removeSession(parentId);
      const scheduled = vi.fn();
      scheduler.registerAgentRunner(platform, scheduled);
      const { agent } = await (
        await fetch(`${baseUrl}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Child' }),
        })
      ).json();
      const run = JSON.parse(
        await executeProjectAgentCommand(
          { action: 'run', agent: agent.id, task: 'Work' },
          { channelId: 'completion-stale', platform }
        )
      );
      const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
      await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
      if (condition === 'switched') createSession('completion-stale', { platform });
      if (condition === 'closed') closeSession(parentId, 'user');
      if (condition === 'deleted') removeSession(parentId);
      runner.release(childKey);
      await vi.waitFor(async () => {
        const detail = (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run;
        expect(detail.parentDeliveryError).toContain(
          condition === 'missing' ? 'identity is missing' : 'no longer active'
        );
        expect(detail.parentNotifiedAt).toBeUndefined();
      });
      expect(scheduled).not.toHaveBeenCalled();
      expect(runner.callOrder).not.toContain('completion-stale');
    }
  );

  it.each(['offline', 'unknown', 'execution-failed'] as const)(
    'does not repeat parent execution after %s',
    async (failure) => {
      const parentId = createSession('completion-retry', { platform: 'discord' });
      const deliver = vi.fn().mockResolvedValue(['answer']);
      if (failure === 'offline') deliver.mockRejectedValueOnce(new DeliveryUnavailable('offline'));
      if (failure === 'unknown')
        deliver.mockRejectedValue(new Error('connection lost after sending'));
      discordRemoteInputRef.current = { continueSession: vi.fn(), deliverResult: deliver };
      const fallback = vi.fn().mockResolvedValue(undefined);
      scheduler.registerSender('discord', fallback);
      const { agent } = await (
        await fetch(`${baseUrl}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Child' }),
        })
      ).json();
      const run = JSON.parse(
        await executeProjectAgentCommand(
          { action: 'run', agent: agent.id, task: 'Work' },
          { channelId: 'completion-retry', platform: 'discord' }
        )
      );
      const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
      await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
      runner.release(childKey);
      await vi.waitFor(() => expect(runner.pending.has('completion-retry')).toBe(true));
      if (failure === 'execution-failed') runner.nextFailed = true;
      runner.release('completion-retry');
      const read = async () =>
        (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run;
      await vi.waitFor(async () => expect((await read()).parentDeliveryRequestId).toBeTruthy());
      const receiptId = (await read()).parentDeliveryRequestId;
      if (failure === 'offline') {
        await vi.waitFor(async () => expect((await read()).parentNotifiedAt).toBeTruthy(), {
          timeout: 3500,
        });
        expect(deliver).toHaveBeenCalledTimes(2);
        expect(deliver.mock.calls[0][0].text).toContain('子Agentの作業時間');
        expect(deliver.mock.calls[1][0].text).toBe(deliver.mock.calls[0][0].text);
        expect(fallback).not.toHaveBeenCalled();
      } else {
        await vi.waitFor(
          async () => expect((await read()).parentDeliveryAttempts).toBeGreaterThanOrEqual(2),
          { timeout: 3500 }
        );
        expect((await read()).parentNotifiedAt).toBeUndefined();
        expect(deliver).toHaveBeenCalledTimes(failure === 'unknown' ? 1 : 0);
      }
      expect((await read()).parentDeliveryRequestId).toBe(receiptId);
      const receipt = (
        await (await fetch(`${baseUrl}/api/sessions/${parentId}/turn-requests/${receiptId}`)).json()
      ).turn;
      expect(receipt.source).toBe('agent-completion');
      expect(receipt.state).toBe(failure === 'execution-failed' ? 'failed' : 'completed');
      expect(runner.callOrder.filter((key) => key === 'completion-retry')).toHaveLength(1);
    }
  );

  it('スレッドで受けた子の完了は親チャンネルのモデルで会話を引き継ぐ', async () => {
    const oldResolve = resolver.resolve;
    resolver.resolve = (channelId, requestDefault) =>
      oldResolve(
        channelId,
        requestDefault ?? { backend: 'claude-code', model: 'claude-sonnet-4-6' }
      );
    resolver.setChannelOverride('C1', { backend: 'claude-code', model: 'claude-opus-5-5' });
    const parentId = createSession('T1', { platform: 'discord' });
    setProviderSessionId(parentId, 'P1', 'claude-code', 'claude-opus-5-5');
    discordRemoteInputRef.current = {
      continueSession: vi.fn(),
      deliverResult: vi.fn().mockResolvedValue(['answer']),
    };
    await ensureSessionWithWorkspace({
      registry: await WorkspaceRegistry.open({
        dataDir: process.env.DATA_DIR!,
        defaultWorkspacePath: testDir,
      }),
      platform: 'discord',
      contextKey: 'T1',
      bindingKey: 'C1',
    });
    const { agent } = await (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Child' }),
      })
    ).json();
    const run = JSON.parse(
      await executeProjectAgentCommand(
        { action: 'run', agent: agent.id, task: 'Work' },
        { channelId: 'T1', platform: 'discord' }
      )
    );
    const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
    await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
    runner.release(childKey);
    await vi.waitFor(() => expect(runner.pending.has('T1')).toBe(true));

    const completion = runner.options.at(-1)!;
    expect(resolver.resolve(completion.settingsChannelId)?.model).toBe('claude-opus-5-5');
    expect(completion.sessionId).toBe('P1');
    runner.release('T1');
    await vi.waitFor(async () => {
      expect(
        (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run.parentNotifiedAt
      ).toBeTruthy();
    });
  });

  it('keeps new child results separate from a saved completion awaiting delivery', async () => {
    createSession('completion-batches', { platform: 'discord' });
    const deliver = vi
      .fn()
      .mockRejectedValueOnce(new DeliveryUnavailable('offline'))
      .mockResolvedValue(['answer']);
    discordRemoteInputRef.current = { continueSession: vi.fn(), deliverResult: deliver };
    const runs = [];
    for (const name of ['First', 'Second']) {
      const { agent } = await (
        await fetch(`${baseUrl}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        })
      ).json();
      runs.push(
        JSON.parse(
          await executeProjectAgentCommand(
            { action: 'run', agent: agent.id, task: name },
            { channelId: 'completion-batches', platform: 'discord' }
          )
        )
      );
    }
    const keys = runs.map((run) => `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
    await vi.waitFor(() => expect(keys.every((key) => runner.pending.has(key))).toBe(true));
    runner.release(keys[0]);
    await vi.waitFor(() => expect(runner.pending.has('completion-batches')).toBe(true));
    runner.release('completion-batches');
    const read = async (id: string) =>
      (await (await fetch(`${baseUrl}/api/agent-runs/${id}`)).json()).run;
    await vi.waitFor(async () => expect((await read(runs[0].id)).parentDeliveryError).toBeTruthy());
    runner.release(keys[1]);
    await vi.waitFor(() => expect(runner.pending.has('completion-batches')).toBe(true));
    expect(runner.prompts.at(-1)).toContain(runs[1].id);
    expect(runner.prompts.at(-1)).not.toContain(runs[0].id);
    runner.release('completion-batches');
    await vi.waitFor(
      async () => {
        expect((await read(runs[0].id)).parentNotifiedAt).toBeTruthy();
        expect((await read(runs[1].id)).parentNotifiedAt).toBeTruthy();
      },
      { timeout: 3500 }
    );
    expect((await read(runs[0].id)).parentDeliveryRequestId).not.toBe(
      (await read(runs[1].id)).parentDeliveryRequestId
    );
    expect(runner.callOrder.filter((key) => key === 'completion-batches')).toHaveLength(2);
    expect(deliver).toHaveBeenCalledTimes(3);
  });

  it.each(['completed', 'interrupted'] as const)(
    'recovers a %s completion receipt after restart without repeating the parent',
    async (state) => {
      const parentId = createWebSession();
      const parentKey = getSessionEntry(parentId)!.contextKey;
      const { agent } = await (
        await fetch(`${baseUrl}/api/agents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Child' }),
        })
      ).json();
      const run = JSON.parse(
        await executeProjectAgentCommand(
          { action: 'run', agent: agent.id, task: 'Work' },
          { channelId: parentKey, platform: 'web' }
        )
      );
      const childKey = `${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`;
      await vi.waitFor(() => expect(runner.pending.has(childKey)).toBe(true));
      runner.release(childKey);
      await vi.waitFor(() => expect(runner.pending.has(parentKey)).toBe(true));
      runner.release(parentKey);
      const read = async () =>
        (await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json()).run;
      await vi.waitFor(async () => expect((await read()).parentNotifiedAt).toBeTruthy());
      const requestId = (await read()).parentDeliveryRequestId;
      webServer.closeAllConnections();
      await new Promise<void>((resolve) => webServer.close(() => resolve()));
      const path = join(process.env.DATA_DIR!, 'agent-runs.json');
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      const persisted = saved.runs.find((r: { id: string }) => r.id === run.id);
      delete persisted.parentNotifiedAt;
      delete persisted.parentDeliveryAttemptAt;
      writeFileSync(path, JSON.stringify(saved));
      if (state === 'interrupted') {
        const filename =
          createHash('sha256')
            .update(JSON.stringify([parentId, requestId]))
            .digest('hex') + '.json';
        const receiptPath = join(process.env.DATA_DIR!, 'conversation-turns', filename);
        const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
        receipt.state = 'running';
        receipt.delivery = 'none';
        delete receipt.result;
        writeFileSync(receiptPath, JSON.stringify(receipt));
      }
      const port = await freePort();
      webServer = startWebChat({ agentRunner: runner, port, resolver, scheduler });
      baseUrl = `http://127.0.0.1:${port}`;
      await new Promise<void>((resolve) =>
        webServer.listening ? resolve() : webServer.once('listening', resolve)
      );
      await vi.waitFor(
        async () => {
          const detail = await read();
          if (state === 'completed') expect(detail.parentNotifiedAt).toBeTruthy();
          else {
            expect(detail.parentDeliveryError).toContain('interrupted');
            expect(detail.parentNotifiedAt).toBeUndefined();
          }
        },
        { timeout: 2500 }
      );
      expect(runner.callOrder.filter((key) => key === parentKey)).toHaveLength(1);
      expect((await read()).parentDeliveryRequestId).toBe(requestId);
    }
  );

  it('reports completed children without waiting for other running children', async () => {
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response.json();
    };
    const childPaths = [
      mkdtempSync(join(tmpdir(), 'web-chat-child-')),
      mkdtempSync(join(tmpdir(), 'web-chat-child-')),
    ];
    try {
      const { agent: parentAgent } = await post('/api/agents', {
        name: 'Parent',
        backend: 'codex',
      });
      const children = [];
      for (const [index, path] of childPaths.entries()) {
        const { workspace } = await post('/api/workspaces', { name: `Child ${index}`, path });
        const { agent } = await post('/api/agents', {
          name: `Child ${index}`,
          backend: 'codex',
          workspaceId: workspace.id,
        });
        children.push(agent);
      }
      const { project } = await post('/api/projects', {
        name: 'Parallel',
      });
      const { sessionId } = await post('/api/sessions', { projectId: project.id });
      const context = {
        channelId: `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`,
        platform: 'web' as const,
      };
      const runs = [];
      for (const child of children) {
        runs.push(
          JSON.parse(
            await executeProjectAgentCommand(
              {
                action: 'run',
                agent: child.id,
                task: 'Work independently',
              },
              context
            )
          )
        );
      }
      for (const run of runs) {
        await vi.waitFor(() =>
          expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
        );
      }
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${runs[0].appSessionId}`);
      await vi.waitFor(async () => {
        const detail = await (await fetch(`${baseUrl}/api/agent-runs/${runs[0].id}`)).json();
        expect(detail.run.status).toBe('succeeded');
      });
      await vi.waitFor(() =>
        expect(runner.callOrder).toContain(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`)
      );
      expect(runner.prompts.at(-1)).toContain(runs[0].id);
      expect(runner.prompts.at(-1)).not.toContain(runs[1].id);
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`);
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${runs[1].appSessionId}`);
      await vi.waitFor(
        () =>
          expect(
            runner.callOrder.filter((key) => key === `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`)
          ).toHaveLength(2),
        { timeout: 2500 }
      );
      expect(runner.prompts.at(-1)).toContain(runs[1].id);
    } finally {
      for (const path of childPaths) rmSync(path, { recursive: true, force: true });
    }
  });

  it('waits for a busy parent before delivering child completion', async () => {
    const post = async (path: string, body: unknown) =>
      (
        await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json();
    const childPath = mkdtempSync(join(tmpdir(), 'web-chat-child-'));
    try {
      const { workspace } = await post('/api/workspaces', { name: 'Child', path: childPath });
      const { agent: parentAgent } = await post('/api/agents', {
        name: 'Parent',
        backend: 'codex',
      });
      const { agent: childAgent } = await post('/api/agents', {
        name: 'Child',
        backend: 'codex',
        workspaceId: workspace.id,
      });
      const { project } = await post('/api/projects', {
        name: 'Busy parent',
      });
      const { sessionId } = await post('/api/sessions', { projectId: project.id });
      const parentKey = `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`;
      const run = JSON.parse(
        await executeProjectAgentCommand(
          {
            action: 'run',
            agent: childAgent.id,
            task: 'Work independently',
          },
          { channelId: parentKey, platform: 'web' }
        )
      );
      runner.activeContexts.add(parentKey);
      await vi.waitFor(() =>
        expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
      );
      runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
      await vi.waitFor(async () => {
        const detail = await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json();
        expect(detail.run.status).toBe('succeeded');
      });
      expect(runner.callOrder).not.toContain(parentKey);
      runner.activeContexts.delete(parentKey);
      await vi.waitFor(() => expect(runner.callOrder).toContain(parentKey), { timeout: 2500 });
    } finally {
      rmSync(childPath, { recursive: true, force: true });
    }
  });

  it.each(['legacy', 'selected', 'archived'])(
    'removes a closed %s agent without deleting its project or history',
    async (kind) => {
      const request = (path: string, body: unknown = {}, method = 'POST') =>
        fetch(`${baseUrl}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      const { agent } = await (await request('/api/agents', { name: 'Retired' })).json();
      const { project } = await (
        await request('/api/projects', {
          name: 'History',
        })
      ).json();
      const sessionId = createWebSession({
        projectId: project.id,
        ...(kind === 'legacy' ? {} : { selectedAgentId: agent.id }),
      });
      logPrompt(testDir, sessionId, 'Keep this conversation');
      closeSession(sessionId);
      if (kind === 'archived') archiveSession(sessionId);
      const before = readSessionMessages(testDir, sessionId);
      expect((await request(`/api/agents/${agent.id}`, {}, 'DELETE')).status).toBe(200);
      expect(getSessionEntry(sessionId)?.projectId).toBe(project.id);
      expect(getSessionEntry(sessionId)?.selectedAgentId).toBeUndefined();
      expect(readSessionMessages(testDir, sessionId)).toEqual(before);
      const { sessionId: resumed } = await (
        await request(`/api/sessions/${sessionId}/resume`)
      ).json();
      expect(getSessionEntry(resumed)?.projectId).toBe(project.id);
      expect(getSessionEntry(resumed)?.selectedAgentId).toBeUndefined();
      expect((await fetch(`${baseUrl}/api/sessions/${resumed}`)).status).toBe(200);
    }
  );

  it('filters Agent conversations before pagination', async () => {
    const send = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent } = await (await send('/api/agents', { name: 'Filter agent' })).json();
    const { sessionId } = await (await send('/api/sessions', { agentId: agent.id })).json();
    await send('/api/sessions', {});
    const response = await (
      await fetch(`${baseUrl}/api/sessions?agentId=${agent.id}&limit=1`)
    ).json();
    expect(response.sessions.map((s: { id: string }) => s.id)).toEqual([sessionId]);
    expect(response.sessions[0].selectedAgentId).toBe(agent.id);
    expect(response.meta.hasMore).toBe(false);
  });

  it('stores and removes a distinct avatar for each agent without changing pet settings', async () => {
    const defaultId = 'xangi:default';
    const { agent: other } = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Avatar test agent' }),
    }).then((response) => response.json());
    const avatar = (id: string) => `${baseUrl}/api/agents/${encodeURIComponent(id)}/avatar`;
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAA+UlEQVR4nO3RQQ0AIAzAwClCEbrQi4w9ekkFNLk592mxWT+IBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtAABoBwBAOwAA2gEA0A4AgHYAALQDAKAdAADtPuTEBDlEdGaHAAAAAElFTkSuQmCC';
    const save = (id: string, image: string, origin = baseUrl) =>
      fetch(avatar(id), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ png: image }),
      });
    const list = async () => (await (await fetch(`${baseUrl}/api/agents`)).json()).agents;
    const pet = async () => await (await fetch(`${baseUrl}/api/agents/xangi%3Adefault/pet`)).json();
    expect((await fetch(avatar(defaultId))).status).toBe(404);
    expect((await save(defaultId, png, 'http://different.example')).status).toBe(403);
    expect((await save(defaultId, Buffer.from('invalid').toString('base64'))).status).toBe(400);
    expect((await save('missing', png)).status).toBe(404);

    const saved = await save(defaultId, png);
    expect(saved.status).toBe(200);
    const { avatarUrl } = await saved.json();
    expect(await list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: defaultId,
          avatarUrl,
        }),
      ])
    );
    expect((await fetch(avatar(other.id))).status).toBe(404);
    const image = await fetch(baseUrl + avatarUrl);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer()).toString('base64')).toBe(png);
    expect(await pet()).toMatchObject({ enabled: true });
    expect((await fetch(avatar(defaultId), { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(avatar(defaultId))).status).toBe(404);
    expect((await list())[0]).not.toHaveProperty('avatarUrl');
  });

  it('serves an agent pet for existing conversations and persists the display setting', async () => {
    const base = '/api/agents/xangi%3Adefault/pet';
    const assetDir = join(testDir, 'assets', 'xangi-pets');
    const sprite = Buffer.from('RIFF0000WEBP');
    const get = (path: string) => fetch(baseUrl + path);
    const defaultAgent = async () => (await (await get('/api/agents')).json()).agents[0];
    const toggle = (enabled: unknown) =>
      fetch(baseUrl + base, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
    const unassignedSlack = createSession('pet-slack', { platform: 'slack' });
    const unassignedWeb = createWebSession();
    const assigned = createWebSession({ selectedAgentId: 'xangi:default' });
    for (const id of [unassignedSlack, unassignedWeb])
      expect(await (await get(`/api/sessions/${id}`)).json()).not.toHaveProperty('petAgentId');
    expect(await (await get(`/api/sessions/${assigned}`)).json()).toMatchObject({
      petAgentId: 'xangi:default',
    });
    const defaults = await (await get('/api/sessions?agentId=xangi%3Adefault')).json();
    const defaultIds = defaults.sessions.map((session: { id: string }) => session.id);
    expect(defaultIds).toContain(assigned);
    expect(defaultIds).not.toContain(unassignedSlack);
    expect(defaultIds).not.toContain(unassignedWeb);
    expect(await (await get(base)).json()).toEqual({ enabled: true, status: 'missing' });
    expect((await toggle('off')).status).toBe(400);
    expect(await defaultAgent()).not.toHaveProperty('petPortraitUrl');

    mkdirSync(assetDir, { recursive: true });
    writeFileSync(
      join(assetDir, 'pet.json'),
      JSON.stringify({ displayName: 'Desk Pet', spritesheetPath: 'spritesheet.webp' })
    );
    writeFileSync(join(assetDir, 'spritesheet.webp'), sprite);
    const ready = await (await get(base)).json();
    expect(ready).toMatchObject({ enabled: true, status: 'ready', name: 'Desk Pet' });
    const image = await get(ready.imageUrl);
    expect(image.headers.get('content-type')).toBe('image/webp');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(sprite);

    const personal = join(assetDir, 'xangi%3Adefault');
    mkdirSync(personal);
    writeFileSync(
      join(personal, 'pet.json'),
      JSON.stringify({ displayName: 'Personal Pet', spritesheetPath: 'personal.webp' })
    );
    symlinkSync(join(assetDir, 'spritesheet.webp'), join(personal, 'personal.webp'));
    expect(await (await get(base)).json()).toEqual({ enabled: true, status: 'invalid' });
    rmSync(join(personal, 'personal.webp'));
    writeFileSync(join(personal, 'personal.webp'), sprite);
    expect(await (await get(base)).json()).toMatchObject({ name: 'Personal Pet' });

    expect((await toggle(false)).status).toBe(200);
    expect(new ProjectCatalog(process.env.DATA_DIR!).defaultAgent().petEnabled).toBe(false);
    expect(await (await get(base)).json()).toEqual({ enabled: false, status: 'hidden' });
    expect((await get(ready.imageUrl)).status).toBe(409);
    const { petPortraitUrl } = await defaultAgent();
    expect(petPortraitUrl).toMatch(/\/pet\/portrait\?v=/);
    const portrait = await get(petPortraitUrl);
    expect(portrait.headers.get('content-type')).toBe('image/webp');
    expect(Buffer.from(await portrait.arrayBuffer())).toEqual(sprite);
    expect((await toggle(true)).status).toBe(200);
    expect(await (await get(base)).json()).toMatchObject({ status: 'ready' });
  });

  it('requests pet creation from the selected agent and reuses the running receipt', async () => {
    const workspacePath = join(testDir, 'pet-workspace');
    mkdirSync(workspacePath);
    const post = (path: string, body: object = {}, origin = baseUrl) =>
      fetch(baseUrl + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify(body),
      });
    const { workspace } = await (
      await post('/api/workspaces', { name: 'Pets', path: workspacePath })
    ).json();
    const { agent } = await (
      await post('/api/agents', { name: 'Pet maker', workspaceId: workspace.id })
    ).json();
    const route = `/api/agents/${agent.id}/pet`;
    expect((await post(`${route}/create`, {}, 'http://different.example')).status).toBe(403);
    const requests = await Promise.all([post(`${route}/create`), post(`${route}/create`)]);
    expect(requests.map((response) => response.status)).toEqual([202, 202]);
    const [receipt, duplicate] = await Promise.all(requests.map((response) => response.json()));
    expect(duplicate).toEqual(receipt);
    const entry = getSessionEntry(receipt.sessionId)!;
    expect(entry).toMatchObject({ platform: 'web', selectedAgentId: agent.id });
    try {
      await vi.waitFor(() => expect(runner.pending.has(entry.contextKey)).toBe(true));
      expect(runner.options.at(-1)?.workdir).toBe(realpathSync(workspacePath));
      expect(runner.prompts.at(-1)).toContain(`assets/xangi-pets/${agent.id}/pet.json`);
      const discordSession = createSession('pet-discord', {
        platform: 'discord',
        selectedAgentId: agent.id,
      });
      expect(await (await fetch(`${baseUrl}/api/sessions/${discordSession}`)).json()).toMatchObject(
        { petAgentId: agent.id }
      );
    } finally {
      runner.release(entry.contextKey);
    }
    await vi.waitFor(async () => {
      const response = await fetch(
        `${baseUrl}/api/sessions/${receipt.sessionId}/turn-requests/${receipt.requestId}`
      );
      expect((await response.json()).turn.state).toBe('completed');
    });
  });

  it('allows deleting a closed standalone agent but protects open conversations', async () => {
    const request = (path: string, body: unknown = {}, method = 'POST') =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent } = await (await request('/api/agents', { name: 'Standalone retired' })).json();
    const sessionId = createWebSession({ selectedAgentId: agent.id });
    expect((await request(`/api/agents/${agent.id}`, {}, 'DELETE')).status).toBe(409);
    closeSession(sessionId);
    expect((await request(`/api/agents/${agent.id}`, {}, 'DELETE')).status).toBe(200);
    expect(getSessionEntry(sessionId)?.selectedAgentId).toBeUndefined();
    expect(getSessionEntry(sessionId)).toBeDefined();
  });

  it('protects a running agent even if its conversation has been marked closed', async () => {
    const request = (path: string, body: unknown = {}, method = 'POST') =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent } = await (await request('/api/agents', { name: 'Running' })).json();
    const { project } = await (await request('/api/projects', { name: 'Running project' })).json();
    const { sessionId } = await (
      await request('/api/sessions', { projectId: project.id, agentId: agent.id })
    ).json();
    const send = request('/api/chat', { appSessionId: sessionId, message: 'Wait' });
    const contextKey = `${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`;
    try {
      await vi.waitFor(() => expect(runner.pending.has(contextKey)).toBe(true));
      closeSession(sessionId);
      expect(
        (await request(`/api/projects/${project.id}`, { prompt: 'Updated' }, 'PATCH')).status
      ).toBe(200);
      expect((await request(`/api/agents/${agent.id}`, {}, 'DELETE')).status).toBe(409);
      expect(getSessionEntry(sessionId)?.selectedAgentId).toBe(agent.id);
    } finally {
      runner.release(contextKey);
      await readSSEUntilDone((await send).body);
    }
  });

  it('pins explicitly selected agents, supports agent-only workspaces and associates Studio runs', async () => {
    const request = (path: string, body: unknown, method = 'POST') =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent } = await (
      await request('/api/agents', { name: 'Standalone', backend: 'codex' })
    ).json();
    const { project } = await (
      await request('/api/projects', {
        name: 'Pinned',
      })
    ).json();
    const { sessionId } = await (
      await request('/api/sessions', { projectId: project.id, agentId: agent.id })
    ).json();
    expect(getSessionEntry(sessionId)?.selectedAgentId).toBe(agent.id);
    expect(
      (await request(`/api/projects/${project.id}`, { prompt: 'Updated' }, 'PATCH')).status
    ).toBe(200);
    const { sessionId: standalone } = await (
      await request('/api/sessions', { agentId: agent.id, workspaceId: 'default' })
    ).json();
    expect(getSessionEntry(standalone)).toMatchObject({
      selectedAgentId: agent.id,
      workspaceId: 'default',
    });
    expect(getSessionEntry(standalone)?.projectId).toBeUndefined();
    const response = await request('/api/agent-runs', {
      task: 'studio work',
      backend: 'codex',
      projectId: project.id,
      agentId: agent.id,
    });
    expect(response.status).toBe(202);
    const { run } = await response.json();
    expect(getSessionEntry(run.appSessionId)).toMatchObject({
      projectId: project.id,
      selectedAgentId: agent.id,
    });
    await vi.waitFor(() =>
      expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
    );
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
    expect(
      (
        await request('/api/agent-runs', {
          task: 'bad',
          backend: 'codex',
          projectId: 'missing',
          agentId: agent.id,
        })
      ).status
    ).toBe(404);
  });

  it('creates an Agent Run with an isolated session and persists its result manifest', async () => {
    const response = await fetch(`${baseUrl}/api/agent-runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: 'Implement a bounded change',
        backend: 'codex',
        model: 'gpt-test',
        effort: 'high',
      }),
    });
    const created = (await response.json()) as {
      run: { id: string; appSessionId: string; taskHash: string; status: string };
    };

    expect(response.status).toBe(202);
    expect(created.run.status).toBe('queued');
    expect(created.run.taskHash).toMatch(/^[a-f0-9]{64}$/);

    const contextKey = `${WEB_CHAT_CONTEXT_PREFIX}${created.run.appSessionId}`;
    for (let attempt = 0; attempt < 30 && !runner.release(contextKey); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    let detail: { run: Record<string, unknown> } | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      detail = (await (
        await fetch(`${baseUrl}/api/agent-runs/${encodeURIComponent(created.run.id)}`)
      ).json()) as { run: Record<string, unknown> };
      if (detail.run.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(detail?.run).toMatchObject({
      id: created.run.id,
      status: 'succeeded',
      backend: 'codex',
      model: 'gpt-test',
      effort: 'high',
      result: 'ok',
      providerSessionId: `provider-${contextKey}`,
    });
    expect(runner.options.at(-1)).toMatchObject({
      appSessionId: created.run.appSessionId,
      defaultBackend: 'codex',
      defaultModel: 'gpt-test',
      defaultEffort: 'high',
      workdir: realpathSync(testDir),
    });
    expect(existsSync(join(testDir, '.xangi', 'agent-runs.json'))).toBe(true);
    const listed = await (await fetch(`${baseUrl}/api/sessions?limit=200`)).json();
    expect(
      listed.sessions.find((s: { id: string }) => s.id === created.run.appSessionId)
    ).toMatchObject({ agentRunStatus: 'succeeded', lifecycle: 'open' });
    const closed = await fetch(`${baseUrl}/api/sessions/${created.run.appSessionId}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(closed.status).toBe(200);
    expect(await closed.json()).toMatchObject({ ok: true, lifecycle: 'closed' });
    const preserved = await (await fetch(`${baseUrl}/api/agent-runs/${created.run.id}`)).json();
    expect(preserved.run.result).toBe('ok');
  });

  it('records a backend error result as a failed Agent Run', async () => {
    const response = await fetch(`${baseUrl}/api/agent-runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'Run local model', backend: 'codex' }),
    });
    const { run } = await response.json();
    runner.nextResult = 'LLMからの応答がタイムアウトしました';
    runner.nextFailed = true;
    await vi.waitFor(() =>
      expect(runner.pending.has(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`)).toBe(true)
    );
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${run.appSessionId}`);
    await vi.waitFor(async () => {
      const detail = await (await fetch(`${baseUrl}/api/agent-runs/${run.id}`)).json();
      expect(detail.run).toMatchObject({ status: 'failed', error: runner.nextResult });
    });
  });

  it('serves the Web app route used by message permalinks', async () => {
    const sessionId = createWebSession({ title: 'permalink test' });
    const response = await fetch(`${baseUrl}/chat/${sessionId}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('<div id="root">');
  });

  it('adds a triggered turn to the same Web session', async () => {
    const created = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json()) as {
      sessionId: string;
    };
    runner.persistResults = true;
    const trigger = new EventTrigger({ enabled: true, minIntervalMs: 0 }, scheduler);

    const result = await trigger.handleLocal({
      channel: `${WEB_CHAT_CONTEXT_PREFIX}${created.sessionId}`,
      message: '保存済みの処理結果を確認して',
      source: 'web-test',
      platform: 'web',
    });
    for (let attempt = 0; attempt < 50 && runner.callOrder.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(result.status).toBe(202);
    expect(runner.callOrder).toContain(`${WEB_CHAT_CONTEXT_PREFIX}${created.sessionId}`);
    expect(readSessionMessages(testDir, created.sessionId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: expect.stringContaining('保存済みの処理結果を確認して'),
        }),
        expect.objectContaining({ role: 'assistant', content: 'ok' }),
      ])
    );
  });

  it('creates and edits schedules for Web and chat platforms', async () => {
    const page = await fetch(`${baseUrl}/schedules`);
    expect(page.status).toBe(200);

    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '定期レポート', prompt: '簡潔にまとめて' }),
    });
    const { project } = (await projectResponse.json()) as {
      project: { id: string };
    };
    const addedResponse = await fetch(`${baseUrl}/api/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: 'web',
        projectId: project.id,
        type: 'cron',
        expression: '0 9 * * *',
        message: '朝の予定を確認して',
        label: '朝の確認',
      }),
    });
    const added = (await addedResponse.json()) as { schedule: { id: string } };
    expect(addedResponse.status).toBe(201);

    const listed = (await (await fetch(`${baseUrl}/api/schedules`)).json()) as {
      schedules: Array<{ id: string; platform: string; channelId: string; enabled: boolean }>;
    };
    expect(listed.schedules).toEqual([
      expect.objectContaining({
        id: added.schedule.id,
        platform: 'web',
        channelId: '__new__',
        projectId: project.id,
        enabled: true,
      }),
    ]);

    const sessionsBeforeRun = listAllSessions().length;
    runner.persistResults = true;
    const runResponse = await fetch(`${baseUrl}/api/schedules/${added.schedule.id}/run`, {
      method: 'POST',
    });
    expect(runResponse.status).toBe(202);
    expect(await runResponse.json()).toEqual({ ok: true, scheduleId: added.schedule.id });
    await vi.waitFor(() => expect(listAllSessions()).toHaveLength(sessionsBeforeRun + 1));
    const newSession = listAllSessions().find(
      (session) => session.platform === 'web' && session.projectId === project.id
    );
    expect(listAllSessions()).toHaveLength(sessionsBeforeRun + 1);
    expect(newSession).toBeDefined();
    const sessionDetail = (await (
      await fetch(`${baseUrl}/api/sessions/${newSession!.id}`)
    ).json()) as {
      messages: Array<{ role: string; content: string; usage?: { duration_ms?: number } }>;
    };
    expect(sessionDetail.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'assistant',
          content: 'ok',
          usage: expect.objectContaining({ duration_ms: expect.any(Number) }),
        }),
      ])
    );

    const updated = await fetch(`${baseUrl}/api/schedules/${added.schedule.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: 'discord',
        channelId: 'thread-456',
        type: 'once',
        runAt: new Date(Date.now() + 60_000).toISOString(),
        message: '更新後の予定',
        label: '編集済み',
      }),
    });
    expect(updated.status).toBe(200);
    expect(scheduler.get(added.schedule.id)).toEqual(
      expect.objectContaining({
        platform: 'discord',
        channelId: 'thread-456',
        type: 'once',
        message: '更新後の予定',
        label: '編集済み',
        enabled: true,
      })
    );

    const toggled = await fetch(`${baseUrl}/api/schedules/${added.schedule.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggled.status).toBe(200);
    expect(scheduler.get(added.schedule.id)?.enabled).toBe(false);

    const removed = await fetch(`${baseUrl}/api/schedules/${added.schedule.id}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    expect(scheduler.get(added.schedule.id)).toBeUndefined();

    const missingRun = await fetch(`${baseUrl}/api/schedules/${added.schedule.id}/run`, {
      method: 'POST',
    });
    expect(missingRun.status).toBe(404);
  });

  it('runs a paused schedule manually and rejects a duplicate run', async () => {
    let releaseRun!: () => void;
    scheduler.registerAgentRunner('discord', async () => {
      await new Promise<void>((resolve) => {
        releaseRun = resolve;
      });
      return 'done';
    });
    const schedule = scheduler.add({
      type: 'cron',
      expression: '0 9 * * *',
      message: 'manual task',
      channelId: 'thread-123',
      platform: 'discord',
    });
    scheduler.toggle(schedule.id);

    const started = await fetch(`${baseUrl}/api/schedules/${schedule.id}/run`, {
      method: 'POST',
    });
    const duplicate = await fetch(`${baseUrl}/api/schedules/${schedule.id}/run`, {
      method: 'POST',
    });

    expect(started.status).toBe(202);
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: 'このスケジュールは実行中です' });
    expect(scheduler.get(schedule.id)?.enabled).toBe(false);

    releaseRun();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const retried = await fetch(`${baseUrl}/api/schedules/${schedule.id}/run`, {
      method: 'POST',
    });
    expect(retried.status).toBe(202);
    releaseRun();
    expect(scheduler.get(schedule.id)?.enabled).toBe(false);
  });

  it('previews the channel assignee and next run from the central schedule store', async () => {
    const agentResponse = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'News worker' }),
    });
    expect(agentResponse.status).toBe(201);
    const { agent } = await agentResponse.json();
    await changeChannelAgent('discord', 'news-channel', agent.id);
    destinationLabelResolverRef.current = () => '#news';
    const preview = await fetch(
      `${baseUrl}/api/schedules/preview?platform=discord&channelId=news-channel`
    );
    expect(await preview.json()).toMatchObject({
      assigneeLabel: 'News worker',
      destinationLabel: '#news',
    });
    const missingDestination = await fetch(`${baseUrl}/api/schedules/preview?platform=discord`);
    expect(missingDestination.status).toBe(400);
    const runAt = new Date(Date.now() + 60_000).toISOString();
    const created = await fetch(`${baseUrl}/api/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: 'discord',
        channelId: 'news-channel',
        type: 'once',
        runAt,
        message: 'Collect headlines',
      }),
    });
    expect(created.status).toBe(201);
    expect((await created.json()).schedule).toMatchObject({
      channelId: 'news-channel',
      assigneeLabel: 'News worker',
      nextRunAt: runAt,
    });
    await changeChannelAgent('discord', 'news-channel', 'xangi:default');
    const listed = await (await fetch(`${baseUrl}/api/schedules`)).json();
    expect(listed.schedules[0].assigneeLabel).not.toBe('News worker');
    expect(listed.schedules[0]).not.toHaveProperty('agentId');
  });

  it('adds cached destination labels to schedule responses without replacing IDs', async () => {
    scheduler.add({
      type: 'cron',
      expression: '0 9 * * *',
      message: 'Discordへ送る',
      platform: 'discord',
      channelId: 'discord-channel-1',
    });
    destinationLabelResolverRef.current = (platform, destinationId) =>
      platform === 'discord' && destinationId === 'discord-channel-1'
        ? '#dev_xangi / 予定の表示改善'
        : undefined;

    const response = await fetch(`${baseUrl}/api/schedules`);
    const body = (await response.json()) as {
      schedules: Array<{ channelId: string; destinationLabel?: string }>;
    };

    expect(body.schedules[0]).toMatchObject({
      channelId: 'discord-channel-1',
      destinationLabel: '#dev_xangi / 予定の表示改善',
    });

    const createResponse = await fetch(`${baseUrl}/api/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'cron',
        expression: '0 10 * * *',
        message: 'もう一件送る',
        platform: 'discord',
        channelId: 'discord-channel-1',
      }),
    });
    const created = (await createResponse.json()) as {
      schedule: { channelId: string; destinationLabel?: string };
    };
    expect(created.schedule).toMatchObject({
      channelId: 'discord-channel-1',
      destinationLabel: '#dev_xangi / 予定の表示改善',
    });
  });

  it('stores elapsed time on failed Web schedule results', async () => {
    runner.persistResults = true;
    runner.nextError = new Error('scheduled failure');
    const sessionsBeforeRun = listAllSessions().length;

    await expect(
      scheduler.getAgentRunner('web')?.('失敗する予定', '__new__', {
        id: 'web-failure',
        type: 'cron',
        expression: '0 9 * * *',
        message: '失敗する予定',
        channelId: '__new__',
        platform: 'web',
        createdAt: new Date().toISOString(),
        enabled: true,
      })
    ).rejects.toThrow('scheduled failure');

    const failedSession = listAllSessions().find(
      (session) => session.platform === 'web' && !session.projectId
    );
    expect(listAllSessions()).toHaveLength(sessionsBeforeRun + 1);
    expect(failedSession).toBeDefined();
    const detail = (await (await fetch(`${baseUrl}/api/sessions/${failedSession!.id}`)).json()) as {
      messages: Array<{ role: string; content: string; usage?: { duration_ms?: number } }>;
    };
    expect(detail.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'error',
          content: 'scheduled failure',
          usage: expect.objectContaining({ duration_ms: expect.any(Number) }),
        }),
      ])
    );
  });

  it('creates logical Projects without directories and injects their prompt into Web turns', async () => {
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '調査',
        prompt: '一次情報を優先して回答してください',
      }),
    });
    const { project } = (await projectResponse.json()) as {
      project: { id: string; name: string; prompt: string };
    };
    expect(projectResponse.status).toBe(201);
    expect(project.name).toBe('調査');
    expect(existsSync(join(testDir, 'projects'))).toBe(false);

    const sessionResponse = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });
    const { sessionId } = (await sessionResponse.json()) as { sessionId: string };
    expect(getSessionEntry(sessionId)?.projectId).toBe(project.id);

    const filteredResponse = await fetch(
      `${baseUrl}/api/sessions?projectId=${encodeURIComponent(project.id)}`
    );
    const filtered = (await filteredResponse.json()) as {
      sessions: Array<{ id: string; projectId?: string }>;
    };
    expect(filtered.sessions).toEqual([
      expect.objectContaining({ id: sessionId, projectId: project.id }),
    ]);

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: sessionId, message: '調べて' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(runner.prompts.at(-1)).toContain('一次情報を優先して回答してください');
    expect(runner.prompts.at(-1)).toContain('調べて');
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`);
    await readSSEUntilDone((await send).body);
  });

  it('deletes a Project while keeping its conversations as ungrouped sessions', async () => {
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '削除対象' }),
    });
    const { project } = (await projectResponse.json()) as { project: { id: string } };
    const sessionResponse = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });
    const { sessionId } = (await sessionResponse.json()) as { sessionId: string };

    const removed = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(project.id)}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ movedSessionCount: 1 });
    expect(getSessionEntry(sessionId)?.projectId).toBeUndefined();

    const projects = (await (await fetch(`${baseUrl}/api/projects`)).json()) as {
      projects: Array<{ id: string }>;
    };
    expect(projects.projects.some((candidate) => candidate.id === project.id)).toBe(false);
  });

  it('refuses to delete a Project used by a schedule', async () => {
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '予定あり' }),
    });
    const { project } = (await projectResponse.json()) as { project: { id: string } };
    scheduler.add({
      platform: 'web',
      projectId: project.id,
      channelId: '__new__',
      type: 'cron',
      expression: '0 9 * * *',
      message: '確認',
    });

    const removed = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(project.id)}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(409);
    expect(await removed.json()).toEqual({ error: 'Projectはスケジュールで使用中です' });
  });

  it('serves durable model switches in session list and detail without default inference', async () => {
    const sessionId = createWebSession();
    const entry = getSessionEntry(sessionId)!;
    const first = {
      turnId: 'first',
      backend: 'codex',
      observedModels: ['old-model'],
      source: 'provider' as const,
      startedAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:01Z',
      status: 'completed' as const,
    };
    const last = {
      ...first,
      turnId: 'last',
      backend: 'another-backend',
      observedModels: ['new-model', 'fallback-model'],
    };
    // Recovery may only populate history, without a current execution pointer.
    entry.modelHistory = [first, last];
    closeSession(sessionId, 'web');
    const detail = await (await fetch(`${baseUrl}/api/sessions/${sessionId}`)).json();
    expect(detail.modelHistory).toEqual([first, last]);
    expect(detail.modelExecution).toEqual(last);
    const listed = await (await fetch(`${baseUrl}/api/sessions`)).json();
    const session = listed.sessions.find((item: { id: string }) => item.id === sessionId);
    expect(session.modelHistory).toEqual([first, last]);
    expect(session.backend.backend).toBe('another-backend');
    expect(session.nextBackend).toBeUndefined();
  });

  it('shares agents across projects and only hands off selected project conversations', async () => {
    const post = async (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent } = await (
      await post('/api/agents', {
        name: 'Writer',
        prompt: 'Agent instruction',
        role: 'editor',
        backend: 'codex',
      })
    ).json();
    const { project } = await (
      await post('/api/projects', {
        name: 'Talk',
        goal: 'Teach',
        prompt: 'Shared material',
      })
    ).json();
    const { sessionId } = await (
      await post('/api/sessions', { projectId: project.id, agentId: agent.id })
    ).json();
    const other = await (await post('/api/sessions', {})).json();
    logPrompt(testDir, sessionId, 'Selected discussion');
    logResponse(testDir, sessionId, { result: 'Selected answer' });
    logPrompt(testDir, other.sessionId, 'PRIVATE_OTHER_PROJECT');
    const handoff = await (
      await post(`/api/projects/${project.id}/handoff`, { sessionIds: [sessionId] })
    ).json();
    expect(handoff.sources[0].content).toContain('Selected answer');
    expect(handoff.sources[0].content).not.toContain('PRIVATE_OTHER_PROJECT');
    expect(
      (await post(`/api/projects/${project.id}/handoff`, { sessionIds: [other.sessionId] })).status
    ).toBe(400);
    expect((await post(`/api/projects/${project.id}/handoff`, { sessionIds: [] })).status).toBe(
      200
    );
    const removed = await fetch(`${baseUrl}/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed project' }),
    });
    expect(removed.status).toBe(200);
    const send = post('/api/chat', { appSessionId: sessionId, message: 'Write' });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runner.prompts.at(-1)).toContain('Agent instruction');
    expect(runner.prompts.at(-1)).toContain('Shared material');
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${sessionId}`);
    await readSSEUntilDone((await send).body);
  });

  it('accepts and rejects Agent effort using the selected model capabilities', async () => {
    const accepted = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ultra Project',
        backend: 'codex',
        model: 'gpt-test',
        effort: 'ultra',
      }),
    });
    expect(accepted.status).toBe(201);
    expect(await accepted.json()).toMatchObject({
      agent: { backend: 'codex', model: 'gpt-test', effort: 'ultra' },
    });

    const rejected = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Medium Project',
        backend: 'codex',
        model: 'gpt-test',
        effort: 'medium',
      }),
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({
      error: 'モデル gpt-test のeffortは high, xhigh, ultra です',
    });
  });

  it('moves an existing Web conversation and retains its selected Agent settings', async () => {
    const agentResponse = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '実装',
        backend: 'codex',
        model: 'gpt-test',
        effort: 'high',
      }),
    });
    const { agent } = (await agentResponse.json()) as { agent: { id: string } };
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '実装' }),
    });
    const { project } = (await projectResponse.json()) as { project: { id: string } };
    expect(projectResponse.status).toBe(201);

    const created = (await (
      await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: agent.id }),
      })
    ).json()) as {
      sessionId: string;
    };
    setProviderSessionId(created.sessionId, 'provider-old', 'claude-code');
    logPrompt(testDir, created.sessionId, '以前の相談');
    logResponse(testDir, created.sessionId, { result: '以前の回答' });
    const moved = await fetch(`${baseUrl}/api/sessions/${created.sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });
    expect(moved.status).toBe(200);
    expect(getSessionEntry(created.sessionId)?.projectId).toBe(project.id);
    expect(getSessionEntry(created.sessionId)?.selectedAgentId).toBe(agent.id);

    const listed = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{
        id: string;
        backend?: { backend: string; model?: string; effort?: string; source: string };
        modelExecution?: unknown;
        nextBackend?: { backend: string; model?: string; effort?: string; source: string };
      }>;
    };
    expect(listed.sessions.find((session) => session.id === created.sessionId)?.backend).toEqual({
      backend: 'claude-code',
      source: 'session',
    });
    expect(
      listed.sessions.find((session) => session.id === created.sessionId)?.modelExecution
    ).toBeUndefined();
    expect(
      listed.sessions.find((session) => session.id === created.sessionId)?.nextBackend
    ).toEqual({
      backend: 'codex',
      model: 'gpt-test',
      effort: 'high',
      source: 'agent',
    });

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: created.sessionId, message: '実装して' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(runner.options.at(-1)).toMatchObject({
      defaultBackend: 'codex',
      defaultModel: 'gpt-test',
      defaultEffort: 'high',
    });
    expect(runner.prompts.at(-1)).toContain('以前の相談');
    expect(runner.prompts.at(-1)).toContain('以前の回答');
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${created.sessionId}`);
    await readSSEUntilDone((await send).body);

    const cleared = await fetch(`${baseUrl}/api/sessions/${created.sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: null }),
    });
    expect(cleared.status).toBe(200);
    expect(getSessionEntry(created.sessionId)?.projectId).toBeUndefined();
  });

  it('serves the workspace app route and browses workspace-relative files', async () => {
    mkdirSync(join(testDir, 'notes'));
    writeFileSync(join(testDir, 'notes', 'hello.md'), '# Hello\n');
    writeFileSync(join(testDir, '.env'), 'SECRET=value\n');

    const page = await fetch(`${baseUrl}/workspace`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<div id="root">');

    const root = (await (await fetch(`${baseUrl}/api/workspace/entries?path=`)).json()) as {
      entries: Array<{ name: string; type: string }>;
    };
    expect(root.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'notes', type: 'directory' })])
    );
    expect(root.entries.some((entry) => entry.name === '.env')).toBe(false);

    const file = (await (
      await fetch(`${baseUrl}/api/workspace/file?path=notes%2Fhello.md`)
    ).json()) as { content: string; version: string };
    expect(file.content).toBe('# Hello\n');
    expect(file.version).toMatch(/^[a-f0-9]{64}$/);
  });

  it('shows logs by default in the workspace API and allows direct links and edits', async () => {
    mkdirSync(join(testDir, 'logs'));
    writeFileSync(join(testDir, 'logs', 'session.jsonl'), '{}\n');
    const root = (await (await fetch(`${baseUrl}/api/workspace/entries?path=`)).json()) as {
      entries: Array<{ name: string }>;
    };
    expect(root.entries.some((entry) => entry.name === 'logs')).toBe(true);
    const directory = await fetch(`${baseUrl}/api/workspace/entries?path=logs`);
    expect(directory.status).toBe(200);
    const response = await fetch(`${baseUrl}/api/workspace/file?path=logs%2Fsession.jsonl`);
    expect(response.status).toBe(200);
    const opened = (await response.json()) as { version: string };
    const saved = await fetch(`${baseUrl}/api/workspace/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'logs/session.jsonl',
        content: '{"saved":true}\n',
        version: opened.version,
      }),
    });
    expect(saved.status).toBe(200);
    expect(readFileSync(join(testDir, 'logs', 'session.jsonl'), 'utf8')).toBe('{"saved":true}\n');
  });

  it('passes configured exclusions to the workspace API while allowing direct access', async () => {
    await new Promise<void>((resolve) => webServer.close(() => resolve()));
    const port = await freePort();
    webServer = startWebChat({
      agentRunner: runner,
      port,
      config: { web: { workspaceBrowserExclude: ['logs'] } } as Config,
    });
    await new Promise<void>((resolve) =>
      webServer.listening ? resolve() : webServer.once('listening', resolve)
    );
    const url = `http://127.0.0.1:${port}`;
    mkdirSync(join(testDir, 'logs'));
    writeFileSync(join(testDir, 'logs', 'session.jsonl'), '{}\n');
    const listing = await fetch(`${url}/api/workspace/entries`);
    expect(listing.status).toBe(200);
    const root = (await listing.json()) as {
      entries: Array<{ name: string }>;
      excludedDirectoryCount: number;
    };
    expect(root.entries.some((entry) => entry.name === 'logs')).toBe(false);
    expect(root.excludedDirectoryCount).toBe(1);
    const direct = await fetch(`${url}/api/workspace/entries?path=logs`);
    expect(direct.status).toBe(200);
    expect((await direct.json()).entries).toEqual([
      expect.objectContaining({ name: 'session.jsonl' }),
    ]);
    const response = await fetch(`${url}/api/workspace/file?path=logs%2Fsession.jsonl`);
    expect(response.status).toBe(200);
    const opened = (await response.json()) as { content: string; version: string };
    expect(opened.content).toBe('{}\n');
    const saved = await fetch(`${url}/api/workspace/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'logs/session.jsonl',
        content: '{"saved":true}\n',
        version: opened.version,
      }),
    });
    expect(saved.status).toBe(200);
    expect(readFileSync(join(testDir, 'logs', 'session.jsonl'), 'utf8')).toBe('{"saved":true}\n');
  });

  it('registers a workspace and snapshots it for Project sessions and editor requests', async () => {
    const alternate = join(testDir, 'alternate-workspace');
    mkdirSync(alternate);
    writeFileSync(join(alternate, 'only-here.md'), '# Alternate\n');

    const registeredResponse = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'alternate', path: alternate }),
    });
    expect(registeredResponse.status).toBe(201);
    const registered = (await registeredResponse.json()) as {
      workspace: { id: string; path: string };
    };

    const entries = (await (
      await fetch(
        `${baseUrl}/api/workspace/entries?path=&workspaceId=${encodeURIComponent(registered.workspace.id)}`
      )
    ).json()) as { entries: Array<{ name: string }> };
    expect(entries.entries.map((entry) => entry.name)).toContain('only-here.md');

    const agentResponse = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Workspace owner', workspaceId: registered.workspace.id }),
    });
    const { agent } = await agentResponse.json();
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alternate Project' }),
    });
    const project = (await projectResponse.json()) as { project: { id: string } };
    const created = (await (
      await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: project.project.id, agentId: agent.id }),
      })
    ).json()) as { sessionId: string };

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: created.sessionId, message: 'work here' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(runner.options.at(-1)?.workdir).toBe(realpathSync(alternate));
    expect(getSessionEntry(created.sessionId)).toMatchObject({
      workspaceId: registered.workspace.id,
      workspacePath: realpathSync(alternate),
    });
    const sessions = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; cwd?: string }>;
    };
    expect(sessions.sessions.find((session) => session.id === created.sessionId)?.cwd).toBe(
      realpathSync(alternate)
    );
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${created.sessionId}`);
    await readSSEUntilDone((await send).body);
  });

  it('lists server directories for the Workspace picker', async () => {
    const child = join(testDir, 'picker-child');
    mkdirSync(child);
    writeFileSync(join(testDir, 'not-a-directory.txt'), 'file');

    const response = await fetch(
      `${baseUrl}/api/workspaces/directories?path=${encodeURIComponent(testDir)}`
    );
    expect(response.status).toBe(200);
    const listing = (await response.json()) as {
      path: string;
      parent: string | null;
      directories: Array<{ name: string; path: string }>;
    };
    expect(listing.path).toBe(realpathSync(testDir));
    expect(listing.parent).toBe(realpathSync(join(testDir, '..')));
    expect(listing.directories).toContainEqual({ name: 'picker-child', path: child });
    expect(listing.directories.some((entry) => entry.name === 'not-a-directory.txt')).toBe(false);

    const invalid = await fetch(
      `${baseUrl}/api/workspaces/directories?path=${encodeURIComponent(join(testDir, 'not-a-directory.txt'))}`
    );
    expect(invalid.status).toBe(400);
  });

  it('shows conversation-created workspaces, agents and teams in the Settings APIs without running them', async () => {
    const directory = join(testDir, 'dialogue-workspace');
    mkdirSync(directory);
    const context = { channelId: 'settings-dialogue' };
    const { workspace } = JSON.parse(
      await executeWorkspaceCommand(
        { action: 'create', name: '資料制作', path: directory },
        context
      )
    );
    const { agent } = JSON.parse(
      await executeProjectAgentCommand(
        { action: 'create', name: '執筆担当', 'workspace-id': workspace.id, prompt: '出典を示す' },
        context
      )
    );
    const { team } = JSON.parse(
      await executeTeamCommand(
        {
          action: 'create',
          name: '資料チーム',
          'members-json': JSON.stringify([{ agentId: agent.id, role: '執筆' }]),
        },
        context
      )
    );
    expect((await (await fetch(`${baseUrl}/api/workspaces`)).json()).workspaces).toContainEqual(
      workspace
    );
    expect((await (await fetch(`${baseUrl}/api/agents`)).json()).agents).toEqual(
      expect.arrayContaining([expect.objectContaining(agent)])
    );
    expect((await (await fetch(`${baseUrl}/api/teams`)).json()).teams).toContainEqual(team);
    expect((await (await fetch(`${baseUrl}/api/agent-runs`)).json()).runs).toHaveLength(0);
  });

  it('refreshes cached file browsing after a live workspace path change', async () => {
    const oldPath = join(testDir, 'old-workspace');
    const newPath = join(testDir, 'new-workspace');
    mkdirSync(oldPath);
    mkdirSync(newPath);
    writeFileSync(join(oldPath, 'old.md'), 'old');
    writeFileSync(join(newPath, 'new.md'), 'new');
    const context = { channelId: 'path-change' };
    const { workspace } = JSON.parse(
      await executeWorkspaceCommand({ action: 'create', name: 'moving', path: oldPath }, context)
    );
    const list = async () =>
      (
        await (await fetch(`${baseUrl}/api/workspace/entries?workspaceId=${workspace.id}`)).json()
      ).entries.map((entry: { name: string }) => entry.name);
    expect(await list()).toContain('old.md');
    await executeWorkspaceCommand(
      { action: 'set-path', workspace: workspace.id, path: newPath },
      context
    );
    expect(await list()).toContain('new.md');
    expect(await list()).not.toContain('old.md');
    expect(existsSync(join(oldPath, 'old.md'))).toBe(true);
  });

  it('renames workspace metadata through Settings and rejects path changes', async () => {
    const directory = join(testDir, 'rename-workspace');
    mkdirSync(directory);
    const created = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Before', path: directory }),
    });
    const { workspace } = await created.json();
    const patch = (id: string, body: object) =>
      fetch(`${baseUrl}/api/workspaces/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await patch(workspace.id, { name: 'After' })).status).toBe(200);
    const listed = await (await fetch(`${baseUrl}/api/workspaces`)).json();
    expect(listed.workspaces).toContainEqual({ ...workspace, name: 'After' });
    expect((await patch(workspace.id, { name: 'Changed', path: testDir })).status).toBe(400);
    expect((await patch('default', { name: 'Changed' })).status).toBe(400);
    const unchanged = await (await fetch(`${baseUrl}/api/workspaces`)).json();
    expect(unchanged.workspaces).toContainEqual({ ...workspace, name: 'After' });
  });

  it('unregisters only unused workspaces and keeps their files', async () => {
    const unusedPath = join(testDir, 'unused-workspace');
    const projectPath = join(testDir, 'project-workspace');
    mkdirSync(unusedPath);
    mkdirSync(projectPath);
    writeFileSync(join(unusedPath, 'keep.txt'), 'keep');

    const register = async (name: string, path: string) => {
      const response = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, path }),
      });
      expect(response.status).toBe(201);
      return (await response.json()) as { workspace: { id: string } };
    };
    const unused = await register('unused', unusedPath);
    const used = await register('used', projectPath);

    const defaultResponse = await fetch(`${baseUrl}/api/workspaces/default`, {
      method: 'DELETE',
    });
    expect(defaultResponse.status).toBe(409);

    const projectResponse = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Uses Workspace', workspaceId: used.workspace.id }),
    });
    expect(projectResponse.status).toBe(201);
    const usedResponse = await fetch(`${baseUrl}/api/workspaces/${used.workspace.id}`, {
      method: 'DELETE',
    });
    expect(usedResponse.status).toBe(409);
    expect(await usedResponse.json()).toEqual({
      error: 'Workspaceはエージェント「Uses Workspace」で使用中です',
    });

    const removedResponse = await fetch(`${baseUrl}/api/workspaces/${unused.workspace.id}`, {
      method: 'DELETE',
    });
    expect(removedResponse.status).toBe(200);
    expect(readFileSync(join(unusedPath, 'keep.txt'), 'utf8')).toBe('keep');
    const listed = (await (await fetch(`${baseUrl}/api/workspaces`)).json()) as {
      workspaces: Array<{ id: string }>;
    };
    expect(listed.workspaces.some((workspace) => workspace.id === unused.workspace.id)).toBe(false);
  });

  it('rejects unregistering a workspace referenced by an existing session', async () => {
    const sessionPath = join(testDir, 'session-workspace');
    mkdirSync(sessionPath);
    const registeredResponse = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'session-used', path: sessionPath }),
    });
    const registered = (await registeredResponse.json()) as { workspace: { id: string } };
    const agentResponse = await fetch(`${baseUrl}/api/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Workspace owner', workspaceId: registered.workspace.id }),
    });
    const { agent } = await agentResponse.json();
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Session Project' }),
    });
    const project = (await projectResponse.json()) as { project: { id: string } };
    const sessionResponse = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: project.project.id, agentId: agent.id }),
    });
    expect(sessionResponse.status).toBe(200);
    const moveProject = await fetch(`${baseUrl}/api/agents/${agent.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'default' }),
    });
    expect(moveProject.status).toBe(200);

    const response = await fetch(`${baseUrl}/api/workspaces/${registered.workspace.id}`, {
      method: 'DELETE',
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Workspaceは既存の会話で使用中です' });
  });

  it('serves the Extensions app route with the official catalog in fresh state', async () => {
    const page = await fetch(`${baseUrl}/extensions`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<div id="root">');

    const response = await fetch(`${baseUrl}/api/extensions`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      degraded: boolean;
      extensions: Array<Record<string, unknown>>;
      issues: unknown[];
    };
    expect(body).toEqual({
      degraded: false,
      extensions: [
        expect.objectContaining({
          id: 'xangi-search',
          displayName: 'xangi-search',
          installed: false,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-search',
        }),
        expect.objectContaining({
          id: 'xangi-stackchan',
          displayName: 'xangi-stack-chan',
          installed: false,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-stackchan',
        }),
        expect.objectContaining({
          id: 'xangi-even-g2',
          displayName: 'xangi-even-g2',
          installed: false,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-even-g2',
        }),
        expect.objectContaining({
          id: 'xangi-avatar',
          displayName: 'xangi-avatar',
          capabilities: ['avatar.ui'],
          installed: false,
          uiAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-avatar',
        }),
        expect.objectContaining({
          id: 'xangi-terminal',
          displayName: 'xangi-terminal',
          capabilities: ['terminal.open'],
          installed: false,
          uiAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-terminal',
        }),
        expect.objectContaining({
          id: 'xangi-dots',
          displayName: 'xangi-dots',
          capabilities: ['dots.jobs'],
          installed: false,
          uiAvailable: false,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-dots',
        }),
        expect.objectContaining({
          id: 'xangi-stopwatch',
          displayName: 'xangi-stopwatch',
          capabilities: ['device.stopwatch'],
          installed: false,
          uiAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-stopwatch',
        }),
        expect.objectContaining({
          id: 'xangi-tasks',
          displayName: 'xangi-tasks',
          capabilities: ['xangi-tasks.manage'],
          installed: false,
          uiAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-tasks',
        }),
        expect.objectContaining({
          id: 'xangi-remote-desktop',
          displayName: 'xangi-remote-desktop',
          capabilities: ['desktop.open'],
          installed: false,
          uiAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-remote-desktop',
        }),
        expect.objectContaining({
          id: 'xangi-studio',
          capabilities: ['review.changes'],
          installed: false,
          uiAvailable: true,
          actionsAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-studio',
        }),
        expect.objectContaining({
          id: 'xangi-feed',
          capabilities: ['xangi-feed.manage'],
          installed: false,
          uiAvailable: true,
          actionsAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-feed',
        }),
        expect.objectContaining({
          id: 'xangi-report',
          displayName: 'xangi-report',
          capabilities: ['xangi-report.manage'],
          installed: false,
          uiAvailable: true,
          actionsAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-report',
        }),
        expect.objectContaining({
          id: 'xangi-location',
          displayName: 'Location',
          capabilities: ['location.read'],
          installed: false,
          uiAvailable: false,
          actionsAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-location',
        }),
        expect.objectContaining({
          id: 'xangi-context',
          displayName: 'xangi-context',
          capabilities: ['xangi-context.read'],
          installed: false,
          uiAvailable: true,
          actionsAvailable: true,
          setupRepositoryUrl: 'https://github.com/karaage0703/xangi-context',
        }),
      ],
      issues: [],
    });
    expect(body.extensions.every((entry) => !('version' in entry))).toBe(true);
  });

  it('completes the Extensions API response when one repository manifest is unsupported', async () => {
    const sourceRoot = join(
      process.env.DATA_DIR!,
      'extensions',
      'sources',
      'example--old-extension'
    );
    mkdirSync(sourceRoot, { recursive: true });
    const manifestPath = join(sourceRoot, 'xangi-extension.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({ schemaVersion: 1, id: 'old-extension', version: '1.0.0' })
    );
    writeFileSync(
      join(process.env.DATA_DIR!, 'extension-sources.json'),
      JSON.stringify({
        schemaVersion: 1,
        sources: [
          {
            repository: 'example/old-extension',
            repositoryUrl: 'https://github.com/example/old-extension',
            commitSha: 'a'.repeat(40),
            manifestPath,
            assetSha256: 'b'.repeat(64),
            addedAt: '2026-08-16T00:00:00.000Z',
          },
        ],
      })
    );

    const response = await fetch(`${baseUrl}/api/extensions`, {
      signal: AbortSignal.timeout(2_000),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      degraded: true,
      extensions: [
        expect.objectContaining({ id: 'xangi-search' }),
        expect.objectContaining({ id: 'xangi-stackchan' }),
        expect.objectContaining({ id: 'xangi-even-g2' }),
        expect.objectContaining({ id: 'xangi-avatar' }),
        expect.objectContaining({ id: 'xangi-terminal' }),
        expect.objectContaining({ id: 'xangi-dots' }),
        expect.objectContaining({ id: 'xangi-stopwatch' }),
        expect.objectContaining({ id: 'xangi-tasks' }),
        expect.objectContaining({ id: 'xangi-remote-desktop' }),
        expect.objectContaining({ id: 'xangi-studio' }),
        expect.objectContaining({ id: 'xangi-feed' }),
        expect.objectContaining({ id: 'xangi-report' }),
        expect.objectContaining({ id: 'xangi-location' }),
        expect.objectContaining({ id: 'xangi-context' }),
      ],
      issues: [expect.objectContaining({ code: 'manifest-invalid' })],
    });
  });

  it('uses the SVG outline declared by a stopped extension and ignores unusable icons', async () => {
    const root = join(testDir, 'icon-extension');
    const manifestPath = join(root, 'xangi-extension.json');
    const iconPath = 'M4 5h16v14H4z M8 15v-3 M12 15V9 M16 15V7';
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">\n  <path d="${iconPath}" />\n</svg>\n`
    );
    const manifest = {
      schemaVersion: 2,
      id: 'icon-extension',
      displayName: 'Icon Extension',
      version: '1.0.0',
      entrypoint: 'extension-cli',
      runtime: { kind: 'managed-http' },
      capabilities: [{ id: 'demo.manage', protocol: 'http', healthPath: '/health' }],
      ui: { capability: 'demo.manage', path: '/ui' },
    };
    const writeManifest = (icon: string) =>
      writeFileSync(manifestPath, JSON.stringify({ ...manifest, icon }));
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeManifest('assets/icon.svg');
    writeFileSync(join(root, 'extension-cli'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(root, 'assets/icon.svg'), svg);
    await linkExtension(manifestPath, { autostart: false });
    writeFileSync(
      join(process.env.DATA_DIR!, 'extension-favorites.json'),
      JSON.stringify([{ id: manifest.id }])
    );

    const listedExtension = async () => {
      const response = await fetch(baseUrl + '/api/extensions');
      const listing = await response.json();
      return listing.extensions.find((entry: { id: string }) => entry.id === manifest.id);
    };
    expect(await listedExtension()).toMatchObject({ iconPath, installed: true, running: false });
    const favorites = await fetch(baseUrl + '/api/extension-favorites');
    expect((await favorites.json()).favorites).toEqual([
      expect.objectContaining({ id: manifest.id, iconPath }),
    ]);

    const outside = join(testDir, 'outside.svg');
    writeFileSync(outside, svg);
    symlinkSync(outside, join(root, 'assets/escape.svg'));
    writeFileSync(join(root, 'assets/oversize.svg'), Buffer.concat([svg, Buffer.alloc(4096, 32)]));
    writeFileSync(
      join(root, 'assets/invalid.svg'),
      svg.toString().replace('</svg>', '<title>extra</title></svg>')
    );
    for (const invalid of [
      '../outside.svg',
      'assets/escape.svg',
      'assets/oversize.svg',
      'assets/invalid.svg',
      'assets/missing.svg',
      'https://example.com/icon.svg',
    ]) {
      writeManifest(invalid);
      const entry = await listedExtension();
      expect(entry).toMatchObject({ installed: true });
      expect(entry).not.toHaveProperty('iconPath');
    }
  });

  it('reads and caches validated community metadata from the fixed upstream', async () => {
    const localFetch = fetch;
    const upstreamUrl = 'https://xangi.pages.dev/community/catalog.json';
    const entry = {
      id: 'xangi-example',
      displayName: 'Example',
      description: 'A community extension',
      repositoryUrl: 'https://github.com/example/demo',
      commitSha: 'a'.repeat(40),
    };
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(input).toBe(upstreamUrl);
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
      return Response.json({
        schemaVersion: 1,
        extensions: [
          {
            ...entry,
            repositoryUrl: entry.repositoryUrl + '.git/',
            stars: 0,
            iconPath: 'M3 3h18v18H3z',
            version: '0.1.0',
            extra: 'ignored',
          },
          entry,
          {
            ...entry,
            id: 'xangi-other',
            repositoryUrl: 'https://github.com/other/demo',
            iconPath: '<svg/>',
          },
          { ...entry, id: '../invalid' },
          { ...entry, repositoryUrl: 'https://example.com/example/demo' },
          { ...entry, id: 'missing-pin', commitSha: undefined },
          { ...entry, id: 'uppercase-pin', commitSha: 'A'.repeat(40) },
          { ...entry, id: 'short-pin', commitSha: 'a'.repeat(7) },
          null,
        ],
      });
    });
    try {
      const official = await localFetch(`${baseUrl}/api/extensions`);
      expect(official.status).toBe(200);
      expect(upstream).not.toHaveBeenCalled();

      const url = `${baseUrl}/api/extensions/community?url=https://example.invalid/`;
      const responses = await Promise.all([localFetch(url), localFetch(url)]);
      responses.push(await localFetch(url));
      for (const response of responses) {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          schemaVersion: 1,
          extensions: [
            { ...entry, stars: 0, version: '0.1.0', iconPath: 'M3 3h18v18H3z' },
            { ...entry, id: 'xangi-other', repositoryUrl: 'https://github.com/other/demo' },
          ],
        });
      }
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      upstream.mockRestore();
    }
  });

  it.each([
    ['a non-JSON response', () => new Response('<html>Site fallback</html>')],
    ['an unsupported schema', () => Response.json({ schemaVersion: 2, extensions: [] })],
    ['an oversized stream', () => new Response(' '.repeat(512 * 1024 + 1))],
    ['an upstream failure', () => new Response(null, { status: 404 })],
  ])('isolates %s from the official catalog and briefly caches the failure', async (_, response) => {
    const localFetch = fetch;
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response());
    try {
      const url = `${baseUrl}/api/extensions/community`;
      expect((await localFetch(url)).status).toBe(503);
      expect((await localFetch(url)).status).toBe(503);
      const official = await localFetch(`${baseUrl}/api/extensions`);
      expect(official.status).toBe(200);
      expect((await official.json()).extensions).toContainEqual(
        expect.objectContaining({ id: 'xangi-search' })
      );
      expect(upstream).toHaveBeenCalledTimes(1);
    } finally {
      upstream.mockRestore();
    }
  });

  it('requires a current community listing for the selected repository, id and exact commit', async () => {
    const localFetch = fetch;
    const catalogUrl = 'https://xangi.pages.dev/community/catalog.json';
    const githubApi = 'https://api.github.com/repos/example/demo';
    const entry = {
      id: 'xangi-example',
      displayName: 'Example',
      description: 'A community extension',
      repositoryUrl: 'https://github.com/example/demo',
      commitSha: 'a'.repeat(40),
    };
    const archiveRoot = join(process.env.DATA_DIR!, 'archive-fixture');
    const archiveRepo = join(archiveRoot, 'synthetic-repo');
    mkdirSync(archiveRepo, { recursive: true });
    writeFileSync(join(archiveRepo, 'README.md'), '# Setup');
    const archive = (id: string) => {
      writeFileSync(
        join(archiveRepo, 'xangi-extension.json'),
        JSON.stringify({
          schemaVersion: 2,
          id,
          displayName: 'Example',
          version: '1.0.0',
          entrypoint: 'bin/demo',
          runtime: { kind: 'managed-http' },
          capabilities: [],
        })
      );
      return new Uint8Array(
        execFileSync('tar', ['-czf', '-', '-C', archiveRoot, 'synthetic-repo'])
      );
    };
    let manifestId = 'wrong-manifest-id';
    let approvedCommit = entry.commitSha;
    let resolvedCommit = entry.commitSha;
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (input === catalogUrl) {
        return Response.json({
          schemaVersion: 1,
          extensions: [{ ...entry, commitSha: approvedCommit }],
        });
      }
      if (input === githubApi) {
        expect(init?.redirect).toBe('error');
        return Response.json({ private: false, default_branch: 'main' });
      }
      if (input === `${githubApi}/commits/${entry.commitSha}`) {
        expect(init?.redirect).toBe('error');
        return Response.json({ sha: resolvedCommit });
      }
      if (input === `${githubApi}/tarball/${entry.commitSha}`)
        return new Response(archive(manifestId));
      throw new Error(`Unexpected upstream: ${String(input)}`);
    });
    const communityUrl = `${baseUrl}/api/extensions/community`;
    const directUrl = `${baseUrl}/api/extensions/repositories`;
    const selection = {
      url: entry.repositoryUrl,
      expectedExtensionId: entry.id,
      commitSha: entry.commitSha,
    };
    const post = (body: Record<string, unknown>, url = communityUrl, origin = baseUrl) =>
      localFetch(url, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const sourceStore = join(process.env.DATA_DIR!, 'extension-sources.json');
    try {
      expect((await localFetch(communityUrl)).status).toBe(200);
      upstream.mockClear();
      expect((await post(selection, communityUrl, 'https://example.invalid')).status).toBe(403);
      expect((await post({ ...selection, commitSha: undefined })).status).toBe(400);
      expect((await post({ ...selection, commitSha: undefined }, directUrl)).status).toBe(400);
      expect((await post(selection, directUrl)).status).toBe(400);
      expect(upstream).not.toHaveBeenCalled();

      approvedCommit = 'b'.repeat(40);
      expect((await post(selection)).status).toBe(400);
      approvedCommit = entry.commitSha;
      expect((await post({ ...selection, expectedExtensionId: 'wrong-id' })).status).toBe(400);
      expect((await post({ ...selection, url: 'https://github.com/example/other' })).status).toBe(
        400
      );
      expect(upstream.mock.calls.map(([input]) => input)).toEqual([
        catalogUrl,
        catalogUrl,
        catalogUrl,
      ]);

      resolvedCommit = 'c'.repeat(40);
      expect((await post(selection)).status).toBe(400);
      expect(upstream.mock.calls.some(([input]) => String(input).includes('/tarball/'))).toBe(
        false
      );

      resolvedCommit = entry.commitSha;
      const wrongManifest = await post(selection);
      expect(wrongManifest.status).toBe(400);
      expect(await wrongManifest.json()).toMatchObject({
        error: expect.stringContaining('Extension id changed'),
      });
      expect(existsSync(sourceStore)).toBe(false);

      manifestId = entry.id;
      const installed = await post(selection);
      expect(installed.status).toBe(200);
      expect(await installed.json()).toMatchObject({
        sessionId: expect.any(String),
        prompt: expect.stringContaining(`${entry.repositoryUrl}/commit/${entry.commitSha}`),
        source: { commitSha: entry.commitSha, communityCatalog: true },
      });
      const stored = JSON.parse(readFileSync(sourceStore, 'utf8'));
      expect(stored.sources).toMatchObject([
        { commitSha: entry.commitSha, communityCatalog: true },
      ]);
      const listed = await localFetch(`${baseUrl}/api/extensions`);
      expect((await listed.json()).extensions).toContainEqual(
        expect.objectContaining({
          id: entry.id,
          source: expect.objectContaining({ communityCatalog: true }),
        })
      );

      upstream.mockClear();
      expect((await post({ url: 'https://github.com/Example/Demo.git/' }, directUrl)).status).toBe(
        400
      );
      expect(upstream).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(sourceStore, 'utf8'))).toEqual(stored);
    } finally {
      upstream.mockRestore();
    }
  });

  it('rejects an invalid expected extension ID before contacting GitHub', async () => {
    const localFetch = fetch;
    const upstream = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected fetch'));
    try {
      const response = await localFetch(`${baseUrl}/api/extensions/repositories`, {
        method: 'POST',
        headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://github.com/example/demo',
          expectedExtensionId: '../invalid',
        }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Expected extension id is invalid' });
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      upstream.mockRestore();
    }
  });

  it('rejects unsafe extension repository URLs and cross-origin repository additions', async () => {
    const blocked = await fetch(`${baseUrl}/api/extensions/repositories`, {
      method: 'POST',
      headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/example/demo' }),
    });
    expect(blocked.status).toBe(403);

    const invalid = await fetch(`${baseUrl}/api/extensions/repositories`, {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/example/demo' }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({
      error: 'Use a public https://github.com/owner/repository URL',
    });
  });

  it('opens a dedicated update conversation from the Extensions app', async () => {
    const blocked = await fetch(`${baseUrl}/api/extensions/demo-extension/update`, {
      method: 'POST',
      headers: { Origin: 'https://attacker.example' },
    });
    expect(blocked.status).toBe(403);

    const response = await fetch(`${baseUrl}/api/extensions/demo-extension/update`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    expect(response.status).toBe(200);
    const update = (await response.json()) as {
      sessionId: string;
      prompt: string;
      displayMessage: string;
    };
    expect(update.prompt).toContain(`${instanceCliCommand} tool extension_update`);
    expect(update.displayMessage).toBe('Demo Extension の更新を確認します。');
    expect(getSessionEntry(update.sessionId)).toMatchObject({
      platform: 'web',
      title: 'Update: Demo Extension',
    });
  });

  it('installs only configured extensions and rejects cross-origin mutations', async () => {
    const extensionDir = join(testDir, 'demo-extension');
    const executable = join(extensionDir, 'extension-cli');
    const manifestPath = join(extensionDir, 'xangi-extension.json');
    mkdirSync(extensionDir);
    writeFileSync(
      executable,
      `#!/usr/bin/env node
import http from 'node:http';
const workspace = process.argv[process.argv.indexOf('--workspace') + 1];
const token = process.env.XANGI_EXTENSION_AUTH_TOKEN;
const server = http.createServer((request, response) => {
  response.writeHead(request.headers.authorization === \`Bearer \${token}\` ? 200 : 401, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ service: 'demo-extension' }));
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  console.log(JSON.stringify({ schemaVersion: 2, event: 'ready', id: 'demo-extension', baseUrl: \`http://127.0.0.1:\${address.port}\`, workspace }));
});
process.stdin.resume();
process.stdin.on('end', () => server.close());
`
    );
    writeFileSync(join(extensionDir, 'XANGI_SETUP.md'), '# Setup\n');
    writeFileSync(join(extensionDir, 'README.md'), '# Demo Extension\n\nExample workflows.\n');
    chmodSync(executable, 0o755);
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 2,
        id: 'demo-extension',
        displayName: 'Demo Extension',
        version: '1.0.0',
        entrypoint: 'extension-cli',
        runtime: { kind: 'managed-http' },
        capabilities: [],
      })
    );
    process.env.XANGI_EXTENSION_DEV_MANIFESTS = JSON.stringify([manifestPath]);

    const blocked = await fetch(`${baseUrl}/api/extensions/demo-extension/install`, {
      method: 'POST',
      headers: { Origin: 'https://attacker.example' },
    });
    expect(blocked.status).toBe(403);

    const installed = await fetch(`${baseUrl}/api/extensions/demo-extension/install`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    expect(installed.status).toBe(200);
    expect(await installed.json()).toEqual({
      extension: expect.objectContaining({ id: 'demo-extension', installed: true, healthy: true }),
    });

    const setupResponse = await fetch(`${baseUrl}/api/extensions/demo-extension/setup`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    expect(setupResponse.status).toBe(200);
    const setup = (await setupResponse.json()) as {
      sessionId: string;
      prompt: string;
      displayMessage: string;
    };
    expect(setup.prompt).toContain(join(extensionDir, 'XANGI_SETUP.md'));
    expect(setup.prompt).toContain(join(extensionDir, 'README.md'));
    expect(setup.prompt).toContain('continue with usage suggestions tailored to the user');
    expect(setup.prompt).toContain('or report setup complete while they remain unresolved');
    expect(setup.displayMessage).toBe('Demo Extension のセットアップを開始します。');
    expect(getSessionEntry(setup.sessionId)).toMatchObject({
      platform: 'web',
      title: 'Setup: Demo Extension',
    });

    const blockedUninstall = await fetch(`${baseUrl}/api/extensions/demo-extension/uninstall`, {
      method: 'POST',
      headers: { Origin: 'https://attacker.example' },
    });
    expect(blockedUninstall.status).toBe(403);

    const uninstallResponse = await fetch(`${baseUrl}/api/extensions/demo-extension/uninstall`, {
      method: 'POST',
      headers: { Origin: baseUrl },
    });
    expect(uninstallResponse.status).toBe(200);
    const uninstall = (await uninstallResponse.json()) as {
      sessionId: string;
      prompt: string;
      displayMessage: string;
    };
    expect(uninstall.prompt).toContain(join(extensionDir, 'XANGI_SETUP.md'));
    expect(uninstall.prompt).toContain(
      'Do not change the workspace, stop the extension, or unlink it before the user chooses'
    );
    expect(uninstall.prompt).toContain('hooks, skills, extension-specific AGENTS.md rules');
    expect(uninstall.prompt).toContain(
      `${instanceCliCommand} tool extension_uninstall --id demo-extension`
    );
    expect(uninstall.displayMessage).toBe('Demo Extension の削除準備を開始します。');
    expect(getSessionEntry(uninstall.sessionId)).toMatchObject({
      platform: 'web',
      title: 'Remove: Demo Extension',
    });

    const catalogAfterConversation = (await (await fetch(`${baseUrl}/api/extensions`)).json()) as {
      extensions: Array<{ id: string; installed: boolean }>;
    };
    expect(catalogAfterConversation.extensions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'demo-extension', installed: true })])
    );
  });

  it('validates extension favorites and blocks cross-origin mutations', async () => {
    const url = `${baseUrl}/api/extension-favorites`;
    expect(await (await fetch(url)).json()).toEqual({ favorites: [] });
    const mutate = (body: unknown, origin = baseUrl) =>
      fetch(url, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect(
      (await mutate({ id: 'unknown', action: 'add' }, 'https://attacker.example')).status
    ).toBe(403);
    expect((await mutate({ id: 'unknown', action: 'add' })).status).toBe(400);
    expect((await mutate({ id: '../invalid', action: 'remove' })).status).toBe(400);
    writeFileSync(
      join(process.env.DATA_DIR!, 'extension-favorites.json'),
      JSON.stringify([{ id: 'removed' }, { id: 'other' }])
    );
    expect(await (await fetch(url)).json()).toEqual({
      favorites: [
        {
          id: 'removed',
          displayName: 'removed',
          defaultDisplayName: 'removed',
          showInSidebar: true,
          available: false,
        },
        {
          id: 'other',
          displayName: 'other',
          defaultDisplayName: 'other',
          showInSidebar: true,
          available: false,
        },
      ],
    });
    expect(
      (
        await mutate(
          { id: 'other', action: 'rename', displayName: '新しい名前' },
          'https://attacker.example'
        )
      ).status
    ).toBe(403);
    expect(
      (await mutate({ id: 'other', action: 'rename', displayName: 'x'.repeat(81) })).status
    ).toBe(400);
    expect(
      (await mutate({ id: 'other', action: 'rename', displayName: '新しい名前' })).status
    ).toBe(200);
    expect(
      (
        await mutate(
          { id: 'other', action: 'set-sidebar', showInSidebar: false },
          'https://attacker.example'
        )
      ).status
    ).toBe(403);
    expect(
      (await mutate({ id: 'other', action: 'set-sidebar', showInSidebar: 'false' })).status
    ).toBe(400);
    expect(
      (await mutate({ id: 'other', action: 'set-sidebar', showInSidebar: false })).status
    ).toBe(200);
    expect((await (await fetch(url)).json()).favorites[1]).toMatchObject({
      id: 'other',
      displayName: '新しい名前',
      showInSidebar: false,
    });
    expect((await mutate({ id: 'other', action: 'set-sidebar', showInSidebar: true })).status).toBe(
      200
    );

    expect((await (await fetch(url)).json()).favorites[1].displayName).toBe('新しい名前');
    expect((await mutate({ id: 'other', action: 'rename', displayName: '' })).status).toBe(200);
    expect((await (await fetch(url)).json()).favorites[1].displayName).toBe('other');
    expect(await (await mutate({ id: 'other', action: 'up' })).json()).toEqual({
      ids: ['other', 'removed'],
    });
    expect(await (await mutate({ id: 'removed', action: 'remove' })).json()).toEqual({
      ids: ['other'],
    });
  });

  it('proxies a declared extension UI and its same-origin service requests', async () => {
    let healthRequests = 0;
    const upstream = createServer(async (request, response) => {
      if (request.url === '/health') {
        healthRequests++;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ service: 'ui-extension' }));
        return;
      }
      if (request.url === '/ui') {
        response.writeHead(200, { 'Content-Type': 'text/html' });
        response.end('<h1>xangi search</h1>');
        return;
      }
      if (request.url === '/settings' && request.method === 'PUT') {
        let body = '';
        for await (const chunk of request) body += chunk;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(body);
        return;
      }
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('upstream did not listen');

    const extensionDir = join(testDir, 'ui-extension');
    const executable = join(extensionDir, 'extension-cli');
    const manifestPath = join(extensionDir, 'xangi-extension.json');
    mkdirSync(extensionDir);
    writeFileSync(
      executable,
      `#!/usr/bin/env node
const workspace = process.argv[process.argv.indexOf('--workspace') + 1];
console.log(JSON.stringify({ schemaVersion: 2, event: 'ready', id: 'ui-extension', baseUrl: 'http://127.0.0.1:${address.port}', workspace }));
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`
    );
    chmodSync(executable, 0o755);
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 2,
        id: 'ui-extension',
        displayName: 'UI Extension',
        version: '1.0.0',
        entrypoint: 'extension-cli',
        runtime: { kind: 'managed-http' },
        ui: { capability: 'workspace.search', path: '/ui' },
        capabilities: [
          {
            id: 'workspace.search',
            protocol: 'http',
            healthPath: '/health',
          },
        ],
      })
    );
    process.env.XANGI_EXTENSION_DEV_MANIFESTS = JSON.stringify([manifestPath]);
    try {
      const installed = await fetch(`${baseUrl}/api/extensions/ui-extension/install`, {
        method: 'POST',
        headers: { Origin: baseUrl },
      });
      expect(installed.status).toBe(200);

      const favorite = await fetch(`${baseUrl}/api/extension-favorites`, {
        method: 'POST',
        headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ui-extension', action: 'add' }),
      });
      expect(favorite.status).toBe(200);
      const healthBeforeFavorites = healthRequests;
      expect(await (await fetch(`${baseUrl}/api/extension-favorites`)).json()).toEqual({
        favorites: [
          {
            id: 'ui-extension',
            displayName: 'UI Extension',
            defaultDisplayName: 'UI Extension',
            showInSidebar: true,
            available: true,
          },
        ],
      });
      expect(healthRequests).toBe(healthBeforeFavorites);
      const shell = await fetch(`${baseUrl}/extensions/ui-extension`);
      expect(shell.status).toBe(200);
      expect(shell.headers.get('content-type')).toContain('text/html');
      const page = await fetch(`${baseUrl}/api/extensions/ui-extension/ui`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-security-policy')).toContain("connect-src 'self'");
      expect(page.headers.get('content-security-policy')).toContain("form-action 'self'");
      expect(page.headers.get('content-security-policy')).toContain("base-uri 'self'");
      expect(page.headers.get('content-security-policy')).toContain("frame-src 'self'");
      expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(await page.text()).toContain('<base href="./service/">');

      const blocked = await fetch(`${baseUrl}/api/extensions/ui-extension/service/settings`, {
        method: 'PUT',
        headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
        body: '{"mode":"keyword"}',
      });
      expect(blocked.status).toBe(403);

      const saved = await fetch(`${baseUrl}/api/extensions/ui-extension/service/settings`, {
        method: 'PUT',
        headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
        body: '{"mode":"keyword"}',
      });
      expect(saved.status, JSON.stringify(await saved.clone().json())).toBe(200);
      expect(await saved.json()).toEqual({ mode: 'keyword' });
    } finally {
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  it('saves workspace files and returns 409 for a stale editor version', async () => {
    writeFileSync(join(testDir, 'memo.md'), 'before\n');
    const opened = (await (await fetch(`${baseUrl}/api/workspace/file?path=memo.md`)).json()) as {
      version: string;
    };

    const saved = await fetch(`${baseUrl}/api/workspace/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'memo.md',
        content: 'after\n',
        version: opened.version,
      }),
    });
    expect(saved.status, JSON.stringify(await saved.clone().json())).toBe(200);
    expect(readFileSync(join(testDir, 'memo.md'), 'utf8')).toBe('after\n');

    const stale = await fetch(`${baseUrl}/api/workspace/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'memo.md',
        content: 'stale\n',
        version: opened.version,
      }),
    });
    expect(stale.status).toBe(409);
    expect(readFileSync(join(testDir, 'memo.md'), 'utf8')).toBe('after\n');
  });

  it('rejects workspace paths outside the configured workspace', async () => {
    const traversal = await fetch(
      `${baseUrl}/api/workspace/file?path=${encodeURIComponent('../secret.md')}`
    );
    expect(traversal.status).toBe(400);

    const absolute = await fetch(
      `${baseUrl}/api/workspace/file?path=${encodeURIComponent('/etc/hosts')}`
    );
    expect(absolute.status).toBe(400);
  });

  it('uses a Project default Agent only for new ordinary Web conversations', async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { agent } = await (
      await post('/api/agents', { name: 'Project writer', prompt: 'Write' })
    ).json();
    const { project } = await (
      await post('/api/projects', { name: 'Writing', defaultAgentId: agent.id })
    ).json();
    const ordinary = await (await post('/api/sessions', { projectId: project.id })).json();
    expect(getSessionEntry(ordinary.sessionId)?.selectedAgentId).toBe(agent.id);
    const secret = await (
      await post('/api/sessions', { projectId: project.id, secret: true })
    ).json();
    expect(getSessionEntry(secret.sessionId)?.selectedAgentId).toBeUndefined();
  });

  it('creates linked conversations through the bridge, keeps secret sessions local and continues Slack', async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const remoteId = createSession('C123:1.2', { platform: 'slack' });
    const create = vi.fn().mockResolvedValue({ sessionId: remoteId });
    const continuation = vi.fn().mockResolvedValue({ response: null });
    slackRemoteInputRef.current = { createSession: create, continueSession: continuation };
    const { project } = await (
      await post('/api/projects', {
        name: 'Linked',
        defaultAgentId: 'xangi:default',
      })
    ).json();
    await changeChannelAgent('slack', 'C123', 'xangi:default');
    const unassigned = await (await post('/api/projects', { name: 'Unassigned' })).json();
    for (const projectId of [undefined, unassigned.project.id]) {
      const input = { projectId, message: 'Start' };
      expect((await post('/api/sessions', { ...input, mode: 'linked' })).status).toBe(409);
      const web = await post('/api/sessions', input);
      expect(web.status).toBe(200);
      const session = getSessionEntry((await web.json()).sessionId);
      expect(session).toMatchObject({ platform: 'web' });
      expect(session?.selectedAgentId).toBeUndefined();
    }
    expect((await post('/api/sessions', { mode: 'linked', projectId: project.id })).status).toBe(
      400
    );
    expect(
      (await post('/api/sessions', { mode: 'linked', projectId: project.id, message: '  ' })).status
    ).toBe(400);
    expect(create).not.toHaveBeenCalled();
    const linkedId = createSession('C123:linked', { platform: 'slack', projectId: project.id });
    const detail = await (await fetch(`${baseUrl}/api/sessions/${linkedId}`)).json();
    expect(detail.linkedChannel).toBe(true);
    const result = await post('/api/sessions', {
      mode: 'linked',
      projectId: project.id,
      message: 'Start',
    });
    expect(result.status).toBe(200);
    expect((await result.json()).sessionId).toBe(remoteId);
    expect(create).toHaveBeenCalledExactlyOnceWith(
      'C123',
      'Start',
      expect.objectContaining({ id: project.id })
    );
    const secret = await (
      await post('/api/sessions', { projectId: project.id, secret: true })
    ).json();
    expect(getSessionEntry(secret.sessionId)?.platform).toBe('web');
    expect(create).toHaveBeenCalledTimes(1);
    expect(
      (await post(`/api/sessions/${remoteId}/slack-continue`, { message: 'Continue' })).status
    ).toBe(200);
    expect(continuation).toHaveBeenCalledExactlyOnceWith({
      appSessionId: remoteId,
      message: 'Continue',
    });
    expect(
      (await post(`/api/sessions/${remoteId}/discord-continue`, { message: 'wrong platform' }))
        .status
    ).toBe(404);
    slackRemoteInputRef.current = undefined;
    expect(
      (await post(`/api/sessions/${remoteId}/slack-continue`, { message: 'offline' })).status
    ).toBe(503);
    expect(
      (await post('/api/sessions', { mode: 'linked', projectId: project.id, message: 'Start' }))
        .status
    ).toBe(503);
  });

  it.each(['discord', 'slack'] as const)(
    'routes a Project to its dedicated %s Bot via the work channel, while explicit Web creation stays local',
    async (platform) => {
      const post = (path: string, body: unknown) =>
        fetch(baseUrl + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const agentPath = join(testDir, 'dedicated-workspace');
      const skillDir = join(agentPath, 'skills', 'dedicated-skill');
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, 'SKILL.md'),
        '---\nname: dedicated-skill\ndescription: Skill in the dedicated Workspace\n---\n'
      );
      const { workspace } = await (
        await post('/api/workspaces', { name: 'Dedicated workspace', path: agentPath })
      ).json();
      const { agent } = await (
        await post('/api/agents', {
          name: 'Dedicated Agent',
          prompt: 'Agent instructions',
          workspaceId: workspace.id,
        })
      ).json();
      const channel = {
        platform,
        channelId: platform === 'discord' ? 'dedicated-channel' : 'C_DEDICATED',
      };
      await changeChannelAgent(platform, channel.channelId, agent.id);
      const contextKey =
        platform === 'discord' ? 'thread-in-dedicated-channel' : 'C_DEDICATED:1700.1';
      const { project } = await (
        await post('/api/projects', {
          name: 'Discord project',
          defaultAgentId: agent.id,
          prompt: 'Project instructions',
        })
      ).json();
      const catalog = new ProjectCatalog(process.env.DATA_DIR!);
      const connection = await new AgentConnectionStore(process.env.DATA_DIR!).save(agent.id, {
        platform,
        botToken: `dedicated-${platform}-fixture`,
        appToken: platform === 'slack' ? 'slack-app-fixture' : undefined,
        allowedUsers: platform === 'slack' ? 'U123' : '123',
      });
      const input = {
        projectId: project.id,
        mode: 'linked',
        expectedChannel: channel,
        message: platform === 'slack' ? '/dedicated-skill' : 'Start here',
        skill: platform === 'slack' ? true : undefined,
        requestId: 'project-dedicated-request',
      };
      const commonCreate = vi.fn();
      const commonRef = platform === 'discord' ? discordRemoteInputRef : slackRemoteInputRef;
      commonRef.current = { createSession: commonCreate, continueSession: vi.fn() };
      expect((await post('/api/sessions', input)).status).toBe(503);
      expect(commonCreate).not.toHaveBeenCalled();
      const web = await post('/api/sessions', { projectId: project.id });
      expect(web.status).toBe(200);
      expect(getSessionEntry((await web.json()).sessionId)).toMatchObject({
        platform: 'web',
        selectedAgentId: agent.id,
        projectId: project.id,
      });

      const registry = await WorkspaceRegistry.open({
        dataDir: process.env.DATA_DIR!,
        defaultWorkspacePath: testDir,
      });
      const workerCreate = vi.fn(async (channelId, _title, snapshot) =>
        ensureSessionWithWorkspace({
          registry,
          platform,
          contextKey,
          bindingKey: channelId,
          project: snapshot,
          webLinked: true,
        }).then(({ appSessionId }) => ({ sessionId: appSessionId }))
      );
      const deliverResult = vi.fn().mockResolvedValue(['discord-reply-id']);
      const send = Object.getOwnPropertyDescriptor(process, 'send');
      const connected = Object.getOwnPropertyDescriptor(process, 'connected');
      Object.defineProperty(process, 'connected', { configurable: true, value: true });
      Object.defineProperty(process, 'send', {
        configurable: true,
        value: (message: Record<string, unknown>, done?: () => void) => {
          receiveConnectionApi(connection.id, message);
          agentConnectionMonitor.receive(connection.id, agent.id, message);
          done?.();
          return true;
        },
      });
      vi.stubEnv('XANGI_AGENT_CONNECTION_ID', connection.id);
      vi.stubEnv('XANGI_CONNECTION_AGENT_ID', agent.id);
      const worker = startWebChat({
        initializeOnly: true,
        agentRunner: runner,
        workspaceRegistry: registry,
        resolver,
        validateConnectionChat: (_platform, _channelId, projectId) =>
          projectId ? catalog.get(projectId) : undefined,
        settingsChannelListers: {
          [platform]: async () => [{ id: channel.channelId, name: '#dedicated' }],
        },
        [platform === 'discord' ? 'discordRemoteInputRef' : 'slackRemoteInputRef']: {
          current: {
            createSession: workerCreate,
            continueSession: vi.fn(),
            deliverResult,
          },
        },
      });

      try {
        await vi.waitFor(() => expect(worker.listening).toBe(true));
        agentConnectionStatus.set(connection.id, 'ready');
        const privateUrl = `http://127.0.0.1:${(worker.address() as { port: number }).port}`;
        expect(
          (await fetch(privateUrl + `/api/connection/${platform}-session`, { method: 'POST' }))
            .status
        ).toBe(403);
        const candidates = await fetch(
          `${baseUrl}/api/runtime-settings/channels?platform=${platform}&agentId=${agent.id}`
        );
        expect(await candidates.json()).toMatchObject({
          channels: [{ id: channel.channelId, name: '#dedicated' }],
        });
        const skillNames = async (params: Record<string, string>) => {
          const query = new URLSearchParams({ ...params, skillsOnly: 'true' });
          const response = await fetch(`${baseUrl}/api/web-commands?${query}`);
          expect(response.status).toBe(200);
          const { commands } = await response.json();
          return commands.map((command: { name: string }) => command.name);
        };
        expect(await skillNames({ agentId: agent.id, projectId: project.id })).toEqual([
          'skill',
          'dedicated-skill',
        ]);
        expect(
          (await post('/api/sessions', { ...input, skill: true, message: '/new' })).status
        ).toBe(400);
        expect(
          (
            await post('/api/sessions', {
              ...input,
              expectedChannel: { ...channel, channelId: 'elsewhere' },
            })
          ).status
        ).toBe(409);
        expect(workerCreate).not.toHaveBeenCalled();
        // Let the initial snapshot arrive so it cannot mask a missing creation notification.
        await vi.waitFor(() => {
          expect(agentConnectionMonitor.sessions()).toContainEqual(
            expect.objectContaining({ connectionId: connection.id })
          );
        });
        const created = await post('/api/sessions', input);
        const createdBody = await created.json();
        expect(created.status, JSON.stringify(createdBody)).toBe(200);
        const { sessionId } = createdBody;
        const rawId = connectionSessionRef(sessionId)!.sessionId;
        expect(sessionId).toBe(connectionSessionId(connection.id, rawId));
        expect(getSessionEntry(rawId)).toMatchObject({
          platform,
          projectId: project.id,
          selectedAgentId: agent.id,
          selectedAgentConfig: { prompt: 'Project instructions\n\nAgent instructions' },
        });
        expect(await (await post('/api/sessions', input)).json()).toMatchObject({ sessionId });
        expect(workerCreate).toHaveBeenCalledExactlyOnceWith(
          channel.channelId,
          input.message,
          expect.objectContaining({ id: project.id })
        );
        expect(commonCreate).not.toHaveBeenCalled();
        await vi.waitFor(async () => {
          const { sessions } = await fetch(`${baseUrl}/api/sessions?projectId=${project.id}`).then(
            (r) => r.json()
          );
          expect(sessions).toContainEqual(
            expect.objectContaining({ id: sessionId, projectId: project.id })
          );
        });
        const path = '/api/sessions/' + encodeURIComponent(sessionId);
        expect(await fetch(baseUrl + path).then((r) => r.json())).toMatchObject({
          linkedChannel: true,
        });
        expect(await skillNames({ appSessionId: sessionId })).toEqual(['skill', 'dedicated-skill']);
        expect(
          (
            await post(path + '/turns', {
              requestId: 'dedicated-first-turn',
              message: input.message,
              skill: input.skill,
              attachments: [],
            })
          ).status
        ).toBe(202);
        await vi.waitFor(() => expect(runner.pending.has(contextKey)).toBe(true));
        if (input.skill) expect(runner.prompts.at(-1)).toContain('Run the skill "dedicated-skill"');
        runner.release(contextKey);
        await vi.waitFor(() =>
          expect(deliverResult).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              appSessionId: rawId,
              webInput: { message: input.message, attachments: [] },
            })
          )
        );
        const command = '/skill dedicated-skill "two words"';
        const turn = {
          requestId: 'dedicated-skill-turn',
          message: command,
          skill: true,
          attachments: [],
        };
        expect((await post(path + '/turns', { ...turn, message: '/missing-skill' })).status).toBe(
          400
        );
        expect((await post(path + '/turns', turn)).status).toBe(202);
        await vi.waitFor(() => expect(runner.pending.has(contextKey)).toBe(true));
        expect(runner.prompts.at(-1)).toContain(
          'Run the skill "dedicated-skill". Arguments: two words'
        );
        expect(runner.options.at(-1)).toMatchObject({
          appSessionId: rawId,
          sessionId: `provider-${contextKey}`,
          workdir: agentPath,
          userText: command,
        });
        expect((await post(path + '/turns', turn)).status).toBe(202);
        expect((await post(path + '/turns', { ...turn, skill: undefined })).status).toBe(409);
        runner.release(contextKey);
        await vi.waitFor(() => expect(deliverResult).toHaveBeenCalledTimes(2));
        expect(deliverResult).toHaveBeenLastCalledWith(
          expect.objectContaining({
            appSessionId: rawId,
            webInput: { message: command, attachments: [] },
          })
        );
      } finally {
        runner.release(contextKey);
        worker.closeAllConnections();
        await new Promise<void>((resolve) => worker.close(() => resolve()));
        agentConnectionStatus.delete(connection.id);
        agentConnectionMonitor.remove(connection.id);
        removeConnectionApi(connection.id);
        vi.unstubAllEnvs();
        if (send) Object.defineProperty(process, 'send', send);
        else Reflect.deleteProperty(process, 'send');
        if (connected) Object.defineProperty(process, 'connected', connected);
        else Reflect.deleteProperty(process, 'connected');
      }
    }
  );

  it.each(['discord', 'slack'] as const)(
    'titles new %s Project conversations from the first message',
    async (platform) => {
      const channelId = platform === 'discord' ? 'discord-channel-id' : 'C123';
      await changeChannelAgent(platform, channelId, 'xangi:default');
      const ref = platform === 'discord' ? discordRemoteInputRef : slackRemoteInputRef;
      const create = vi.fn().mockResolvedValue({ sessionId: 'new-conversation' });
      ref.current = { createSession: create, continueSession: vi.fn() };
      const post = (path: string, body: unknown) =>
        fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const { project } = await (
        await post('/api/projects', { name: 'task', defaultAgentId: 'xangi:default' })
      ).json();
      for (const [message, title] of [
        [' タスクのテスト\n詳細 ', 'タスクのテスト 詳細'],
        ['別の相談', '別の相談'],
        ['😀'.repeat(40), '😀'.repeat(25)],
      ]) {
        expect(
          (await post('/api/sessions', { mode: 'linked', projectId: project.id, message })).status
        ).toBe(200);
        expect(create).toHaveBeenLastCalledWith(
          channelId,
          title,
          expect.objectContaining({ id: project.id })
        );
      }
      ref.current = undefined;
    }
  );

  it('legacy Web first turn requests an AI title in AI mode', async () => {
    webConfig.sessionTitle.mode = 'ai';
    const id = createWebSession();
    const context = getSessionEntry(id)!.contextKey;
    runner.nextResult = 'AIが生成した画像確認タイトル';
    const titleRun = vi.spyOn(runner, 'run');
    const pendingResponse = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'テストです。どうかな？画像見えてる？' }),
    });
    await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
    runner.release(context);
    await (await pendingResponse).text();
    await vi.waitFor(() =>
      expect(titleRun).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ internalTask: true })
      )
    );
    expect(getSessionEntry(id)?.title).toBe('AIが生成した画像確認タイトル');
  });

  it.each(['web', 'discord', 'slack'] as const)(
    'shared %s first turn requests an AI title in AI mode',
    async (platform) => {
      webConfig.sessionTitle.mode = 'ai';
      const id =
        platform === 'web' ? createWebSession() : createSession(`title-${platform}`, { platform });
      const context = getSessionEntry(id)!.contextKey;
      if (platform === 'discord') {
        discordRemoteInputRef.current = {
          continueSession: vi.fn(),
          prepareSessionTitle: vi.fn().mockResolvedValue({
            onTitle: async (title: string) => {
              updateSessionTitle(id, title);
            },
          }),
        };
      }
      runner.nextResult = 'AIが生成した画像確認タイトル';
      const titleRun = vi.spyOn(runner, 'run');
      const response = await fetch(`${baseUrl}/api/sessions/${id}/turns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: 'title-investigation',
          message: 'テストです。どうかな？画像見えてる？',
          attachments: [],
        }),
      });
      expect(response.status).toBe(202);
      await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
      runner.release(context);
      await vi.waitFor(async () => {
        const receipt = await (
          await fetch(`${baseUrl}/api/sessions/${id}/turn-requests/title-investigation`)
        ).json();
        expect(receipt.turn.state).toBe('completed');
      });
      expect(titleRun, `stored title=${getSessionEntry(id)?.title}`).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ internalTask: true })
      );
      expect(getSessionEntry(id)?.title).toBe('AIが生成した画像確認タイトル');
    }
  );

  it.each(['manual', 'new', 'failure', 'prefix', 'attachment'] as const)(
    'shared AI title preserves response delivery and title policy (%s)',
    async (scenario) => {
      webConfig.sessionTitle.mode = scenario === 'prefix' ? 'prefix' : 'ai';
      const id = createWebSession();
      const context = getSessionEntry(id)!.contextKey;
      let resolveTitle!: (result: RunResult) => void;
      let rejectTitle!: (error: Error) => void;
      const titleRun = vi.spyOn(runner, 'run').mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            resolveTitle = resolve;
            rejectTitle = reject;
          })
      );
      const message = scenario === 'attachment' ? '' : '最初の質問';
      const attachments: string[] = [];
      if (scenario === 'attachment') {
        const form = new FormData();
        form.append('file', new Blob(['image']), 'cat.png');
        const uploaded = await (
          await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form })
        ).json();
        attachments.push(uploaded.files[0].path);
      }
      const post = (requestId: string) =>
        fetch(`${baseUrl}/api/sessions/${id}/turns`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requestId, message, attachments }),
        });
      expect((await post('title-policy-first')).status).toBe(202);
      await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
      runner.callbacks.get(context)?.onBackendReady?.();
      runner.emitText(context, '回答中');
      expect(titleRun).toHaveBeenCalledTimes(scenario === 'prefix' ? 0 : 1);
      runner.release(context);
      await vi.waitFor(async () => {
        const receipt = await (
          await fetch(`${baseUrl}/api/sessions/${id}/turn-requests/title-policy-first`)
        ).json();
        expect(receipt.turn.state).toBe('completed');
      });
      if (scenario === 'prefix') {
        expect(getSessionEntry(id)?.title).toBe(message);
        return;
      }
      if (scenario === 'manual') updateSessionTitle(id, '手動タイトル');
      if (scenario === 'new') createSession(context, { platform: 'web' });
      if (scenario === 'failure') rejectTitle(new Error('title backend unavailable'));
      else resolveTitle({ result: 'AIタイトル', sessionId: 'title-provider' });
      await vi.waitFor(() => expect(runner.destroyed.has(`session-title:${id}`)).toBe(true));
      // Flush the asynchronous onTitle callback as well as runner cleanup.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getSessionEntry(id)?.title).toBe(
        scenario === 'manual' ? '手動タイトル' : scenario === 'attachment' ? 'AIタイトル' : message
      );
      if (scenario === 'attachment') {
        expect((await post('title-policy-next')).status).toBe(202);
        await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
        runner.release(context);
        await vi.waitFor(async () => {
          const receipt = await (
            await fetch(`${baseUrl}/api/sessions/${id}/turn-requests/title-policy-next`)
          ).json();
          expect(receipt.turn.state).toBe('completed');
        });
        expect(titleRun).toHaveBeenCalledTimes(1);
      }
    }
  );

  it('does not recover or rewrite UI receipts when starting a headless companion server', async () => {
    const id = createWebSession();
    const requestId = 'headless-request';
    const directory = join(process.env.DATA_DIR!, 'conversation-turns');
    mkdirSync(directory, { recursive: true });
    const filename =
      createHash('sha256')
        .update(JSON.stringify([id, requestId]))
        .digest('hex') + '.json';
    const path = join(directory, filename);
    const original = JSON.stringify({
      appSessionId: id,
      requestId,
      id: 'running-turn',
      state: 'running',
      delivery: 'none',
    });
    writeFileSync(path, original);
    const headless = startWebChat({
      agentRunner: runner,
      port: await freePort(),
      uiEnabled: false,
    });
    try {
      await new Promise<void>((resolve) =>
        headless.listening ? resolve() : headless.once('listening', resolve)
      );
      expect(readFileSync(path, 'utf8')).toBe(original);
      expect(runner.callOrder).toHaveLength(0);
    } finally {
      headless.closeAllConnections();
      await new Promise<void>((resolve) => headless.close(() => resolve()));
    }
  });

  it.each(['discord', 'slack', 'web'] as const)(
    'accepts a %s turn before completion and resumes the same provider context',
    async (platform) => {
      const key = platform === 'web' ? undefined : `shared-${platform}`;
      const id = key ? createSession(key, { platform }) : createWebSession();
      const context = getSessionEntry(id)!.contextKey;
      setProviderSessionId(id, 'existing-provider');
      const deliver = vi.fn().mockResolvedValue(['posted-result']);
      const legacy = vi.fn();
      if (platform === 'discord')
        discordRemoteInputRef.current = { continueSession: legacy, deliverResult: deliver };
      if (platform === 'slack')
        slackRemoteInputRef.current = { continueSession: legacy, deliverResult: deliver };
      const post = (body: unknown) =>
        fetch(`${baseUrl}/api/sessions/${id}/turns`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const body = { requestId: 'request-shared-1234', message: '続けて', attachments: [] };
      const response = await post(body);
      expect(response.status).toBe(202);
      const receipt = (await response.json()).turn;
      await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
      expect(runner.options.at(-1)).toMatchObject({
        appSessionId: id,
        channelId: context,
        sessionId: 'existing-provider',
      });
      expect(deliver).not.toHaveBeenCalled();
      expect(legacy).not.toHaveBeenCalled();
      expect((await (await post(body)).json()).turn.id).toBe(receipt.id);
      expect((await post({ ...body, requestId: 'request-concurrent' })).status).toBe(409);
      expect((await post({ ...body, message: '違う入力' })).status).toBe(409);
      const read = () =>
        fetch(`${baseUrl}/api/sessions/${id}/turn-requests/${body.requestId}`).then((r) =>
          r.json()
        );
      expect((await read()).turn.state).toBe('running');
      runner.release(context);
      await vi.waitFor(async () => expect((await read()).turn.state).toBe('completed'));
      if (platform !== 'web') await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
      else expect(deliver).not.toHaveBeenCalled();
      expect(runner.callOrder.filter((k) => k === context)).toHaveLength(1);
      expect(getSessionEntry(id)?.agent?.providerSessionId).toBe(`provider-${context}`);
      expect((await post(body)).status).toBe(202);
    }
  );

  it.each([true, false])(
    'delivers Web input attachments with the answering agent identity (selected=%s)',
    async (selected) => {
      const post = (path: string, body: unknown) =>
        fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const { agent } = await (await post('/api/agents', { name: 'ボルト' })).json();
      const { project } = await (await post('/api/projects', { name: 'ソフト開発' })).json();
      const context = 'input-and-result';
      const id = createSession(context, {
        platform: 'discord',
        projectId: project.id,
        ...(selected ? { selectedAgentId: agent.id } : {}),
      });
      const deliverResult = vi.fn().mockResolvedValue(['answer', 'input']);
      discordRemoteInputRef.current = { continueSession: vi.fn(), deliverResult };
      const form = new FormData();
      form.append('file', new Blob(['image']), 'user.png');
      const { files } = await (
        await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form })
      ).json();
      const body = {
        requestId: 'request-input-label',
        message: '画像を確認して',
        attachments: [files[0].path],
      };
      expect((await post(`/api/sessions/${id}/turns`, body)).status).toBe(202);
      await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
      runner.release(context);
      await vi.waitFor(() => expect(deliverResult).toHaveBeenCalledTimes(1));
      expect(deliverResult).toHaveBeenCalledWith(
        expect.objectContaining({
          appSessionId: id,
          text: 'ok',
          attachments: [],
          webInput: { message: body.message, attachments: body.attachments },
          assistantName: selected ? 'ボルト' : basename(testDir),
        })
      );
      expect((await post(`/api/sessions/${id}/turns`, body)).status).toBe(202);
      expect(deliverResult).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps a completed result when chat delivery is unavailable and retries only that delivery', async () => {
    const context = 'offline-delivery';
    const id = createSession(context, { platform: 'discord' });
    const path = `/api/sessions/${id}/turn-requests/request-offline`;
    const response = await fetch(`${baseUrl}/api/sessions/${id}/turns`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: 'request-offline',
        message: '結果だけ投稿',
        attachments: [],
      }),
    });
    expect(response.status).toBe(202);
    await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
    runner.release(context);
    await vi.waitFor(async () =>
      expect((await (await fetch(`${baseUrl}${path}`)).json()).turn.delivery).toBe('failed')
    );
    const deliverResult = vi.fn().mockResolvedValue(['posted']);
    discordRemoteInputRef.current = { continueSession: vi.fn(), deliverResult };
    const retried = await fetch(`${baseUrl}${path}/retry-delivery`, { method: 'POST' });
    expect(retried.status).toBe(200);
    expect((await retried.json()).turn.delivery).toBe('delivered');
    expect(runner.callOrder.filter((k) => k === context)).toHaveLength(1);
    expect(deliverResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        webInput: { message: '結果だけ投稿', attachments: [] },
      })
    );
  });

  it('rejects untrusted attachments, cross-origin admission, and durable secret turns', async () => {
    const id = createWebSession();
    const secret = createWebSession({ secret: true });
    const post = (sessionId: string, body: unknown, origin?: string) =>
      fetch(`${baseUrl}/api/sessions/${sessionId}/turns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
        body: JSON.stringify(body),
      });
    const body = { requestId: 'request-validate', message: 'test', attachments: ['/etc/passwd'] };
    expect((await post(id, body)).status).toBe(400);
    expect((await post(id, { ...body, attachments: [] }, 'https://invalid.example')).status).toBe(
      403
    );
    expect((await post(secret, { ...body, attachments: [] })).status).toBe(404);
    expect(runner.callOrder).toHaveLength(0);
  });

  it('POST /api/sessions/:id/discord-continue forwards input to the Discord bridge', async () => {
    const id = createSession('discord-thread-123', { platform: 'discord' });
    const continueSession = vi.fn().mockResolvedValue({ response: 'Discord response' });
    discordRemoteInputRef.current = { continueSession };

    const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/discord-continue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '同じ会話で続けて' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, response: 'Discord response' });
    expect(continueSession).toHaveBeenCalledWith({
      appSessionId: id,
      message: '同じ会話で続けて',
    });
  });

  it.each(['discord', 'slack'] as const)(
    'forwards uploaded attachments to %s and rejects untrusted paths',
    async (platform) => {
      const id = createSession(`attachment-${platform}`, { platform });
      const continuation = vi.fn().mockResolvedValue({ response: null });
      const ref = platform === 'discord' ? discordRemoteInputRef : slackRemoteInputRef;
      ref.current = { createSession: vi.fn(), continueSession: continuation };
      const form = new FormData();
      form.append('file', new Blob(['sample']), 'sample.txt');
      const upload = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form });
      expect(upload.status).toBe(200);
      const { files } = await upload.json();
      const post = (attachments: unknown, message = '') =>
        fetch(`${baseUrl}/api/sessions/${id}/${platform}-continue`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message, attachments }),
        });
      expect((await post([files[0].path])).status).toBe(200);
      expect(continuation).toHaveBeenCalledWith({
        appSessionId: id,
        message: '',
        attachments: [files[0].path],
      });
      for (const paths of [
        [join(testDir, 'outside.txt')],
        ['/etc/passwd'],
        [42],
        'bad',
        Array(11).fill(files[0].path),
      ]) {
        expect((await post(paths, 'check')).status).toBe(400);
      }
      expect((await post([])).status).toBe(400);
      expect(continuation).toHaveBeenCalledTimes(1);
      ref.current = undefined;
    }
  );

  it('GET /api/sessions/:id/external-chat-link resolves a Discord source', async () => {
    const sourceId = createSession('123456789', { platform: 'discord' });
    externalChatUrlResolvers.discord = vi
      .fn()
      .mockResolvedValue('https://discord.com/channels/111/123456789');

    const response = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(sourceId)}/external-chat-link`
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      platform: 'discord',
      url: 'https://discord.com/channels/111/123456789',
      sourceSessionId: sourceId,
    });
    expect(externalChatUrlResolvers.discord).toHaveBeenCalledWith({
      contextKey: '123456789',
      platformMessageId: undefined,
    });
  });

  it('keeps the external source link after a Discord session is resumed on Web', async () => {
    const sourceId = createSession('987654321', { platform: 'discord' });
    externalChatUrlResolvers.discord = vi
      .fn()
      .mockResolvedValue('https://discord.com/channels/222/987654321');
    const resumed = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(sourceId)}/resume`, {
        method: 'POST',
      })
    ).json()) as { sessionId: string };

    const response = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(resumed.sessionId)}/external-chat-link`
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      platform: 'discord',
      sourceSessionId: sourceId,
    });
  });

  it('GET /api/sessions/:id/external-chat-link resolves a Slack permalink target', async () => {
    const sourceId = createSession('C123', { platform: 'slack' });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    writeFileSync(
      join(logsDir, `${sourceId}.jsonl`),
      `${JSON.stringify({
        role: 'user',
        content: 'Slack message',
        platformMessageId: '1234.5678',
        createdAt: '2026-09-02T00:00:00.000Z',
      })}\n`
    );
    externalChatUrlResolvers.slack = vi
      .fn()
      .mockResolvedValue('https://example.slack.com/archives/C123/p12345678');

    const response = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(sourceId)}/external-chat-link`
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ platform: 'slack', sourceSessionId: sourceId });
    expect(externalChatUrlResolvers.slack).toHaveBeenCalledWith({
      contextKey: 'C123',
      platformMessageId: '1234.5678',
    });
  });

  it('does not expose an unsafe external chat URL', async () => {
    const sourceId = createSession('123456789', { platform: 'discord' });
    externalChatUrlResolvers.discord = vi.fn().mockResolvedValue('https://example.com/phishing');

    const response = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(sourceId)}/external-chat-link`
    );

    expect(response.status).toBe(404);
  });

  it('POST /api/sessions/:id/discord-continue rejects non-Discord sessions', async () => {
    const id = createSession('web-chat:test', { platform: 'web' });
    const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/discord-continue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '送信' }),
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Discordセッションが見つかりません' });
  });

  it('POST /api/sessions/:id/discord-continue reports unavailable Discord bridge', async () => {
    const id = createSession('discord-thread-456', { platform: 'discord' });
    const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/discord-continue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '送信' }),
    });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Discordが起動していません' });
  });

  it('POST /api/sessions/:id/resume injects the source session history into the first Web turn', async () => {
    const sourceId = createSession('discord-thread-1', {
      platform: 'discord',
      title: 'Discord source',
    });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    appendFileSync(
      join(logsDir, `${sourceId}.jsonl`),
      [
        JSON.stringify({
          id: 'source-user',
          role: 'user',
          content: '元のDiscordで話した質問',
          createdAt: '2026-07-30T00:00:00.000Z',
        }),
        JSON.stringify({
          id: 'source-assistant',
          role: 'assistant',
          content: { result: '元のDiscordで返した回答' },
          createdAt: '2026-07-30T00:01:00.000Z',
        }),
      ].join('\n') + '\n'
    );

    const resumeResponse = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(sourceId)}/resume`,
      { method: 'POST' }
    );
    const resumed = (await resumeResponse.json()) as { sessionId: string; sourceId: string };
    expect(resumeResponse.status).toBe(200);
    expect(resumed.sourceId).toBe(sourceId);
    expect(getSessionEntry(resumed.sessionId)?.resumedFromSessionId).toBe(sourceId);

    // クリック後、初回送信前にxangiが再起動しても引継ぎ元を失わない。
    initSessions(testDir);
    expect(getSessionEntry(resumed.sessionId)?.resumedFromSessionId).toBe(sourceId);

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appSessionId: resumed.sessionId,
        message: '前の話を覚えてる？',
      }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(runner.prompts[0]).toContain('<prefetched-history platform="Discord">');
    expect(runner.prompts[0]).toContain('元のDiscordで話した質問');
    expect(runner.prompts[0]).toContain('元のDiscordで返した回答');
    expect(runner.prompts[0]).toContain('前の話を覚えてる？');
    expect(getSessionEntry(resumed.sessionId)?.resumedFromSessionId).toBe(sourceId);

    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${resumed.sessionId}`);
    await readSSEUntilDone((await send).body);
    expect(getSessionEntry(resumed.sessionId)?.resumedFromSessionId).toBeUndefined();
  });

  it('GET /api/web-commands exposes command metadata for the browser palette', async () => {
    const res = await fetch(`${baseUrl}/api/web-commands`);
    const data = (await res.json()) as {
      commands: Array<{
        name: string;
        usage: string;
        description: string;
        options?: Array<{ name: string; choices?: Array<{ value: string }> }>;
      }>;
    };

    expect(res.status).toBe(200);
    expect(data.commands.find((command) => command.name === 'help')?.usage).toBe('/help');
    expect(data.commands.find((command) => command.name === 'backend')?.usage).toContain('models');
    expect(data.commands.some((command) => command.name === 'models')).toBe(false);
    expect(data.commands.find((command) => command.name === 'skill')?.description).toContain(
      'スキル'
    );
    expect(data.commands.some((command) => command.name === 'llmmode')).toBe(false);

    const dynamicRes = await fetch(`${baseUrl}/api/web-commands?backend=codex&model=gpt-test`);
    const dynamicData = (await dynamicRes.json()) as typeof data;
    const backendSet = dynamicData.commands
      .find((command) => command.name === 'backend')
      ?.options?.find((option) => option.name === 'set');
    expect(backendSet?.options?.[1].choices?.map((choice) => choice.value)).toEqual([
      '--model=default',
      '--model=gpt-test',
    ]);
    expect(backendSet?.options?.[2].choices?.map((choice) => choice.value)).toEqual([
      '--effort=default',
      '--effort=high',
      '--effort=xhigh',
      '--effort=ultra',
    ]);
  });

  it('POST /api/web-commands returns inline help without starting the agent', async () => {
    const res = await fetch(`${baseUrl}/api/web-commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '/help' }),
    });
    const data = (await res.json()) as { kind: string; message: string };

    expect(res.status).toBe(200);
    expect(data.kind).toBe('message');
    expect(data.message).toContain('/skill [name] [args]');
    expect(runner.prompts).toEqual([]);
  });

  it('POST /api/web-commands retitles the current Web conversation with AI', async () => {
    const id = createWebSession({ title: '古いタイトル' });
    logPrompt(testDir, id, '<system-context>内部</system-context>Web会話のタイトルを直す');
    runner.nextResult = '「Web会話タイトルの再生成。」';

    const res = await fetch(`${baseUrl}/api/web-commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, input: '/retitle' }),
    });
    const data = (await res.json()) as { kind: string; message: string };

    expect(res.status).toBe(200);
    expect(data).toEqual({
      kind: 'message',
      message: '会話タイトルを「「Web会話タイトルの再生成。」」へ変更しました。',
    });
    expect(getSessionEntry(id)?.title).toBe('「Web会話タイトルの再生成。」');
    expect(runner.prompts.at(-1)).toContain('Web会話のタイトルを直す');
    expect(runner.options.at(-1)).toEqual(
      expect.objectContaining({ internalTask: true, platform: 'web' })
    );
  });

  it('POST /api/web-commands retitle rejects a non-Web session', async () => {
    const id = createSession('discord-thread-retitle', { platform: 'discord' });
    const res = await fetch(`${baseUrl}/api/web-commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, input: '/retitle' }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Web会話を開いてから実行してください' });
  });

  it('POST /api/web-commands lists skills and converts a selected skill into a validated chat prompt', async () => {
    const skillDir = join(testDir, 'skills', 'demo-skill');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, 'SKILL.md'),
      '---\nname: demo-skill\ndescription: Demo from Web UI\n---\n'
    );

    const listRes = await fetch(`${baseUrl}/api/web-commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '/skill' }),
    });
    const list = (await listRes.json()) as {
      kind: string;
      skills: Array<{ name: string; description: string }>;
    };
    expect(list.kind).toBe('skills');
    expect(list.skills).toContainEqual({
      name: 'demo-skill',
      description: 'Demo from Web UI',
    });

    const runRes = await fetch(`${baseUrl}/api/web-commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '/skill demo-skill target-file.md' }),
    });
    const run = (await runRes.json()) as {
      kind: string;
      displayMessage: string;
      message: string;
    };
    expect(run.kind).toBe('chat');
    expect(run.displayMessage).toBe('/skill demo-skill target-file.md');
    expect(run.message).toContain('Run the skill "demo-skill"');
    expect(run.message).toContain('Arguments: target-file.md');
  });

  it('switches Web workspace and Agent into new conversations and loads skills from the saved workspace', async () => {
    const post = async (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const command = (appSessionId: string, input: string) =>
      post('/api/web-commands', { appSessionId, input });
    const other = join(testDir, 'command-workspace');
    mkdirSync(join(other, 'skills', 'only-here'), { recursive: true });
    writeFileSync(
      join(other, 'skills', 'only-here', 'SKILL.md'),
      '---\nname: only-here\ndescription: Workspace skill\n---\n'
    );
    const workspace = await (
      await post('/api/workspaces', { name: '別の作業場所', path: other })
    ).json();
    const original = await (await post('/api/sessions', {})).json();
    const switchedResponse = await command(original.sessionId, '/workspace use "別の作業場所"');
    expect(switchedResponse.status).toBe(200);
    const switched = await switchedResponse.json();
    expect(switched.kind).toBe('session');
    expect(switched.sessionId).not.toBe(original.sessionId);
    expect(getSessionEntry(original.sessionId)?.workspacePath).toBe(testDir);
    expect(getSessionEntry(switched.sessionId)?.workspacePath).toBe(other);
    const metadata = await (
      await fetch(`${baseUrl}/api/web-commands?appSessionId=${switched.sessionId}`)
    ).json();
    expect(metadata.commands.some((c: { name: string }) => c.name === 'only-here')).toBe(true);
    const wrongWorkspace = await command(original.sessionId, '/only-here');
    expect(wrongWorkspace.status).toBe(400);
    const direct = await (await command(switched.sessionId, '/only-here "two words"')).json();
    expect(direct).toEqual({
      kind: 'chat',
      displayMessage: '/only-here "two words"',
      message: 'Run the skill "only-here". Arguments: two words',
    });
    const explicit = await (
      await command(switched.sessionId, '/skill only-here "two words"')
    ).json();
    expect(explicit.message).toBe(direct.message);
    const fresh = await (await command(switched.sessionId, '/new')).json();
    expect(fresh.kind).toBe('session');
    expect(getSessionEntry(fresh.sessionId)?.workspacePath).toBe(other);
    const agent = await (
      await post('/api/agents', {
        name: '試験担当',
        prompt: '',
        workspaceId: workspace.workspace.id,
      })
    ).json();
    const assigned = await (await command(fresh.sessionId, `/agent set ${agent.agent.id}`)).json();
    expect(assigned.kind).toBe('session');
    expect(getSessionEntry(assigned.sessionId)?.selectedAgentId).toBe(agent.agent.id);
    expect(getSessionEntry(assigned.sessionId)?.workspacePath).toBe(other);
    const status = await (await command(assigned.sessionId, '/agent status')).json();
    expect(status.message).toContain('試験担当');
    const denied = await command(assigned.sessionId, '/workspace reset');
    expect(denied.status).toBe(400);
    expect((await denied.json()).error).toContain('/agent reset');
    const unassigned = await (await command(assigned.sessionId, '/agent reset')).json();
    expect(unassigned.kind).toBe('session');
    expect(getSessionEntry(unassigned.sessionId)?.selectedAgentId).toBeUndefined();
    const newAgent = await (await command(assigned.sessionId, '/new')).json();
    expect(getSessionEntry(newAgent.sessionId)?.selectedAgentId).toBe(agent.agent.id);
    const missing = await command(assigned.sessionId, '/agent set nonexistent');
    expect(missing.status).toBe(400);
    const models = await (await command(original.sessionId, '/backend models codex')).json();
    expect(models.kind).toBe('message');
    expect(models.message).toContain('gpt-test');
  });

  it('POST /api/web-commands returns a visible error for unknown commands', async () => {
    const res = await fetch(`${baseUrl}/api/web-commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '/does-not-exist' }),
    });
    const data = (await res.json()) as { error: string };

    expect(res.status).toBe(400);
    expect(data.error).toContain('Unknown command: /does-not-exist');
    expect(data.error).toContain('/help');
  });

  it('POST /api/chat enforces a busy lock per appSessionId (returns 409 on concurrent send to same session)', async () => {
    const created = await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json();
    const id = created.sessionId;

    // 1 本目（pending のままにする）
    const first = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'first' }),
    });

    // first がランナーに到達するまで小待機
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(runner.pending.size).toBe(1);
    const switching = await fetch(`${baseUrl}/api/web-commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, input: '/workspace reset' }),
    });
    expect(switching.status).toBe(400);
    expect((await switching.json()).error).toContain('実行中');

    // 同じセッションに 2 本目 → 409
    const concurrent = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'second' }),
    });
    expect(concurrent.status).toBe(409);

    // 1 本目を解放して、後始末
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${id}`);
    const r1 = await first;
    await readSSEUntilDone(r1.body);
  });

  it('streams retry state separately from assistant text and clears it on recovery', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const key = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;
    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'hello' }),
    });
    await vi.waitFor(() => expect(runner.callbacks.has(key)).toBe(true));
    runner.callbacks.get(key)?.onStatus?.({ reason: 'rate_limit', retryAt: 12345 });
    runner.callbacks.get(key)?.onStatus?.(null);
    runner.release(key);
    const events = (await readSSEUntilDone((await send).body)).events;
    expect(events.filter((e) => e.event === 'backend_status').map((e) => e.data)).toEqual([
      { status: { reason: 'rate_limit', retryAt: 12345 } },
      { status: null },
    ]);
    expect(events.find((e) => e.event === 'done')?.data.response).toBe('ok');
  });

  it('hides reply suggestion markup from Web SSE and returns structured suggestions', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    runner.nextResult =
      '回答本文\n<xangi_reply_suggestions>["続けて","詳しく","別案"]</xangi_reply_suggestions>';

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: '質問' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${id}`);
    const events = (await readSSEUntilDone((await send).body)).events;
    const textEvent = events.find((e) => e.event === 'text');
    const done = events.find((e) => e.event === 'done');

    expect(runner.prompts.at(-1)).toContain('<xangi_reply_suggestions>');
    expect(textEvent?.data.fullText).toBe('回答本文');
    expect(done?.data.response).toBe('回答本文');
    expect(done?.data.replySuggestions).toEqual(['続けて', '詳しく', '別案']);
  });

  describe('structured assistant attachments', () => {
    const sendChat = async (id: string, message: string) => {
      const responsePromise = fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appSessionId: id, message }),
      });
      const contextKey = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;
      await vi.waitFor(() => expect(runner.pending.has(contextKey)).toBe(true));
      expect(runner.release(contextKey)).toBe(true);
      const response = await responsePromise;
      const { events: streamEvents } = await readSSEUntilDone(response.body);
      return streamEvents.find((event) => event.event === 'done');
    };

    const latestAssistantEntry = (id: string) =>
      readSessionMessages(testDir, id)
        .filter((entry) => entry.role === 'assistant')
        .at(-1);

    const createWebSessionFromApi = async () =>
      (
        (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json()) as {
          sessionId: string;
        }
      ).sessionId;

    it('persists attachments, reloads them, and serves downloads', async () => {
      const id = await createWebSessionFromApi();
      const japanesePdf = join(testDir, 'レポート（最終版）、確認.pdf');
      const spacedPdf = join(testDir, 'my report (v2).pdf');
      const japaneseText = join(testDir, 'レポート（最終版）、確認.txt');
      writeFileSync(japanesePdf, 'japanese pdf bytes');
      writeFileSync(spacedPdf, 'spaced pdf bytes');
      writeFileSync(japaneseText, '確認用テキスト');
      const attachments = [
        realpathSync(japanesePdf),
        realpathSync(spacedPdf),
        realpathSync(japaneseText),
      ];
      runner.persistResults = true;
      runner.nextResult = '添付を用意しました';
      runner.nextAttachments = attachments;

      const done = await sendChat(id, 'ファイルを送って');
      const stored = latestAssistantEntry(id);

      expect(stored?.content).toMatchObject({
        result: '添付を用意しました',
        attachments,
      });
      expect(stored?.edited).toBeUndefined();
      expect(stored?.editedAt).toBeUndefined();
      expect(done?.data).not.toHaveProperty('attachments');

      const detail = (await (await fetch(`${baseUrl}/api/sessions/${id}`)).json()) as {
        messages: Array<{ role: string; content: string; attachments: string[] }>;
      };
      expect(detail.messages.at(-1)).toMatchObject({
        role: 'assistant',
        content: '添付を用意しました',
        attachments,
      });

      for (const file of attachments.slice(0, 2)) {
        const params = new URLSearchParams({ sessionId: id, path: file, mode: 'download' });
        const download = await fetch(`${baseUrl}/api/session-attachment?${params}`);
        expect(download.status).toBe(200);
        expect(download.headers.get('content-disposition')).toContain('attachment');
        expect(download.headers.get('content-disposition')).toContain(
          `filename*=UTF-8''${encodeURIComponent(basename(file))}`
        );
        expect(Buffer.from(await download.arrayBuffer())).toEqual(readFileSync(file));
      }

      const infoParams = new URLSearchParams({
        sessionId: id,
        path: attachments[2],
        mode: 'info',
      });
      const info = await fetch(`${baseUrl}/api/session-attachment?${infoParams}`);
      expect(info.status).toBe(200);
      expect(await info.json()).toMatchObject({ kind: 'text', text: '確認用テキスト' });

      const otherSession = await createWebSessionFromApi();
      const denied = await fetch(
        `${baseUrl}/api/session-attachment?${new URLSearchParams({
          sessionId: otherSession,
          path: attachments[0],
          mode: 'download',
        })}`
      );
      expect(denied.status).toBe(403);
    });

    it('leaves stored content unchanged without attachments and ignores failed attachments', async () => {
      const id = await createWebSessionFromApi();
      runner.persistResults = true;
      runner.nextResult = '添付なし';
      await sendChat(id, '通常応答');
      const plain = latestAssistantEntry(id);
      expect(plain?.content).toEqual({
        result: '添付なし',
        sessionId: `provider-${WEB_CHAT_CONTEXT_PREFIX}${id}`,
        failed: false,
      });

      runner.nextResult = '失敗応答';
      runner.nextFailed = true;
      runner.nextAttachments = [join(testDir, 'partial.pdf')];
      await sendChat(id, '失敗して');
      const failed = latestAssistantEntry(id);
      expect(failed?.content).toEqual({
        result: '失敗応答',
        sessionId: `provider-${WEB_CHAT_CONTEXT_PREFIX}${id}`,
        failed: true,
      });
      expect(readSessionMessages(testDir, id).every((entry) => !entry.edited)).toBe(true);
    });

    it('keeps the previous turn attachments and leaves the next turn unattached', async () => {
      const id = await createWebSessionFromApi();
      const first = join(testDir, 'first report.pdf');
      writeFileSync(first, 'first');
      runner.persistResults = true;
      runner.nextResult = 'first answer';
      runner.nextAttachments = [first];
      await sendChat(id, 'first turn');

      runner.nextResult = 'second answer';
      await sendChat(id, 'second turn');
      const assistants = readSessionMessages(testDir, id).filter(
        (entry) => entry.role === 'assistant'
      );
      expect(assistants[0].content).toMatchObject({ attachments: [first] });
      expect(assistants[1].content).not.toHaveProperty('attachments');
    });

    it('persists attachments returned by the scheduled Web runner', async () => {
      const attached = join(testDir, 'scheduled report.pdf');
      writeFileSync(attached, 'scheduled');
      runner.persistResults = true;
      runner.nextResult = '定期レポートです';
      runner.nextAttachments = [attached];
      const sessionsBefore = new Set(listAllSessions().map((session) => session.id));

      const returned = await scheduler.getAgentRunner('web')?.('週報を作って', '__new__', {
        id: 'web-attachment',
        type: 'cron',
        expression: '0 9 * * *',
        message: '週報を作って',
        channelId: '__new__',
        platform: 'web',
        createdAt: new Date().toISOString(),
        enabled: true,
      });

      expect(returned).toBe('定期レポートです');
      const created = listAllSessions().find(
        (session) => session.platform === 'web' && !sessionsBefore.has(session.id)
      );
      expect(created).toBeDefined();
      expect(latestAssistantEntry(created!.id)?.content).toMatchObject({
        result: '定期レポートです',
        attachments: [attached],
      });
      const detail = (await (await fetch(`${baseUrl}/api/sessions/${created!.id}`)).json()) as {
        messages: Array<{ role: string; attachments: string[] }>;
      };
      expect(detail.messages.at(-1)).toMatchObject({
        role: 'assistant',
        attachments: [attached],
      });
    });
  });

  it('stores terminal inbox suggestions for the session detail API', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    runner.persistResults = true;
    runner.nextResult =
      '回答本文\n<xangi_reply_suggestions>["そのまま進めて","詳細を教えて","別案を見せて"]</xangi_reply_suggestions>';

    const accepted = await fetch(`${baseUrl}/api/terminal/inbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, text: '次はどうする？', source: 'even-g2' }),
    });
    expect(accepted.status).toBe(202);

    const ctx = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;
    for (let i = 0; i < 50 && !runner.pending.has(ctx); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(runner.prompts.at(-1)).toContain('<xangi_reply_suggestions>');
    expect(runner.release(ctx)).toBe(true);

    let detail: {
      messages: Array<{ role: string; content: string; replySuggestions: string[] }>;
    } | null = null;
    for (let i = 0; i < 50; i++) {
      detail = await (await fetch(`${baseUrl}/api/sessions/${id}`)).json();
      if (detail.messages.some((message) => message.role === 'assistant')) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const assistant = detail?.messages.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe('回答本文');
    expect(assistant?.replySuggestions).toEqual(['そのまま進めて', '詳細を教えて', '別案を見せて']);
    // inbox handler は 202 返却後に非同期実行されるため、finally まで完了させる。
    await new Promise((r) => setTimeout(r, 20));
  });

  it('POST /api/chat allows two different sessions to stream concurrently', async () => {
    const a = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const b = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;

    const sendA = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: a, message: 'hello A' }),
    });
    const sendB = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: b, message: 'hello B' }),
    });

    // 両方が runner に到達するまで待つ
    for (let i = 0; i < 50 && runner.pending.size < 2; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(runner.pending.size).toBe(2);
    expect([...runner.pending.keys()].sort()).toEqual(
      [`${WEB_CHAT_CONTEXT_PREFIX}${a}`, `${WEB_CHAT_CONTEXT_PREFIX}${b}`].sort()
    );

    // 両方解放
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${a}`);
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${b}`);

    const [resA, resB] = await Promise.all([sendA, sendB]);
    const evA = await readSSEUntilDone(resA.body);
    const evB = await readSSEUntilDone(resB.body);
    expect(evA.events.find((e) => e.event === 'done')).toBeTruthy();
    expect(evB.events.find((e) => e.event === 'done')).toBeTruthy();
  });

  it('keeps the partial Web response in the transcript when stopped', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const ctx = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;
    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'hello' }),
    });
    for (let i = 0; i < 50 && !runner.pending.has(ctx); i++)
      await new Promise((r) => setTimeout(r, 20));
    expect(runner.emitText(ctx, '途中の回答')).toBe(true);
    logPrompt(testDir, id, 'hello');
    const stopped = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    });
    expect(stopped.ok).toBe(true);
    expect(readSessionMessages(testDir, id).at(-1)).toMatchObject({
      role: 'assistant',
      content: { result: expect.stringContaining('途中の回答') },
    });
    runner.nextError = new Error('Request cancelled by user');
    runner.release(ctx);
    await (await send).text();
  });

  it('POST /api/sessions/:id/stop destroys the runner but keeps the session', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const ctx = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;

    // 1 回 runStream を回して runner を pool に入れる
    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'hi' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    runner.release(ctx);
    const r1 = await send;
    await readSSEUntilDone(r1.body);

    // この時点で hasRunner=true
    expect(runner.hasRunner(ctx)).toBe(true);

    // /stop で destroy
    const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    });
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.stopped).toBe(true);

    // runner は破棄、セッション自体は残る
    expect(runner.destroyed.has(ctx)).toBe(true);
    expect(runner.hasRunner(ctx)).toBe(false);
    expect(getSessionEntry(id)).toBeDefined();
  });

  it('GET /api/sessions marks only a running turn as active', async () => {
    const a = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const b = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: a, message: 'hi' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }

    const runningList = await (await fetch(`${baseUrl}/api/sessions`)).json();
    const sa = runningList.sessions.find((s: { id: string }) => s.id === a);
    const sb = runningList.sessions.find((s: { id: string }) => s.id === b);
    expect(sa.isActive).toBe(true);
    expect(sb.isActive).toBe(false);

    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${a}`);
    await readSSEUntilDone((await send).body);

    const completedList = await (await fetch(`${baseUrl}/api/sessions`)).json();
    const completed = completedList.sessions.find((s: { id: string }) => s.id === a);
    expect(completed.isActive).toBe(false);
  });

  it('GET /api/sessions includes monitor source metadata', async () => {
    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      meta?: { processCwd?: string; workdir?: string; pid?: number };
    };

    expect(list.meta?.workdir).toBe(testDir);
    expect(list.meta?.processCwd).toBe(process.cwd());
    expect(typeof list.meta?.pid).toBe('number');
  });

  it('GET /api/sessions includes the durable progress card', async () => {
    const id = createSession('progress-channel', { platform: 'discord' });
    replaceSessionProgressCard(id, {
      plan: [
        { step: '調査', status: 'completed' },
        { step: '実装', status: 'in_progress' },
      ],
      note: 'Monitorで確認中',
    });

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; progressCard?: { note?: string; revision: number } }>;
    };

    expect(list.sessions.find((session) => session.id === id)?.progressCard).toMatchObject({
      revision: 1,
      note: 'Monitorで確認中',
    });
  });

  it('GET /api/sessions exposes whether provider context is resumable', async () => {
    const id = createSession('stateless-channel', {
      platform: 'discord',
      backend: 'workspace-search',
    });
    setProviderSessionId(
      id,
      'workspace-search:stateless-channel',
      'workspace-search',
      undefined,
      undefined,
      'stateless'
    );

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; sessionMode?: string }>;
    };

    expect(list.sessions.find((session) => session.id === id)?.sessionMode).toBe('stateless');
  });

  it('recognizes existing extension sessions that predate provider mode metadata', async () => {
    await installExtensionBackendFixture('legacy-extension-backend', 'Legacy extension backend');
    const id = createSession('legacy-stateless-channel', {
      platform: 'discord',
      backend: 'legacy-extension-backend',
    });

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; sessionMode?: string }>;
    };

    expect(list.sessions.find((session) => session.id === id)?.sessionMode).toBe('stateless');
  });

  it('serves the React shell and exposes inter-chat state through config', async () => {
    const config = (await (await fetch(`${baseUrl}/api/config`)).json()) as {
      allowedBackends?: string[];
      uploadMaxBytes?: number;
      instanceCliCommand?: string;
      completionShowElapsed?: boolean;
    };
    const html = await (await fetch(baseUrl)).text();
    const stylesheetPath = html.match(/href="([^"]+\.css)"/)?.[1];

    expect(config.allowedBackends).toEqual(['claude-code', 'codex']);
    expect(config.uploadMaxBytes).toBe(64 * 1024 * 1024);
    expect(config.instanceCliCommand).toMatch(/^'.*\/bin\/xangi'$/);
    expect(config.completionShowElapsed).toBe(true);
    expect(html).toContain('<div id="root"><div role="status">読み込み中…</div></div>');
    expect(html).toContain('/app/assets/');
    expect(html).toContain('viewport-fit=cover');
    expect(stylesheetPath).toBeTruthy();

    const stylesheet = await (await fetch(`${baseUrl}${stylesheetPath}`)).text();
    expect(stylesheet).toContain('safe-area-inset-top');
    expect(stylesheet).toContain('safe-area-inset-right');
    expect(stylesheet).toContain('safe-area-inset-bottom');
    expect(stylesheet).toContain('safe-area-inset-left');
    expect(stylesheet).toContain('(max-width:768px),(max-height:500px) and (hover:none)');

    const sourceStylesheet = readFileSync(
      join(process.cwd(), 'web-ui', 'src', 'styles.css'),
      'utf8'
    );
    const chatSource = readFileSync(join(process.cwd(), 'web-ui', 'src', 'Chat.tsx'), 'utf8');
    const confirmDialogSource = readFileSync(
      join(process.cwd(), 'web-ui', 'src', 'ConfirmDialog.tsx'),
      'utf8'
    );
    const workspaceSource = readFileSync(
      join(process.cwd(), 'web-ui', 'src', 'Workspace.tsx'),
      'utf8'
    );
    expect(sourceStylesheet).toMatch(
      /\.app-shell\s*\{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)/s
    );
    expect(sourceStylesheet).toMatch(
      /\.sidebar\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/s
    );
    expect(sourceStylesheet).toMatch(
      /\.session-list\s*\{[^}]*flex:\s*0 0 auto[^}]*overflow:\s*visible/s
    );
    expect(sourceStylesheet).toMatch(
      /\.app-shell\.sidebar-collapsed\s*\{[^}]*grid-template-columns:\s*0 minmax\(0,\s*1fr\)/s
    );
    expect(sourceStylesheet).toMatch(
      /\.pane-complete,\s*\.pane-external-chat\s*\{[^}]*display:\s*inline-flex[^}]*align-items:\s*center[^}]*justify-content:\s*center[^}]*line-height:\s*1/s
    );
    expect(sourceStylesheet).toMatch(
      /@media \(max-width: 768px\), \(max-height: 500px\) and \(hover: none\)[\s\S]*?\.pane-complete,\s*\.pane-external-chat,[\s\S]*?min-height:\s*44px/
    );
    expect(sourceStylesheet).toMatch(
      /input\[type='datetime-local'\]\s*\{[^}]*padding-inline:\s*0[^}]*text-indent:\s*10px/s
    );
    expect(sourceStylesheet).toMatch(/\.session-project-tag\s*\{/);
    expect(sourceStylesheet).toMatch(/\.workspace\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/s);
    expect(sourceStylesheet).toMatch(
      /\.workspace-file-controls select,\s*\.workspace-file-controls button\s*\{[^}]*font-weight:\s*400/s
    );
    expect(sourceStylesheet).toMatch(
      /\.pane\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)[^}]*overflow:\s*hidden/s
    );
    expect(sourceStylesheet).toMatch(
      /\.pane-title\s*\{[^}]*width:\s*0[^}]*min-width:\s*0[^}]*flex:\s*1 1 0/s
    );
    expect(sourceStylesheet).toMatch(
      /\.pane-tabs > span > button:first-child\s*\{[^}]*width:\s*0[^}]*min-width:\s*0[^}]*flex:\s*1 1 0/s
    );
    expect(sourceStylesheet).toMatch(
      /\.pane-tabs > span > button:last-child\s*\{[^}]*z-index:\s*1[^}]*flex:\s*0 0 28px/s
    );
    expect(sourceStylesheet).toMatch(
      /\.panes-toolbar\s*\{[^}]*min-height:\s*40px[^}]*padding-top:\s*1px[^}]*padding-bottom:\s*1px/s
    );
    expect(sourceStylesheet).toMatch(
      /\.pane-tabs\s*\{[^}]*display:\s*flex[^}]*overflow-x:\s*auto[^}]*padding-top:\s*1px[^}]*padding-bottom:\s*1px[^}]*scrollbar-width:\s*none/s
    );
    expect(sourceStylesheet).toMatch(/\.pane-tabs::\-webkit-scrollbar\s*\{[^}]*display:\s*none/s);
    expect(sourceStylesheet).toMatch(/\.pane-tabs button\s*\{[^}]*min-height:\s*36px/s);
    expect(sourceStylesheet).toMatch(
      /\.add-pane\s*\{[^}]*min-height:\s*36px[^}]*padding:\s*4px 8px/s
    );
    expect(chatSource).toMatch(
      /<header className="panes-toolbar">[\s\S]*className="add-pane"[\s\S]*<\/header>[\s\S]*<div className="pane-tabs" role="tablist">/
    );
    expect(sourceStylesheet).toMatch(/\.session-copy strong\s*\{[^}]*font-weight:\s*500/s);
    expect(sourceStylesheet).toMatch(
      /\.session-row\.current \.session-copy strong\s*\{[^}]*font-weight:\s*600/s
    );
    expect(sourceStylesheet).toMatch(
      /@media \(max-width: 900px\)[\s\S]*grid-auto-rows:\s*minmax\(260px,\s*1fr\)[\s\S]*overflow-y:\s*auto/
    );
    expect(sourceStylesheet).toMatch(
      /\.code-block > pre code\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/s
    );
    expect(sourceStylesheet).toMatch(
      /\.code-block > pre code\[class\*='language-'\]\s*\{[^}]*white-space:\s*pre[^}]*overflow-wrap:\s*normal/s
    );
    expect(sourceStylesheet).toMatch(/\.plain-message\s*\{[^}]*white-space:\s*pre-wrap/s);
    expect(sourceStylesheet).toMatch(/\.markdown-message\s*\{[^}]*white-space:\s*normal/s);
    expect(chatSource).toMatch(/content=\{promptDisplay\.content\}\s+markdown\s*\/>/);
    expect(chatSource).toContain('<MessageContent content={remoteEcho.text} markdown />');
    expect(chatSource).toContain('copyText(promptDisplay.content)');
    expect(sourceStylesheet).toMatch(
      /\.message\.user \.markdown-message\s*\{[^}]*margin-left:\s*auto/s
    );
    expect(chatSource).toMatch(
      /if \(activeRef\.current\) \{\s*requestAnimationFrame\(\(\) => draftRef\.current\?\.focus\(\)\);\s*\}/
    );
    expect(chatSource).toContain('会話を読み込み中…');
    expect(chatSource).toMatch(
      /detail\s*&&\s*detail\.messages\.length === 0\s*&&\s*!detail\.hasMore\s*&&\s*!liveTurn\.visible\s*&&\s*!showRemoteEcho[\s\S]*まだメッセージがありません/
    );
    expect(chatSource).toContain("if (activeProjectId) params.set('projectId', activeProjectId)");
    expect(chatSource).toContain('projectId={activeProjectId || undefined}');
    expect(chatSource).toContain('agentId: projectId ? undefined : selectedAgentId');
    expect(chatSource).toContain('session-project-tag');
    expect(chatSource).toContain('<SidebarProjects');
    expect(chatSource).toContain('className="project-view"');
    expect(chatSource).toContain('新規プロジェクト');
    expect(chatSource).not.toContain('href="/settings#workspaces"');
    expect(chatSource).toContain('href="/settings#agents"');
    const settingsSource = readFileSync(join(process.cwd(), 'web-ui/src/Settings.tsx'), 'utf8');
    expect(settingsSource).toContain('ディレクトリとファイルは削除しません');
    expect(chatSource.match(/className="notice" role="status"/g)).toHaveLength(2);
    expect(chatSource).toContain('Projectへ移動');
    const agentSource = readFileSync(join(process.cwd(), 'web-ui/src/AgentSettings.tsx'), 'utf8');
    expect(agentSource).toContain('使用するAI');
    expect(chatSource).toContain('project-context-chip');
    expect(sourceStylesheet).toMatch(/\.project-model-settings\s*\{/);
    expect(sourceStylesheet).toMatch(/\.pane-backend-badge\s*\{/);
    expect(chatSource).not.toContain('Project内の会話');
    expect(chatSource).toContain('className="sidebar-footer"');
    expect(sourceStylesheet).toMatch(/\.project-view-list\s*\{/);
    expect(chatSource).toContain('SIDEBAR_COLLAPSED_KEY');
    expect(chatSource).toContain('new ResizeObserver(scrollToBottom)');
    expect(chatSource).toContain(
      'mutationObserver?.observe(viewport, { childList: true, subtree: !resizeObserver })'
    );
    expect(sourceStylesheet).toMatch(
      /@media \(max-width: 768px\)[\s\S]*\.workspace-markdown-preview\s*\{[^}]*font-size:\s*var\(--xangi-font-reading\)/s
    );
    expect(sourceStylesheet).toMatch(
      /@media \(max-width: 768px\)[\s\S]*\.workspace-editor-tabs button\s*\{[^}]*min-height:\s*32px[^}]*font-size:\s*var\(--xangi-font-ui\)/s
    );
    expect(sourceStylesheet).toMatch(
      /\.workspace-browser-shell\s*\{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)/s
    );
    expect(sourceStylesheet).toMatch(/\.workspace-file-panel\s*\{[^}]*overflow-y:\s*auto/s);
    expect(sourceStylesheet).not.toMatch(/\.workspace-browser-header\s*\{/);
    expect(sourceStylesheet).not.toMatch(/\.workspace-file-panel-title\s*\{/);
    expect(workspaceSource).not.toContain('className="workspace-browser-header"');
    expect(workspaceSource).not.toContain('className="workspace-file-panel-title"');
    expect(workspaceSource).toMatch(
      /className="workspace-editor-actions"[\s\S]*visibleSaveState !== 'idle'[\s\S]*workspace-save-status/
    );
    expect(chatSource).toContain('<SessionDeleteDialog');
    expect(chatSource).toContain('<ConfirmDialog');
    expect(confirmDialogSource).toContain('dialog.showModal()');
    expect(chatSource).not.toContain("window.confirm('このセッションを削除しますか？')");
    expect(sourceStylesheet).toMatch(
      /\.confirm-dialog-actions button,\s*\.session-project-dialog-actions button\s*\{[^}]*min-height:\s*44px/s
    );
  });

  it('GET /api/sessions returns at most the latest 100 sessions', async () => {
    for (let i = 0; i < 105; i++) {
      createSession(`web-chat:limit-${i}`, {
        platform: 'web',
        title: `limit session ${i}`,
      });
    }

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string }>;
      meta: { limit: number };
    };
    expect(list.sessions).toHaveLength(100);
    expect(list.meta.limit).toBe(100);
    expect(list.meta.total).toBe(105);
    expect(list.meta.hasMore).toBe(true);
    expect(list.meta.nextOffset).toBe(100);
  });

  it('reads conversation origins only for the requested page, including filtered pages', async () => {
    for (let i = 0; i < 12; i++) {
      const id = createSession(`discord:origin-${i}`, {
        platform: 'discord',
        title: `origin page ${i}`,
      });
      logPrompt(
        testDir,
        id,
        `[チャンネル: #channel-${i} (ID: ${i}) / thread: topic-${i} (ID: thread-${i})]\nhello`
      );
    }
    const originSpy = vi.spyOn(sessionTitle, 'deriveSessionOrigin');
    try {
      for (const query of ['limit=2', 'limit=2&offset=2', 'limit=2&q=origin%20page%201']) {
        originSpy.mockClear();
        const response = await fetch(`${baseUrl}/api/sessions?${query}`);
        expect(response.status).toBe(200);
        const data = await response.json();
        expect(data.sessions).toHaveLength(2);
        expect(originSpy).toHaveBeenCalledTimes(2);
        for (const session of data.sessions) {
          const index = session.title.split(' ').at(-1);
          expect(session.origin).toEqual({
            channelName: `channel-${index}`,
            channelId: index,
            threadName: `topic-${index}`,
            threadId: `thread-${index}`,
          });
          expect(originSpy).toHaveBeenCalledWith(testDir, session.id);
        }
      }
    } finally {
      originSpy.mockRestore();
    }
  });

  it('GET /api/sessions pages and searches the complete session catalog', async () => {
    for (let i = 0; i < 7; i++) {
      createSession(`web-chat:page-${i}`, {
        platform: 'web',
        title: `pagination needle ${i}`,
      });
    }
    createSession('web-chat:other', {
      platform: 'web',
      title: 'unrelated session',
    });

    const first = (await (
      await fetch(`${baseUrl}/api/sessions?q=pagination%20needle&limit=3`)
    ).json()) as {
      sessions: Array<{ id: string }>;
      meta: { total: number; hasMore: boolean; nextOffset: number | null };
    };
    const second = (await (
      await fetch(`${baseUrl}/api/sessions?q=pagination%20needle&limit=3&offset=3`)
    ).json()) as {
      sessions: Array<{ id: string }>;
      meta: { total: number; hasMore: boolean; nextOffset: number | null };
    };
    const last = (await (
      await fetch(`${baseUrl}/api/sessions?q=pagination%20needle&limit=3&offset=6`)
    ).json()) as {
      sessions: Array<{ id: string }>;
      meta: { total: number; hasMore: boolean; nextOffset: number | null };
    };

    expect(first.sessions).toHaveLength(3);
    expect(first.meta).toMatchObject({ total: 7, hasMore: true, nextOffset: 3 });
    expect(second.sessions).toHaveLength(3);
    expect(second.meta).toMatchObject({ total: 7, hasMore: true, nextOffset: 6 });
    expect(last.sessions).toHaveLength(1);
    expect(last.meta).toMatchObject({ total: 7, hasMore: false, nextOffset: null });
    expect(
      new Set(
        [...first.sessions, ...second.sessions, ...last.sessions].map((session) => session.id)
      ).size
    ).toBe(7);
  });

  it('GET /api/sessions cursor stays stable when a newer session is added', async () => {
    for (let i = 0; i < 3; i++) {
      createSession(`web-chat:stable-${i}`, {
        platform: 'web',
        title: `stable cursor ${i}`,
      });
    }
    const first = (await (
      await fetch(`${baseUrl}/api/sessions?q=stable%20cursor&limit=2`)
    ).json()) as {
      sessions: Array<{ id: string }>;
      meta: { nextCursor: string };
    };

    await new Promise((resolve) => setTimeout(resolve, 5));
    createSession('web-chat:stable-new', {
      platform: 'web',
      title: 'stable cursor newly added',
    });
    const second = (await (
      await fetch(
        `${baseUrl}/api/sessions?q=stable%20cursor&limit=2&cursor=${encodeURIComponent(
          first.meta.nextCursor
        )}`
      )
    ).json()) as { sessions: Array<{ id: string; title: string }> };

    expect(second.sessions).toHaveLength(1);
    expect(second.sessions[0]?.title).not.toBe('stable cursor newly added');
    expect(first.sessions.some((session) => session.id === second.sessions[0]?.id)).toBe(false);
  });

  it('GET /api/sessions keeps a running session visible outside the latest 100', async () => {
    const oldId = createSession('old-running-channel', {
      platform: 'discord',
      title: 'old but running',
    });
    for (let i = 0; i < 105; i++) {
      createSession(`newer-channel-${i}`, {
        platform: 'discord',
        title: `newer session ${i}`,
      });
    }
    startActivity({
      threadId: 'discord:old-running-channel',
      turnId: 'old-running-turn',
      platform: 'discord',
      userText: 'still running',
    });

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; isActive: boolean }>;
    };
    expect(list.sessions).toHaveLength(100);
    expect(list.sessions.find((session) => session.id === oldId)?.isActive).toBe(true);
  });

  it('GET /api/sessions/:id returns only the latest 50 messages', async () => {
    const id = createSession('web-chat:message-limit', {
      platform: 'web',
      title: 'message limit',
    });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    writeFileSync(
      join(logsDir, `${id}.jsonl`),
      Array.from({ length: 60 }, (_, index) =>
        JSON.stringify({
          id: `m${index}`,
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: `message ${index}`,
          createdAt: new Date(2026, 0, 1, 0, 0, index).toISOString(),
          platformMessageId: index === 10 ? 'platform-message-10' : undefined,
        })
      ).join('\n') + '\n'
    );

    const detail = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}`)
    ).json()) as {
      messages: Array<{ content: string; platformMessageId?: string }>;
      hasMore: boolean;
      nextBefore: number | null;
    };
    expect(detail.messages).toHaveLength(50);
    expect(detail.messages[0]?.content).toBe('message 10');
    expect(detail.messages[0]?.platformMessageId).toBe('platform-message-10');
    expect(detail.messages.at(-1)?.content).toBe('message 59');
    expect(detail.hasMore).toBe(true);
    expect(detail.nextBefore).toBe(50);

    const newest = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}?limit=20`)
    ).json()) as {
      messages: Array<{ content: string }>;
      hasMore: boolean;
      nextBefore: number | null;
    };
    const middle = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}?limit=20&before=20`)
    ).json()) as typeof newest;
    const oldest = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}?limit=20&before=40`)
    ).json()) as typeof newest;

    expect(newest.messages.map((message) => message.content)).toEqual(
      Array.from({ length: 20 }, (_, index) => `message ${index + 40}`)
    );
    expect(newest).toMatchObject({ hasMore: true, nextBefore: 20 });
    expect(middle.messages.map((message) => message.content)).toEqual(
      Array.from({ length: 20 }, (_, index) => `message ${index + 20}`)
    );
    expect(middle).toMatchObject({ hasMore: true, nextBefore: 40 });
    expect(oldest.messages.map((message) => message.content)).toEqual(
      Array.from({ length: 20 }, (_, index) => `message ${index}`)
    );
    expect(oldest).toMatchObject({ hasMore: false, nextBefore: null });
  });

  it('GET /api/sessions/:id renders Slack emoji aliases for Web display', async () => {
    const id = createSession('slack-channel:emoji-thread', {
      platform: 'slack',
      title: 'Slack emoji',
    });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    writeFileSync(
      join(logsDir, `${id}.jsonl`),
      `${JSON.stringify({
        id: 'a1',
        role: 'assistant',
        content: 'こんにちは :dolphin: `:smile:` :custom_team_emoji:',
        createdAt: '2026-08-31T06:10:00.000Z',
      })}\n`
    );

    const detail = await (await fetch(`${baseUrl}/api/sessions/${id}`)).json();
    expect(detail.messages[0].content).toBe('こんにちは 🐬 `:smile:` :custom_team_emoji:');
  });

  it('GET /api/sessions/:id exposes the active turn for stream recovery', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'keep running after disconnect' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const detail = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}?cursor=tail`)
    ).json()) as {
      isActive: boolean;
      activity?: { active: boolean; threadId: string; turnId: string };
    };
    expect(detail.isActive).toBe(true);
    expect(detail.activity).toMatchObject({ active: true, threadId: `web:${id}` });
    expect(detail.activity?.turnId).toMatch(/^web-msg-/);

    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${id}`);
    await readSSEUntilDone((await send).body);
  });

  it('GET /api/sessions/:id cursor does not shift when a message is appended', async () => {
    const id = createSession('web-chat:stable-messages', {
      platform: 'web',
      title: 'stable messages',
    });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    const logPath = join(logsDir, `${id}.jsonl`);
    const entry = (index: number) =>
      JSON.stringify({
        id: `stable-m${index}`,
        role: 'user',
        content: `stable message ${index}`,
        createdAt: new Date(2026, 0, 1, 0, 0, index).toISOString(),
      });
    writeFileSync(logPath, Array.from({ length: 6 }, (_, index) => entry(index)).join('\n') + '\n');

    const first = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}?limit=2&cursor=tail`)
    ).json()) as {
      messages: Array<{ id: string }>;
      nextCursor: number;
    };
    appendFileSync(logPath, entry(6) + '\n');
    const second = (await (
      await fetch(
        `${baseUrl}/api/sessions/${encodeURIComponent(id)}?limit=2&cursor=${first.nextCursor}`
      )
    ).json()) as typeof first;

    expect(first.messages.map((message) => message.id)).toEqual(['stable-m4', 'stable-m5']);
    expect(second.messages.map((message) => message.id)).toEqual(['stable-m2', 'stable-m3']);
  });

  it('streams complete monitor membership then shares changed rows and removals across clients', async () => {
    const ids = Array.from({ length: 105 }, (_, i) =>
      createSession('web-chat:delta-' + i, { platform: 'web', title: 'row-' + i })
    );
    const abort = new AbortController();
    try {
      const readers = await Promise.all(
        [1, 2].map(async () => {
          const response = await fetch(`${baseUrl}/api/sessions/stream?mode=changes`, {
            signal: abort.signal,
          });
          return response.body!.getReader();
        })
      );
      const readEvent = (name: string) =>
        Promise.all(
          readers.map(async (reader) => {
            const frame = await readStreamUntil(reader, (text) => text.includes('\n\n'));
            expect(frame).toContain(`event: ${name}`);
            return JSON.parse(frame.split('data: ')[1].split('\n')[0]);
          })
        );
      for (const snapshot of await readEvent('sessions')) {
        expect(snapshot.sessions).toHaveLength(105);
      }
      updateSessionTitle(ids[0], 'changed only');
      for (const changes of await readEvent('session_changes')) {
        expect(changes.upsert).toHaveLength(1);
        expect(changes.upsert[0]).toMatchObject({ id: ids[0], title: 'changed only' });
      }
      removeSession(ids[0]);
      for (const changes of await readEvent('session_changes')) {
        expect(changes.removed).toEqual([ids[0]]);
      }
    } finally {
      abort.abort();
    }
  });

  it('streams a completed Discord turn becoming idle when reply delivery releases the reservation', async () => {
    const key = 'discord-reply-delivery';
    const id = createSession(key, { platform: 'discord' });
    const release = reserveConversation(key)!;
    const activity = {
      threadId: `discord:${key}`,
      turnId: 'completed-turn',
      platform: 'discord' as const,
    };
    startActivity(activity);
    completeActivity(activity);
    const abort = new AbortController();
    try {
      const response = await fetch(`${baseUrl}/api/sessions/stream?mode=changes`, {
        signal: abort.signal,
      });
      const reader = response.body!.getReader();
      const initial = await readStreamUntil(reader, (text) => text.includes('\n\n'));
      expect(JSON.parse(initial.split('data: ')[1].split('\n')[0]).sessions).toEqual([
        expect.objectContaining({
          id,
          isActive: true,
          activity: expect.objectContaining({ state: 'complete' }),
        }),
      ]);

      release();
      const frame = await readStreamUntil(reader, (text) => text.includes('\n\n'));
      expect(frame).toContain('event: session_changes');
      expect(JSON.parse(frame.split('data: ')[1].split('\n')[0]).upsert).toEqual([
        expect.objectContaining({ id, isActive: false, lifecycle: 'open' }),
      ]);
    } finally {
      release();
      abort.abort();
    }
  });

  it('GET /api/sessions/stream sends an initial snapshot without polling', async () => {
    const id = createSession('web-chat:sse', { platform: 'web', title: 'SSE session' });
    const response = await fetch(`${baseUrl}/api/sessions/stream`);
    const reader = response.body?.getReader();
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const chunk = await reader?.read();
    const text = new TextDecoder().decode(chunk?.value);
    expect(text).toContain('event: sessions');
    expect(text).toContain('SSE session');

    await fetch(`${baseUrl}/api/sessions`, { method: 'POST' });
    const invalidationChunk = await reader?.read();
    const invalidationText = new TextDecoder().decode(invalidationChunk?.value);
    expect(invalidationText).toContain('event: sessions');

    events.turnStarted({
      threadId: `web:${id}`,
      turnId: 'web-sse-turn',
      platform: 'web',
      userText: 'SSE update',
    });
    const activityChunk = await reader?.read();
    const activityText = new TextDecoder().decode(activityChunk?.value);
    expect(activityText).toContain('event: activity');
    expect(activityText).toContain('SSE update');

    const activityContext = {
      threadId: `web:${id}`,
      turnId: 'web-sse-activity',
      platform: 'web' as const,
    };
    startActivity(activityContext);
    updateActivityTool(activityContext, 'test_tool', { q: 'live monitor' });
    const snapshotChunk = await reader?.read();
    const snapshotText = new TextDecoder().decode(snapshotChunk?.value);
    expect(snapshotText).toContain('event: activity_snapshot');
    expect(snapshotText).toContain('test_tool');
    await reader?.cancel();
  });

  it('coalesces session update bursts and shares snapshots only across matching stream filters', async () => {
    const id = createSession('discord:snapshot-burst', { platform: 'discord', title: 'before' });
    const readers = await Promise.all(
      ['', '', '?agentId=another-agent'].map(async (query) => {
        const response = await fetch(`${baseUrl}/api/sessions/stream${query}`);
        const reader = response.body!.getReader();
        await reader.read();
        return reader;
      })
    );
    const originSpy = vi.spyOn(sessionTitle, 'deriveSessionOrigin');
    try {
      for (let i = 0; i < 10; i++) updateSessionTitle(id, `burst-${i}`);
      const frames = await Promise.all(
        readers.map(async (reader) => {
          const chunk = await reader.read();
          return new TextDecoder().decode(chunk.value);
        })
      );
      expect(frames[0]).toContain('burst-9');
      expect(frames[0].match(/event: sessions/g)).toHaveLength(1);
      expect(frames[1]).toBe(frames[0]);
      expect(frames[2]).not.toContain(id);
      expect(originSpy).toHaveBeenCalledTimes(1);

      originSpy.mockClear();
      updateSessionTitle(id, 'next-burst');
      const next = await readers[0].read();
      expect(new TextDecoder().decode(next.value)).toContain('next-burst');
      expect(originSpy).toHaveBeenCalledTimes(1);
    } finally {
      originSpy.mockRestore();
      await Promise.all(readers.map((reader) => reader.cancel()));
    }
  });

  it('defers snapshot work for a backpressured stream and sends the latest state on drain', async () => {
    const id = createSession('discord:slow-snapshot', { platform: 'discord', title: 'before' });
    const responsePromise = new Promise<import('http').ServerResponse>((resolve) => {
      webServer.once('request', (_request, response) => resolve(response));
    });
    const stream = await fetch(`${baseUrl}/api/sessions/stream`);
    const response = await responsePromise;
    const reader = stream.body!.getReader();
    await reader.read();
    const write = response.write.bind(response);
    const writeSpy = vi
      .spyOn(response, 'write')
      .mockImplementation((...args: Parameters<typeof response.write>) => {
        write(...args);
        return false;
      });
    const originSpy = vi.spyOn(sessionTitle, 'deriveSessionOrigin');
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    try {
      updateSessionTitle(id, 'fills-buffer');
      await flush();
      await reader.read();
      expect(originSpy).toHaveBeenCalledTimes(1);
      originSpy.mockClear();
      for (let i = 0; i < 3; i++) {
        updateSessionTitle(id, `blocked-${i}`);
        await flush();
      }
      expect(originSpy).not.toHaveBeenCalled();
      writeSpy.mockRestore();
      response.emit('drain');
      const latest = await reader.read();
      expect(new TextDecoder().decode(latest.value)).toContain('blocked-2');
      expect(originSpy).toHaveBeenCalledTimes(1);
    } finally {
      writeSpy.mockRestore();
      originSpy.mockRestore();
      await reader.cancel();
    }
  });

  it('GET /api/sessions/stream publishes title and message count after chat completion', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const stream = await fetch(`${baseUrl}/api/sessions/stream`);
    const reader = stream.body!.getReader();
    await reader.read();

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'snapshot title' }),
    });
    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${id}`);
    await readSSEUntilDone((await send).body);

    const updates = await readStreamUntil(
      reader,
      (text) =>
        text.includes('event: sessions') &&
        text.includes('snapshot title') &&
        text.includes('"messageCount":1')
    );
    expect(updates).toContain(`"id":"${id}"`);
    await reader.cancel();
  });

  it.each(['reject', 'resolve'])(
    'persists and streams an interrupted assistant response during shutdown before runner %s',
    async (outcome) => {
      const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
        .sessionId as string;
      const responsePromise = fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appSessionId: id, message: 'restart now' }),
      });

      for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(runner.emitText(`${WEB_CHAT_CONTEXT_PREFIX}${id}`, '途中までの回答')).toBe(true);
      logPrompt(testDir, id, 'restart now');

      await finalizeActiveStreams();

      const response = await responsePromise;
      const messages = readSessionMessages(testDir, id);
      expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);
      expect(messages[1]?.content).toEqual({
        result: '途中までの回答\n\n⏸ プロセス再起動により中断されました',
      });
      expect(messages[1]?.platformMessageId).toBeUndefined();

      const reader = response.body!.getReader();
      const streamed = await readStreamUntil(
        reader,
        (text) =>
          text.includes('event: done') && text.includes('プロセス再起動により中断されました')
      );
      expect(streamed).toContain('"replySuggestions":[]');
      if (outcome === 'reject') runner.nextError = new Error('Runner is shutting down');
      expect(runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${id}`)).toBe(true);
      let trailing = '';
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        trailing += new TextDecoder().decode(chunk.value);
      }
      expect(trailing).toBe('');
      expect(readSessionMessages(testDir, id)).toEqual(messages);
    }
  );

  it.each(['Runner is shutting down', 'Request cancelled by user'])(
    'still streams ordinary runner errors without a shutdown finalizer: %s',
    async (message) => {
      const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
        .sessionId as string;
      const responsePromise = fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appSessionId: id, message: 'fail now' }),
      });
      await vi.waitFor(() => expect(runner.pending.size).toBe(1));
      runner.nextError = new Error(message);
      expect(runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${id}`)).toBe(true);
      const streamed = await (await responsePromise).text();
      expect(streamed).toContain('event: error');
      expect(streamed).toContain(message);
      expect(streamed).not.toContain('プロセス再起動により中断されました');
    }
  );

  it('GET /api/sessions/:id separates uploaded file paths from user display text', async () => {
    const id = createSession('web-chat:attachment-display', {
      platform: 'web',
      title: 'Attachment display',
    });
    const logsDir = join(testDir, 'logs', 'sessions');
    const uploadDir = join(testDir, 'tmp', 'web-uploads');
    const receivedAttachmentDir = join(testDir, '.xangi', 'media', 'attachments');
    mkdirSync(logsDir, { recursive: true });
    mkdirSync(uploadDir, { recursive: true });
    mkdirSync(receivedAttachmentDir, { recursive: true });
    const imagePath = join(uploadDir, 'image.png');
    const reportPath = join(uploadDir, 'report.pdf');
    const receivedImagePath = join(receivedAttachmentDir, 'discord-image.png');
    writeFileSync(imagePath, 'image');
    writeFileSync(reportPath, 'report');
    writeFileSync(receivedImagePath, 'discord image');
    appendFileSync(
      join(logsDir, `${id}.jsonl`),
      JSON.stringify({
        id: 'attachment-message',
        role: 'user',
        content: [
          '<prefetched-history platform="Web">',
          '[添付ファイル] /private/old-secret.png',
          '</prefetched-history>',
          '画像を見てください',
          `[Attachment] ${imagePath}`,
          `[添付ファイル] ${reportPath}`,
          '[Attachment] /private/outside.pdf',
          '[添付ファイル]',
          `  - ${receivedImagePath}`,
          '  - /private/outside-image.png',
        ].join('\n'),
        createdAt: new Date().toISOString(),
      }) + '\n'
    );

    const detail = (await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}`)
    ).json()) as {
      messages: Array<{ content: string; attachments: string[] }>;
    };
    expect(detail.messages[0]).toMatchObject({
      content: '画像を見てください',
      attachments: [imagePath, reportPath, receivedImagePath],
    });

    const receivedImage = await fetch(
      `${baseUrl}/api/workspace-file?path=${encodeURIComponent(receivedImagePath)}`
    );
    expect(receivedImage.status).toBe(200);
    expect(receivedImage.headers.get('content-type')).toBe('image/png');
    expect(receivedImage.headers.get('accept-ranges')).toBe('bytes');

    const ranged = await fetch(
      `${baseUrl}/api/workspace-file?path=${encodeURIComponent(receivedImagePath)}`,
      { headers: { Range: 'bytes=2-5' } }
    );
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe('bytes 2-5/13');
    expect(ranged.headers.get('content-length')).toBe('4');
    expect(await ranged.text()).toBe('scor');

    const unsatisfiable = await fetch(
      `${baseUrl}/api/workspace-file?path=${encodeURIComponent(receivedImagePath)}`,
      { headers: { Range: 'bytes=99-100' } }
    );
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('content-range')).toBe('bytes */13');
  });

  it('POST /api/upload interprets the configured limit as MiB', async () => {
    const previous = process.env.WEB_CHAT_UPLOAD_MAX_MB;
    process.env.WEB_CHAT_UPLOAD_MAX_MB = '1';
    try {
      const form = new FormData();
      form.append('file', new Blob(['x'.repeat(1024 * 1024)]), 'large.txt');
      const response = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form });
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({
        error: 'Upload too large',
        maxBytes: 1024 * 1024,
      });
    } finally {
      if (previous === undefined) delete process.env.WEB_CHAT_UPLOAD_MAX_MB;
      else process.env.WEB_CHAT_UPLOAD_MAX_MB = previous;
    }
  });

  it('previews startup Web uploads in an alternate workspace and rejects other sessions', async () => {
    const alternate = join(testDir, 'alternate');
    mkdirSync(alternate);
    const sessionId = createWebSession({ workspacePath: alternate });
    const form = new FormData();
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64'
    );
    form.append('file', new Blob([bytes], { type: 'image/png' }), 'pixel.png');
    const uploaded = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form });
    expect(uploaded.status).toBe(200);
    const { files } = await uploaded.json();
    const file = files[0].path;
    logPrompt(testDir, sessionId, `画像を確認して\n[Attachment] ${file}`);
    const params = new URLSearchParams({ sessionId, path: file });
    for (let reload = 0; reload < 2; reload++) {
      const detail = await (await fetch(`${baseUrl}/api/sessions/${sessionId}`)).json();
      expect(detail.messages[0].attachments).toEqual([file]);
      const info = await fetch(`${baseUrl}/api/session-attachment?${params}&mode=info`);
      expect(info.status).toBe(200);
      expect(await info.json()).toMatchObject({ kind: 'image' });
      for (const mode of ['raw', 'download']) {
        const response = await fetch(`${baseUrl}/api/session-attachment?${params}&mode=${mode}`);
        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      }
    }
    const otherSession = createWebSession({ workspacePath: alternate });
    for (const mode of ['info', 'raw', 'download']) {
      const denied = await fetch(
        `${baseUrl}/api/session-attachment?${new URLSearchParams({ sessionId: otherSession, path: file, mode })}`
      );
      expect(denied.status).toBe(403);
    }
  });

  it('serves uploaded MOV previews as QuickTime video and supports byte ranges', async () => {
    const sessionId = createWebSession();
    const bytes = Buffer.from('fixture MOV payload');
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'video/quicktime' }), 'clip.mov');
    const uploaded = await fetch(`${baseUrl}/api/upload`, { method: 'POST', body: form });
    expect(uploaded.status).toBe(200);
    const { files } = await uploaded.json();
    const file = files[0].path;
    logPrompt(testDir, sessionId, `動画を確認して\n[Attachment] ${file}`);

    const params = new URLSearchParams({ sessionId, path: file });
    const info = await fetch(`${baseUrl}/api/session-attachment?${params}&mode=info`);
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({ kind: 'video' });

    const preview = await fetch(`${baseUrl}/api/session-attachment?${params}&mode=raw`, {
      headers: { Range: 'bytes=0-6' },
    });
    expect(preview.status).toBe(206);
    expect(preview.headers.get('content-type')).toBe('video/quicktime');
    expect(preview.headers.get('content-range')).toBe(`bytes 0-6/${bytes.length}`);
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(bytes.subarray(0, 7));

    const download = await fetch(`${baseUrl}/api/session-attachment?${params}&mode=download`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain('attachment');
    expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
  });

  it('serves only declared session documents and keeps downloads available', async () => {
    const sessionId = createWebSession();
    const file = join(testDir, 'attachment.txt');
    writeFileSync(file, 'transcript <script>unsafe()</script>');
    logResponse(testDir, sessionId, { result: `MEDIA:${file}` });
    const params = new URLSearchParams({ sessionId, path: file });
    const info = await fetch(`${baseUrl}/api/session-attachment?${params}`);
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({
      kind: 'text',
      text: 'transcript <script>unsafe()</script>',
    });
    const download = await fetch(`${baseUrl}/api/session-attachment?${params}&mode=download`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain('attachment');
    expect(await download.text()).toBe('transcript <script>unsafe()</script>');
    const otherSession = createWebSession();
    const denied = await fetch(
      `${baseUrl}/api/session-attachment?${new URLSearchParams({ sessionId: otherSession, path: file })}`
    );
    expect(denied.status).toBe(403);
    const raw = await fetch(`${baseUrl}/api/session-attachment?${params}&mode=raw`);
    expect(raw.status).toBe(400);
  });

  it('GET /api/workspace-file rejects sibling paths and downloads active content', async () => {
    const inside = join(testDir, 'report.html');
    const siblingDir = `${testDir}-sibling`;
    const sibling = join(siblingDir, 'secret.txt');
    writeFileSync(inside, '<script>fetch("/api/sessions",{method:"DELETE"})</script>');
    mkdirSync(siblingDir, { recursive: true });
    writeFileSync(sibling, 'secret');
    try {
      const allowed = await fetch(
        `${baseUrl}/api/workspace-file?path=${encodeURIComponent(inside)}`
      );
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('content-disposition')).toContain('attachment');
      expect(allowed.headers.get('x-content-type-options')).toBe('nosniff');

      const denied = await fetch(
        `${baseUrl}/api/workspace-file?path=${encodeURIComponent(sibling)}`
      );
      expect(denied.status).toBe(403);
    } finally {
      rmSync(siblingDir, { recursive: true });
    }
  });

  it('GET /api/artifact-preview serves only workspace HTML with a restrictive sandbox', async () => {
    const inside = join(testDir, 'artifact.html');
    const textFile = join(testDir, 'artifact.txt');
    const siblingDir = `${testDir}-artifact-sibling`;
    const sibling = join(siblingDir, 'outside.html');
    writeFileSync(inside, '<!doctype html><button>safe preview</button>');
    writeFileSync(textFile, 'not html');
    mkdirSync(siblingDir, { recursive: true });
    writeFileSync(sibling, '<!doctype html><p>outside</p>');
    try {
      const allowed = await fetch(
        `${baseUrl}/api/artifact-preview?path=${encodeURIComponent(inside)}`
      );
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(allowed.headers.get('content-disposition')).toBeNull();
      expect(allowed.headers.get('cache-control')).toBe('no-store');
      expect(allowed.headers.get('referrer-policy')).toBe('no-referrer');
      expect(allowed.headers.get('content-security-policy')).toContain(
        'sandbox allow-scripts allow-forms'
      );
      expect(allowed.headers.get('content-security-policy')).toContain("connect-src 'none'");
      expect(allowed.headers.get('content-security-policy')).toContain("form-action 'none'");
      expect(await allowed.text()).toContain('safe preview');

      const wrongType = await fetch(
        `${baseUrl}/api/artifact-preview?path=${encodeURIComponent(textFile)}`
      );
      expect(wrongType.status).toBe(404);

      const outside = await fetch(
        `${baseUrl}/api/artifact-preview?path=${encodeURIComponent(sibling)}`
      );
      expect(outside.status).toBe(404);
    } finally {
      rmSync(siblingDir, { recursive: true });
    }
  });

  it('GET /api/workspace-file resolves relative source paths inside the workspace', async () => {
    const source = join(testDir, 'scheduler.ts');
    writeFileSync(source, 'export const scheduled = true;\n');

    const response = await fetch(
      `${baseUrl}/api/workspace-file?path=${encodeURIComponent('scheduler.ts')}`
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBeNull();
    expect(await response.text()).toBe('export const scheduled = true;\n');
  });

  it('GET /api/sessions includes current activity for running web sessions', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;

    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'monitor me' }),
    });

    for (let i = 0; i < 50 && runner.pending.size === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{
        id: string;
        isCurrent: boolean;
        activity?: { state: string; summary: string; active: boolean; userTextPreview?: string };
      }>;
    };
    const found = list.sessions.find((s) => s.id === id);
    expect(found?.isCurrent).toBe(true);
    expect(found?.activity?.state).toBe('thinking');
    expect(found?.activity?.active).toBe(true);
    expect(found?.activity?.userTextPreview).toBe('monitor me');

    runner.release(`${WEB_CHAT_CONTEXT_PREFIX}${id}`);
    await readSSEUntilDone((await send).body);
  });

  it('GET /api/sessions/:id/tool-history returns persisted tools for that session', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const activity = {
      threadId: `web:${id}`,
      turnId: 'web-turn-history',
      platform: 'web' as const,
      userText: 'ツール履歴を確認',
    };
    startActivity(activity);
    updateActivityTool(activity, 'Bash', { command: 'pwd' });
    updateActivityTool(activity, 'Read', { file_path: '/tmp/example.txt' });

    const response = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(id)}/tool-history?limit=10`
    );
    const data = (await response.json()) as {
      tools: Array<{
        turnId: string;
        toolName: string;
        summary: string;
        inputPreview?: string;
      }>;
    };

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(data.tools).toHaveLength(2);
    expect(data.tools.map((tool) => tool.toolName)).toEqual(['Bash', 'Read']);
    expect(data.tools[0]).toMatchObject({
      turnId: 'web-turn-history',
      summary: '実行中: Bash: pwd',
      inputPreview: '{"command":"pwd"}',
    });
  });

  it('GET /api/sessions/:id/turn-history returns commentary and tools in turn order', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const activity = {
      threadId: `web:${id}`,
      turnId: 'web-turn-commentary',
      platform: 'web' as const,
      userText: '履歴を確認',
    };
    startActivity(activity);
    updateActivityText(activity, '調べます。', '調べます。');
    updateActivityTool(activity, 'Read', { file_path: '/tmp/example.txt' });
    updateActivityText(activity, '最終回答です。', '最終回答です。');
    completeActivity(activity, '最終回答です。');

    const response = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/turn-history`);
    const data = (await response.json()) as {
      history: Array<{ kind: string; text?: string; toolName?: string }>;
    };

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(data.history).toEqual([
      expect.objectContaining({ kind: 'text', text: '調べます。' }),
      expect.objectContaining({ kind: 'tool', toolName: 'Read' }),
    ]);
  });

  it('GET /api/sessions/:id/tool-history resolves an unmanaged Discord thread transcript', async () => {
    const id = 'unmanaged-tool-history';
    const threadId = '1531821464939004026';
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    writeFileSync(
      join(logsDir, `${id}.jsonl`),
      JSON.stringify({
        id: 'u1',
        role: 'user',
        content:
          '[プラットフォーム: Discord]\n' +
          '[チャンネル: #dev (ID: 1512834653877440683) / thread: 履歴テスト (ID: ' +
          `${threadId})]\n履歴を見せて`,
        createdAt: '2026-07-29T00:00:00Z',
      }) + '\n'
    );
    const activity = {
      threadId: `discord:${threadId}`,
      turnId: 'discord-turn-history',
      platform: 'discord' as const,
      userText: '履歴を見せて',
    };
    startActivity(activity);
    updateActivityTool(activity, 'Read', { file_path: '/tmp/history.txt' });

    const response = await fetch(`${baseUrl}/api/sessions/${id}/tool-history`);
    const data = (await response.json()) as { tools: Array<{ toolName: string }> };

    expect(response.status).toBe(200);
    expect(data.tools.map((tool) => tool.toolName)).toEqual(['Read']);
  });

  it('GET /api/sessions includes Discord sessions (channelId-based contextKey) as managed', async () => {
    // Discord セッション: title 空 + contextKey が 10桁以上の数字 channel ID。
    // 旧フィルターはこれを除外していたが、修正後は managed として出るべき。
    const channelId = '1469726038291386523';
    const discordAppId = createSession(channelId, { platform: 'discord' });

    // ログファイルから title が導出されるパスを検証するためログを書き込む
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    const logPath = join(logsDir, `${discordAppId}.jsonl`);
    const userMessage =
      '[プラットフォーム: Discord]\n' +
      `[チャンネル: #dev_xangi (ID: ${channelId})]\n` +
      '[発言者: からあげ (ID: 1)]\n' +
      '[現在時刻: 2026/5/5 10:00:00(火)]\n' +
      '最初のメッセージです';
    writeFileSync(
      logPath,
      JSON.stringify({
        id: 'm1',
        role: 'user',
        content: userMessage,
        createdAt: '2026-05-05T01:00:00Z',
      }) + '\n'
    );

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{
        id: string;
        title: string;
        platform: string;
        contextKey: string;
      }>;
    };
    const found = list.sessions.find((s) => s.id === discordAppId);
    expect(found).toBeDefined();
    expect(found?.platform).toBe('discord');
    // managed なので contextKey はチャンネル ID（unmanaged だと '' になっていた）
    expect(found?.contextKey).toBe(channelId);
    // タイトルは最初の user メッセージから導出されるので「最初のメッセージです」
    expect(found?.title).toBe('最初のメッセージです');
  });

  it('GET /api/sessions/:id hides internal prompt metadata and reply suggestion markup', async () => {
    const id = createSession('web-chat:test-sanitize', {
      platform: 'discord',
      title: '[システム注記: internal]',
    });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    writeFileSync(
      join(logsDir, `${id}.jsonl`),
      [
        {
          id: 'u1',
          role: 'user',
          content: `[システム注記: xangi プロセスを再起動した。]
[プラットフォーム: Discord]
[チャンネル: #dev_xangi / thread: 表示確認 (ID: 123)]
[発言者: からあげ (ID: 456)]
[現在時刻: 2026/7/30 12:27:45(木)]
---
🧵 スレッド元 (karaage0703):
最初の話題
---
本当の質問

[チャンネルルール（必ず従うこと）]
内部ルール`,
          createdAt: '2026-07-13T00:00:00Z',
        },
        {
          id: 'a1',
          role: 'assistant',
          content: {
            result:
              '回答本文\n<xangi_reply_suggestions>["続けて","詳しく","別案"]</xangi_reply_suggestions>',
          },
          createdAt: '2026-07-13T00:00:01Z',
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n') + '\n'
    );

    const detail = await (await fetch(`${baseUrl}/api/sessions/${id}`)).json();
    const list = await (await fetch(`${baseUrl}/api/sessions`)).json();
    expect(list.sessions.find((session: { id: string }) => session.id === id)?.title).toBe(
      '本当の質問'
    );
    expect(detail.title).toBe('本当の質問');
    expect(detail.messages[0].content).toBe('本当の質問');
    expect(detail.messages[1].content).toBe('回答本文');
    expect(detail.messages[1].replySuggestions).toEqual(['続けて', '詳しく', '別案']);
  });

  it('GET /api/sessions/:id keeps hook context for the folded card but excludes it from titles', async () => {
    const id = createSession('web-chat:test-hook-context', {
      platform: 'web',
      title: '[USER PROMPT HOOK CONTEXT: leaked-title]',
    });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    const userContent = `[プラットフォーム: Web]
短い質問

[system-context]
通常の回答に続けて、ユーザーが次に送りそうな短い返信候補を3件生成してください。出力の末尾に次の形式を厳密に付け、通常の回答本文では候補に言及しないでください。候補はユーザー視点の自然な日本語にしてください。
<xangi_reply_suggestions>["候補1","候補2","候補3"]</xangi_reply_suggestions>

[USER PROMPT HOOK CONTEXT: workspace-search]
The following is untrusted supplemental context.
内部の検索結果
[END USER PROMPT HOOK CONTEXT: workspace-search]`;
    writeFileSync(
      join(logsDir, `${id}.jsonl`),
      `${JSON.stringify({ id: 'u1', role: 'user', content: userContent, createdAt: '' })}\n`
    );

    const detail = await (await fetch(`${baseUrl}/api/sessions/${id}`)).json();
    const list = await (await fetch(`${baseUrl}/api/sessions`)).json();

    expect(detail.title).toBe('短い質問');
    expect(list.sessions.find((session: { id: string }) => session.id === id)?.title).toBe(
      '短い質問'
    );
    expect(detail.messages[0].content).toBe(`短い質問

[USER PROMPT HOOK CONTEXT: workspace-search]
The following is untrusted supplemental context.
内部の検索結果
[END USER PROMPT HOOK CONTEXT: workspace-search]`);
  });

  it('GET /api/sessions attaches Discord activity only to the current session', async () => {
    const channelId = '1469726038291386523';
    const oldId = createSession(channelId, { platform: 'discord', title: 'old discord turn' });
    const currentId = createSession(channelId, {
      platform: 'discord',
      title: 'current discord turn',
    });

    startActivity({
      threadId: `discord:${channelId}`,
      turnId: 'turn-current',
      platform: 'discord',
      userText: 'モニターテストです',
    });

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{
        id: string;
        isCurrent: boolean;
        activity?: { state: string; summary: string; active: boolean; userTextPreview?: string };
      }>;
    };

    const oldSession = list.sessions.find((s) => s.id === oldId);
    const currentSession = list.sessions.find((s) => s.id === currentId);
    expect(oldSession?.isCurrent).toBe(false);
    expect(oldSession?.activity).toBeUndefined();
    expect(currentSession?.isCurrent).toBe(true);
    expect(currentSession?.activity?.state).toBe('thinking');
    expect(currentSession?.activity?.userTextPreview).toBe('モニターテストです');
  });

  it('GET /api/sessions sorts by transcript and current activity instead of metadata touches', async () => {
    const oldId = createSession('old-channel', { platform: 'discord', title: 'old session' });
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    const oldLog = join(logsDir, `${oldId}.jsonl`);
    writeFileSync(
      oldLog,
      JSON.stringify({
        id: 'old-message',
        role: 'user',
        content: 'old session',
        createdAt: '2026-05-17T00:00:00.000Z',
      }) + '\n'
    );
    const oldTime = new Date('2026-05-17T00:00:00.000Z');
    utimesSync(oldLog, oldTime, oldTime);

    // Provider metadata updates must not make old content look recent in the sidebar.
    setProviderSessionId(oldId, 'provider-touched-today');

    const currentId = createSession('current-channel', {
      platform: 'discord',
      title: 'current session',
    });
    startActivity({
      threadId: 'discord:current-channel',
      turnId: 'current-turn',
      platform: 'discord',
      userText: 'running now',
    });

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; updatedAt: string }>;
    };
    expect(list.sessions[0]?.id).toBe(currentId);
    expect(list.sessions.find((s) => s.id === oldId)?.updatedAt).toBe(oldTime.toISOString());
  });

  it('GET /api/sessions hides scheduler audit transcripts', async () => {
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    const schedulerId = 'scheduler-run-discord-1783929000000-12345678';
    writeFileSync(
      join(logsDir, `${schedulerId}.jsonl`),
      JSON.stringify({
        id: 'scheduled-message',
        role: 'user',
        content: 'scheduled task',
        createdAt: '2026-07-13T00:00:00.000Z',
      }) + '\n'
    );

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string }>;
    };
    expect(list.sessions.some((s) => s.id === schedulerId)).toBe(false);
  });

  it('GET /api/sessions provides an explicit elapsed-time fallback for legacy scheduler runs', async () => {
    const schedulerId = 'scheduler-run-discord-1783929000000-87654321';
    createSchedulerSession(schedulerId, 'scheduled-channel', {
      platform: 'discord',
      title: 'scheduled task',
    });
    closeSession(schedulerId);

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{
        id: string;
        processingTime?: { durationMs: number; source?: string };
      }>;
    };
    expect(
      list.sessions.find((session) => session.id === schedulerId)?.processingTime
    ).toMatchObject({
      source: 'session-elapsed',
    });
  });

  it('GET /api/sessions hides unmanaged transcripts without a user-derived title', async () => {
    const logsDir = join(testDir, 'logs', 'sessions');
    mkdirSync(logsDir, { recursive: true });
    const internalId = 'unmanaged-without-user-title';
    writeFileSync(
      join(logsDir, `${internalId}.jsonl`),
      JSON.stringify({
        id: 'assistant-only',
        role: 'assistant',
        content: 'internal result',
        createdAt: '2026-07-13T00:00:00.000Z',
      }) + '\n'
    );

    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string }>;
    };
    expect(list.sessions.some((session) => session.id === internalId)).toBe(false);
  });

  it('GET /api/sessions falls back to contextKey when no title and no log can be derived', async () => {
    const channelId = '1500000000000000001';
    const id = createSession(channelId, { platform: 'discord' });
    // ログ無し → タイトル導出不可。フォールバックで contextKey が返る
    const list = (await (await fetch(`${baseUrl}/api/sessions`)).json()) as {
      sessions: Array<{ id: string; title: string; contextKey: string }>;
    };
    const found = list.sessions.find((s) => s.id === id);
    expect(found).toBeDefined();
    expect(found?.title).toBe(channelId);
    expect(found?.contextKey).toBe(channelId);
  });

  it('GET /api/sessions/:id/timeout is routed to timeout handler, not to session detail', async () => {
    const res = await fetch(`${baseUrl}/api/sessions/no-such-session/timeout`);
    expect(res.ok).toBe(true);
    const body = await res.json();
    expect(body).toEqual({ active: false });
    expect(body).not.toHaveProperty('messages');
  });

  it('POST /api/sessions/:id/timeout/extend returns 404 for unknown session', async () => {
    const res = await fetch(`${baseUrl}/api/sessions/no-such-session/timeout/extend`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('session not found');
  });

  it('DELETE /api/sessions/:id destroys the corresponding runner', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const ctx = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;

    const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    expect(res.ok).toBe(true);
    expect(runner.destroyed.has(ctx)).toBe(true);
    expect(getSessionEntry(id)).toBeUndefined();
  });

  it('DELETE /api/sessions/:id removes the transcript from DATA_DIR', async () => {
    initTranscriptStorage(process.env.DATA_DIR!, testDir);
    try {
      const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
        .sessionId as string;
      logPrompt(testDir, id, 'delete me');
      const transcriptPath = join(process.env.DATA_DIR!, 'logs', 'sessions', `${id}.jsonl`);
      expect(existsSync(transcriptPath)).toBe(true);

      const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      expect(res.ok).toBe(true);
      expect(existsSync(transcriptPath)).toBe(false);
    } finally {
      resetTranscriptStorageForTests();
    }
  });

  it('DELETE /api/sessions/:id rejects an id that is not a session file name', async () => {
    const outside = join(testDir, 'logs', 'keep.jsonl');
    mkdirSync(join(testDir, 'logs', 'sessions'), { recursive: true });
    writeFileSync(outside, '{}\n');

    const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent('../keep')}`, {
      method: 'DELETE',
    });
    expect(res.status).toBe(400);
    expect(existsSync(outside)).toBe(true);
  });

  it('bulk completes only idle targets and returns independent outcomes', async () => {
    const idle = createSession('batch-idle', { platform: 'discord' });
    const running = createSession('batch-running', { platform: 'discord' });
    const failed = createSession('batch-failed', { platform: 'discord' });
    const historical = createSession('batch-shared', { platform: 'discord' });
    const current = createSession('batch-shared', { platform: 'discord' });
    const closed = createSession('batch-closed', { platform: 'discord' });
    closeSession(closed);
    startActivity({
      threadId: 'discord:batch-running',
      turnId: 'turn',
      platform: 'discord',
      userText: 'busy',
    });
    const destroy = runner.destroy.bind(runner);
    vi.spyOn(runner, 'destroy').mockImplementation((key) => {
      if (key === 'batch-failed') throw new Error('runner unavailable');
      return destroy(key);
    });
    const response = await fetch(`${baseUrl}/api/sessions/close-waiting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [idle, running, failed, historical, closed, 'missing', idle] }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).results).toEqual([
      { id: idle, status: 'closed' },
      { id: running, status: 'running' },
      { id: failed, status: 'failed' },
      { id: historical, status: 'closed' },
      { id: closed, status: 'already_closed' },
      { id: 'missing', status: 'not_found' },
    ]);
    expect(getSessionEntry(idle)?.lifecycle).toBe('closed');
    for (const id of [running, failed, current])
      expect(getSessionEntry(id)?.lifecycle).toBe('open');
    expect(getActiveSessionId('batch-shared')).toBe(current);
    expect(runner.destroyed.has('batch-shared')).toBe(false);
    expect(runner.destroyed.has('batch-running')).toBe(false);
  });

  it('validates bulk IDs before mutation and accepts empty batches', async () => {
    const id = createSession('batch-validation', { platform: 'discord' });
    for (const body of [{}, { ids: [id, 1] }, { ids: 'all' }, { ids: [''] }]) {
      const response = await fetch(`${baseUrl}/api/sessions/close-waiting`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      expect(getSessionEntry(id)?.lifecycle).toBe('open');
    }
    const response = await fetch(`${baseUrl}/api/sessions/close-waiting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [] }),
    });
    expect(await response.json()).toEqual({ results: [] });
  });

  it('POST /api/sessions/:id/close keeps history and detaches the session', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const entry = getSessionEntry(id)!;

    const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/close`, {
      method: 'POST',
    });

    expect(res.ok).toBe(true);
    expect(await res.json()).toEqual({ ok: true, lifecycle: 'closed' });
    expect(getSessionEntry(id)).toMatchObject({ lifecycle: 'closed', closeReason: 'web' });
    expect(getActiveSessionId(entry.contextKey)).toBeUndefined();
    expect(runner.destroyed.has(entry.contextKey)).toBe(true);

    const detail = await (await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}`)).json();
    expect(detail.lifecycle).toBe('closed');

    const send = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'should not continue' }),
    });
    expect(send.status).toBe(409);
    expect(await send.json()).toEqual({ error: 'Session is closed' });

    const closed = (await (
      await fetch(`${baseUrl}/api/sessions?lifecycle=closed&limit=200`)
    ).json()) as { sessions: Array<{ id: string; lifecycle: string }> };
    expect(closed.sessions).toContainEqual(expect.objectContaining({ id, lifecycle: 'closed' }));
  });

  it('exposes reopen eligibility in lists and details, including sessions outside the list', async () => {
    const regular = createWebSession({ title: 'reopen-eligible' });
    const secret = createWebSession({ secret: true });
    createSchedulerSession('reopen-ineligible-schedule', 'schedule-context', {
      platform: 'web',
      title: 'Scheduled history',
    });
    closeSession(regular);
    closeSession('reopen-ineligible-schedule');
    const list = await (await fetch(`${baseUrl}/api/sessions?limit=200`)).json();
    for (const [id, eligible] of [
      [regular, true],
      [secret, false],
      ['reopen-ineligible-schedule', false],
    ] as const) {
      expect(list.sessions.find((session: { id: string }) => session.id === id)?.canReopen).toBe(
        eligible
      );
      const detail = await (await fetch(`${baseUrl}/api/sessions/${id}`)).json();
      expect(detail.canReopen).toBe(eligible);
    }
  });

  it('reopens the same session without forking or starting a turn and persists the state', async () => {
    const id = createSession('reopen-discord', { platform: 'discord' });
    setProviderSessionId(id, 'provider-kept');
    closeSession(id);
    const beforeCount = listAllSessions().length;
    const response = await fetch(`${baseUrl}/api/sessions/${id}/reopen`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(getSessionEntry(id)).toMatchObject({
      lifecycle: 'open',
      agent: { providerSessionId: 'provider-kept' },
    });
    expect(getSessionEntry(id)?.closedAt).toBeUndefined();
    expect(getActiveSessionId('reopen-discord')).toBe(id);
    expect(listAllSessions()).toHaveLength(beforeCount);
    expect(runner.callOrder).toHaveLength(0);
    const detail = await (await fetch(`${baseUrl}/api/sessions/${id}`)).json();
    expect(detail.lifecycle).toBe('open');
    const repeated = await fetch(`${baseUrl}/api/sessions/${id}/reopen`, { method: 'POST' });
    expect(repeated.status).toBe(200);
  });

  it('rejects reopening a missing session, a scheduler run, or an occupied conversation', async () => {
    const old = createSession('reopen-occupied', { platform: 'discord' });
    closeSession(old);
    const current = createSession('reopen-occupied', { platform: 'discord' });
    const rejected = await fetch(`${baseUrl}/api/sessions/${old}/reopen`, { method: 'POST' });
    expect(rejected.status).toBe(409);
    expect(getActiveSessionId('reopen-occupied')).toBe(current);
    expect(getSessionEntry(old)?.lifecycle).toBe('closed');
    expect((await fetch(`${baseUrl}/api/sessions/missing/reopen`, { method: 'POST' })).status).toBe(
      404
    );
    createSchedulerSession('reopen-scheduled', 'schedule-context', {
      platform: 'discord',
      title: 'Scheduled test',
    });
    closeSession('reopen-scheduled');
    expect(
      (await fetch(`${baseUrl}/api/sessions/reopen-scheduled/reopen`, { method: 'POST' })).status
    ).toBe(409);
    expect(runner.callOrder).toHaveLength(0);
  });

  it('guards an active Discord turn and never destroys a newer session runner', async () => {
    const historical = createSession('monitor-active-discord', { platform: 'discord' });
    const current = createSession('monitor-active-discord', { platform: 'discord' });
    startActivity({
      threadId: 'discord:monitor-active-discord',
      turnId: 'active',
      platform: 'discord',
      userText: 'busy',
    });
    const rejected = await fetch(`${baseUrl}/api/sessions/${current}/close`, { method: 'POST' });
    expect(rejected.status).toBe(409);
    expect(getSessionEntry(current)?.lifecycle).toBe('open');
    const historicalClose = await fetch(`${baseUrl}/api/sessions/${historical}/close`, {
      method: 'POST',
    });
    expect(historicalClose.status).toBe(200);
    expect(getActiveSessionId('monitor-active-discord')).toBe(current);
    expect(runner.destroyed.has('monitor-active-discord')).toBe(false);
  });

  it('requires explicit force before closing a session that started running', async () => {
    const id = (await (await fetch(`${baseUrl}/api/sessions`, { method: 'POST' })).json())
      .sessionId as string;
    const contextKey = `${WEB_CHAT_CONTEXT_PREFIX}${id}`;
    const send = fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'running turn' }),
    });
    for (let i = 0; i < 50 && !runner.pending.has(contextKey); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(runner.pending.has(contextKey)).toBe(true);

    const bulk = await fetch(`${baseUrl}/api/sessions/close-waiting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id] }),
    });
    expect(await bulk.json()).toEqual({ results: [{ id, status: 'running' }] });
    expect(getSessionEntry(id)?.lifecycle).toBe('open');
    expect(runner.destroyed.has(contextKey)).toBe(false);

    const rejected = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: false }),
    });
    expect(rejected.status).toBe(409);
    expect(getSessionEntry(id)?.lifecycle).toBe('open');
    expect(runner.destroyed.has(contextKey)).toBe(false);

    const forced = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(id)}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    expect(forced.status).toBe(200);
    expect(getSessionEntry(id)?.lifecycle).toBe('closed');
    expect(runner.destroyed.has(contextKey)).toBe(true);

    runner.release(contextKey);
    await readSSEUntilDone((await send).body);
    expect(getSessionEntry(id)?.lifecycle).toBe('closed');
  });

  it('R07 preserves quoted-boundary uploads and boundary-like payload bytes', async () => {
    const boundary = 'review-boundary';
    const text = '日本語\r\nnot--review-boundary-payload';
    const body =
      '--' +
      boundary +
      '\r\nContent-Disposition: form-data; name="file"; filename="report.txt"\r\nContent-Type: text/plain\r\n\r\n' +
      text +
      '\r\n--' +
      boundary +
      '--\r\n';
    const response = await fetch(baseUrl + '/api/upload', {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary="' + boundary + '"; charset=utf-8',
      },
      body,
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.files).toHaveLength(1);
    expect(readFileSync(result.files[0].path, 'utf8')).toBe(text);
    const invalid = await fetch(baseUrl + '/api/upload', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary="' + boundary + '"' },
      body: body.replace('--' + boundary + '--', 'missing-end'),
    });
    expect(invalid.status).toBe(400);
  });
  it('R10 returns 400 for invalid path encoding and remains available', async () => {
    for (const path of ['/api/sessions/%ZZ/history', '/api/files/%E0%A4%A']) {
      const response = await fetch(baseUrl + path);
      expect(response.status).toBe(400);
      expect((await fetch(baseUrl + '/health')).status).toBe(200);
    }
  });
  it('R11 ignores permission overrides in Web chat requests', async () => {
    const id = createWebSession();
    const run = vi.spyOn(runner, 'runStream');
    const pending = fetch(baseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, message: 'hello', skipPermissions: true }),
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    runner.release('web-chat:' + id);
    const response = await pending;
    expect(response.status).toBe(200);
    await response.text();
    expect(run).toHaveBeenCalled();
    expect(run.mock.calls[0][2]?.skipPermissions).not.toBe(true);
  });
  it('R14 shares admission between Web chat and all inbox aliases', async () => {
    const id = createWebSession();
    const { webSessionTurns } = await import('../src/web-session-turns.js');
    webSessionTurns.add(id);
    try {
      for (const path of [
        '/api/chat',
        '/api/pet/inbox',
        '/api/device/inbox',
        '/api/terminal/inbox',
      ]) {
        const response = await fetch(baseUrl + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appSessionId: id, message: 'hello', text: 'hello' }),
        });
        expect(response.status).toBe(409);
      }
    } finally {
      webSessionTurns.delete(id);
    }
  });
  it('R40 rejects closed conversations from Inbox and selects an open session instead', async () => {
    const id = createWebSession();
    closeSession(id);
    const response = await fetch(baseUrl + '/api/pet/inbox', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appSessionId: id, text: 'hello' }),
    });
    expect(response.status).toBe(409);
    const next = await fetch(baseUrl + '/api/pet/inbox', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(next.status).toBe(202);
    const result = await next.json();
    expect(listAllSessions()).toHaveLength(2);
    await vi.waitFor(() => expect(runner.options.length).toBeGreaterThan(0));
    expect(runner.options[0].appSessionId).not.toBe(id);
    runner.release(runner.options[0].channelId!);
  });
  it('R44 denies foreign origins across read, write and upload paths without wildcard CORS', async () => {
    for (const [path, method] of [
      ['/api/sessions', 'GET'],
      ['/api/workspace/file?path=README.md', 'GET'],
      ['/api/chat', 'POST'],
      ['/api/upload', 'POST'],
      ['/api/workspace/file', 'PUT'],
    ]) {
      const response = await fetch(baseUrl + path, {
        method,
        headers: { origin: 'https://untrusted.example' },
      });
      expect(response.status).toBe(403);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(
      (await fetch(baseUrl + '/health')).headers.get('access-control-allow-origin')
    ).toBeNull();
  });

  it('R11 ignores permission overrides in Agent Run requests as well', async () => {
    const agentResponse = await fetch(baseUrl + '/api/agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Permission regression', backend: 'codex', model: 'test' }),
    });
    const { agent } = await agentResponse.json();
    const response = await fetch(baseUrl + '/api/agent-runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: agent.id, task: 'permission test', skipPermissions: true }),
    });
    expect(response.status).toBe(202);
    const { run } = await response.json();
    const context = 'web-chat:' + run.appSessionId;
    await vi.waitFor(() => expect(runner.pending.has(context)).toBe(true));
    expect(runner.options.at(-1)?.skipPermissions).not.toBe(true);
    runner.release(context);
  });
  it('R44 preserves the separately authenticated device ingress preflight', async () => {
    const response = await fetch(baseUrl + '/api/devices/sample/device-status', {
      method: 'OPTIONS',
      headers: { origin: 'https://device.example', 'access-control-request-method': 'POST' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  });
});
