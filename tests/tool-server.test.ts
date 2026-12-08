import { WorkspaceRegistry } from '../src/workspace-registry.js';
import { registerProjectAgents } from '../src/project-agent-command.js';
import { ProjectCatalog } from '../src/project-catalog.js';
import { AgentRunStore } from '../src/agent-runs.js';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startToolServer, stopToolServer } from '../src/tool-server.js';
import type { BackendResolver } from '../src/backend-resolver.js';
import type { AgentBackend, Config } from '../src/config.js';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  _resetInterChatConfigForTest,
  getInterChatConfig,
} from '../src/inter-instance-chat/index.js';
import type { AgentRunner } from '../src/agent-runner.js';
import { runToolCommand } from '../src/cli/tool-command.js';

/**
 * tool-server のステータスコード退行検出テスト。
 *
 * 過去にバリデーションエラー（クライアント入力ミス）も内部例外も
 * 一律 HTTP 500 で返していた。今は ValidationError → 400、
 * その他 → 500 の区別がある。これが退行しないことを保証する。
 */
describe('tool-server HTTP status codes', () => {
  let serverUrl: string;
  const overrides = new Map<string, { backend: AgentBackend; model?: string }>();
  let globalDefault = { backend: 'codex' as AgentBackend, model: undefined as string | undefined };
  const switchDefaultBackend = vi.fn();
  const resolver = {
    getAllowedBackends: () => ['codex', 'claude-code', 'workspace-search'] as AgentBackend[],
    getSelectableBackends: () => ['codex', 'claude-code', 'workspace-search'] as AgentBackend[],
    isBackendAllowed: (backend: AgentBackend) =>
      backend === 'codex' || backend === 'claude-code' || backend === 'workspace-search',
    isBackendSelectable: (backend: AgentBackend) =>
      backend === 'codex' || backend === 'claude-code' || backend === 'workspace-search',
    setChannelOverride: (channelId: string, override: { backend: AgentBackend; model?: string }) =>
      overrides.set(channelId, override),
    deleteChannelOverride: (channelId: string) => overrides.delete(channelId),
    getChannelOverride: (channelId: string) => overrides.get(channelId),
    getDefault: () => globalDefault,
    setDefault: (backend: AgentBackend, model?: string) => {
      globalDefault = { backend, model };
    },
    resolve: (channelId?: string) => overrides.get(channelId ?? '') ?? globalDefault,
  } as BackendResolver;
  const config = {
    agent: { config: { workdir: '/tmp/xangi-extension-update-test' } },
    discord: { completionNotifyMode: 'message', replyInThread: false },
    slack: { autoReplyChannels: [] },
    web: { replySuggestions: false, replySuggestionCount: 3 },
  } as Config;

  beforeAll(() => {
    // 親シェルから引き継いだ XANGI_TOOL_SERVER を捨てる（実機xangiのURLを誤って叩かないため）
    delete process.env.XANGI_TOOL_SERVER;
    startToolServer({
      backendResolver: resolver,
      config,
      agentRunner: { switchDefaultBackend } as unknown as AgentRunner,
      modelDiscovery: async (backend) =>
        backend === 'codex'
          ? {
              backend,
              source: 'test source',
              status: 'available',
              models: [{ id: 'gpt-test', supportedEfforts: ['high'] }],
            }
          : {
              backend,
              source: 'test source',
              status: 'unsupported',
              models: [],
              message: '取得非対応',
            },
      webStatusCommand: async () =>
        JSON.stringify({ enabled: true, chatUrls: ['http://localhost:18888'] }),
      extensionUpdateCommand: async (input) => ({
        id: input.id,
        previousVersion: '1.0.0',
        version: '1.1.0',
        previousCommitSha: 'a'.repeat(40),
        commitSha: input.expectedCommitSha,
        running: true,
        healthy: true,
        doctorPassed: true,
        rolledBack: false,
      }),
      extensionUninstallCommand: async (id) => ({
        extension: {
          id,
          displayName: 'Demo Extension',
          capabilities: [],
          installed: false,
          running: false,
          healthy: false,
          uiAvailable: false,
          statusKnown: true,
          actionsAvailable: false,
        },
        linked: false,
        complete: true,
        hookConfigReload: 'next-hook-event',
        requiresRestart: false,
      }),
    });
    // listen() コールバック内で XANGI_TOOL_SERVER が再設定される。それを待つ
    return new Promise<void>((resolve) => {
      const wait = () => {
        if (process.env.XANGI_TOOL_SERVER) {
          serverUrl = process.env.XANGI_TOOL_SERVER;
          resolve();
        } else {
          setTimeout(wait, 10);
        }
      };
      wait();
    });
  });

  afterAll(() => {
    stopToolServer();
  });

  it('returns 400 for ValidationError (channel未指定 in discord_history)', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'discord_history',
        flags: { count: '3' },
        context: {}, // channelId 未指定
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('channel が未指定');
  });

  it('returns 400 for unknown command', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'discord_nonexistent',
        flags: {},
        context: {},
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.error).toContain('Unknown discord command');
  });

  it('returns 400 for missing required flag (discord_send without --message)', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'discord_send',
        flags: { channel: '12345' }, // message 欠如
        context: {},
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.error).toContain('--message is required');
  });

  it('returns 400 for missing required flag (slack_send without --message)', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'slack_send',
        flags: { channel: 'C12345' }, // message 欠如
        context: {},
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.error).toContain('--message is required');
  });

  it('routes a Discord reply from the CLI through the tool-server', async () => {
    const originalFetch = globalThis.fetch;
    const previousToken = process.env.DISCORD_TOKEN;
    const channelId = '123456789012345678';
    const messageId = '234567890123456789';
    const discordUrl = `https://discord.com/api/v10/channels/${channelId}/messages`;
    const discordFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ Authorization: 'Bot test-token' });
      expect(JSON.parse(String(init?.body))).toEqual({
        content: 'Thank you!',
        allowed_mentions: { parse: [], replied_user: false },
        message_reference: { message_id: messageId, fail_if_not_exists: true },
      });
      return Response.json({});
    });
    process.env.DISCORD_TOKEN = 'test-token';
    globalThis.fetch = (input, init) =>
      String(input).startsWith(`${serverUrl}/`)
        ? originalFetch(input, init)
        : discordFetch(input, init);

    try {
      await expect(
        runToolCommand(
          [
            'discord_send',
            '--channel',
            channelId,
            '--message',
            'Thank you!',
            '--reply-to',
            messageId,
          ],
          { env: { XANGI_TOOL_SERVER: serverUrl, XANGI_PLATFORM: 'discord' } }
        )
      ).resolves.toContain('1 chunk(s)');
      expect(discordFetch).toHaveBeenCalledExactlyOnceWith(
        discordUrl,
        expect.objectContaining({ method: 'POST' })
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (previousToken === undefined) delete process.env.DISCORD_TOKEN;
      else process.env.DISCORD_TOKEN = previousToken;
    }
  });

  it('routes an explicit user post from the CLI through the tool-server', async () => {
    const originalFetch = globalThis.fetch;
    const previousToken = process.env.SLACK_USER_TOKEN;
    process.env.SLACK_USER_TOKEN = 'xoxp-owner-test';
    const slackFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer xoxp-owner-test' });
      expect(JSON.parse(String(init?.body))).toEqual({
        channel: 'COWNER',
        text: 'owner-approved',
        thread_ts: '1.0000',
      });
      return new Response(JSON.stringify({ ok: true, ts: '1.0001' }));
    });
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (String(url) === 'https://slack.com/api/chat.postMessage') return slackFetch(url, init);
      // Only the fixture server is reachable; all other network calls fail this test.
      if (String(url) === `${serverUrl}/api/execute`) return originalFetch(url, init);
      throw new Error('Unexpected fetch in Slack user-post test');
    });
    try {
      const result = await runToolCommand(
        ['slack_send', '--as', 'user', '--thread-ts', '1.0000', '--message', 'owner-approved'],
        {
          env: {
            XANGI_TOOL_SERVER: serverUrl,
            XANGI_CHANNEL_ID: 'COWNER',
            XANGI_PLATFORM: 'slack',
          },
        }
      );
      expect(result).toContain('ts: 1.0001');
      expect(slackFetch).toHaveBeenCalledOnce();
      expect(result).not.toContain('xoxp-owner-test');
    } finally {
      spy.mockRestore();
      if (previousToken === undefined) delete process.env.SLACK_USER_TOKEN;
      else process.env.SLACK_USER_TOKEN = previousToken;
    }
  });

  it('returns 400 when command is missing', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flags: {}, context: {} }),
    });

    expect(res.status).toBe(400);
  });

  it('discovers Team help and routes list/show through the live catalog', async () => {
    const root = mkdtempSync(join(tmpdir(), 'team-tool-'));
    try {
      const catalog = new ProjectCatalog(root);
      const team = catalog.saveTeam({ name: 'リサーチ', members: [{ agentId: 'xangi:default', role: '調査' }] });
      const workspaces = await WorkspaceRegistry.open({dataDir: join(root, 'state'), defaultWorkspacePath: root});
      registerProjectAgents({ catalog, runs: AgentRunStore.fromDataDir(root), start: vi.fn(), workspaces });
      const call = async (command: string, flags: Record<string, string>) => {
        const res = await fetch(`${serverUrl}/api/execute`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command, flags, context: {channelId: 'settings-conversation'} }),
        });
        expect(res.status).toBe(200);
        return (await res.json()).result;
      };
      expect(await call('help', { topic: 'workspace' })).toContain('workspace create --name NAME');
      const created = JSON.parse(await call('workspace', {action: 'create', name: '資料用', path: root}));
      expect(JSON.parse(await call('workspace', {action: 'list'})).workspaces).toContainEqual(created.workspace);
      const createdTeam = JSON.parse(await call('team', {action: 'create', name: '資料チーム', 'members-json': '[{"agentId":"xangi:default"}]'}));
      expect(catalog.team(createdTeam.team.id)?.name).toBe('資料チーム');
      expect(await call('help', { topic: 'team' })).toContain('xangi team run NAME_OR_ID');
      expect(JSON.parse(await call('team', { action: 'list' })).teams[0].id).toBe(team.id);
      expect(JSON.parse(await call('team', { action: 'show', team: 'リサーチ' })).members[0].role).toBe('調査');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('returns command-specific help without backend state', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'help', flags: { topic: 'schedule_add' }, context: {} }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; result: string };
    expect(body.ok).toBe(true);
    expect(body.result).toContain('Usage: xangi tool schedule_add');
  });

  it('routes a pinned repository-managed extension update through the host process', async () => {
    const target = 'b'.repeat(40);
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'extension_update',
        flags: { id: 'demo-extension', to: target },
        context: {},
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; result: string };
    expect(body.ok).toBe(true);
    expect(JSON.parse(body.result)).toMatchObject({
      id: 'demo-extension',
      version: '1.1.0',
      commitSha: target,
      healthy: true,
      doctorPassed: true,
    });
  });

  it('routes extension uninstall through the host process and returns completion state', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'extension_uninstall',
        flags: { id: 'demo-extension' },
        context: {},
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; result: string };
    expect(JSON.parse(body.result)).toMatchObject({
      extension: { id: 'demo-extension', installed: false, running: false },
      linked: false,
      complete: true,
      hookConfigReload: 'next-hook-event',
      requiresRestart: false,
    });
  });

  it('rejects extension uninstall without an id', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'extension_uninstall', flags: {}, context: {} }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.error).toContain('extension_uninstall requires --id');
  });

  it.each(['start', 'stop', 'restart'])(
    'rejects extension_runtime %s without --id or --all before dispatch',
    async (action) => {
      const res = await fetch(`${serverUrl}/api/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'extension_runtime', flags: { action } }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(body.error).toContain('requires --id or explicit --all');
    }
  );

  it('rejects extension_runtime when --id and --all are combined', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'extension_runtime',
        flags: { action: 'restart', id: 'xangi-studio', all: 'true' },
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.error).toContain('either --id or --all');
  });

  it('routes schedule_update validation errors as HTTP 400', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'schedule_update',
        flags: { message: '更新後の依頼' },
        context: {},
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('--id is required');
  });

  it('rejects disabled scheduler and backend operations at the tool-server boundary', async () => {
    config.scheduler = { enabled: false, startupEnabled: true };
    config.features = {
      backendSwitching: false,
      runtimeSettings: true,
      workspaceSwitching: true,
      lifecycle: false,
    };
    try {
      const scheduleResponse = await fetch(`${serverUrl}/api/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'schedule_remove', flags: { id: 'saved-id' } }),
      });
      expect(scheduleResponse.status).toBe(400);
      expect(((await scheduleResponse.json()) as { error: string }).error).toContain(
        'SCHEDULER_ENABLED=false'
      );

      const modelsResponse = await fetch(`${serverUrl}/api/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'models', flags: {} }),
      });
      expect(modelsResponse.status).toBe(400);
      expect(((await modelsResponse.json()) as { error: string }).error).toContain(
        'BACKEND_SWITCHING_ENABLED=false'
      );
    } finally {
      config.scheduler = { enabled: true, startupEnabled: true };
      config.features = undefined;
    }
  });

  it('returns HTTP 400 when schedule input parsing throws', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'schedule_update',
        flags: { id: 'any', input: '2025-99-99 10:00 不正な日付' },
        context: {},
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('Invalid schedule input');
  });

  it('returns the running instance Web UI status', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'web_status', flags: {}, context: {} }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; result: string };
    expect(body.ok).toBe(true);
    expect(JSON.parse(body.result)).toEqual({
      enabled: true,
      chatUrls: ['http://localhost:18888'],
    });
  });

  it('returns 400 for unknown help topic', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'help', flags: { topic: 'missing' }, context: {} }),
    });

    expect(res.status).toBe(400);
  });

  it('lists every allowed backend when models has no backend', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'models', flags: {}, context: {} }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: string };
    expect(body.result).toContain('gpt-test');
    expect(body.result).toContain('取得非対応');
  });

  it('changes a model-less backend through the shared runtime settings endpoint', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'runtime_settings',
        flags: { name: 'backend', action: 'set', backend: 'workspace-search' },
        context: { channelId: 'C123', platform: 'slack' },
      }),
    });

    expect(res.status).toBe(200);
    expect(overrides.get('C123')).toEqual({
      backend: 'workspace-search',
      model: undefined,
      effort: undefined,
    });
  });

  it('changes the global default through the shared runtime settings endpoint', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'runtime_settings',
        flags: {
          name: 'backend',
          action: 'set',
          backend: 'codex',
          model: 'gpt-test',
          scope: 'global',
        },
        context: { platform: 'discord' },
      }),
    });

    expect(res.status).toBe(200);
    expect(globalDefault).toEqual({ backend: 'codex', model: 'gpt-test' });
    expect(switchDefaultBackend).toHaveBeenCalledOnce();
  });

  it('reports unsupported backend model discovery without hard-coded models', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'models',
        flags: { backend: 'claude-code' },
        context: {},
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; result: string };
    expect(body.ok).toBe(true);
    expect(body.result).toContain('取得非対応');
    expect(body.result).not.toMatch(/sonnet|opus/i);
  });

  it('selects a discovered model for the next turn', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'models',
        flags: { backend: 'codex', use: 'gpt-test', effort: 'high' },
        context: { channelId: 'web-chat:test' },
      }),
    });

    expect(res.status).toBe(200);
    expect(overrides.get('web-chat:test')).toEqual({
      backend: 'codex',
      model: 'gpt-test',
      effort: 'high',
    });
  });

  it('does not accept the removed backend_models command', async () => {
    const res = await fetch(`${serverUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'backend_models', flags: {}, context: {} }),
    });

    expect(res.status).toBe(400);
  });

  it('does not enable directed requests temporarily when the receiver is disabled', async () => {
    process.env.INTER_INSTANCE_CHAT_ENABLED = 'false';
    _resetInterChatConfigForTest();
    try {
      const response = await fetch(`${serverUrl}/api/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: 'inter_chat_ask',
          flags: { to: 'instance-b', text: 'hello' },
          context: {},
        }),
      });
      expect(response.status).toBe(500);
      const body = (await response.json()) as { error: string };
      expect(body.error).toContain('requires INTER_INSTANCE_CHAT_ENABLED=true');
    } finally {
      delete process.env.INTER_INSTANCE_CHAT_ENABLED;
      _resetInterChatConfigForTest();
    }
  });

  it('R39 rejects browser-origin requests to local execution and token endpoints', async () => {
    for(const [path,method] of [['/api/execute','POST'],['/github-token','GET']]) {
      const response=await fetch(serverUrl+path,{method,headers:{origin:'https://untrusted.example','content-type':'application/json'},...(method==='POST'?{body:JSON.stringify({command:'trigger',flags:{message:'should not run'}})}:{})});
      expect(response.status).toBe(403);
    }
  });


  it('R39 rejects non-loopback socket peers even with a matching Host or spoofed forwarding header', async () => {
    const {acceptsLocalToolRequest}=await import('../src/tool-server.js');
    const req=(address:string)=>({socket:{remoteAddress:address},headers:{host:'localhost:1234',origin:'http://localhost:1234','x-forwarded-for':'127.0.0.1'}} as import('node:http').IncomingMessage);
    expect(acceptsLocalToolRequest(req('203.0.113.1'))).toBe(false);
    expect(acceptsLocalToolRequest(req('192.168.1.2'))).toBe(false);
    expect(acceptsLocalToolRequest(req('127.0.0.1'))).toBe(true);
    expect(acceptsLocalToolRequest(req('::ffff:127.0.0.1'))).toBe(true);
    expect(acceptsLocalToolRequest(req('::1'))).toBe(true);
  });

});
