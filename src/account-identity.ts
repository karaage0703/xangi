import { createHash } from 'node:crypto';
import {
  codexAppServerInput,
  jsonLines,
  runCodexAppServer,
  runJsonLinesProbe,
} from './account-probe.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSettings } from './settings.js';
import {
  backendAccounts,
  accountDisplay,
  accountProfile,
  withAccount,
  type BackendAccount,
} from './backend-accounts.js';
import { ValidationError } from './errors.js';

// Only extract the login address. Raw CLI responses must not enter API responses or logs.
function loginEmail(backend: string, output: string): string | undefined {
  let records = jsonLines(output);
  if (backend === 'claude-code') {
    try {
      records = [JSON.parse(output)];
    } catch {
      /* CLI may also print diagnostics */
    }
  }
  const value = records.find((line) =>
    backend === 'codex'
      ? (line as { id?: number })?.id === 4
      : (line as { loggedIn?: boolean })?.loggedIn === true
  ) as { result?: { account?: { email?: unknown } }; email?: unknown } | undefined;
  const email = backend === 'codex' ? value?.result?.account?.email : value?.email;
  if (typeof email !== 'string' || !email.trim()) return undefined;
  const address = email.trim();
  return /^[^\s@<>`]+@[^\s@<>`]+$/u.test(address) ? address : undefined;
}
function fingerprint(email: string) {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 12);
}
async function identify(backend: string, id?: string) {
  return withAccount(backend, id, async () => {
    const output =
      backend === 'codex'
        ? await runCodexAppServer(
            codexAppServerInput({ method: 'account/read', id: 4, params: { refreshToken: false } }),
            (text) => jsonLines(text).some((item) => (item as { id?: number })?.id === 4)
          )
        : await runJsonLinesProbe(
            'claude',
            ['auth', 'status'],
            'Claude auth',
            10000,
            '',
            () => false
          );
    return loginEmail(backend, output);
  });
}

export async function verifyAccount(profile: BackendAccount) {
  if (!profile.fingerprint) return;
  const actual = await identify(profile.backend, profile.id).catch(() => undefined);
  if (!actual || fingerprint(actual) !== profile.fingerprint)
    throw new ValidationError('ログイン先を確認できません。登録アカウントを確認してください');
}

export async function loginStatus(backend: string, id?: string, privateReply = false) {
  if (backend === 'claude-code' && !id && process.env.ANTHROPIC_API_KEY)
    return 'APIキー（識別不可）';
  const email = await identify(backend, id).catch(() => undefined);
  if (!email) return '識別不可';
  const hash = fingerprint(email);
  const expected = accountProfile(backend, id)?.fingerprint;
  return (
    (privateReply && !hideAccountEmails() ? '`' + email + '` / ' : '') +
    hash +
    (expected && hash !== expected ? '（登録と不一致・実行停止）' : '')
  );
}
export async function accountStatus(backend: string, id?: string, privateReply = false) {
  if (backend !== 'codex' && backend !== 'claude-code') return [];
  return [
    '- account: ' +
      accountDisplay(backend, id) +
      ' / ' +
      (await loginStatus(backend, id, privateReply)),
  ];
}

// Dedicated Discord bots have a separate settings file. Follow the parent preference
// on every private reply, including changes made since the bot started.
export function hideAccountEmails(): boolean {
  try {
    if (!process.env.XANGI_CONNECTION_AGENT_ID) return loadSettings().hideAccountEmails === true;
    const parent = process.env.XANGI_CONNECTION_PARENT_DATA_DIR;
    if (!parent) return true;
    try {
      return (
        JSON.parse(readFileSync(join(parent, 'settings.json'), 'utf8')).hideAccountEmails === true
      );
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  } catch {
    return true;
  }
}

async function probeDirectory() {
  const entries: Pick<BackendAccount, 'backend' | 'id'>[] = [
    { backend: 'codex', id: 'default' },
    { backend: 'claude-code', id: 'default' },
    ...backendAccounts(),
  ];
  const rows = [];
  for (let i = 0; i < entries.length; i += 2) {
    rows.push(
      ...(await Promise.all(
        entries.slice(i, i + 2).map(async ({ backend, id }) => {
          const apiKey =
            backend === 'claude-code' && id === 'default' && !!process.env.ANTHROPIC_API_KEY;
          const email = apiKey
            ? undefined
            : await identify(backend, id === 'default' ? undefined : id).catch(() => undefined);
          return { backend, id, apiKey, email, fingerprint: email && fingerprint(email) };
        })
      ))
    );
  }
  return rows;
}

let pending: ReturnType<typeof probeDirectory> | undefined;
export async function readAccountDirectory() {
  pending ??= probeDirectory().finally(() => {
    pending = undefined;
  });
  const rows = await pending;
  const hidden = hideAccountEmails();
  return { hidden, accounts: rows.map(({ email, ...row }) => (hidden ? row : { ...row, email })) };
}
