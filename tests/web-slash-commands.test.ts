import { getCommandPalette } from '../web-ui/src/CommandPalette.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { executeWebCommand, getWebCommandDefinitions } from '../src/web-slash-commands.js';
import { Scheduler } from '../src/scheduler.js';
import { initSettings, clearSettingsCache } from '../src/settings.js';
import type { BackendResolver, ChannelOverride } from '../src/backend-resolver.js';
import type { AgentBackend, Config } from '../src/config.js';
import type { BackendModelDiscovery } from '../src/backend-models.js';

const discoverModels = async (backend: AgentBackend): Promise<BackendModelDiscovery> => ({
  backend,
  source: 'test discovery',
  status: 'available',
  models: [
    {
      id: 'gpt-test',
      displayName: 'GPT Test',
      isDefault: true,
      supportedEfforts: ['medium', 'high', 'xhigh', 'ultra'],
    },
  ],
});

class FakeResolver {
  override: ChannelOverride | undefined;
  cleared = false;

  resolve(_channelId?: string, requestDefault?: ChannelOverride) {
    return this.override ?? requestDefault ?? { backend: 'claude-code' as AgentBackend };
  }

  getChannelOverride() {
    return this.override;
  }

  getAllowedBackends(): AgentBackend[] {
    return ['claude-code', 'codex'];
  }

  getSelectableBackends(): AgentBackend[] {
    return this.getAllowedBackends();
  }

  isBackendAllowed(backend: AgentBackend): boolean {
    return this.getAllowedBackends().includes(backend);
  }

  isBackendSelectable(backend: AgentBackend): boolean {
    return this.getSelectableBackends().includes(backend);
  }

  setChannelOverride(_channelId: string, override: ChannelOverride): void {
    this.override = override;
  }

  clearChannelOverride(): void {
    this.override = undefined;
    this.cleared = true;
  }

  setChannelLocalLlmMode(_channelId: string, mode: 'agent' | 'chat' | null): void {
    if (mode === null && this.override) delete this.override.localLlmMode;
    else this.override = { ...(this.override ?? {}), localLlmMode: mode ?? undefined };
  }
}

describe('Web slash command adapter', () => {
  let workdir: string;
  let scheduler: Scheduler;
  let resolver: FakeResolver;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'web-slash-command-'));
    mkdirSync(join(workdir, 'state'), { recursive: true });
    initSettings(join(workdir, 'state'));
    scheduler = new Scheduler(join(workdir, 'state'), { quiet: true });
    resolver = new FakeResolver();
  });

  afterEach(() => {
    scheduler.stopAll();
    clearSettingsCache();
    rmSync(workdir, { recursive: true });
  });

  it('offers one scope flag per backend action and executes the selected channel', async () => {
    const ctx = { workdir, appSessionId: 'web-1', resolver: resolver as unknown as BackendResolver };
    const commands = getWebCommandDefinitions(ctx);
    for (const input of ['/backend set claude-code ', '/backend status ', '/backend reset ']) {
      const palette = getCommandPalette(input, commands);
      expect(palette.options.map((choice) => choice.hint)).toEqual(['--scope=channel', '--scope=global']);
      expect(palette.done).toBe(true);
      await executeWebCommand(palette.options[0].usage, ctx);
      if (input.startsWith('/backend set ')) expect(resolver.override?.backend).toBe('claude-code');
    }
    expect(resolver.cleared).toBe(true);
  });

  it('allows skipping optional backend choices without accepting incomplete flags', async () => {
    const ctx = {
      workdir, appSessionId: 'web-1', resolver: resolver as unknown as BackendResolver,
      selectedBackend: 'codex' as const, modelDiscovery: await discoverModels('codex'),
    };
    const commands = getWebCommandDefinitions(ctx);
    for (const input of ['/backend set ', '/backend set co', '/backend set codex --scope=ch']) {
      expect(getCommandPalette(input, commands).done).toBeFalsy();
    }
    for (const suffix of ['', ' ', ' --model=default ', ' --scope=channel', ' --scope=global ']) {
      expect(getCommandPalette('/backend set codex' + suffix, commands).done).toBe(true);
    }
    await executeWebCommand('/backend set codex', ctx);
    expect(resolver.override?.backend).toBe('codex');
  });

  it('offers Claude selectors once, retains default efforts and accepts a context suffix', async () => {
    const modelDiscovery: BackendModelDiscovery = {
      backend: 'claude-code',
      source: 'test',
      status: 'available',
      models: [
        { id: 'default', isDefault: true, supportedEfforts: ['low'] },
        { id: 'custom[1m]', supportedEfforts: ['high'] },
      ],
    };
    const ctx = {
      workdir,
      appSessionId: 'web-1',
      resolver: resolver as unknown as BackendResolver,
      selectedBackend: modelDiscovery.backend,
      modelDiscovery,
      discoverModels: async () => modelDiscovery,
    };
    const options = getWebCommandDefinitions(ctx)
      .find((c) => c.name === 'backend')
      ?.options?.find((o) => o.name === 'set')?.options;
    expect(options?.find((o) => o.name === 'model')?.choices?.map((c) => c.value)).toEqual([
      '--model=default',
      '--model=custom[1m]',
    ]);
    expect(options?.find((o) => o.name === 'effort')?.choices?.map((c) => c.value)).toEqual([
      '--effort=default',
      '--effort=low',
    ]);
    await executeWebCommand('/backend set claude-code --model=custom[1m] --effort=high', ctx);
    expect(resolver.override).toMatchObject({
      backend: 'claude-code',
      model: 'custom[1m]',
      effort: 'high',
    });
  });

  it('supports quoted skill arguments and rejects names outside the loaded skill catalog', async () => {
    const skillDir = join(workdir, 'skills', 'demo');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: demo\ndescription: Demo skill\n---\n');

    const result = await executeWebCommand('/skill demo "two words"', { workdir });
    expect(result).toEqual({
      kind: 'chat',
      displayMessage: '/skill demo "two words"',
      message: 'Run the skill "demo". Arguments: two words',
    });
    await expect(executeWebCommand('/skill missing', { workdir })).rejects.toThrow(
      'スキル `missing` は見つかりません'
    );
  });

  it('uses /skill without a name to list the current skill catalog', async () => {
    const skillDir = join(workdir, 'skills', 'demo');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: demo\ndescription: Demo skill\n---\n');

    expect(await executeWebCommand('/skill', { workdir })).toEqual({
      kind: 'skills',
      skills: [{ name: 'demo', description: 'Demo skill' }],
    });
    expect(getWebCommandDefinitions({ workdir }).map((command) => command.name)).not.toContain(
      'skills'
    );
  });

  it('registers /retitle as a Web session action', async () => {
    expect(getWebCommandDefinitions({ workdir }).map((command) => command.name)).toContain(
      'retitle'
    );
    expect(await executeWebCommand('/retitle', { workdir, appSessionId: 'web-1' })).toEqual({
      kind: 'action',
      action: 'retitle',
    });
  });

  it('hides and rejects disabled shared-bot features', async () => {
    const config = {
      features: {
        backendSwitching: false,
        runtimeSettings: false,
        workspaceSwitching: false,
        lifecycle: false,
      },
      scheduler: { enabled: false, startupEnabled: true },
    } as Config;
    const names = getWebCommandDefinitions({ workdir, config }).map((command) => command.name);
    expect(names).not.toEqual(
      expect.arrayContaining(['backend', 'models', 'settings', 'llmmode', 'schedule', 'restart'])
    );
    await expect(executeWebCommand('/schedule list', { workdir, config })).rejects.toThrow(
      '無効化'
    );
  });

  it('builds nested, dynamic option metadata for the generic Web picker', async () => {
    const skillDir = join(workdir, 'skills', 'demo');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: demo\ndescription: Demo skill\n---\n');
    const added = scheduler.add({
      type: 'once',
      runAt: new Date(Date.now() + 60_000).toISOString(),
      message: 'Web option test',
      channelId: 'web-1',
      platform: 'web',
    });

    const commands = getWebCommandDefinitions({
      appSessionId: 'web-1',
      workdir,
      scheduler,
      resolver: resolver as unknown as BackendResolver,
      selectedBackend: 'codex',
      selectedModel: 'gpt-test',
      modelDiscovery: await discoverModels('codex'),
    });

    const skill = commands.find((command) => command.name === 'skill');
    expect(skill?.options?.[0].choices).toContainEqual({
      name: 'demo',
      value: 'demo',
      description: 'Demo skill',
    });

    const backendSet = commands
      .find((command) => command.name === 'backend')
      ?.options?.find((option) => option.name === 'set');
    expect(backendSet?.options?.[0].choices).toEqual([
      { name: 'Claude Code', value: 'claude-code' },
      { name: 'Codex', value: 'codex' },
    ]);
    expect(backendSet?.options?.[1].choices).toEqual([
      { name: 'バックエンドのデフォルト', value: '--model=default' },
      {
        name: 'GPT Test (gpt-test)',
        value: '--model=gpt-test',
        description: undefined,
      },
    ]);
    expect(backendSet?.options?.[2].choices).toEqual([
      { name: 'デフォルト', value: '--effort=default' },
      { name: 'medium', value: '--effort=medium' },
      { name: 'high', value: '--effort=high' },
      { name: 'xhigh', value: '--effort=xhigh' },
      { name: 'ultra', value: '--effort=ultra' },
    ]);

    const models = commands.find((command) => command.name === 'backend')?.options?.find(option => option.name === 'models');
    expect(models?.options?.[0].choices).toEqual([
      { name: 'Claude Code', value: 'claude-code' },
      { name: 'Codex', value: 'codex' },
    ]);

    const scheduleRemove = commands
      .find((command) => command.name === 'schedule')
      ?.options?.find((option) => option.name === 'remove');
    expect(scheduleRemove?.options?.[0].choices?.[0].value).toBe(added.id);
  });

  it('keeps direct skills and explicit skill calls consistent and reserves retired names', async () => {
    for (const name of ['Demo_Skill', 'secret', 'help', 'a_b', 'a-b']) {
      mkdirSync(join(workdir, 'skills', name), { recursive: true });
      writeFileSync(join(workdir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Test\n---\n`);
    }
    const direct = await executeWebCommand('/demo-skill "two words"', { workdir });
    const explicit = await executeWebCommand('/skill Demo_Skill "two words"', { workdir });
    expect(direct.message).toBe(explicit.message);
    expect(await executeWebCommand('/secret status', { workdir })).toEqual({ kind: 'chat', message: '/secret status', displayMessage: '/secret status' });
    await expect(executeWebCommand('/a-b', { workdir })).rejects.toThrow('Unknown command');
    expect((await executeWebCommand('/skill secret', { workdir })).kind).toBe('chat');
    expect((await executeWebCommand('/help', { workdir })).kind).toBe('message');
  });

  it('prefixes backend scope choices only once in every subcommand', () => {
    const backend = getWebCommandDefinitions({ workdir: process.cwd() }).find(
      (command) => command.name === 'backend'
    );
    for (const name of ['status', 'set', 'reset']) {
      const scope = backend?.options
        ?.find((option) => option.name === name)
        ?.options?.find((option) => option.name === 'scope');
      expect(scope?.choices?.map((choice) => choice.value)).toEqual([
        '--scope=channel',
        '--scope=global',
      ]);
    }
  });

  it('rejects invalid backend options without changing the session override', async () => {
    for (const input of ['/backend set codex --scope=invalid', '/backend set codex --scope', '/backend set codex --unknown=x', '/backend reset accidental']) {
      await expect(executeWebCommand(input, { workdir, appSessionId: 'web-1', resolver: resolver as unknown as BackendResolver })).rejects.toThrow();
      expect(resolver.override).toBeUndefined();
    }
  });

  it('stores and resets backend overrides using the Web session context key', async () => {
    const context = {
      appSessionId: 'web-1',
      workdir,
      resolver: resolver as unknown as BackendResolver,
      discoverModels,
    };

    const set = await executeWebCommand(
      '/backend set codex --model=gpt-test --effort=high',
      context
    );
    expect(set.kind).toBe('message');
    expect(resolver.override).toEqual({
      backend: 'codex',
      model: 'gpt-test',
      effort: 'high',
    });

    await executeWebCommand('/backend reset', context);
    expect(resolver.cleared).toBe(true);
    expect(resolver.override).toBeUndefined();
  });

  it('uses the default model effort capabilities when the model is omitted', async () => {
    const context = {
      appSessionId: 'web-1',
      workdir,
      resolver: resolver as unknown as BackendResolver,
      discoverModels,
    };

    await executeWebCommand('/backend set codex --effort=ultra', context);
    expect(resolver.override).toEqual({
      backend: 'codex',
      model: undefined,
      effort: 'ultra',
    });

    await expect(executeWebCommand('/backend set codex --effort=low', context)).rejects.toThrow(
      'モデル `gpt-test` のeffortは medium, high, xhigh, ultra です'
    );
  });

  it('rejects the removed lite Local LLM mode', async () => {
    const context = {
      appSessionId: 'web-1',
      workdir,
      resolver: resolver as unknown as BackendResolver,
    };

    await expect(executeWebCommand('/llmmode lite', context)).rejects.toThrow(
      'Unknown command: /llmmode'
    );
  });

  it('shows and restores the Project backend default when no session override exists', async () => {
    const context = {
      appSessionId: 'web-1',
      workdir,
      resolver: resolver as unknown as BackendResolver,
      backendDefault: { backend: 'codex' as const, model: 'gpt-test', effort: 'high' as const },
      backendDefaultSource: 'Project「実装」',
    };

    const shown = await executeWebCommand('/backend status', context);
    expect(shown.kind).toBe('message');
    if (shown.kind === 'message') {
      expect(shown.message).toContain('Codex');
      expect(shown.message).toContain('Project「実装」');
    }

    resolver.override = { backend: 'claude-code' };
    const reset = await executeWebCommand('/backend reset', context);
    expect(reset.kind).toBe('message');
    if (reset.kind === 'message') expect(reset.message).toContain('Project「実装」');
  });

  it('adds, lists, toggles, and removes schedules scoped to a Web session', async () => {
    const context = { appSessionId: 'web-1', workdir, scheduler };
    const added = await executeWebCommand('/schedule add 30分後 Webの確認', context);
    expect(added.kind).toBe('message');

    const schedule = scheduler.list(undefined, 'web')[0];
    expect(schedule.channelId).toBe('web-1');
    expect(schedule.message).toBe('Webの確認');

    const listed = await executeWebCommand('/schedule list', context);
    expect(listed.kind).toBe('message');
    if (listed.kind === 'message') expect(listed.message).toContain(schedule.id);

    await executeWebCommand(`/schedule toggle ${schedule.id}`, context);
    expect(scheduler.list(undefined, 'web')[0].enabled).toBe(false);
    await executeWebCommand(`/schedule remove ${schedule.id}`, context);
    expect(scheduler.list(undefined, 'web')).toEqual([]);
  });
});
