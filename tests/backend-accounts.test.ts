import { ProjectCatalog } from '../src/project-catalog.js';
import { changeAccountSettings } from '../src/web-account-settings.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BackendResolver } from '../src/backend-resolver.js';
import type { Config } from '../src/config.js';
import { accountNames, accountProfile, withAccount } from '../src/backend-accounts.js';
import { initSettings, clearSettingsCache, saveSettings } from '../src/settings.js';
import { accountStatus, verifyAccount, readAccountDirectory } from '../src/account-identity.js';
import { getSafeEnv } from '../src/safe-env.js';
import { executeWebCommand } from '../src/web-slash-commands.js';
import { executeRuntimeSettingsCommand } from '../src/runtime-settings-command.js';
import { DynamicRunnerManager } from '../src/dynamic-runner.js';
import { initSessions, createSession, getSessionEntry } from '../src/sessions.js';
import { readAccountUsage } from '../src/usage-monitor.js';

let dir: string;
const config = {
  agent: {
    backend: 'codex',
    allowedBackends: ['codex', 'claude-code'],
    config: {},
    platform: 'discord',
  },
  discord: { enabled: true },
  slack: { enabled: false },
  line: { enabled: false },
} as Config;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'account-test-'));
  const rows = ['work', 'personal'].map((id) => ({ backend: 'codex', id, home: join(dir, id) }));
  rows.push({ backend: 'claude-code', id: 'work', home: join(dir, 'claude-home') });
  rows.forEach((row) => mkdirSync(row.home));
  vi.stubEnv('XANGI_ACCOUNTS', JSON.stringify(rows));
  vi.stubEnv('CHANNEL_OVERRIDES', '');
  vi.stubEnv('XANGI_ENV_PATH', join(dir, '.env'));
  writeFileSync(join(dir, '.env'), '');
  vi.stubEnv('XANGI_BACKEND_EXECUTABLE', '');
  vi.stubEnv('CODEX_HOME', dir);
  vi.stubEnv('PATH', dir + ':' + process.env.PATH);
  writeFileSync(
    join(dir, 'codex'),
    `#!/bin/sh
echo '{"id":4,"result":{"account":{"email":"work@example.invalid"}}}'
`,
    { mode: 0o700 }
  );
  writeFileSync(
    join(dir, 'claude'),
    `#!/bin/sh
case "$CLAUDE_CONFIG_DIR" in */claude-home) ;; *) exit 1;; esac
if [ "$1" = auth ]; then
echo '{"loggedIn":true,"email":"work@example.invalid"}'
else
echo '{"type":"control_response","response":{"subtype":"success","request_id":"1","response":{"rate_limits_available":true,"rate_limits":{"five_hour":{"utilization":42}}}}}'
fi
`,
    { mode: 0o700 }
  );
});
afterEach(() => {
  clearSettingsCache();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
it('keeps operator paths and login data out of chat, rejects a changed login', async () => {
  expect(accountNames('codex')).toEqual(['default', 'work', 'personal']);
  const lines = await accountStatus('codex', 'work');
  expect(lines[0]).toMatch(/^[-] account: work \/ [a-f0-9]{12}$/);
  expect(await accountStatus('claude-code', 'work')).toEqual(lines);
  const p = { ...accountProfile('codex', 'work')!, fingerprint: '000000000000' };
  await expect(verifyAccount(p)).rejects.toThrow('ログイン');
  expect(() => accountProfile('codex', '../work')).toThrow();
  expect(() => accountProfile('claude-code', 'personal')).toThrow();
});
it('isolates simultaneous CLI environments', async () => {
  const homes = await Promise.all(
    ['work', 'personal'].map((id) =>
      withAccount('codex', id, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(getSafeEnv().XANGI_ACCOUNTS).toBeUndefined();
        return getSafeEnv().CODEX_HOME;
      })
    )
  );
  expect(homes).toEqual([join(dir, 'work'), join(dir, 'personal')]);
  expect(getSafeEnv().CODEX_HOME).toBe(dir);
});
it('round trips channel overrides and supports explicit reset and Web selection', async () => {
  const resolver = new BackendResolver(config);
  const command = {
    name: 'backend',
    action: 'set',
    platform: 'discord',
    backend: 'codex',
    account: 'work',
    channelId: 'parent',
  };
  await executeRuntimeSettingsCommand(command, { resolver, config });
  expect(resolver.resolve('parent').account).toBe('work');
  expect(resolver.resolve('other').account).toBeUndefined();
  resolver.setChannelOverride('parent', { backend: 'codex', model: 'new' });
  vi.stubEnv('CHANNEL_OVERRIDES', readFileSync(join(dir, '.env'), 'utf8').trim().split('=')[1]);
  expect(new BackendResolver(config).resolve('parent').account).toBe('work');
  await expect(
    executeRuntimeSettingsCommand({ ...command, scope: 'global' }, { resolver, config })
  ).rejects.toThrow();
  await executeRuntimeSettingsCommand({ ...command, account: 'default' }, { resolver, config });
  expect(resolver.resolve('parent').account).toBeUndefined();
  await executeWebCommand('/backend set claude-code --account=work', {
    appSessionId: 'a',
    resolver,
    workdir: dir,
    config,
  });
  expect(resolver.resolve('web-chat:a').account).toBe('work');
});
it('drops resume on account switch, records the new account and fails closed on stale registration', async () => {
  initSessions(dir);
  const resolver = new BackendResolver(config);
  const manager = new DynamicRunnerManager(config, resolver);
  const appSessionId = createSession('thread', { platform: 'discord' });
  const run = vi.fn(async (_text: string, options: { sessionId?: string }) => ({
    sessionId: 'abc',
    result: getSafeEnv().CODEX_HOME,
  }));
  const create = vi.spyOn(manager as any, 'createRunnerFor').mockImplementation(() => ({ run }));
  const opts = { channelId: 'thread', settingsChannelId: 'parent', appSessionId, sessionId: 'abc' };
  for (const id of ['work', 'work', 'personal']) {
    resolver.setChannelOverride('parent', { backend: 'codex', account: id });
    expect((await manager.run('hello', opts)).result).toBe(join(dir, id));
  }
  expect(run.mock.calls.map((call) => call[1].sessionId)).toEqual([undefined, 'abc', undefined]);
  expect(create).toHaveBeenCalledTimes(2);
  expect(getSessionEntry(appSessionId)?.modelExecution?.account).toBe('personal');
  vi.stubEnv('XANGI_ACCOUNT_LABELS', '{}');
  await changeAccountSettings({
    action: 'changeId',
    backend: 'codex',
    id: 'personal',
    newId: 'next',
  });
  expect(resolver.resolve('parent').account).toBe('next');
  expect((await manager.run('hello', opts)).result).toBe(join(dir, 'personal'));
  expect(run.mock.calls.at(-1)?.[1].sessionId).toBe('abc');
  expect(getSessionEntry(appSessionId)?.modelExecution?.account).toBe('next');
  vi.stubEnv('XANGI_ACCOUNTS', '[]');
  await expect(manager.run('blocked', opts)).rejects.toThrow('未登録');
  expect(run).toHaveBeenCalledTimes(4);
  manager.shutdown();
});
it('separates monitor readings and reports only a failed profile as unavailable', async () => {
  rmSync(join(dir, 'personal'), { recursive: true });
  const result = await readAccountUsage(
    async () =>
      JSON.stringify({
        id: 3,
        result: {
          rateLimits: {
            limitId: 'codex',
            primary: {
              usedPercent: getSafeEnv().CODEX_HOME === dir ? 10 : 80,
              windowDurationMins: 300,
            },
          },
        },
      }),
    []
  );
  const byId = Object.fromEntries(result.providers.map((p) => [p.id, p]));
  expect(byId.codex.groups[0].windows[0].usedPercent).toBe(10);
  expect(byId['codex:work'].groups[0].windows[0].usedPercent).toBe(80);
  expect(byId['codex:personal'].unavailable).toBe(true);
  expect(byId['claude-code:work'].groups[0].windows[0].usedPercent).toBe(42);
  expect(JSON.stringify(result)).not.toContain(dir);
});
it('excludes the global Claude key from both named runner paths', async () => {
  const { ClaudeCodeRunner } = await import('../src/claude-code.js');
  const { PersistentRunner } = await import('../src/persistent-runner.js');
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-only');
  for (const runner of [new ClaudeCodeRunner(), new PersistentRunner()]) {
    const build = () => (runner as unknown as { buildEnv(): NodeJS.ProcessEnv }).buildEnv();
    expect(build().ANTHROPIC_API_KEY).toBe('fixture-only');
    const env = withAccount('claude-code', 'work', build);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(dir, 'claude-home'));
  }
});
it('only offers registered accounts for the selected backend in Discord and Web', async () => {
  const { getDiscordAutocompleteChoices, buildSlashCommands } =
    await import('../src/discord/slash-commands.js');
  const { getWebCommandDefinitions } = await import('../src/web-slash-commands.js');
  const resolver = new BackendResolver(config);
  const choices = await getDiscordAutocompleteChoices(
    { commandName: 'backend', backend: 'claude-code', focusedName: 'account', focusedValue: '' },
    [],
    resolver
  );
  expect(choices.map((c) => c.value)).toEqual(['default', 'work']);
  const definitions = getWebCommandDefinitions({
    resolver,
    workdir: dir,
    config,
    selectedBackend: 'codex',
  });
  expect(JSON.stringify(definitions)).toContain('--account=work');
  expect(JSON.stringify(definitions)).not.toContain(dir);
  vi.stubEnv('XANGI_ACCOUNTS', '[]');
  expect(JSON.stringify(buildSlashCommands(config, []))).not.toContain('"name":"account"');
});
it('rejects a malformed named override without discarding unrelated warnings', () => {
  vi.stubEnv(
    'CHANNEL_OVERRIDES',
    JSON.stringify({ parent: { backend: 'codex', account: '../work' } })
  );
  expect(() => new BackendResolver(config)).toThrow('CHANNEL_OVERRIDES');
});
it('separates model discovery caches for each login', async () => {
  const { createDiscordModelDiscoveryCache } = await import('../src/discord/slash-commands.js');
  const discover = createDiscordModelDiscoveryCache(async (backend) => ({
    backend,
    source: 'test',
    status: 'available',
    models: [{ id: getSafeEnv().CODEX_HOME! }],
  }));
  for (const id of ['work', 'personal', 'work']) {
    const info = await withAccount('codex', id, () => discover('codex'));
    expect(info.models[0].id).toBe(join(dir, id));
  }
});

it('shows logins in settings and private Discord replies, and persists opt-out without storing emails', async () => {
  vi.stubEnv('XANGI_CONNECTION_AGENT_ID', '');
  initSettings(dir);
  const shown = await readAccountDirectory();
  expect(shown.accounts).toHaveLength(5);
  expect(shown.accounts).toContainEqual(
    expect.objectContaining({ id: 'default', backend: 'codex', email: 'work@example.invalid' })
  );
  expect(JSON.stringify(shown)).not.toContain(dir);
  expect((await accountStatus('codex', undefined, true)).join()).toContain('work@example.invalid');
  expect((await accountStatus('codex')).join()).not.toContain('@');
  saveSettings({ hideAccountEmails: true });
  clearSettingsCache();
  initSettings(dir);
  expect(JSON.stringify(await readAccountDirectory())).not.toContain('@');
  expect((await accountStatus('codex', undefined, true)).join()).not.toContain('@');
  expect(readFileSync(join(dir, 'settings.json'), 'utf8')).not.toContain('@');
  vi.stubEnv('XANGI_CONNECTION_AGENT_ID', 'bot');
  vi.stubEnv('XANGI_CONNECTION_PARENT_DATA_DIR', dir);
  expect((await accountStatus('codex', undefined, true)).join()).not.toContain('@');
  saveSettings({ hideAccountEmails: false });
  expect((await accountStatus('codex', undefined, true)).join()).toContain('work@example.invalid');
});

it.each(['codex', 'claude-code'] as const)(
  'runs a saved %s agent under its own profile and stops if removed',
  async (backend) => {
    initSessions(dir);
    const agent = new ProjectCatalog(dir).saveAgent({ name: 'test', backend, account: 'work' });
    const appSessionId = createSession('thread', {
      platform: 'discord',
      selectedAgentId: agent.id,
      selectedAgentConfig: agent,
    });
    const resolver = new BackendResolver(config);
    resolver.setChannelOverride('parent', { backend: 'codex', account: 'personal' });
    const manager = new DynamicRunnerManager(config, resolver);
    const run = vi.fn(async () => ({
      result: getSafeEnv()[backend === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'],
    }));
    vi.spyOn(manager as any, 'createRunnerFor').mockImplementation(() => ({ run }));
    const options = { appSessionId, channelId: 'thread', settingsChannelId: 'parent' };
    expect((await manager.run('hello', options)).result).toBe(
      join(dir, backend === 'codex' ? 'work' : 'claude-home')
    );
    vi.stubEnv('XANGI_ACCOUNTS', '[]');
    await expect(manager.run('blocked', options)).rejects.toThrow('未登録');
    expect(run).toHaveBeenCalledTimes(1);
    manager.shutdown();
  }
);
