import { AsyncLocalStorage } from 'node:async_hooks';
import { isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import { ValidationError } from './errors.js';

export interface BackendAccount {
  backend: 'codex' | 'claude-code';
  id: string;
  home: string;
  fingerprint?: string;
  previousIds?: string[];
}

// Only the operator can register directories. Chat commands accept an opaque name.
export function backendAccounts(): BackendAccount[] {
  const invalid = () => new ValidationError('XANGI_ACCOUNTS の設定が不正です');
  let rows: unknown;
  try {
    rows = JSON.parse(process.env.XANGI_ACCOUNTS || '[]');
  } catch {
    throw invalid();
  }
  if (!Array.isArray(rows) || rows.length > 24) throw invalid();
  const seen = new Set<string>();
  return rows.map((row) => {
    if (
      !row ||
      !['codex', 'claude-code'].includes(row.backend) ||
      typeof row.id !== 'string' ||
      !/^[\p{L}\p{N}_-]{1,32}$/u.test(row.id) ||
      row.id === 'default' ||
      typeof row.home !== 'string' ||
      !isAbsolute(row.home) ||
      row.home.includes('\0') ||
      (row.fingerprint !== undefined &&
        (typeof row.fingerprint !== 'string' || !/^[a-f0-9]{12}$/.test(row.fingerprint))) ||
      seen.has(row.backend + ':' + row.id)
    )
      throw invalid();
    seen.add(row.backend + ':' + row.id);
    if (row.previousIds !== undefined) {
      if (!Array.isArray(row.previousIds)) throw invalid();
      for (const id of row.previousIds) {
        const key = row.backend + ':' + id;
        if (typeof id !== 'string' || !validAccountName(id) || id === 'default' || seen.has(key))
          throw invalid();
        seen.add(key);
      }
    }
    return {
      backend: row.backend,
      id: row.id,
      home: row.home,
      fingerprint: row.fingerprint,
      previousIds: row.previousIds,
    };
  });
}

// Existing channel overrides and session records can predate an ID change.
export function currentAccountId(backend: string, id?: string) {
  if (!id || id === 'default') return id;
  return (
    backendAccounts().find((a) => a.backend === backend && a.previousIds?.includes(id))?.id ?? id
  );
}

export function selectedAccount(
  backend: string,
  requested?: string,
  current?: { backend?: string; account?: string }
) {
  if (requested === 'default') return undefined;
  return (
    requested ??
    (current?.backend === backend ? currentAccountId(backend, current.account) : undefined)
  );
}

/** Keep an agent's selection only while its backend stays the same. */
export function agentAccount(
  backend: unknown,
  requested: unknown,
  previous?: { backend?: string; account?: string }
) {
  const id =
    requested === undefined && backend === previous?.backend ? previous?.account : requested;
  if (id == null || id === 'default') return undefined;
  if (typeof id !== 'string' || !id || (backend !== 'codex' && backend !== 'claude-code'))
    throw new ValidationError('Codex または Claude Code の登録IDを指定してください');
  const account = currentAccountId(backend, id);
  accountProfile(backend, account);
  return account;
}

export function activeAccountId() {
  return active.getStore()?.id;
}

export function accountNames(backend: string) {
  const ids = backendAccounts()
    .filter((a) => a.backend === backend)
    .map((a) => a.id);
  return ids.length ? ['default', ...ids] : [];
}

export function accountProfile(backend: string, id?: string) {
  if (id === undefined) return undefined;
  const profile = backendAccounts().find((a) => a.backend === backend && a.id === id);
  if (!profile || !statSync(profile.home, { throwIfNoEntry: false })?.isDirectory())
    throw new ValidationError('指定アカウントが未登録、または設定ディレクトリがありません');
  return profile;
}

// Scope to one asynchronous CLI call. Parallel turns must never mutate process.env.
const active = new AsyncLocalStorage<BackendAccount | undefined>();
export function withAccount<T>(backend: string, id: string | undefined, run: () => T): T {
  return active.run(accountProfile(backend, id), run);
}
// Runners can be constructed outside withAccount. Decide when building each invocation.
export function hasNamedClaudeAccount(): boolean {
  return active.getStore()?.backend === 'claude-code';
}

export function applyAccountEnv(env: NodeJS.ProcessEnv) {
  const profile = active.getStore();
  if (profile) env[profile.backend === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = profile.home;
  return env;
}

// Display names never replace the IDs stored in channel overrides and session history.
export function accountLabels(): Record<string, string> {
  try {
    const labels = JSON.parse(process.env.XANGI_ACCOUNT_LABELS || '{}');
    if (
      labels &&
      typeof labels === 'object' &&
      !Array.isArray(labels) &&
      Object.values(labels).every((name) => typeof name === 'string' && validAccountName(name))
    )
      return labels;
  } catch {
    /* Show a configuration error without including the raw value. */
  }
  throw new ValidationError('XANGI_ACCOUNT_LABELS の設定が不正です');
}

export function validAccountName(name: string) {
  return /^[\p{L}\p{N}_-]{1,32}$/u.test(name);
}

export function accountDisplay(backend: string, id = 'default') {
  const label = accountLabels()[backend + ':' + id];
  return label && label !== id ? label + ' (' + id + ')' : id;
}
