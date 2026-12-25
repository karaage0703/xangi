import { mkdirSync, mkdtempSync, rmdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { accountLabels, backendAccounts, validAccountName } from './backend-accounts.js';
import { loginStatus } from './account-identity.js';
import { updateEnvKeyValues } from './env-persist.js';
import { ValidationError } from './errors.js';

const backends = ['codex', 'claude-code'] as const;
function root() {
  return join(homedir(), '.xangi-accounts');
}

export function accountSettings() {
  const labels = accountLabels();
  const profiles = backendAccounts();
  return backends.flatMap((backend) => {
    const entries = [{ id: 'default', home: '' }, ...profiles.filter((p) => p.backend === backend)];
    return entries.map(({ id, home }) => {
      const dir = basename(home);
      // Never interpolate an operator-supplied path into a shell command.
      const managed =
        dirname(home) === root() && new RegExp('^' + backend + '-[a-zA-Z0-9]{6}$').test(dir);
      const login = managed
        ? (backend === 'codex' ? 'CODEX_HOME=' : 'CLAUDE_CONFIG_DIR=') +
          '"$HOME/.xangi-accounts/' +
          dir +
          '" ' +
          (backend === 'codex' ? 'codex login' : 'claude auth login')
        : undefined;
      const browserLogin = backend === 'codex' ? login : undefined;
      return {
        backend,
        id,
        name: labels[backend + ':' + id] ?? id,
        login: browserLogin ? browserLogin + ' --device-auth' : login,
        browserLogin,
      };
    });
  });
}

function persist(values: Record<string, string>) {
  if (!updateEnvKeyValues(values).ok)
    throw new ValidationError('設定を保存できません。書き込み可能な .env を確認してください');
  Object.assign(process.env, values);
}

export async function changeAccountSettings(body: Record<string, unknown>) {
  const { action, backend, id, name } = body;
  if (
    (backend !== 'codex' && backend !== 'claude-code') ||
    typeof id !== 'string' ||
    !validAccountName(id)
  )
    throw new ValidationError('サービスと登録IDを確認してください');
  const entries = accountSettings().filter((row) => row.backend === backend);
  const existing = entries.find((row) => row.id === id);
  if (action === 'check' && existing) {
    const status = await loginStatus(backend, id === 'default' ? undefined : id);
    return { status };
  }
  const profiles = backendAccounts().filter((profile) => profile.backend === backend);
  if (action === 'changeId' && existing) {
    const next = body.newId;
    if (
      id === 'default' ||
      typeof next !== 'string' ||
      !validAccountName(next) ||
      next === 'default' ||
      next === id
    )
      throw new ValidationError('既定以外の新しい登録IDを入力してください');
    if (
      entries.some((row) => row.id !== id && (row.name === next || row.id === next)) ||
      profiles.some((p) => p.id !== id && p.previousIds?.includes(next))
    )
      throw new ValidationError('この登録IDは別のアカウントで使用されています');
    const rows = JSON.parse(process.env.XANGI_ACCOUNTS || '[]');
    const row = rows.find(
      (item: { backend: string; id: string }) => item.backend === backend && item.id === id
    );
    row.previousIds = [...(row.previousIds ?? []).filter((old: string) => old !== next), id];
    row.id = next;
    const labels = accountLabels();
    const key = backend + ':' + id;
    if (labels[key]) {
      labels[backend + ':' + next] = labels[key];
      delete labels[key];
    }
    persist({
      XANGI_ACCOUNTS: JSON.stringify(rows).replaceAll('#', '\\u0023'),
      XANGI_ACCOUNT_LABELS: JSON.stringify(labels),
    });
  } else if (action === 'rename' && existing) {
    if (typeof name !== 'string' || !validAccountName(name))
      throw new ValidationError(
        '表示名は文字・数字・ハイフン・アンダースコアで1〜32文字にしてください'
      );
    if (entries.some((row) => row.id !== id && (row.name === name || row.id === name)))
      throw new ValidationError('同じ名前が登録されています');
    const labels = accountLabels();
    labels[backend + ':' + id] = name;
    persist({ XANGI_ACCOUNT_LABELS: JSON.stringify(labels) });
  } else if (action === 'add') {
    if (
      existing ||
      entries.some((row) => row.name === id) ||
      profiles.some((p) => p.previousIds?.includes(id))
    )
      throw new ValidationError('同じ登録IDまたは表示名があります');
    if (backendAccounts().length >= 24)
      throw new ValidationError('登録できるアカウントは24件までです');
    mkdirSync(root(), { recursive: true, mode: 0o700 });
    const home = mkdtempSync(join(root(), backend + '-'));
    const config = join(home, 'config.toml');
    try {
      if (backend === 'codex')
        writeFileSync(config, 'cli_auth_credentials_store = "file"\n', { mode: 0o600, flag: 'wx' });
      const rows = JSON.parse(process.env.XANGI_ACCOUNTS || '[]');
      rows.push({ backend, id, home });
      persist({ XANGI_ACCOUNTS: JSON.stringify(rows).replaceAll('#', '\\u0023') });
    } catch (error) {
      if (backend === 'codex')
        try {
          unlinkSync(config);
        } catch {
          /* File creation failed. */
        }
      rmdirSync(home);
      throw error;
    }
  } else throw new ValidationError('対象のアカウントまたは操作を確認してください');
  return { accounts: accountSettings() };
}
