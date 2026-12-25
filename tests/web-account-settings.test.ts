import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { accountSettings, changeAccountSettings } from '../src/web-account-settings.js';
import { accountDisplay, accountProfile } from '../src/backend-accounts.js';
import { readEnvFile } from '../src/env-file.js';
let dir: string;
const add = { action: 'add', backend: 'codex', id: 'A' };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'accounts-'));
  vi.stubEnv('HOME', dir);
  vi.stubEnv('XANGI_ACCOUNTS', '');
  vi.stubEnv('XANGI_ACCOUNT_LABELS', '');
  vi.stubEnv('XANGI_ENV_PATH', join(dir, '.env'));
  writeFileSync(join(dir, '.env'), 'OTHER=1\n');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});
it('adds private homes with no path supplied by the client and keeps IDs stable after rename', async () => {
  await changeAccountSettings({ ...add, home: '/ignored' });
  const profile = accountProfile('codex', 'A')!;
  expect(profile.home.startsWith(join(dir, '.xangi-accounts', 'codex-'))).toBe(true);
  expect(statSync(profile.home).mode & 0o077).toBe(0);
  expect(readFileSync(join(profile.home, 'config.toml'), 'utf8')).toContain('"file"');
  await changeAccountSettings({ ...add, backend: 'claude-code' });
  await changeAccountSettings({ ...add, action: 'rename', name: 'B' });
  await changeAccountSettings({ ...add, id: 'default', action: 'rename', name: 'C' });
  const env = readEnvFile(join(dir, '.env'));
  expect(env.OTHER).toBe('1');
  expect(JSON.parse(env.XANGI_ACCOUNTS)).toHaveLength(2);
  expect(JSON.parse(env.XANGI_ACCOUNT_LABELS)).toEqual({ 'codex:A': 'B', 'codex:default': 'C' });
  expect(accountDisplay('codex', 'A')).toBe('B (A)');
  expect(accountProfile('codex', 'A')).toEqual(profile);
  const accounts = accountSettings();
  const command = 'CODEX_HOME="$HOME/' + profile.home.slice(dir.length + 1) + '" codex login';
  expect(accounts[1].login).toBe(command + ' --device-auth');
  expect(accounts[1].browserLogin).toBe(command);
  expect(accounts[3].browserLogin).toBeUndefined();
  expect(accounts[3].login).toContain('claude auth login');
  expect(JSON.stringify(accounts)).not.toContain(dir);
});
it('rejects unsafe IDs, collisions and unsupported backends', async () => {
  await changeAccountSettings(add);
  for (const body of [
    add,
    { ...add, id: '../x' },
    { ...add, id: 'default' },
    { ...add, backend: 'other' },
    { ...add, action: 'rename', name: 'default' },
    { ...add, action: 'rename', name: 'A\nB' },
  ])
    await expect(changeAccountSettings(body)).rejects.toThrow();
  expect(readdirSync(join(dir, '.xangi-accounts'))).toHaveLength(1);
});
it('leaves no registration or credential directory when the settings file is missing', async () => {
  rmSync(join(dir, '.env'));
  await expect(changeAccountSettings(add)).rejects.toThrow('保存');
  expect(readdirSync(join(dir, '.xangi-accounts'))).toEqual([]);
  expect(accountSettings()).toHaveLength(2);
});

it('changes the registration ID without changing the login, label or backend siblings', async () => {
  await changeAccountSettings(add);
  await changeAccountSettings({ ...add, backend: 'claude-code' });
  await changeAccountSettings({ ...add, action: 'rename', name: 'B' });
  const original = accountProfile('codex', 'A')!.home;
  const change = (id: string, newId: string) =>
    changeAccountSettings({ ...add, action: 'changeId', id, newId });
  await change('A', 'C');
  expect(accountDisplay('codex', 'C')).toBe('B (C)');
  expect(accountProfile('codex', 'C')!.home).toBe(original);
  expect(accountProfile('claude-code', 'A')!.home).not.toBe(original);
  expect(() => accountProfile('codex', 'A')).toThrow();
  await expect(changeAccountSettings(add)).rejects.toThrow();
  await changeAccountSettings({ ...add, id: 'D' });
  for (const id of ['A', 'B', 'C', 'default', '../name', ''])
    await expect(change('D', id)).rejects.toThrow();
  await expect(change('default', 'X')).rejects.toThrow();
  await change('C', 'E');
  await change('E', 'A');
  const env = readEnvFile(join(dir, '.env'));
  expect(JSON.parse(env.XANGI_ACCOUNTS)[0]).toMatchObject({
    id: 'A',
    home: original,
    previousIds: ['C', 'E'],
  });
  expect(JSON.parse(env.XANGI_ACCOUNT_LABELS)).toEqual({ 'codex:A': 'B' });
});

it('registers a separate Claude login without changing the default bare configuration', async () => {
  vi.stubEnv('CLAUDE_CODE_BARE', 'true');
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-only');
  const result = await changeAccountSettings({ ...add, backend: 'claude-code' });
  const row = result.accounts?.find((a) => a.id === 'A');
  expect(row?.login).toContain('CLAUDE_CONFIG_DIR=');
  expect(accountProfile('claude-code', 'A')?.home).toContain('.xangi-accounts');
  expect(process.env.CLAUDE_CODE_BARE).toBe('true');
  expect(process.env.ANTHROPIC_API_KEY).toBe('fixture-only');
  expect(JSON.stringify(result)).not.toContain('fixture-only');
});
