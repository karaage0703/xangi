import { sessionExecutionOrigin } from './session-source.js';
import { migrateTeamState } from './team-migration.js';
import {
  SECRET_PREFIX,
  isSecretSession,
  registerSecretContext,
  forgetSecretContext,
} from './secret.js';
import { forgetSecretTranscript, openSecretTranscript } from './transcript-logger.js';
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { randomUUID } from 'crypto';
import { sanitizeSessionTitle, truncateSessionTitle } from './session-title.js';
import type { ModelExecution } from './model-execution.js';
export type { ModelExecution } from './model-execution.js';

/**
 * セッション管理（appSessionId方式）
 *
 * - appSessionId: xangi独自のセッションID。/new時やチャット開始時にxangi側で即確定
 * - providerSessionId: Claude Code等のbackendが返すsessionId。応答後に後付け保存
 *
 * sessions.json の構造:
 * {
 *   "activeByContext": { "<contextKey>": "<appSessionId>" },
 *   "sessions": { "<appSessionId>": SessionEntry }
 * }
 *
 * ログファイル: logs/sessions/<appSessionId>.jsonl
 */

export type SessionScope = 'interactive' | 'scheduler';
export type SessionLifecycle = 'open' | 'closed';
export type SessionCloseReason =
  'new' | 'leave' | 'monitor' | 'web' | 'archive' | 'scheduled' | 'other';
export type ProviderSessionMode = 'stateful' | 'stateless';

export interface AgentInfo {
  account?: string;
  backend: string; // AgentBackend (kept as string for persisted backward compatibility)
  model?: string;
  effort?: string;
  providerSessionId?: string;
  /** Whether the backend keeps provider-side context that can be resumed. */
  sessionMode?: ProviderSessionMode;
}

export interface SessionContextUsage {
  usedTokens?: number;
  providerPercent?: number;
  contextWindow: number;
  updatedAt: string;
  source:
    | 'codex-app-server'
    | 'claude-result'
    | 'antigravity-statusline'
    | 'antigravity-acp'
    | 'copilot-sdk';
}

export interface SessionTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  updatedAt: string;
}

/** Total wall-clock time spent running agent turns in this xangi session. */
export interface SessionProcessingTime {
  durationMs: number;
  updatedAt: string;
  source?: 'measured' | 'session-elapsed';
}

export interface SessionEstimatedCost {
  value: number;
  updatedAt: string;
  source: 'antigravity-statusline';
}

export type SessionProgressStatus = 'pending' | 'in_progress' | 'completed';

export interface SessionProgressStep {
  step: string;
  status: SessionProgressStatus;
}

export interface SessionProgressCard {
  revision: number;
  updatedAt: string;
  plan: SessionProgressStep[];
  note?: string;
}

export interface SessionEntry {
  id: string; // appSessionId
  secret?: boolean;
  skipHistoryPrefetch?: boolean;
  title: string;
  providerTitle?: string;
  providerModel?: string;
  platform: string; // 'discord' | 'slack' | 'web'
  contextKey: string; // channelId or 'web-chat'
  scope: SessionScope;
  executionOrigin?: 'manual' | 'automation';
  parentAppSessionId?: string;
  bootId: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  agent?: AgentInfo;
  /** Latest execution evidence; agent.model remains the requested model for resume matching. */
  modelExecution?: ModelExecution;
  /** Completed-turn snapshots; running entries are updated by turnId. */
  modelHistory?: ModelExecution[];
  archived: boolean;
  /** 会話を通常継続するか。未設定の既存データはactiveByContextから安全に導出する。 */
  lifecycle?: SessionLifecycle;
  closedAt?: string;
  closeReason?: SessionCloseReason;
  /** Webへ引き継いだ元セッション。最初の発話で履歴を注入した後に消費する。 */
  resumedFromSessionId?: string;
  /** Webへ引き継いだ会話のうち、Discord/Slack上の起点セッション。 */
  externalSourceSessionId?: string;
  /** セッション作成時に選択されたworkspace ID。 */
  workspaceId?: string;
  /** セッション作成時のcanonical path snapshot。resume時に再解決しない。 */
  workspacePath?: string;
  /** Web UI上の論理Project。workspaceやディレクトリとは独立している。 */
  projectId?: string;
  webLinked?: boolean;
  selectedAgentId?: string;
  agentBindingKey?: string;
  selectedAgentConfig?: import('./project-catalog.js').SharedAgent;
  /** xangi間HTTP会話で、このセッションに対応する送信元instance。 */
  interAgentPeerId?: string;
  /** 最後に完了したturn時点のprovider context使用量。 */
  contextUsage?: SessionContextUsage;
  /** このxangiセッション内で完了したturnの累積token使用量。 */
  tokenUsage?: SessionTokenUsage;
  /** このxangiセッション内でagent turnの実行に費やした累積時間。 */
  processingTime?: SessionProcessingTime;
  /** Providerが報告したセッションの推定利用料。金額・通貨はxangi側で推定しない。 */
  estimatedCost?: SessionEstimatedCost;
  /** Agent-maintained, durable at-a-glance progress for this session. */
  progressCard?: SessionProgressCard;
}

interface SessionsFile {
  /** Routing identifiers only: never re-import private platform messages after restart. */
  historyPrefetchBlockedContexts?: string[];
  activeByContext: Record<string, string>;
  sessions: Record<string, SessionEntry>;
}

interface SessionSnapshotOptions {
  workspaceId?: string;
  workspacePath?: string;
  projectId?: string;
  webLinked?: boolean;
  selectedAgentId?: string;
  agentBindingKey?: string;
  selectedAgentConfig?: import('./project-catalog.js').SharedAgent;
}

let sessionsPath: string | null = null;
let data: SessionsFile = { activeByContext: {}, sessions: {} };
let currentBootId: string = randomUUID();
const sessionChangeListeners = new Set<() => void>();

function notifySessionChanges(): void {
  for (const listener of sessionChangeListeners) {
    try {
      listener();
    } catch {
      // Persistence must not fail because a disconnected UI listener threw.
    }
  }
}

/**
 * sessions.json のパスを初期化
 */
export function initSessions(dataDir: string): void {
  for (const id of Object.keys(data.sessions)) {
    forgetSecretTranscript(id);
    forgetSecretContext(id);
  }
  sessionsPath = join(dataDir, 'sessions.json');
  currentBootId = randomUUID();
  loadSessionsFromFile();
  purgeSchedulerSessions();
  pruneOldSessions(getRetentionDays());
}

/**
 * 起動時のセッション保持日数を環境変数から取得。
 * 未設定なら 0（剪定しない）。`XANGI_SESSION_RETENTION_DAYS=90` のように
 * 日数を指定したときだけ起動時に剪定する。
 * sessions.json は 1 エントリ数百バイト程度なので、デフォルトでは全履歴を残す。
 */
function getRetentionDays(): number {
  const raw = process.env.XANGI_SESSION_RETENTION_DAYS;
  if (raw === undefined) return 0;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

export function getBootId(): string {
  return currentBootId;
}

export function getSessionsPath(): string {
  if (!sessionsPath) {
    throw new Error('Sessions not initialized. Call initSessions(dataDir) first.');
  }
  return sessionsPath;
}

/**
 * ファイルからセッションを読み込む（旧フォーマットとの後方互換あり）
 */
function loadSessionsFromFile(): void {
  const path = getSessionsPath();
  try {
    if (existsSync(path)) {
      const raw = readFileSync(path, 'utf-8');
      const parsed = JSON.parse(raw, migrateTeamState);

      // 新フォーマット検出
      if (parsed.activeByContext && parsed.sessions) {
        data = parsed as SessionsFile;
      } else {
        // 旧フォーマット: { channelId: SessionEntry | string } → 移行
        data = { activeByContext: {}, sessions: {} };
        for (const [key, value] of Object.entries(parsed)) {
          const entry =
            typeof value === 'string'
              ? {
                  sessionId: value,
                  scope: 'interactive' as const,
                  bootId: '',
                  updatedAt: new Date().toISOString(),
                }
              : (value as {
                  sessionId: string;
                  scope?: string;
                  bootId?: string;
                  updatedAt?: string;
                  title?: string;
                  platform?: string;
                  createdAt?: string;
                });

          const appId = generateAppSessionId();
          data.sessions[appId] = {
            id: appId,
            title: (entry as { title?: string }).title || '',
            platform: (entry as { platform?: string }).platform || 'discord',
            contextKey: key,
            scope: (entry.scope as SessionScope) || 'interactive',
            bootId: entry.bootId || '',
            createdAt:
              (entry as { createdAt?: string }).createdAt ||
              entry.updatedAt ||
              new Date().toISOString(),
            updatedAt: entry.updatedAt || new Date().toISOString(),
            messageCount: 0,
            agent: entry.sessionId
              ? { backend: 'claude-code', providerSessionId: entry.sessionId }
              : undefined,
            archived: false,
          };
          data.activeByContext[key] = appId;
        }
        console.log(`[xangi] Migrated ${Object.keys(data.sessions).length} sessions to new format`);
      }
      let repairedTitles = 0;
      for (const entry of Object.values(data.sessions)) {
        const sanitized = sanitizeSessionTitle(entry.title || '');
        if (sanitized !== entry.title) {
          entry.title = sanitized;
          repairedTitles++;
        }
      }
      if (repairedTitles > 0) {
        saveSessionsToFile();
        console.log(`[xangi] Repaired ${repairedTitles} session title(s) with invalid Unicode`);
      }
      console.log(`[xangi] Loaded ${Object.keys(data.sessions).length} sessions from ${path}`);
    }
  } catch (err) {
    console.error('[xangi] Failed to load sessions:', err);
    data = { activeByContext: {}, sessions: {} };
  }
}

function saveSessionsToFile(): void {
  const path = getSessionsPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const persistent = {
      ...data,
      sessions: Object.fromEntries(
        Object.entries(data.sessions).filter(([id]) => !isSecretSession(id))
      ),
      activeByContext: Object.fromEntries(
        Object.entries(data.activeByContext).filter(([, id]) => !isSecretSession(id))
      ),
    };
    // Keep the previous snapshot readable if writing the replacement fails.
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(persistent) + '\n', { mode: 0o600 });
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  } catch (err) {
    console.error('[xangi] Failed to save sessions:', err);
  }
}

function purgeSchedulerSessions(): void {
  let purged = 0;
  let repaired = 0;
  for (const [id, entry] of Object.entries(data.sessions)) {
    if (entry.scope === 'scheduler') {
      for (const [ctx, activeId] of Object.entries(data.activeByContext)) {
        if (activeId === id) {
          delete data.activeByContext[ctx];
        }
      }
      if (id.startsWith('scheduler-run-')) {
        if (entry.lifecycle !== 'closed') {
          entry.lifecycle = 'closed';
          entry.closedAt = entry.updatedAt;
          entry.closeReason = 'other';
          repaired++;
        }
      } else {
        delete data.sessions[id];
        purged++;
      }
    }
  }
  if (purged > 0 || repaired > 0) {
    console.log(
      `[xangi] Purged ${purged} legacy scheduler session(s), closed ${repaired} interrupted run(s)`
    );
    saveSessionsToFile();
  }
}

/**
 * `updatedAt` が `maxAgeDays` より古いセッションを sessions.json から削除する。
 * メッセージ本体（`logs/sessions/<id>.jsonl`）は触らない — 必要なら別途ローテすること。
 *
 * `maxAgeDays = 0` のとき剪定をスキップ。
 * テスト容易性のため `now` を引数で差し替え可能。
 */
export function pruneOldSessions(maxAgeDays: number, now: number = Date.now()): number {
  if (maxAgeDays <= 0) return 0;
  const cutoff = now - maxAgeDays * 86_400_000;
  let pruned = 0;
  for (const [id, entry] of Object.entries(data.sessions)) {
    const t = Date.parse(entry.updatedAt);
    if (Number.isNaN(t) || t >= cutoff) continue;
    delete data.sessions[id];
    for (const [ctx, activeId] of Object.entries(data.activeByContext)) {
      if (activeId === id) {
        delete data.activeByContext[ctx];
      }
    }
    pruned++;
  }
  if (pruned > 0) {
    console.log(
      `[xangi] Pruned ${pruned} session(s) older than ${maxAgeDays} day(s) from sessions.json`
    );
    saveSessionsToFile();
  }
  return pruned;
}

/**
 * appSessionIdを生成（ULID風の時刻ソート可能なID）
 */
function generateAppSessionId(): string {
  const ts = Date.now().toString(36).padStart(9, '0');
  const rand = randomUUID().replace(/-/g, '').slice(0, 8);
  return `${ts}_${rand}`;
}

// ─── Public API ───

/**
 * contextKey(channelId等)からアクティブなappSessionIdを取得
 */
export function getActiveSessionId(contextKey: string): string | undefined {
  return data.activeByContext[contextKey];
}

/**
 * appSessionIdからセッション情報を取得
 */
export function getSessionEntry(appSessionId: string): SessionEntry | undefined {
  return data.sessions[appSessionId];
}

/**
 * contextKeyからアクティブセッションのproviderSessionIdを取得（--resume用）
 */
export function getProviderSessionId(contextKey: string): string | undefined {
  const appId = data.activeByContext[contextKey];
  if (!appId) return undefined;
  return data.sessions[appId]?.agent?.providerSessionId;
}

/**
 * 後方互換: getSession(channelId) → providerSessionId
 */
export function getSession(channelId: string): string | undefined {
  return getProviderSessionId(channelId);
}

/**
 * Web セッション用の contextKey プレフィックス
 *
 * 各 Web セッションは `web-chat:<appSessionId>` を contextKey として持つことで、
 * ランナー / providerSession / activeByContext がセッション単位で独立する。
 */
export const WEB_CHAT_CONTEXT_PREFIX = 'web-chat:';

type NewSessionEntry = Pick<SessionEntry, 'title' | 'platform' | 'scope'> & Partial<SessionEntry>;

function registerSession(
  appId: string,
  contextKey: string,
  entry: NewSessionEntry,
  options: { activate?: boolean; notify?: boolean } = {}
): string {
  const now = new Date().toISOString();
  if (isSecretSession(appId) && entry.platform !== 'web') {
    const blocked = (data.historyPrefetchBlockedContexts ??= []);
    if (!blocked.includes(contextKey)) blocked.push(contextKey);
  }
  if (isSecretSession(appId)) openSecretTranscript(appId);
  data.sessions[appId] = {
    ...entry,
    id: appId,
    contextKey,
    bootId: currentBootId,
    createdAt: now,
    updatedAt: now,
    messageCount: 0,
    archived: false,
    lifecycle: 'open',
    title: isSecretSession(appId) ? 'シークレット' : sanitizeSessionTitle(entry.title),
    secret: isSecretSession(appId) || undefined,
    skipHistoryPrefetch:
      isSecretSession(appId) ||
      data.historyPrefetchBlockedContexts?.includes(contextKey) ||
      undefined,
  };
  registerSecretContext(entry.platform, contextKey, appId);
  if (options.activate !== false) data.activeByContext[contextKey] = appId;
  saveSessionsToFile();
  if (options.notify) notifySessionChanges();
  return appId;
}

/** WebのcontextKeyまたは生appSessionIdを、生appSessionIdへ正規化する。 */
export function webAppSessionId(channelId: string): string {
  return channelId.startsWith(WEB_CHAT_CONTEXT_PREFIX)
    ? channelId.slice(WEB_CHAT_CONTEXT_PREFIX.length)
    : channelId;
}

/**
 * Web 用のセッションを作成する。contextKey は `web-chat:<appSessionId>` で自動生成。
 * 同時に複数の Web セッションを保持・操作できる。
 */
export function createWebSession(
  opts: {
    title?: string;
    backend?: string;
    resumedFromSessionId?: string;
    interAgentPeerId?: string;
    executionOrigin?: 'manual' | 'automation';
    parentAppSessionId?: string;
    secret?: boolean;
  } & SessionSnapshotOptions = {}
): string {
  const appId = `${opts.secret || isSecretSession(opts.resumedFromSessionId) ? SECRET_PREFIX : ''}${generateAppSessionId()}`;
  const ctxKey = `${WEB_CHAT_CONTEXT_PREFIX}${appId}`;
  const resumedFrom = opts.resumedFromSessionId
    ? data.sessions[opts.resumedFromSessionId]
    : undefined;
  const externalSourceSessionId = resumedFrom
    ? resumedFrom.platform === 'discord' || resumedFrom.platform === 'slack'
      ? resumedFrom.id
      : resumedFrom.externalSourceSessionId
    : undefined;
  return registerSession(appId, ctxKey, {
    title: opts.title || '',
    platform: 'web',
    scope: 'interactive',
    executionOrigin:
      sessionExecutionOrigin(data.sessions[opts.parentAppSessionId || '']) === 'automation'
        ? 'automation'
        : opts.executionOrigin || 'manual',
    parentAppSessionId: opts.parentAppSessionId,
    agent: opts.backend ? { backend: opts.backend } : undefined,
    resumedFromSessionId: opts.resumedFromSessionId,
    externalSourceSessionId,
    workspaceId: opts.workspaceId ?? resumedFrom?.workspaceId,
    workspacePath: opts.workspacePath ?? resumedFrom?.workspacePath,
    projectId: opts.projectId ?? resumedFrom?.projectId,
    selectedAgentId: opts.selectedAgentId ?? resumedFrom?.selectedAgentId,
    selectedAgentConfig: opts.selectedAgentConfig ?? resumedFrom?.selectedAgentConfig,
    interAgentPeerId: opts.interAgentPeerId,
  });
}

/**
 * Web resume 元を消費済みにする。履歴は最初の発話にだけ注入する。
 */
export function clearResumedFromSessionId(appSessionId: string): void {
  const entry = data.sessions[appSessionId];
  if (!entry?.resumedFromSessionId) return;
  delete entry.resumedFromSessionId;
  saveSessionsToFile();
}

/**
 * 新しいセッションを作成してアクティブにする
 */
export function createSession(
  contextKey: string,
  opts: {
    platform?: string;
    scope?: SessionScope;
    title?: string;
    backend?: string;
    secret?: boolean;
  } & SessionSnapshotOptions = {}
): string {
  const appId = `${opts.secret ? SECRET_PREFIX : ''}${generateAppSessionId()}`;
  return registerSession(
    appId,
    contextKey,
    {
      title: opts.title || '',
      platform: opts.platform || 'discord',
      scope: opts.scope || 'interactive',
      agent: opts.backend ? { backend: opts.backend } : undefined,
      workspaceId: opts.workspaceId,
      workspacePath: opts.workspacePath,
      projectId: opts.projectId,
      webLinked: opts.webLinked,
      selectedAgentId: opts.selectedAgentId,
      agentBindingKey: opts.agentBindingKey,
      selectedAgentConfig: opts.selectedAgentConfig,
    },
    { notify: opts.webLinked === true }
  );
}

/** activeByContextを変更せず、1回のスケジュール実行を独立Sessionとして登録する。 */
export function createSchedulerSession(
  appId: string,
  contextKey: string,
  opts: { platform: string; title: string } & SessionSnapshotOptions
): string {
  return registerSession(
    appId,
    contextKey,
    {
      title: opts.title,
      platform: opts.platform,
      scope: 'scheduler',
      selectedAgentId: opts.selectedAgentId,
      selectedAgentConfig: opts.selectedAgentConfig,
      agentBindingKey: opts.agentBindingKey,
      workspaceId: opts.workspaceId,
      workspacePath: opts.workspacePath,
    },
    { activate: false, notify: true }
  );
}

/**
 * セッションにproviderSessionIdを後付け保存
 */
export function setProviderSessionId(
  appSessionId: string,
  providerSessionId: string,
  backend?: string,
  model?: string,
  effort?: string,
  sessionMode?: ProviderSessionMode,
  account?: string
): void {
  const entry = data.sessions[appSessionId];
  if (!entry) return;
  if (
    entry.agent?.providerSessionId !== providerSessionId ||
    (backend && backend !== entry.agent?.backend)
  ) {
    delete entry.providerModel;
  }
  entry.agent = {
    backend: backend || entry.agent?.backend || 'claude-code',
    model: backend ? model : (model ?? entry.agent?.model),
    effort: backend ? effort : (effort ?? entry.agent?.effort),
    account: backend ? account : entry.agent?.account,
    providerSessionId,
    sessionMode: sessionMode ?? entry.agent?.sessionMode,
  };
  entry.updatedAt = new Date().toISOString();
  saveSessionsToFile();
}

/** Persist backend continuation semantics before a request starts, including failed requests. */
export function setProviderSessionMode(
  appSessionId: string,
  backend: string,
  sessionMode: ProviderSessionMode
): void {
  const entry = data.sessions[appSessionId];
  if (!entry) return;
  if (entry.agent?.backend === backend && entry.agent.sessionMode === sessionMode) return;
  if (entry.agent?.backend !== backend) delete entry.providerModel;
  entry.agent = {
    ...entry.agent,
    backend,
    sessionMode,
  };
  entry.updatedAt = new Date().toISOString();
  saveSessionsToFile();
}

/** Persist before execution and whenever evidence changes, including failed turns. */
export function recordSessionModelExecution(appSessionId: string, execution: ModelExecution): void {
  const entry = data.sessions[appSessionId];
  if (!entry) return;
  const snapshot: ModelExecution = { ...execution, observedModels: [...execution.observedModels] };
  const history = (entry.modelHistory ??= []);
  const index = history.findIndex((item) => item.turnId === execution.turnId);
  if (index === -1) history.push(snapshot);
  else history[index] = snapshot;
  // An older concurrent request finishing later must not replace the newer current turn.
  if (!entry.modelExecution || entry.modelExecution.startedAt <= snapshot.startedAt) {
    entry.modelExecution = snapshot;
  }
  saveSessionsToFile();
  notifySessionChanges();
}

/**
 * 後方互換: setSession(channelId, providerSessionId, scope)
 * アクティブセッションが無ければ新規作成、あれば更新
 */
export function setSession(
  channelId: string,
  providerSessionId: string,
  scope: SessionScope = 'interactive'
): void {
  // Web contexts already identify their application session. A closed routing
  // pointer must never create an unrelated, empty Discord session.
  if (channelId.startsWith(WEB_CHAT_CONTEXT_PREFIX)) {
    const appId = channelId.slice(WEB_CHAT_CONTEXT_PREFIX.length);
    if (data.sessions[appId]?.platform === 'web') setProviderSessionId(appId, providerSessionId);
    return;
  }
  let appId = data.activeByContext[channelId];
  if (!appId || !data.sessions[appId]) {
    appId = createSession(channelId, { scope });
  }
  setProviderSessionId(appId, providerSessionId);
}

/**
 * セッションのタイトルを更新
 */
export function updateSessionTitle(appSessionId: string, title: string): void {
  if (isSecretSession(appSessionId)) return;
  const entry = data.sessions[appSessionId];
  if (!entry) return;
  entry.title = sanitizeSessionTitle(title);
  entry.updatedAt = new Date().toISOString();
  saveSessionsToFile();
  notifySessionChanges();
}

/** Webセッションの所属Projectを変更する。undefinedでProjectなしへ戻す。 */
export function updateSessionProject(appSessionId: string, projectId?: string): boolean {
  const entry = data.sessions[appSessionId];
  if (!entry || entry.platform !== 'web') return false;
  entry.projectId = projectId;
  entry.updatedAt = new Date().toISOString();
  saveSessionsToFile();
  return true;
}

export function updateSessionAgentBindingKey(
  appSessionId: string,
  agentBindingKey: string
): boolean {
  const entry = data.sessions[appSessionId];
  if (!entry) return false;
  entry.agentBindingKey = agentBindingKey;
  entry.updatedAt = new Date().toISOString();
  saveSessionsToFile();
  return true;
}

/** Clear retired agent selections without changing conversation history or project membership. */
export function clearClosedSessionAgentSelections(agentIds: string[], projectId?: string): void {
  let changed = false;
  for (const entry of Object.values(data.sessions)) {
    if (
      getSessionLifecycle(entry.id) === 'closed' &&
      (projectId === undefined || entry.projectId === projectId) &&
      entry.selectedAgentId &&
      agentIds.includes(entry.selectedAgentId)
    ) {
      delete entry.selectedAgentId;
      delete entry.selectedAgentConfig;
      changed = true;
    }
  }
  if (changed) {
    saveSessionsToFile();
    notifySessionChanges();
  }
}

export function updateSessionContextUsage(
  appSessionId: string,
  usage: Omit<SessionContextUsage, 'updatedAt'>
): boolean {
  const entry = data.sessions[appSessionId];
  if (!entry || !Number.isFinite(usage.contextWindow) || usage.contextWindow <= 0) return false;
  if (usage.usedTokens === undefined && usage.providerPercent === undefined) return false;
  if (
    usage.usedTokens !== undefined &&
    (!Number.isFinite(usage.usedTokens) || usage.usedTokens < 0)
  )
    return false;
  if (
    usage.providerPercent !== undefined &&
    (!Number.isFinite(usage.providerPercent) ||
      usage.providerPercent < 0 ||
      usage.providerPercent > 100)
  )
    return false;
  entry.contextUsage = { ...usage, updatedAt: new Date().toISOString() };
  saveSessionsToFile();
  notifySessionChanges();
  return true;
}

export function addSessionTokenUsage(
  appSessionId: string,
  usage: { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number }
): boolean {
  const entry = data.sessions[appSessionId];
  if (!entry) return false;
  const values = [usage.inputTokens, usage.cachedInputTokens, usage.outputTokens];
  if (values.some((value) => value !== undefined && (!Number.isFinite(value) || value < 0))) {
    return false;
  }
  const previous = entry.tokenUsage;
  entry.tokenUsage = {
    inputTokens: (previous?.inputTokens ?? 0) + (usage.inputTokens ?? 0),
    cachedInputTokens: (previous?.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0),
    outputTokens: (previous?.outputTokens ?? 0) + (usage.outputTokens ?? 0),
    updatedAt: new Date().toISOString(),
  };
  saveSessionsToFile();
  notifySessionChanges();
  return true;
}

export function addSessionProcessingTime(appSessionId: string, durationMs: number): boolean {
  const entry = data.sessions[appSessionId];
  if (!entry || !Number.isFinite(durationMs) || durationMs < 0) return false;
  entry.processingTime = {
    durationMs: (entry.processingTime?.durationMs ?? 0) + durationMs,
    updatedAt: new Date().toISOString(),
    source: 'measured',
  };
  saveSessionsToFile();
  notifySessionChanges();
  return true;
}

export function updateSessionEstimatedCost(
  appSessionId: string,
  cost: Omit<SessionEstimatedCost, 'updatedAt'>
): boolean {
  const entry = data.sessions[appSessionId];
  if (!entry || !Number.isFinite(cost.value) || cost.value < 0) return false;
  entry.estimatedCost = { ...cost, updatedAt: new Date().toISOString() };
  saveSessionsToFile();
  notifySessionChanges();
  return true;
}

export function replaceSessionProgressCard(
  appSessionId: string,
  input: { plan?: SessionProgressStep[]; note?: string; clear?: boolean }
): SessionProgressCard | undefined {
  const entry = data.sessions[appSessionId];
  if (!entry) return undefined;

  if (input.clear) {
    delete entry.progressCard;
    entry.updatedAt = new Date().toISOString();
    saveSessionsToFile();
    notifySessionChanges();
    return undefined;
  }

  const now = new Date().toISOString();
  entry.progressCard = {
    revision: (entry.progressCard?.revision ?? 0) + 1,
    updatedAt: now,
    plan: input.plan ?? [],
    ...(input.note ? { note: input.note } : {}),
  };
  entry.updatedAt = now;
  saveSessionsToFile();
  notifySessionChanges();
  return entry.progressCard;
}

export function updateSessionContextUsageByProviderSession(
  backend: string,
  providerSessionId: string,
  usage: Omit<SessionContextUsage, 'updatedAt'>,
  measuredAt?: number
): boolean {
  const entry = findLatestSessionByProviderSession(backend, providerSessionId);
  // Polling the same statusline snapshot is not a new context measurement.
  const previous = entry?.contextUsage;
  if (
    previous?.source === 'antigravity-acp' &&
    measuredAt !== undefined &&
    measuredAt <= Date.parse(previous.updatedAt)
  )
    return false;
  if (
    previous?.source === usage.source &&
    previous.usedTokens === usage.usedTokens &&
    previous.contextWindow === usage.contextWindow &&
    previous.providerPercent === usage.providerPercent
  )
    return false;
  return entry ? updateSessionContextUsage(entry.id, usage) : false;
}

function findLatestSessionByProviderSession(
  backend: string,
  providerSessionId: string
): SessionEntry | undefined {
  return Object.values(data.sessions).reduce<SessionEntry | undefined>((latest, candidate) => {
    if (
      candidate.agent?.backend !== backend ||
      candidate.agent.providerSessionId !== providerSessionId
    ) {
      return latest;
    }
    return !latest || candidate.updatedAt >= latest.updatedAt ? candidate : latest;
  }, undefined);
}

export function updateSessionProviderMetadata(
  backend: string,
  providerSessionId: string,
  title: unknown,
  providerModel?: string
): boolean {
  const sanitized = typeof title === 'string' ? truncateSessionTitle(title.trim()) : undefined;
  const entry = findLatestSessionByProviderSession(backend, providerSessionId);
  if (!entry) return false;
  const nextTitle = sanitized || entry.providerTitle;
  const nextModel = providerModel === undefined ? entry.providerModel : providerModel || undefined;
  if (entry.providerTitle === nextTitle && entry.providerModel === nextModel) return false;
  entry.providerTitle = nextTitle;
  entry.providerModel = nextModel;
  saveSessionsToFile();
  notifySessionChanges();
  return true;
}

export function updateSessionEstimatedCostByProviderSession(
  backend: string,
  providerSessionId: string,
  cost: Omit<SessionEstimatedCost, 'updatedAt'>
): boolean {
  const entry = findLatestSessionByProviderSession(backend, providerSessionId);
  const previous = entry?.estimatedCost;
  if (previous?.source === cost.source && previous.value === cost.value) return false;
  return entry ? updateSessionEstimatedCost(entry.id, cost) : false;
}

export function subscribeSessionChanges(listener: () => void): () => void {
  sessionChangeListeners.add(listener);
  return () => sessionChangeListeners.delete(listener);
}

/**
 * セッションのメッセージ数をインクリメント
 */
export function incrementMessageCount(appSessionId: string): void {
  const entry = data.sessions[appSessionId];
  if (!entry) return;
  entry.messageCount++;
  entry.updatedAt = new Date().toISOString();
  saveSessionsToFile();
  notifySessionChanges();
}

/**
 * セッションをアーカイブ
 */
export function archiveSession(appSessionId: string): void {
  if (isSecretSession(appSessionId)) {
    closeSession(appSessionId, 'archive');
    return;
  }
  const entry = data.sessions[appSessionId];
  if (!entry) return;
  entry.archived = true;
  entry.lifecycle = 'closed';
  entry.closedAt = new Date().toISOString();
  entry.closeReason = 'archive';
  // activeByContextから外す
  for (const [ctx, id] of Object.entries(data.activeByContext)) {
    if (id === appSessionId) {
      delete data.activeByContext[ctx];
    }
  }
  saveSessionsToFile();
}

/**
 * 既存セッションを指定contextKeyのアクティブにする（resume用）
 */
export function activateSession(contextKey: string, appSessionId: string): void {
  const entry = data.sessions[appSessionId];
  if (!entry) return;
  data.activeByContext[contextKey] = appSessionId;
  entry.archived = false;
  entry.lifecycle = 'open';
  delete entry.closedAt;
  delete entry.closeReason;
  entry.updatedAt = new Date().toISOString();
  saveSessionsToFile();
}

/** Reopen the same conversation without starting a turn or replacing another conversation. */
export function reopenSession(
  appSessionId: string
): 'opened' | 'not_found' | 'conflict' | 'unsupported' {
  const entry = data.sessions[appSessionId];
  if (!entry) return 'not_found';
  if (entry.scope === 'scheduler') return 'unsupported';
  const current = data.activeByContext[entry.contextKey];
  if (current && current !== appSessionId) return 'conflict';
  activateSession(entry.contextKey, appSessionId);
  notifySessionChanges();
  return 'opened';
}

/**
 * Sessionの会話ライフサイクルを返す。
 * 既存データにはlifecycleがないため、安全側でclosedとして扱う。
 * 実際に次の入力を受けた時点でensureSessionが明示的にopenへ移行する。
 */
export function getSessionLifecycle(appSessionId: string): SessionLifecycle {
  const entry = data.sessions[appSessionId];
  if (!entry) return 'closed';
  if (entry.lifecycle) return entry.lifecycle;
  return 'closed';
}

/** Sessionを終了済みにし、次回投稿のrouting pointerから外す。履歴は削除しない。 */
export function closeSession(appSessionId: string, reason: SessionCloseReason = 'other'): boolean {
  return closeSessions([{ id: appSessionId, reason }]).length > 0;
}

/** Close a batch with one persistence write and one subscriber notification. */
export function closeSessions(
  targets: ReadonlyArray<{ id: string; reason: SessionCloseReason }>
): string[] {
  const closed = new Set<string>();
  const now = new Date().toISOString();
  for (const { id, reason } of targets) {
    const entry = data.sessions[id];
    if (!entry || closed.has(id)) continue;
    entry.lifecycle = 'closed';
    entry.closedAt = now;
    entry.closeReason = reason;
    entry.updatedAt = now;
    closed.add(id);
  }
  if (closed.size === 0) return [];
  for (const [ctx, id] of Object.entries(data.activeByContext)) {
    if (closed.has(id)) delete data.activeByContext[ctx];
  }
  for (const id of closed) {
    if (isSecretSession(id)) {
      forgetSecretTranscript(id);
      forgetSecretContext(id);
      delete data.sessions[id];
    }
  }
  saveSessionsToFile();
  notifySessionChanges();
  return [...closed];
}

/** contextの現在Sessionを終了する。 */
export function closeActiveSession(
  contextKey: string,
  reason: SessionCloseReason = 'other'
): boolean {
  const appSessionId = data.activeByContext[contextKey];
  return appSessionId ? closeSession(appSessionId, reason) : false;
}

/**
 * セッションを完全削除（sessions.jsonから消す）
 */
export function removeSession(appSessionId: string): void {
  forgetSecretTranscript(appSessionId);
  forgetSecretContext(appSessionId);
  delete data.sessions[appSessionId];
  for (const [ctx, id] of Object.entries(data.activeByContext)) {
    if (id === appSessionId) {
      delete data.activeByContext[ctx];
    }
  }
  saveSessionsToFile();
  notifySessionChanges();
}

/**
 * セッションを削除（/newで使う）
 */
export function deleteSession(channelId: string): boolean {
  const appId = data.activeByContext[channelId];
  if (isSecretSession(appId)) return closeSession(appId!);
  if (appId) {
    delete data.activeByContext[channelId];
    saveSessionsToFile();
    return true;
  }
  return false;
}

/**
 * アクティブなappSessionIdを取得。無ければ新規作成
 */
export function ensureSession(
  contextKey: string,
  opts?: {
    platform?: string;
    scope?: SessionScope;
    backend?: string;
    secret?: boolean;
  } & SessionSnapshotOptions
): string {
  const existing = data.activeByContext[contextKey];
  if (existing && data.sessions[existing]) {
    const entry = data.sessions[existing];
    if (entry.lifecycle !== 'open') {
      entry.lifecycle = 'open';
      delete entry.closedAt;
      delete entry.closeReason;
      entry.updatedAt = new Date().toISOString();
      saveSessionsToFile();
    }
    return existing;
  }
  return createSession(contextKey, opts);
}

/**
 * 全セッション一覧（サイドバー用）
 */
export function listAllSessions(includeArchived = false): SessionEntry[] {
  return Object.values(data.sessions)
    .filter((s) => includeArchived || !s.archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * セッション数を取得
 */
export function getSessionCount(): number {
  return Object.keys(data.sessions).length;
}

/**
 * 全セッションをクリア（テスト用）
 */
export function clearSessions(): void {
  for (const id of Object.keys(data.sessions)) {
    forgetSecretTranscript(id);
    forgetSecretContext(id);
  }
  data = { activeByContext: {}, sessions: {} };
  sessionsPath = null;
}

/**
 * セッションがアイドル状態（一定時間経過）になったか判定する
 */
export function hasSessionGoneIdle(
  lastActivityIso: string | undefined,
  idleMs: number,
  now: number = Date.now()
): boolean {
  if (!lastActivityIso || idleMs <= 0) return false;
  const last = Date.parse(lastActivityIso);
  if (!Number.isFinite(last)) return false;
  return now - last >= idleMs;
}

/** Drop a deleted Team snapshot while preserving a separately selected channel Agent. */
export function clearClosedSessionTeamSelections(teamId: string): void {
  let changed = false;
  for (const entry of Object.values(data.sessions)) {
    if (
      getSessionLifecycle(entry.id) !== 'closed' ||
      entry.selectedAgentConfig?.team?.id !== teamId
    )
      continue;
    if (entry.selectedAgentId?.startsWith('team:')) delete entry.selectedAgentId;
    delete entry.selectedAgentConfig;
    changed = true;
  }
  if (changed) {
    saveSessionsToFile();
    notifySessionChanges();
  }
}
