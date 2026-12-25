import { spawn } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { CopilotClient } from '@github/copilot-sdk';
import { configuredBackendCommand } from './setup/backend-executable.js';
import { getSafeEnv } from './safe-env.js';
import { antigravityApiKey } from './antigravity-auth.js';
import {
  updateSessionContextUsageByProviderSession,
  updateSessionEstimatedCostByProviderSession,
  updateSessionProviderMetadata,
} from './sessions.js';

const TIMEOUT_MS = 5000;
// claude CLI ships a larger Node bundle than codex, so allow more headroom for cold start
// (a warm call round-trips get_usage in ~1.8s, but first-run JIT/module load can be slower).
const CLAUDE_TIMEOUT_MS = 10_000;
const AGY_USAGE_TIMEOUT_MS = 10_000;
const CACHE_MS = 30_000;
const ANTIGRAVITY_CACHE_MS = 60_000;

export interface UsageWindow {
  label: string;
  usedPercent: number;
  windowDurationMins?: number;
  resetsAt?: number;
}

export interface AccountUsageGroup {
  id: string;
  label: string;
  description?: string;
  planType?: string;
  windows: UsageWindow[];
}

export interface AccountUsageResponse {
  providers: AccountUsageProvider[];
  updatedAt: string;
  stale?: boolean;
}

export interface AccountUsageProvider {
  id: 'codex' | 'antigravity' | 'github-copilot' | 'claude-code';
  label: string;
  sourceUpdatedAt?: string;
  sourceType?: 'live' | 'snapshot';
  groups: AccountUsageGroup[];
}

interface AntigravityStatusPayload {
  model?: { id?: unknown; display_name?: unknown };
  conversation_id?: string;
  conversation_title?: string;
  plan_tier?: string;
  cost?: number;
  context_window?: {
    context_window_size?: number;
    used_percentage?: number;
    current_usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
  quota?: Record<
    string,
    { remaining_fraction?: number; reset_time?: string; reset_in_seconds?: number }
  >;
}

type CommandRunner = (input: string, done: (stdout: string) => boolean) => Promise<string>;

function runJsonLinesProbe(
  command: string,
  args: string[],
  label: string,
  timeoutMs: number,
  input: string,
  done: (stdout: string) => boolean
): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = getSafeEnv();
    const child = spawn(configuredBackendCommand(command, env), args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (error) reject(error);
      else resolve(stdout);
    };
    const timer = setTimeout(() => finish(new Error(`${label} timed out`)), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (done(stdout)) finish();
    });
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (!settled)
        finish(code === 0 ? undefined : new Error(stderr.trim() || `${command} exited ${code}`));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.write(input);
  });
}

function runCodexAppServer(input: string, done: (stdout: string) => boolean): Promise<string> {
  return runJsonLinesProbe('codex', ['app-server'], 'Codex usage probe', TIMEOUT_MS, input, done);
}

function runClaudeCli(input: string, done: (stdout: string) => boolean): Promise<string> {
  return runJsonLinesProbe(
    'claude',
    [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      // 枠の取得だけが目的なので、MCPサーバの起動とセッション記録は行わない
      '--strict-mcp-config',
      '--no-session-persistence',
    ],
    'Claude usage probe',
    CLAUDE_TIMEOUT_MS,
    input,
    done
  );
}

function jsonLines(output: string): unknown[] {
  return output.split('\n').flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

function codexAppServerInput(request: Record<string, unknown>): string {
  return `${[
    {
      method: 'initialize',
      id: 1,
      params: {
        clientInfo: {
          name: 'xangi-usage-monitor',
          title: 'xangi usage monitor',
          version: '0.1.0',
        },
        capabilities: { experimentalApi: true },
      },
    },
    { method: 'initialized', params: {} },
    request,
  ]
    .map((value) => JSON.stringify(value))
    .join('\n')}\n`;
}

export function parseCodexRateLimits(output: string): AccountUsageGroup[] {
  const envelope = jsonLines(output).find((value) => (value as { id?: number }).id === 3) as
    | { result?: { rateLimits?: unknown; rateLimitsByLimitId?: Record<string, unknown> } }
    | undefined;
  const snapshots = [
    envelope?.result?.rateLimits,
    ...Object.values(envelope?.result?.rateLimitsByLimitId ?? {}),
  ].filter(Boolean) as Array<Record<string, unknown>>;
  const seen = new Set<string>();
  return snapshots.flatMap((snapshot, index) => {
    const snapshotId = String(snapshot.limitId ?? `default-${index}`);
    if (seen.has(snapshotId)) return [];
    seen.add(snapshotId);
    const windows = [
      ['Primary', snapshot.primary],
      ['Secondary', snapshot.secondary],
    ].flatMap(([fallback, raw]) => {
      if (!raw || typeof raw !== 'object') return [];
      const window = raw as Record<string, unknown>;
      if (typeof window.usedPercent !== 'number') return [];
      return [
        {
          label:
            typeof window.windowDurationMins === 'number'
              ? formatWindowLabel(window.windowDurationMins)
              : String(fallback),
          usedPercent: window.usedPercent,
          windowDurationMins:
            typeof window.windowDurationMins === 'number' ? window.windowDurationMins : undefined,
          resetsAt: typeof window.resetsAt === 'number' ? window.resetsAt : undefined,
        },
      ];
    });
    if (!windows.length) return [];
    return [
      {
        id: snapshotId,
        label: String(
          snapshot.limitName ?? (index === 0 ? 'Codex' : (snapshot.limitId ?? 'Codex'))
        ),
        planType: typeof snapshot.planType === 'string' ? snapshot.planType : undefined,
        windows,
      },
    ];
  });
}

function formatWindowLabel(minutes: number): string {
  if (minutes === 300) return '5時間';
  if (minutes === 10_080) return '週次';
  if (minutes % 1440 === 0) return `${minutes / 1440}日`;
  if (minutes % 60 === 0) return `${minutes / 60}時間`;
  return `${minutes}分`;
}

export function parseCodexContextUsage(
  output: string
): { usedTokens: number; contextWindow: number } | undefined {
  for (const value of jsonLines(output)) {
    const event = value as {
      method?: string;
      params?: { tokenUsage?: { last?: { totalTokens?: number }; modelContextWindow?: number } };
    };
    if (event.method !== 'thread/tokenUsage/updated') continue;
    const usedTokens = event.params?.tokenUsage?.last?.totalTokens;
    const contextWindow = event.params?.tokenUsage?.modelContextWindow;
    if (typeof usedTokens === 'number' && typeof contextWindow === 'number')
      return { usedTokens, contextWindow };
  }
  return undefined;
}

export function parseCodexRolloutContextUsage(
  output: string,
  threadId: string
): { usedTokens: number; contextWindow: number } | undefined {
  let sessionMatches = false;
  let usage: { usedTokens: number; contextWindow: number } | undefined;
  for (const value of jsonLines(output)) {
    const event = value as {
      type?: string;
      payload?: {
        type?: string;
        id?: string;
        session_id?: string;
        info?: {
          last_token_usage?: { total_tokens?: number };
          model_context_window?: number;
        };
      };
    };
    if (event.type === 'session_meta') {
      sessionMatches = (event.payload?.id ?? event.payload?.session_id) === threadId;
    }
    if (event.type !== 'event_msg' || event.payload?.type !== 'token_count') continue;
    const usedTokens = event.payload.info?.last_token_usage?.total_tokens;
    const contextWindow = event.payload.info?.model_context_window;
    if (typeof usedTokens === 'number' && typeof contextWindow === 'number') {
      usage = { usedTokens, contextWindow };
    }
  }
  return sessionMatches ? usage : undefined;
}

function parseCodexResume(output: string): { codexHome: string; path: string } | undefined {
  const lines = jsonLines(output);
  const initialized = lines.find((value) => (value as { id?: number }).id === 1) as
    { result?: { codexHome?: string } } | undefined;
  const resumed = lines.find((value) => (value as { id?: number }).id === 2) as
    { result?: { thread?: { path?: string } } } | undefined;
  const codexHome = initialized?.result?.codexHome;
  const path = resumed?.result?.thread?.path;
  return typeof codexHome === 'string' && typeof path === 'string'
    ? { codexHome, path }
    : undefined;
}

const usageCache = new Map<boolean, AccountUsageResponse>();

export function parseCopilotQuota(result: unknown, now = Date.now()): AccountUsageGroup[] {
  const snapshots = (result as { quotaSnapshots?: Record<string, Record<string, unknown>> })
    ?.quotaSnapshots;
  if (!snapshots) return [];
  const labels: Record<string, string> = {
    chat: 'Chat / AI Credits',
    completions: 'Completions',
    premium_interactions: 'Premium requests',
  };
  const windows = Object.entries(snapshots).flatMap(([id, snapshot]) => {
    if (snapshot.hasQuota === false || typeof snapshot.remainingPercentage !== 'number') return [];
    const resetMs =
      typeof snapshot.resetDate === 'string' ? Date.parse(snapshot.resetDate) : Number.NaN;
    return [
      {
        label: labels[id] ?? id,
        usedPercent: Number(
          Math.min(100, Math.max(0, 100 - snapshot.remainingPercentage)).toFixed(6)
        ),
        resetsAt: Number.isFinite(resetMs) && resetMs > now ? resetMs / 1000 : undefined,
      },
    ];
  });
  return windows.length ? [{ id: 'copilot', label: 'GitHub Copilot', windows }] : [];
}

interface AgyBucket {
  id?: string;
  name?: string;
  description?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

interface AgyGroup {
  name?: string;
  description?: string;
  buckets?: AgyBucket[];
}

interface AgyUsagePayload {
  status?: string;
  command?: {
    name?: string;
    data?: {
      groups?: AgyGroup[];
    };
  };
}

function antigravityQuotaGroup(
  bucketId: string
): Omit<AccountUsageGroup, 'windows' | 'planType'> | undefined {
  switch (bucketId) {
    case 'gemini-5h':
    case 'gemini-weekly':
      return { id: 'gemini', label: 'Gemini共通枠' };
    case 'gemini-argon-wtu-weekly':
      return { id: 'gemini-argon', label: 'Gemini 4 Argon', description: '専用枠' };
    case '3p-5h':
    case '3p-weekly':
      return { id: 'third-party', label: 'Claude・GPT共通枠' };
    default:
      return undefined;
  }
}

function sortAntigravityQuotaGroups(groups: AccountUsageGroup[]): AccountUsageGroup[] {
  const order = ['gemini', 'gemini-argon', 'third-party'];
  const rank = (id: string) => {
    const index = order.indexOf(id);
    return index < 0 ? order.length : index;
  };
  return groups.sort((left, right) => rank(left.id) - rank(right.id));
}

export function parseAgyUsageOutput(output: string): AccountUsageGroup[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error('Invalid JSON output from agy usage');
  }

  const payload = parsed as AgyUsagePayload;
  if (payload.status !== 'SUCCESS') {
    throw new Error(`agy usage command failed with status: ${payload.status}`);
  }

  const rawGroups = payload.command?.data?.groups;
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) {
    throw new Error('agy usage output contains no groups');
  }

  const grouped = new Map<string, AccountUsageGroup>();
  const seenBuckets = new Set<string>();

  for (const group of rawGroups) {
    if (!group || typeof group !== 'object' || !Array.isArray(group.buckets)) continue;
    const groupName = typeof group.name === 'string' ? group.name : 'Unknown';
    const description =
      typeof group.description === 'string'
        ? [...group.description.trim()].slice(0, 300).join('')
        : '';

    const bucketIds = group.buckets.flatMap((bucket) =>
      typeof bucket?.id === 'string' && bucket.id ? [bucket.id] : []
    );
    const fallbackId = `agy:${[...new Set(bucketIds)].sort().join(',') || groupName}`;
    for (const bucket of group.buckets) {
      if (
        !bucket ||
        typeof bucket.remaining_fraction !== 'number' ||
        !Number.isFinite(bucket.remaining_fraction)
      ) {
        continue;
      }
      const fraction = Math.min(1, Math.max(0, bucket.remaining_fraction));
      const usedPercent = Number(Math.min(100, Math.max(0, (1 - fraction) * 100)).toFixed(6));

      const bucketId = typeof bucket.id === 'string' ? bucket.id : '';
      if (bucketId && seenBuckets.has(bucketId)) continue;
      if (bucketId) seenBuckets.add(bucketId);
      // The live catalog can contain multiple Gemini groups. The bucket ID, not the
      // model family in the display name or the plan name, defines which quota is shared.
      const definition = antigravityQuotaGroup(bucketId) ?? {
        id: fallbackId,
        label: groupName,
        ...(description ? { description } : {}),
      };
      const target: AccountUsageGroup = grouped.get(definition.id) ?? {
        ...definition,
        windows: [],
      };
      const windowStr = typeof bucket.window === 'string' ? bucket.window : bucketId;

      let windowLabel = windowStr;
      let windowDurationMins: number | undefined;

      if (/(?:^|-)5h(?:-|$)/i.test(windowStr)) {
        windowLabel = '5時間';
        windowDurationMins = 300;
      } else if (/(?:^|-)weekly(?:-|$)/i.test(windowStr)) {
        windowLabel = '週次';
        windowDurationMins = 10_080;
      }

      const resetMs = bucket.reset_time ? Date.parse(bucket.reset_time) : Number.NaN;
      const resetsAt = Number.isFinite(resetMs) ? resetMs / 1000 : undefined;

      target.windows.push({
        label: windowLabel,
        usedPercent,
        windowDurationMins,
        resetsAt,
      });
      grouped.set(target.id, target);
    }
  }

  const groups = [...grouped.values()];
  if (groups.length === 0) {
    throw new Error('No valid quota windows parsed from agy usage output');
  }

  for (const group of groups) {
    group.windows.sort(
      (left, right) => (left.windowDurationMins ?? 999_999) - (right.windowDurationMins ?? 999_999)
    );
  }
  return sortAntigravityQuotaGroups(groups);
}

function parseAgyContext(window: AntigravityStatusPayload['context_window']) {
  const contextWindow = window?.context_window_size;
  if (
    typeof contextWindow !== 'number' ||
    !Number.isSafeInteger(contextWindow) ||
    contextWindow <= 0
  )
    return;
  // Since 1.5.30 the percentage uses the auto-compaction ceiling, not raw capacity.
  const percent = window?.used_percentage;
  const providerPercent =
    typeof percent === 'number' && percent >= 0 && percent <= 100 ? percent : undefined;
  const current = window?.current_usage;
  const counts = [
    current?.input_tokens,
    current?.output_tokens,
    current?.cache_creation_input_tokens,
    current?.cache_read_input_tokens,
  ].filter((value): value is number => value !== undefined);
  const total =
    counts.length && counts.every((value) => Number.isSafeInteger(value) && value >= 0)
      ? counts.reduce((sum, value) => sum + value, 0)
      : undefined;
  const usedTokens = Number.isSafeInteger(total) ? total : undefined;
  if (usedTokens === undefined && providerPercent === undefined) return;
  return { contextWindow, usedTokens, providerPercent };
}

function agyReportedModel(model: AntigravityStatusPayload['model']): string | undefined {
  const clean = (value: unknown) =>
    typeof value === 'string' &&
    value.length <= 160 &&
    !/\p{Cc}/u.test(value) &&
    !/^auto$/i.test(value.trim())
      ? value.trim()
      : '';
  const id = clean(model?.id);
  const label = clean(model?.display_name);
  return id && label && id !== label ? `${label} · ${id}` : id || label || undefined;
}

export function parseAntigravityStatus(
  payload: unknown,
  now?: number
): {
  groups: AccountUsageGroup[];
  conversationId?: string;
  conversationTitle?: string;
  providerModel?: string;
  context?: ReturnType<typeof parseAgyContext>;
  estimatedCost?: number;
} {
  const status = payload as AntigravityStatusPayload;
  const grouped = new Map<string, AccountUsageGroup>();
  const fallbackGroups: AccountUsageGroup[] = [];
  for (const [id, quota] of Object.entries(status?.quota ?? {})) {
    if (
      !quota ||
      typeof quota.remaining_fraction !== 'number' ||
      !Number.isFinite(quota.remaining_fraction)
    )
      continue;
    const resetMs = quota.reset_time ? Date.parse(quota.reset_time) : Number.NaN;
    const expired = now !== undefined && Number.isFinite(resetMs) && resetMs <= now;
    const known = antigravityQuotaGroup(id);
    const weekly = /(?:^|-)weekly(?:-|$)/i.test(id);
    const fiveHour = /(?:^|-)5h(?:-|$)/i.test(id);
    const window = {
      label: weekly ? '週次' : known && fiveHour ? '5時間' : id,
      usedPercent: expired
        ? 0
        : Number(Math.min(100, Math.max(0, (1 - quota.remaining_fraction) * 100)).toFixed(6)),
      windowDurationMins: weekly ? 10_080 : fiveHour ? 300 : undefined,
      resetsAt: Number.isFinite(resetMs) && !expired ? resetMs / 1000 : undefined,
    };
    if (!known) {
      fallbackGroups.push({
        id,
        label: id,
        planType: status.plan_tier,
        windows: [window],
      });
      continue;
    }
    const group: AccountUsageGroup = grouped.get(known.id) ?? {
      ...known,
      planType: status.plan_tier,
      windows: [],
    };
    group.windows.push(window);
    grouped.set(known.id, group);
  }
  const groups = sortAntigravityQuotaGroups([...grouped.values(), ...fallbackGroups]);
  for (const group of groups) {
    group.windows.sort(
      (left, right) => (left.windowDurationMins ?? 999_999) - (right.windowDurationMins ?? 999_999)
    );
  }
  return {
    groups,
    conversationId: status?.conversation_id,
    ...(status?.model ? { providerModel: agyReportedModel(status.model) } : {}),
    ...(typeof status?.conversation_title === 'string'
      ? { conversationTitle: status.conversation_title }
      : {}),
    ...(typeof status?.cost === 'number' && Number.isFinite(status.cost) && status.cost >= 0
      ? { estimatedCost: status.cost }
      : {}),
    context: parseAgyContext(status?.context_window),
  };
}

export function applyAntigravitySessionUsage(
  parsed: {
    conversationId?: string;
    conversationTitle?: string;
    providerModel?: string;
    context?: ReturnType<typeof parseAgyContext>;
    estimatedCost?: number;
  },
  measuredAt?: number
): { contextUpdated: boolean; costUpdated: boolean } {
  if (!parsed.conversationId) return { contextUpdated: false, costUpdated: false };
  updateSessionProviderMetadata(
    'antigravity',
    parsed.conversationId,
    parsed.conversationTitle,
    'providerModel' in parsed ? (parsed.providerModel ?? '') : undefined
  );
  return {
    contextUpdated: parsed.context
      ? updateSessionContextUsageByProviderSession(
          'antigravity',
          parsed.conversationId,
          {
            ...parsed.context,
            source: 'antigravity-statusline',
          },
          measuredAt
        )
      : false,
    costUpdated:
      parsed.estimatedCost !== undefined
        ? updateSessionEstimatedCostByProviderSession('antigravity', parsed.conversationId, {
            value: parsed.estimatedCost,
            source: 'antigravity-statusline',
          })
        : false,
  };
}

interface ClaudeRateLimitWindow {
  utilization?: unknown;
  resets_at?: unknown;
}

interface ClaudeUsageResponse {
  subscription_type?: unknown;
  rate_limits_available?: unknown;
  rate_limits?: {
    five_hour?: ClaudeRateLimitWindow;
    seven_day?: ClaudeRateLimitWindow;
    model_scoped?: Array<ClaudeRateLimitWindow & { display_name?: unknown }>;
  } | null;
}

function claudeUsageWindow(
  label: string,
  raw: ClaudeRateLimitWindow | undefined,
  windowDurationMins: number
): UsageWindow[] {
  if (!raw || typeof raw.utilization !== 'number') return [];
  const resetMs = typeof raw.resets_at === 'string' ? Date.parse(raw.resets_at) : Number.NaN;
  return [
    {
      label,
      usedPercent: Math.min(100, Math.max(0, raw.utilization)),
      windowDurationMins,
      resetsAt: Number.isFinite(resetMs) ? resetMs / 1000 : undefined,
    },
  ];
}

export function parseClaudeUsage(output: string): AccountUsageGroup[] {
  const envelope = jsonLines(output).find(
    (value) =>
      (value as { type?: string }).type === 'control_response' &&
      (value as { response?: { request_id?: string } }).response?.request_id === '1'
  ) as { response?: { subtype?: string; response?: ClaudeUsageResponse } } | undefined;
  if (envelope?.response?.subtype !== 'success') return [];
  const payload = envelope.response.response;
  if (payload?.rate_limits_available !== true) return [];
  const rateLimits = payload.rate_limits;
  if (!rateLimits || typeof rateLimits !== 'object') return [];

  // model_scoped はCLIのスキーマ上「モデル別の週次枠」なので、週次と同じ期間長を割り当てる
  const modelScoped = Array.isArray(rateLimits.model_scoped) ? rateLimits.model_scoped : [];
  const windows: UsageWindow[] = [
    ...claudeUsageWindow(formatWindowLabel(300), rateLimits.five_hour, 300),
    ...claudeUsageWindow(formatWindowLabel(10_080), rateLimits.seven_day, 10_080),
    ...modelScoped.flatMap((entry) =>
      typeof entry.display_name === 'string'
        ? claudeUsageWindow(`${entry.display_name}週次`, entry, 10_080)
        : []
    ),
  ];
  if (!windows.length) return [];
  return [
    {
      id: 'claude',
      label: 'アカウント枠',
      planType:
        typeof payload.subscription_type === 'string' ? payload.subscription_type : undefined,
      windows,
    },
  ];
}

async function readCopilotUsage(): Promise<AccountUsageProvider> {
  const client = new CopilotClient();
  try {
    await client.start();
    const fetchedAt = new Date().toISOString();
    const groups = parseCopilotQuota(await client.rpc.account.getQuota({}));
    if (!groups.length) throw new Error('Copilot SDK returned no account quota');
    return {
      id: 'github-copilot',
      label: 'GitHub Copilot',
      sourceUpdatedAt: fetchedAt,
      sourceType: 'live',
      groups,
    };
  } finally {
    await client.stop().catch(() => undefined);
  }
}

export type AgyUsageRunner = () => Promise<string>;

export async function runAgyUsageProbe(timeoutMs = AGY_USAGE_TIMEOUT_MS): Promise<string> {
  if (antigravityApiKey()) throw new Error('Antigravity account usage is disabled in API key mode');
  const env = getSafeEnv();
  const configuredCommand = configuredBackendCommand('agy', env);
  const deadline = performance.now() + timeoutMs;
  const run = (args: string[]) =>
    collectAgyUsageOutput(configuredCommand, args, env, deadline, timeoutMs);

  let result = await run(['usage', '--output-format', 'json']);
  // The official 1.5.22 release added the usage subcommand.
  // Agy 1.5.25 reports "unexpected argument" for unknown positional arguments;
  // the "unknown command" variants are defensive, not verified against an older binary.
  const unsupported =
    /^(?:error:[ \t]*)?(?:unexpected argument|unknown (?:command|subcommand))[ \t]+["']usage["'](?:\.|[ \t]+for[ \t]+["']agy["'])?[ \t]*\r?$/im;
  if (result.code !== null && result.code !== 0 && unsupported.test(result.stderr)) {
    result = await run(['--print', '/usage', '--output-format', 'json']);
  }
  if (result.code !== 0) {
    throw new Error(`agy usage probe exited with code ${result.code}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function collectAgyUsageOutput(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  deadline: number,
  timeoutMs: number
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const remainingMs = Math.ceil(deadline - performance.now());
  const timeoutError = () => new Error(`agy usage probe timed out after ${timeoutMs}ms`);
  if (remainingMs <= 0) return Promise.reject(timeoutError());

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 1000).unref();
      if (!settled) {
        settled = true;
        reject(timeoutError());
      }
    }, remainingMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({ code, stdout, stderr });
    });
  });
}

interface AntigravityUsageState {
  cached?: AccountUsageProvider;
  fetchedAt: number;
  inFlight?: Promise<AccountUsageProvider>;
}

let antigravityState: AntigravityUsageState = { fetchedAt: 0 };

export function resetAntigravityUsageState(): void {
  antigravityState = { fetchedAt: 0 };
}

async function readAntigravitySnapshotUsage(): Promise<AccountUsageProvider | undefined> {
  const dataDir =
    process.env.DATA_DIR || resolve(process.env.WORKSPACE_PATH || process.cwd(), '.xangi');
  const statusPath = join(dataDir, 'antigravity-status.json');
  let statusStat: { mtime: Date } | undefined;
  try {
    statusStat = await stat(statusPath);
  } catch {
    // file does not exist
  }
  const payload = JSON.parse(await readFile(statusPath, 'utf8'));
  const parsed = parseAntigravityStatus(payload, Date.now());
  const groups = parsed.groups;
  applyAntigravitySessionUsage(parsed, statusStat?.mtime.getTime());
  if (!groups.length) return undefined;
  return {
    id: 'antigravity',
    label: 'Antigravity',
    sourceUpdatedAt: statusStat?.mtime.toISOString(),
    sourceType: 'snapshot',
    groups,
  };
}

export async function readAntigravityUsage(
  runner: AgyUsageRunner = runAgyUsageProbe,
  now = Date.now()
): Promise<AccountUsageProvider> {
  if (antigravityApiKey()) throw new Error('Antigravity account usage is disabled in API key mode');
  if (antigravityState.cached && now - antigravityState.fetchedAt < ANTIGRAVITY_CACHE_MS) {
    return antigravityState.cached;
  }
  if (antigravityState.inFlight) {
    return antigravityState.inFlight;
  }

  const fetchPromise = (async () => {
    // Live quota lacks session context. Apply the optional snapshot independently.
    const snapshot = readAntigravitySnapshotUsage().catch(() => undefined);
    try {
      const output = await runner();
      const groups = parseAgyUsageOutput(output);
      await snapshot;
      const provider: AccountUsageProvider = {
        id: 'antigravity',
        label: 'Antigravity',
        sourceUpdatedAt: new Date(now).toISOString(),
        sourceType: 'live',
        groups,
      };
      antigravityState.cached = provider;
      antigravityState.fetchedAt = now;
      return provider;
    } catch (error) {
      const fallback = await snapshot;
      if (!fallback) throw error;
      return fallback;
    } finally {
      antigravityState.inFlight = undefined;
    }
  })();

  antigravityState.inFlight = fetchPromise;
  return fetchPromise;
}

export async function readClaudeUsage(
  runner: CommandRunner = runClaudeCli
): Promise<AccountUsageProvider> {
  const input =
    JSON.stringify({
      type: 'control_request',
      request_id: '1',
      request: { subtype: 'get_usage' },
    }) + '\n';
  const fetchedAt = new Date().toISOString();
  const output = await runner(input, (value) =>
    jsonLines(value).some(
      (item) =>
        (item as { type?: string }).type === 'control_response' &&
        (item as { response?: { request_id?: string } }).response?.request_id === '1'
    )
  );
  const groups = parseClaudeUsage(output);
  if (!groups.length) throw new Error('Claude Code returned no account rate limits');
  return {
    id: 'claude-code',
    label: 'Claude Code',
    sourceUpdatedAt: fetchedAt,
    sourceType: 'live',
    groups,
  };
}

const usageInFlight = new Map<boolean, Promise<AccountUsageResponse>>();
export function readAccountUsage(
  ...args: Parameters<typeof fetchAccountUsage>
): Promise<AccountUsageResponse> {
  const apiKeyMode = Boolean(antigravityApiKey());
  let pending = usageInFlight.get(apiKeyMode);
  if (!pending) {
    pending = fetchAccountUsage(...args).finally(() => usageInFlight.delete(apiKeyMode));
    usageInFlight.set(apiKeyMode, pending);
  }
  return pending;
}

async function fetchAccountUsage(
  runner: CommandRunner = runCodexAppServer,
  readers: Array<() => Promise<AccountUsageProvider>> = [
    readCopilotUsage,
    ...(antigravityApiKey() ? [] : [readAntigravityUsage]),
    readClaudeUsage,
  ]
): Promise<AccountUsageResponse> {
  const apiKeyMode = Boolean(antigravityApiKey());
  const cached = usageCache.get(apiKeyMode);
  if (cached && Date.now() - Date.parse(cached.updatedAt) < CACHE_MS) return cached;
  const input = codexAppServerInput({ method: 'account/rateLimits/read', id: 3 });
  const codexReader = async (): Promise<AccountUsageProvider> => {
    const fetchedAt = new Date().toISOString();
    const output = await runner(input, (value) =>
      jsonLines(value).some((item) => (item as { id?: number }).id === 3)
    );
    const groups = parseCodexRateLimits(output);
    if (!groups.length) throw new Error('Codex app-server returned no account rate limits');
    return {
      id: 'codex',
      label: 'Codex',
      sourceUpdatedAt: fetchedAt,
      sourceType: 'live',
      groups,
    };
  };
  const results = await Promise.allSettled([codexReader(), ...readers.map((reader) => reader())]);
  const providers = results.flatMap((result) =>
    result.status === 'fulfilled' ? [result.value] : []
  );
  if (!providers.length) {
    if (cached) return { ...cached, stale: true };
    throw new Error('No supported provider returned account usage');
  }
  const response = {
    providers,
    updatedAt: new Date().toISOString(),
  };
  usageCache.set(apiKeyMode, response);
  return response;
}

export async function readCodexContextUsage(
  threadId: string,
  runner: CommandRunner = runCodexAppServer
): Promise<{ usedTokens: number; contextWindow: number } | undefined> {
  const input = codexAppServerInput({
    method: 'thread/resume',
    id: 2,
    params: { threadId, excludeTurns: true },
  });
  const output = await runner(input, (value) =>
    jsonLines(value).some((item) => (item as { id?: number }).id === 2)
  );
  const notifiedUsage = parseCodexContextUsage(output);
  if (notifiedUsage) return notifiedUsage;

  const resumed = parseCodexResume(output);
  if (!resumed || !basename(resumed.path).includes(threadId)) return undefined;
  const [sessionsRoot, rolloutPath] = await Promise.all([
    realpath(resolve(resumed.codexHome, 'sessions')),
    realpath(resumed.path),
  ]);
  if (!rolloutPath.startsWith(`${sessionsRoot}${sep}`)) return undefined;
  return parseCodexRolloutContextUsage(await readFile(rolloutPath, 'utf8'), threadId);
}
