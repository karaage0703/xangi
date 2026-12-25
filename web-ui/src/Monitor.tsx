import { monitorIdentity, useAccountDirectory } from './AIAccounts';
import {
  SESSION_SOURCE_FILTERS,
  sessionSource,
  type SessionSource,
} from '../../src/session-source';
import { ModelHistory, modelExecutionLabel, type ModelExecution } from './modelExecution';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppTopbar } from './AppTopbar';
import { ConfirmDialog } from './ConfirmDialog';
import { sessionPath } from './sessionPermalink';
import { coalesceRefresh } from './monitorRefresh';
import { formatContextUsage, type ContextUsage } from './chatPresentation';

export interface MonitorActivityHistory {
  state: string;
  summary: string;
  at: number;
}

export interface MonitorActivity {
  state: string;
  summary: string;
  active: boolean;
  toolLines?: string[];
  history?: MonitorActivityHistory[];
  startedAt?: number;
  updatedAt?: number;
  elapsedSec?: number;
  threadLabel?: string;
}

interface MonitorBackend {
  backend: string;
  model?: string;
  effort?: string;
}

interface MonitorOrigin {
  channelId?: string;
  channelName?: string;
  threadId?: string;
  threadName?: string;
}

interface MonitorContextUsage extends ContextUsage {
  updatedAt: string;
}

interface MonitorEstimatedCost {
  value: number;
  updatedAt: string;
}

interface MonitorTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  updatedAt: string;
}

interface MonitorProcessingTime {
  durationMs: number;
  updatedAt: string;
  source?: 'measured' | 'session-elapsed';
}

export interface UsageWindow {
  label: string;
  usedPercent: number;
  resetsAt?: number;
  windowDurationMins?: number;
}

interface UsageGroup {
  id: string;
  label: string;
  description?: string;
  planType?: string;
  windows: UsageWindow[];
}

interface UsageProvider {
  unavailable?: boolean;
  id: string;
  label: string;
  sourceUpdatedAt?: string;
  sourceType?: 'live' | 'snapshot';
  groups: UsageGroup[];
}

export interface MonitorSession {
  connectionId?: string;
  modelExecution?: ModelExecution;
  modelHistory?: ModelExecution[];
  id: string;
  title?: string;
  platform?: string;
  scope?: 'interactive' | 'scheduler';
  executionOrigin?: 'manual' | 'automation';
  contextKey?: string;
  createdAt?: string;
  updatedAt?: string;
  messageCount?: number;
  isActive?: boolean;
  isCurrent?: boolean;
  lifecycle?: 'open' | 'closed';
  parentAppSessionId?: string;
  agentWork?: {
    runId: string;
    teamId?: string;
    teamName?: string;
    memberId?: string;
    assignment?: string;
    delivery?: 'team' | 'failed' | 'delivered' | 'pending';
  };
  agentRunStatus?: 'queued' | 'running' | 'succeeded' | 'failed';
  sessionMode?: 'stateful' | 'stateless';
  closedAt?: string;
  closeReason?: string;
  activity?: MonitorActivity;
  backend?: MonitorBackend;
  origin?: MonitorOrigin;
  contextUsage?: MonitorContextUsage;
  tokenUsage?: MonitorTokenUsage;
  processingTime?: MonitorProcessingTime;
  estimatedCost?: MonitorEstimatedCost;
  providerTitle?: string;
  providerModel?: string;
  progressCard?: {
    revision: number;
    updatedAt: string;
    note?: string;
    plan: Array<{
      step: string;
      status: 'pending' | 'in_progress' | 'completed';
    }>;
  };
}

export interface MonitorWorkGroup {
  parentId: string;
  parent?: MonitorSession;
  children: MonitorSession[];
}
/** Group by the actual parent session, retaining orphans and distinct runs of the same agent. */
export function monitorWorkGroups(sessions: MonitorSession[]): MonitorWorkGroup[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const groups = new Map<string, MonitorWorkGroup>();
  for (const child of sessions) {
    const parentId = child.parentAppSessionId;
    if (!parentId || parentId === child.id) continue;
    let group = groups.get(parentId);
    if (!group) {
      group = { parentId, parent: byId.get(parentId), children: [] };
      groups.set(parentId, group);
    }
    group.children.push(child);
  }
  return [...groups.values()];
}

export function monitorChildSummary(children: MonitorSession[]): string {
  const running = children.filter((s) => monitorLane(s) === 'working' && isRunning(s)).length;
  const completed = children.filter((s) => monitorLane(s) === 'completed').length;
  const review = children.filter(
    (s) =>
      s.lifecycle === 'open' &&
      !isRunning(s) &&
      (s.agentRunStatus === 'succeeded' || s.agentRunStatus === 'failed')
  ).length;
  const waiting = children.length - running - completed - review;
  return [
    `子の作業 ${children.length}件`,
    running ? `実行・待機 ${running}件` : '',
    review ? `結果確認待ち ${review}件` : '',
    completed ? `完了 ${completed}件` : '',
    waiting ? `入力待ち ${waiting}件` : '',
  ]
    .filter(Boolean)
    .join(' / ');
}

function MonitorRelations({
  session,
  parent,
  children,
  onSelect,
}: {
  session: MonitorSession;
  parent?: MonitorSession;
  children: MonitorSession[];
  onSelect: (id: string) => void;
}) {
  if (!session.parentAppSessionId && !session.agentWork && !children.length) return null;
  return (
    <div className="monitor-card-relations" aria-label="親子の作業">
      {session.agentWork?.teamName && (
        <span className="monitor-card-team">Team: {session.agentWork.teamName}</span>
      )}
      {session.parentAppSessionId && (
        <div className="monitor-card-parent">
          <span>子の作業 / 親: </span>
          {parent ? (
            <button type="button" onClick={() => onSelect(parent.id)}>
              {parent.title || parent.id}
            </button>
          ) : (
            <a href={sessionPath(session.parentAppSessionId)}>親の会話を開く（表示範囲外）</a>
          )}
        </div>
      )}
      {session.agentWork?.delivery === 'failed' && <span role="status">親への結果通知に失敗</span>}
      {session.agentWork?.delivery === 'delivered' && <span>親へ結果通知済み</span>}
      {children.length > 0 && (
        <details className="monitor-card-children">
          <summary>{monitorChildSummary(children)}</summary>
          <ul>
            {children.map((child) => (
              <li key={child.id}>
                <button type="button" onClick={() => onSelect(child.id)}>
                  {child.title || child.id}
                </button>
                <span>{stateLabel(child)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export interface MonitorSessionsResponse {
  sessions?: MonitorSession[];
  meta?: {
    limit?: number;
    total?: number;
    hasMore?: boolean;
    nextOffset?: number | null;
    processCwd?: string;
    workdir?: string;
  };
}

interface AccountUsageResponse {
  providers?: UsageProvider[];
  updatedAt?: string;
  stale?: boolean;
}

interface MonitorActivityEvent {
  type: 'turn.started' | 'turn.complete' | 'turn.aborted' | 'agent.error';
  thread_id: string;
  thread_label?: string;
  platform?: string;
  user_text?: string;
  text?: string;
  message?: string;
  ts: number;
}

type MonitorFilter = SessionSource;
export type MonitorTimeRange = '24h' | '7d' | '30d' | 'all';
export type MonitorLane = 'working' | 'completed';
export type UsageDisplayMode = 'used' | 'remaining';
export const DEFAULT_USAGE_DISPLAY_MODE: UsageDisplayMode = 'used';

const PAGE_SIZE = 200;
const USAGE_VISIBILITY_KEY = 'xangi.monitor.hidden-usage-providers';
export const USAGE_DISPLAY_MODE_KEY = 'xangi:monitor-usage-mode';

export function resolveUsageDisplayMode(stored: string | null | undefined): UsageDisplayMode {
  return stored === 'remaining' ? 'remaining' : DEFAULT_USAGE_DISPLAY_MODE;
}

const FILTERS = SESSION_SOURCE_FILTERS;

const TIME_RANGES: Array<{ value: MonitorTimeRange; label: string; durationMs?: number }> = [
  { value: '24h', label: '24時間', durationMs: 24 * 60 * 60 * 1000 },
  { value: '7d', label: '7日', durationMs: 7 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: '30日', durationMs: 30 * 24 * 60 * 60 * 1000 },
  { value: 'all', label: 'すべて' },
];

const LANES: Array<{ value: MonitorLane; label: string; description: string }> = [
  { value: 'working', label: '作業中', description: '実行中・入力待ちの会話' },
  { value: 'completed', label: '完了', description: '選択期間内に完了・再開可能' },
];

export function monitorTimeRange(range: MonitorTimeRange): {
  label: string;
  durationMs?: number;
} {
  return TIME_RANGES.find((item) => item.value === range) || TIME_RANGES[0];
}

export function usagePacePercent(
  window: Pick<UsageWindow, 'resetsAt' | 'windowDurationMins'>,
  now = Date.now()
): number | undefined {
  if (!window.resetsAt || !window.windowDurationMins || window.windowDurationMins <= 0) {
    return undefined;
  }
  const durationMs = window.windowDurationMins * 60_000;
  const startMs = window.resetsAt * 1000 - durationMs;
  return Math.min(100, Math.max(0, ((now - startMs) / durationMs) * 100));
}

export function usageDisplayPercent(usedPercent: number, mode: UsageDisplayMode): number {
  return mode === 'used'
    ? Math.max(0, Math.min(100, Math.round(usedPercent)))
    : Math.max(0, Math.min(100, 100 - Math.round(usedPercent)));
}

export function usageBarWidth(usedPercent: number, mode: UsageDisplayMode): number {
  return mode === 'used'
    ? Math.min(100, Math.max(0, usedPercent))
    : Math.min(100, Math.max(0, 100 - usedPercent));
}

export function usageDisplayPace(pace: number, mode: UsageDisplayMode): number {
  return mode === 'used'
    ? Math.min(100, Math.max(0, pace))
    : Math.min(100, Math.max(0, 100 - pace));
}

export function formatEstimatedCost(value: number): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 6,
  });
}

export function usageGroupPresentation(
  group: Pick<UsageGroup, 'id' | 'label' | 'description' | 'planType'>
): {
  title: string;
  description: string;
} {
  const plan = group.planType ? ` · ${group.planType}` : '';
  if (group.id === 'codex') {
    return { title: 'Codex共通枠', description: `${group.label}${plan}` };
  }
  return {
    title: group.label,
    description: [group.description, group.planType].filter(Boolean).join(' · '),
  };
}

export function visibleUsageGroups(groups: UsageGroup[]): UsageGroup[] {
  return groups.filter((group) => group.id !== 'codex_bengalfox');
}

export function displayUsageProviders(providers: UsageProvider[]): UsageProvider[] {
  return providers
    .map((provider) => ({
      ...provider,
      groups: visibleUsageGroups(provider.groups),
    }))
    .filter((provider) => provider.unavailable || provider.groups.length > 0);
}

export function accountUsageStatusLabel(stale?: boolean): string | undefined {
  return stale ? '前回値' : undefined;
}

function isRunning(session: MonitorSession): boolean {
  return (
    session.isActive === true ||
    session.agentRunStatus === 'queued' ||
    session.agentRunStatus === 'running' ||
    (session.scope === 'scheduler' && session.lifecycle === 'open')
  );
}

export function isMonitorVisible(session: MonitorSession): boolean {
  if (sessionSource(session) === 'scheduler') return true;
  return isRunning(session) || session.sessionMode !== 'stateless';
}

export function totalSessionTokens(usage?: MonitorTokenUsage): number | undefined {
  if (!usage) return undefined;
  return usage.inputTokens + usage.outputTokens;
}

export function formatSessionTokens(tokens?: number): string | undefined {
  if (!Number.isFinite(tokens)) return undefined;
  if ((tokens as number) < 1_000) return Math.round(tokens as number).toLocaleString();

  const units = [
    { threshold: 1_000_000_000, suffix: 'B' },
    { threshold: 1_000_000, suffix: 'M' },
    { threshold: 1_000, suffix: 'K' },
  ];
  const unit = units.find(({ threshold }) => (tokens as number) >= threshold);
  if (!unit) return Math.round(tokens as number).toLocaleString();
  return `${((tokens as number) / unit.threshold).toFixed(1).replace(/\.0$/, '')}${unit.suffix}`;
}

export function formatProcessingDuration(durationMs?: number): string | undefined {
  if (!Number.isFinite(durationMs) || (durationMs as number) < 0) return undefined;
  const totalSeconds = Math.floor((durationMs as number) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}時間${minutes}分`;
  if (minutes > 0) return `${minutes}分${seconds}秒`;
  return `${seconds}秒`;
}

export function formatSessionProcessingTime(
  processingTime?: MonitorProcessingTime
): string | undefined {
  const duration = formatProcessingDuration(processingTime?.durationMs);
  if (!duration) return undefined;
  return processingTime?.source === 'session-elapsed' ? `約${duration}` : duration;
}

export function isWithinMonitorTimeRange(
  session: MonitorSession,
  range: MonitorTimeRange,
  now = Date.now()
): boolean {
  const durationMs = monitorTimeRange(range).durationMs;
  if (durationMs === undefined) return true;
  const updatedAt = Date.parse(session.updatedAt || session.createdAt || '');
  return Number.isFinite(updatedAt) && now - updatedAt < durationMs;
}

export function matchesFilter(session: MonitorSession, filters: readonly MonitorFilter[]): boolean {
  return filters.includes(sessionSource(session));
}

export function monitorLane(session: MonitorSession): MonitorLane {
  if (session.lifecycle !== 'open') return 'completed';
  return 'working';
}

function platformLabel(platform?: string): string {
  if (platform === 'discord') return 'D';
  if (platform === 'slack') return 'S';
  if (platform === 'web') return 'W';
  return (platform || '?').slice(0, 1);
}

function platformName(platform?: string): string {
  if (platform === 'discord') return 'Discord';
  if (platform === 'slack') return 'Slack';
  if (platform === 'web') return 'Web';
  return platform || 'Unknown';
}

export function stateLabel(session: MonitorSession): string {
  if (monitorLane(session) === 'completed') return '完了';
  if (session.agentRunStatus === 'queued') return '実行待ち';
  if (!isRunning(session)) {
    if (session.agentRunStatus === 'succeeded') return '結果確認待ち';
    if (session.agentRunStatus === 'failed') return '失敗・確認待ち';
    if (session.activity?.state === 'error') return 'エラー';
    if (session.activity?.state === 'aborted') return '中断';
    return '入力待ち';
  }
  if (session.activity?.state === 'tool') return 'tool実行中';
  if (session.activity?.state === 'streaming') return '応答中';
  if (session.activity?.state === 'thinking') return '考え中';
  return session.activity?.state || '実行中';
}

function stateDescription(session: MonitorSession): string {
  if (monitorLane(session) === 'completed') return '履歴から再開・分岐できる';
  if (isRunning(session)) return '今このターンが動いている';
  return 'このセッションで会話を継続できる';
}

export function sessionLine(session: MonitorSession): string {
  const currentStep = session.progressCard?.plan.find((item) => item.status === 'in_progress');
  return (
    session.activity?.summary ||
    (session.agentRunStatus === 'queued'
      ? '子の作業の開始を待っています'
      : session.agentRunStatus === 'running'
        ? '子の作業を実行中'
        : session.lifecycle === 'open' && session.agentRunStatus === 'succeeded'
          ? '結果確認待ち: 確認後に完了にできます'
          : session.lifecycle === 'open' && session.agentRunStatus === 'failed'
            ? '失敗した結果の確認待ち'
            : undefined) ||
    (currentStep ? `現在: ${currentStep.step}` : undefined) ||
    (session.scope === 'scheduler' && isRunning(session) ? 'スケジュールを実行中' : undefined) ||
    (monitorLane(session) === 'completed' ? '完了: 現在の処理なし' : '次の入力を待っています')
  );
}

export function sessionProgressSummary(
  session: MonitorSession
): { current: string; completed: number; total: number } | undefined {
  const plan = session.progressCard?.plan;
  if (!plan?.length) return undefined;
  const currentStep = plan.find((item) => item.status === 'in_progress');
  const completed = plan.filter((item) => item.status === 'completed').length;
  return {
    current: currentStep?.step || (completed === plan.length ? '全工程完了' : '開始前'),
    completed,
    total: plan.length,
  };
}

function progressStatusLabel(status: 'pending' | 'in_progress' | 'completed'): string {
  if (status === 'completed') return '完了';
  if (status === 'in_progress') return '現在';
  return '未着手';
}

export function conversationLabel(session: MonitorSession): string {
  if (session.platform === 'web') return 'Web Chat';
  const channelName = session.origin?.channelName || session.activity?.threadLabel;
  const channel = channelName ? `#${channelName.replace(/^#/, '')}` : session.origin?.channelId;
  return `${platformName(session.platform)} · ${channel || '-'}`;
}

function formatAge(value?: string, now = Date.now()): string {
  const time = Date.parse(value || '');
  if (!Number.isFinite(time)) return '';
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatTime(time?: number): string {
  return Number.isFinite(time) ? new Date(time as number).toLocaleTimeString() : '--';
}

export function activityFromEvent(
  session: MonitorSession,
  event: MonitorActivityEvent
): MonitorSession {
  const active = event.type === 'turn.started';
  const state =
    event.type === 'turn.started'
      ? 'thinking'
      : event.type === 'turn.complete'
        ? 'complete'
        : event.type === 'turn.aborted'
          ? 'aborted'
          : 'error';
  const summary =
    event.type === 'turn.started'
      ? event.user_text
        ? `考え中: ${event.user_text.slice(0, 80)}`
        : '考え中'
      : event.type === 'turn.complete'
        ? '完了'
        : event.type === 'turn.aborted'
          ? '中断'
          : event.message || 'エラー';
  const at = event.ts * 1000;
  const history = [...(session.activity?.history || []), { state, summary, at }].slice(-12);
  const startedAt = active ? at : session.activity?.startedAt;
  const elapsedSec =
    active || !Number.isFinite(startedAt)
      ? 0
      : Math.max(0, Math.floor((at - (startedAt as number)) / 1000));

  return {
    ...session,
    ...(active
      ? {
          lifecycle: 'open' as const,
          closedAt: undefined,
          closeReason: undefined,
        }
      : {}),
    isActive: active,
    updatedAt: new Date(at).toISOString(),
    activity: {
      ...session.activity,
      state,
      summary,
      active,
      history,
      startedAt,
      updatedAt: at,
      elapsedSec,
    },
  };
}

export function applyActivitySnapshot(
  session: MonitorSession,
  activity: MonitorActivity
): MonitorSession {
  return {
    ...session,
    ...(activity.active
      ? {
          lifecycle: 'open' as const,
          closedAt: undefined,
          closeReason: undefined,
        }
      : {}),
    isActive: activity.active,
    updatedAt: new Date(activity.updatedAt || Date.now()).toISOString(),
    activity,
  };
}

export function sessionMatchesActivityThread(threadId: string, session: MonitorSession): boolean {
  const separator = threadId.indexOf(':');
  if (separator < 0) return false;
  const platform = threadId.slice(0, separator);
  const context = threadId.slice(separator + 1);
  if (platform.endsWith('-schedule')) {
    return (
      session.scope === 'scheduler' &&
      session.platform === platform.slice(0, -'-schedule'.length) &&
      session.id === context
    );
  }
  if (session.scope === 'scheduler') return false;
  return (
    session.platform === platform &&
    (platform === 'web' ? session.id === context : session.contextKey === context)
  );
}

function eventMatchesSession(event: MonitorActivityEvent, session: MonitorSession): boolean {
  return sessionMatchesActivityThread(event.thread_id, session);
}

export function revealMonitorDetail(
  element: Pick<HTMLElement, 'getBoundingClientRect' | 'scrollIntoView'>,
  prefersReducedMotion: boolean,
  viewportHeight: number
): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.top >= 0 && rect.bottom <= viewportHeight) return false;
  element.scrollIntoView({
    behavior: prefersReducedMotion ? 'auto' : 'smooth',
    block: 'start',
  });
  return true;
}

export function Monitor() {
  const { data: directory } = useAccountDirectory(true);
  const [sessions, setSessions] = useState<MonitorSession[]>([]);
  const [filters, setFilters] = useState<MonitorFilter[]>(['chat', 'web']);
  const [timeRange, setTimeRange] = useState<MonitorTimeRange>('24h');
  const [selectedId, setSelectedId] = useState('');
  const [online, setOnline] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number>();
  const [clock, setClock] = useState(Date.now());
  const [source, setSource] = useState('source --');
  const [closingIds, setClosingIds] = useState<Set<string>>(new Set());
  const pendingActions = useRef(new Set<string>());
  const [undoAction, setUndoAction] = useState<{
    session: MonitorSession;
    title: string;
    reopen: boolean;
  } | null>(null);
  const actionInFlight = useRef(false);
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [closeAllWaitingOpen, setCloseAllWaitingOpen] = useState(false);
  const [closingAllWaiting, setClosingAllWaiting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [accountUsage, setAccountUsage] = useState<AccountUsageResponse>();
  const [usageDisplayMode, setUsageDisplayMode] = useState<UsageDisplayMode>(() => {
    try {
      return resolveUsageDisplayMode(localStorage.getItem(USAGE_DISPLAY_MODE_KEY));
    } catch {
      return DEFAULT_USAGE_DISPLAY_MODE;
    }
  });
  const [hiddenUsageProviders, setHiddenUsageProviders] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(USAGE_VISIBILITY_KEY) || '[]') as string[];
    } catch {
      return [];
    }
  });
  const sessionsRef = useRef<MonitorSession[]>([]);
  const loadSequenceRef = useRef(0);
  const detailRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!selectedId) return;
    const frame = window.requestAnimationFrame(() => {
      const detail = detailRef.current;
      if (!detail) return;
      revealMonitorDetail(
        detail,
        window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        window.innerHeight
      );
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedId]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch('/api/usage', { cache: 'no-store' });
        if (!response.ok) return;
        const data = (await response.json()) as AccountUsageResponse;
        if (!cancelled) setAccountUsage(data);
      } catch {
        // Session monitoring remains useful when a provider usage probe is unavailable.
      }
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const applySnapshot = useCallback((data: MonitorSessionsResponse) => {
    const nextSessions = (data.sessions || []).filter(isMonitorVisible);
    sessionsRef.current = nextSessions;
    setSessions(nextSessions);
    setSelectedId((current) =>
      current && nextSessions.some((session) => session.id === current) ? current : ''
    );
    if (data.meta) {
      setSource(`process ${data.meta.processCwd || '-'} / data ${data.meta.workdir || '-'}`);
    }
    setUpdatedAt(Date.now());
    setOnline(true);
  }, []);

  const fetchSessions = useCallback(async () => {
    if (pendingActions.current.size > 0 || actionInFlight.current) return;
    const sequence = ++loadSequenceRef.current;
    const loadLifecycle = async (lifecycle: 'open' | 'closed') => {
      const collected: MonitorSession[] = [];
      let offset = 0;
      while (true) {
        const params = new URLSearchParams({
          limit: String(PAGE_SIZE),
          offset: String(offset),
          lifecycle,
          includeConnections: 'true',
        });
        if (lifecycle === 'closed') {
          const durationMs = monitorTimeRange(timeRange).durationMs;
          if (durationMs !== undefined) {
            params.set('updatedSince', new Date(Date.now() - durationMs).toISOString());
          }
        }
        const response = await fetch(`/api/sessions?${params}`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as MonitorSessionsResponse;
        collected.push(...(data.sessions || []));
        if (!data.meta?.hasMore) return { sessions: collected, meta: data.meta };
        offset = data.meta.nextOffset ?? collected.length;
      }
    };
    const [open, closed] = await Promise.all([loadLifecycle('open'), loadLifecycle('closed')]);
    if (sequence === loadSequenceRef.current) {
      applySnapshot({
        sessions: [...open.sessions, ...closed.sessions],
        meta: {
          ...open.meta,
          total: open.sessions.length + closed.sessions.length,
          limit: open.sessions.length + closed.sessions.length,
        },
      });
    }
  }, [applySnapshot, timeRange]);

  const loadSessions = useMemo(() => coalesceRefresh(fetchSessions), [fetchSessions]);

  const changeSessionState = useCallback(
    async (session: MonitorSession, reopen: boolean, undo = false) => {
      if (actionInFlight.current || pendingActions.current.has(session.id)) return;
      pendingActions.current.add(session.id);
      setClosingIds(new Set(pendingActions.current));
      ++loadSequenceRef.current;
      setActionError('');
      try {
        const response = await fetch(
          `/api/sessions/${encodeURIComponent(session.id)}/${reopen ? 'reopen' : 'close'}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          }
        );
        if (!response.ok) {
          const body = await response.json();
          throw new Error(body.error || `HTTP ${response.status}`);
        }
        setUndoAction(
          undo ? null : { session, title: session.title || session.id, reopen: !reopen }
        );
        // Invalidate snapshots started before this mutation and reflect its acknowledgement.
        ++loadSequenceRef.current;
        const nextSessions = sessionsRef.current.map((item) =>
          item.id === session.id
            ? {
                ...item,
                lifecycle: reopen ? ('open' as const) : ('closed' as const),
                closedAt: reopen ? undefined : new Date().toISOString(),
                closeReason: reopen ? undefined : 'monitor',
                updatedAt: new Date().toISOString(),
              }
            : item
        );
        sessionsRef.current = nextSessions;
        setSessions(nextSessions);
        window.requestAnimationFrame(() => {
          if (!undo) undoButtonRef.current?.focus({ preventScroll: true });
          else
            document
              .querySelector<HTMLButtonElement>(`[data-state-session="${CSS.escape(session.id)}"]`)
              ?.focus();
        });
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        pendingActions.current.delete(session.id);
        setClosingIds(new Set(pendingActions.current));
        void loadSessions().catch(() => setOnline(false));
      }
    },
    [loadSessions]
  );

  const waitingSessions = useMemo(
    () => sessions.filter((session) => monitorLane(session) === 'working' && !isRunning(session)),
    [sessions]
  );

  const closeAllWaitingSessions = useCallback(async () => {
    if (actionInFlight.current || pendingActions.current.size > 0) return;
    const targets = sessionsRef.current.filter(
      (session) => monitorLane(session) === 'working' && !isRunning(session)
    );
    if (targets.length === 0) {
      setCloseAllWaitingOpen(false);
      return;
    }
    actionInFlight.current = true;
    ++loadSequenceRef.current;
    setUndoAction(null);
    setClosingAllWaiting(true);
    setActionError('');
    try {
      const response = await fetch('/api/sessions/close-waiting', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: targets.map((session) => session.id) }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { results: Array<{ id: string; status: string }> };
      const running = data.results.filter((result) => result.status === 'running').length;
      const failed = data.results.filter(
        (result) => result.status === 'failed' || result.status === 'not_found'
      ).length;
      const closedIds = new Set(
        data.results
          .filter((result) => result.status === 'closed' || result.status === 'already_closed')
          .map((result) => result.id)
      );
      ++loadSequenceRef.current;
      const nextSessions = sessionsRef.current.map((session) =>
        closedIds.has(session.id)
          ? {
              ...session,
              lifecycle: 'closed' as const,
              closedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }
          : session
      );
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      const notices = [];
      if (running > 0) notices.push(`実行中の${running}件は完了せずに残しました`);
      if (failed > 0) notices.push(`${targets.length}件中${failed}件を変更できませんでした`);
      setActionError(notices.join('。'));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCloseAllWaitingOpen(false);
      actionInFlight.current = false;
      setClosingAllWaiting(false);
      void loadSessions().catch(() => setOnline(false));
    }
  }, [closingAllWaiting, loadSessions]);

  const hasRunningSession = sessions.some(isRunning);
  useEffect(() => {
    const interval = window.setInterval(
      () => setClock(Date.now()),
      hasRunningSession ? 1000 : 60_000
    );
    return () => window.clearInterval(interval);
  }, [hasRunningSession]);

  useEffect(() => {
    const params = new URLSearchParams({ mode: 'changes' });
    const durationMs = monitorTimeRange(timeRange).durationMs;
    if (durationMs !== undefined)
      params.set('updatedSince', new Date(Date.now() - durationMs).toISOString());
    const eventSource = new EventSource(`/api/sessions/stream?${params}`);
    eventSource.onopen = () => setOnline(true);
    eventSource.onerror = () => setOnline(false);
    eventSource.addEventListener('sessions', (rawEvent) => {
      try {
        applySnapshot(
          JSON.parse((rawEvent as MessageEvent<string>).data) as MonitorSessionsResponse
        );
      } catch {
        setOnline(false);
      }
    });
    eventSource.addEventListener('session_changes', (rawEvent) => {
      try {
        const { upsert, removed } = JSON.parse((rawEvent as MessageEvent<string>).data) as {
          upsert: MonitorSession[];
          removed: string[];
        };
        const rows = new Map(sessionsRef.current.map((row) => [row.id, row]));
        for (const id of removed) rows.delete(id);
        for (const row of upsert) rows.set(row.id, row);
        applySnapshot({ sessions: [...rows.values()] });
      } catch {
        setOnline(false);
      }
    });
    eventSource.addEventListener('activity', (rawEvent) => {
      try {
        const event = JSON.parse((rawEvent as MessageEvent<string>).data) as MonitorActivityEvent;
        const matched = sessionsRef.current.some((session) => eventMatchesSession(event, session));
        if (matched) {
          const updatedSessions = sessionsRef.current
            .map((session) =>
              eventMatchesSession(event, session) ? activityFromEvent(session, event) : session
            )
            .filter(isMonitorVisible);
          sessionsRef.current = updatedSessions;
          setSessions(updatedSessions);
        }
        setUpdatedAt(Date.now());
        setOnline(true);
        // Durable membership changes arrive through session_changes.
      } catch {
        setOnline(false);
      }
    });
    eventSource.addEventListener('activity_snapshot', (rawEvent) => {
      try {
        const data = JSON.parse((rawEvent as MessageEvent<string>).data) as {
          threadId: string;
          activity: MonitorActivity;
        };
        const updatedSessions = sessionsRef.current
          .map((session) => {
            const isMatch = sessionMatchesActivityThread(data.threadId, session);
            return isMatch ? applyActivitySnapshot(session, data.activity) : session;
          })
          .filter(isMonitorVisible);
        sessionsRef.current = updatedSessions;
        setSessions(updatedSessions);
        setUpdatedAt(Date.now());
        setOnline(true);
        // The stream supplies additions/removals without paginated re-fetches.
      } catch {
        setOnline(false);
      }
    });

    return () => eventSource.close();
  }, [applySnapshot, timeRange]);

  const filteredSessions = useMemo(
    () => sessions.filter((session) => matchesFilter(session, filters)),
    [filters, sessions]
  );

  const visibleSessions = useMemo(
    () =>
      [...filteredSessions]
        .sort(
          (a, b) =>
            Number(isRunning(b)) - Number(isRunning(a)) ||
            String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
        )
        .filter(
          (session) =>
            monitorLane(session) !== 'completed' ||
            isWithinMonitorTimeRange(session, timeRange, clock)
        ),
    [clock, filteredSessions, timeRange]
  );

  const sessionsByLane = useMemo(
    () =>
      Object.fromEntries(
        LANES.map((lane) => [
          lane.value,
          visibleSessions.filter((session) => monitorLane(session) === lane.value),
        ])
      ) as Record<MonitorLane, MonitorSession[]>,
    [visibleSessions]
  );

  const sessionById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const childrenByParent = useMemo(
    () =>
      new Map(monitorWorkGroups(visibleSessions).map((group) => [group.parentId, group.children])),
    [visibleSessions]
  );
  const selected = sessionById.get(selectedId);
  const runningCount = sessionsByLane.working.filter(isRunning).length;
  const workingCount = sessionsByLane.working.length;
  const completedCount = sessionsByLane.completed.length;
  const usageProviders = displayUsageProviders(accountUsage?.providers || []);
  const visibleUsageProviders = usageProviders.filter(
    (provider) => !hiddenUsageProviders.includes(provider.id)
  );
  const setProviderHidden = (providerId: string, hidden: boolean) => {
    setHiddenUsageProviders((current) => {
      const next = hidden
        ? [...new Set([...current, providerId])]
        : current.filter((id) => id !== providerId);
      localStorage.setItem(USAGE_VISIBILITY_KEY, JSON.stringify(next));
      return next;
    });
  };
  const selectUsageDisplayMode = (mode: UsageDisplayMode) => {
    setUsageDisplayMode(mode);
    localStorage.setItem(USAGE_DISPLAY_MODE_KEY, mode);
  };

  return (
    <main className="monitor-page">
      <AppTopbar current="monitor" />
      <header className="monitor-header">
        <div className="monitor-header-primary">
          <h1>Monitor</h1>
        </div>
        <div className="monitor-header-meta">
          <span className="monitor-pill monitor-updated">
            {updatedAt ? new Date(updatedAt).toLocaleTimeString() : '--'}
          </span>
          <span className={`monitor-pill monitor-status ${online ? 'online' : 'offline'}`}>
            {online
              ? `online ${visibleSessions.length}/${filteredSessions.length} shown`
              : 'offline'}
          </span>
          <span className="monitor-pill monitor-source">{source}</span>
        </div>
        <span className="sr-only" role="status" aria-live="polite">
          {online ? 'Monitor online' : 'Monitor offline'}
        </span>
      </header>

      <nav className="monitor-toolbar" aria-label="filters">
        <span className="monitor-toolbar-label">表示</span>
        {FILTERS.map((item) => (
          <button
            type="button"
            className={`monitor-filter ${filters.includes(item.value) ? 'active' : ''}`}
            aria-pressed={filters.includes(item.value)}
            data-filter={item.value}
            key={item.value}
            onClick={() =>
              setFilters((current) =>
                current.includes(item.value)
                  ? current.filter((value) => value !== item.value)
                  : [...current, item.value]
              )
            }
          >
            {item.label}
          </button>
        ))}
        <span className="monitor-toolbar-label monitor-time-range-label">期間</span>
        <select
          className="monitor-time-range"
          aria-label="完了セッションの表示期間"
          value={timeRange}
          onChange={(event) => setTimeRange(event.target.value as MonitorTimeRange)}
        >
          {TIME_RANGES.map((item) => (
            <option value={item.value} key={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="monitor-bulk-close"
          disabled={waitingSessions.length === 0 || closingAllWaiting || closingIds.size > 0}
          onClick={() => setCloseAllWaitingOpen(true)}
        >
          入力待ちをすべて完了
        </button>
      </nav>

      <section className="monitor-content">
        {usageProviders.length > 0 && (
          <section className="monitor-usage" aria-label="AI利用量">
            <header className="monitor-usage-header">
              <div>
                <h2>AI利用量</h2>
              </div>
              <div className="monitor-usage-controls">
                <div className="monitor-usage-mode-toggle" role="group" aria-label="利用量の表示">
                  <button
                    type="button"
                    className={`monitor-usage-mode-button ${usageDisplayMode === 'used' ? 'active' : ''}`}
                    aria-pressed={usageDisplayMode === 'used'}
                    onClick={() => selectUsageDisplayMode('used')}
                  >
                    使用量
                  </button>
                  <button
                    type="button"
                    className={`monitor-usage-mode-button ${usageDisplayMode === 'remaining' ? 'active' : ''}`}
                    aria-pressed={usageDisplayMode === 'remaining'}
                    onClick={() => selectUsageDisplayMode('remaining')}
                  >
                    残量
                  </button>
                </div>
                {hiddenUsageProviders
                  .filter((providerId) =>
                    usageProviders.some((provider) => provider.id === providerId)
                  )
                  .map((providerId) => (
                    <button
                      key={providerId}
                      type="button"
                      onClick={() => setProviderHidden(providerId, false)}
                    >
                      {usageProviders.find((provider) => provider.id === providerId)?.label ||
                        providerId}
                      を表示
                    </button>
                  ))}
              </div>
            </header>
            <div className="monitor-usage-providers">
              {visibleUsageProviders.map((provider) => (
                <article className="monitor-usage-provider" key={provider.id}>
                  <header className="monitor-usage-provider-header">
                    <strong>{provider.label}</strong>
                    <span className="monitor-login">{monitorIdentity(directory, provider.id)}</span>
                    {provider.unavailable && <span>取得不可</span>}
                    {provider.sourceUpdatedAt && (
                      <span
                        className={`monitor-usage-source-time ${provider.sourceType === 'snapshot' ? 'snapshot' : ''}`}
                        title={`最終取得: ${new Date(provider.sourceUpdatedAt).toLocaleString()}${provider.sourceType === 'snapshot' ? '（ローカルスナップショット）' : ''}`}
                      >
                        {provider.sourceType === 'snapshot' ? 'スナップショット ' : ''}
                        {formatAge(provider.sourceUpdatedAt, clock)}
                      </span>
                    )}
                    {accountUsageStatusLabel(accountUsage?.stale) && (
                      <span>{accountUsageStatusLabel(accountUsage?.stale)}</span>
                    )}
                  </header>
                  <button
                    className="monitor-usage-hide"
                    type="button"
                    onClick={() => setProviderHidden(provider.id, true)}
                  >
                    非表示
                  </button>
                  {provider.groups.map((group) => {
                    const presentation = usageGroupPresentation(group);
                    return (
                      <section className="monitor-usage-group" key={group.id}>
                        <h3>{presentation.title}</h3>
                        {presentation.description && <p>{presentation.description}</p>}
                        {group.windows.map((window) => {
                          const pace = usagePacePercent(window, clock);
                          const displayPercent = usageDisplayPercent(
                            window.usedPercent,
                            usageDisplayMode
                          );
                          const displayPace =
                            pace === undefined
                              ? undefined
                              : usageDisplayPace(pace, usageDisplayMode);
                          return (
                            <div
                              className="monitor-usage-window"
                              key={`${group.id}-${window.label}`}
                            >
                              <div>
                                <span>{window.label}</span>
                                <strong>
                                  {displayPercent}%
                                  {displayPace !== undefined && (
                                    <span className="monitor-usage-pace">
                                      {' '}
                                      / {usageDisplayMode === 'used' ? '目安' : '目安残'}{' '}
                                      {Math.round(displayPace)}%
                                    </span>
                                  )}
                                </strong>
                              </div>
                              <div
                                className="monitor-usage-chart"
                                role="progressbar"
                                aria-label={`${window.label}の${usageDisplayMode === 'used' ? '使用率' : '残量'} ${displayPercent}%${displayPace === undefined ? '' : `、時間経過の${usageDisplayMode === 'used' ? '目安' : '目安残'} ${Math.round(displayPace)}%`}`}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={displayPercent}
                              >
                                <span
                                  className="monitor-usage-actual"
                                  style={{
                                    width: `${usageBarWidth(window.usedPercent, usageDisplayMode)}%`,
                                  }}
                                />
                                {displayPace !== undefined && (
                                  <span
                                    className="monitor-usage-target"
                                    style={{ left: `${displayPace}%` }}
                                    title={`時間経過の${usageDisplayMode === 'used' ? '目安' : '目安残'} ${Math.round(displayPace)}%`}
                                  />
                                )}
                              </div>
                              {window.resetsAt && (
                                <small>
                                  {new Date(window.resetsAt * 1000).toLocaleString()} リセット
                                </small>
                              )}
                            </div>
                          );
                        })}
                      </section>
                    );
                  })}
                </article>
              ))}
            </div>
          </section>
        )}

        <section className="monitor-summary" aria-label="summary">
          <div className="monitor-metric">
            <div className="monitor-metric-value">{runningCount}</div>
            <div className="monitor-metric-label">実行中</div>
          </div>
          <div className="monitor-metric">
            <div className="monitor-metric-value">{workingCount}</div>
            <div className="monitor-metric-label">作業中（実行中を含む）</div>
          </div>
          <div className="monitor-metric">
            <div className="monitor-metric-value">{completedCount}</div>
            <div className="monitor-metric-label">完了（{monitorTimeRange(timeRange).label}）</div>
          </div>
        </section>

        <section className="monitor-legend" aria-label="legend">
          <span>状態に応じてカードを自動分類</span>
          <span>実行中は完了にできません</span>
          <span>カードをタップして詳細を表示</span>
        </section>

        {actionError && (
          <p className="monitor-action-error" role="alert">
            状態の変更に失敗しました: {actionError}
          </p>
        )}

        {selected && (
          <section className="monitor-detail-region" aria-label="selected session" ref={detailRef}>
            <article className="monitor-detail">
              <div className="monitor-detail-head">
                <div className="monitor-detail-heading">
                  <h2 className="monitor-detail-title">{selected.title || selected.id}</h2>
                  <p className="monitor-detail-subtitle">
                    {stateLabel(selected)} - {stateDescription(selected)}
                  </p>
                </div>
                <div className="monitor-detail-actions">
                  <a className="monitor-detail-open" href={sessionPath(selected.id)}>
                    会話を開く
                  </a>
                  {selected.scope !== 'scheduler' && (
                    <button
                      type="button"
                      className="monitor-detail-session-close"
                      disabled={
                        closingIds.has(selected.id) || closingAllWaiting || isRunning(selected)
                      }
                      onClick={() =>
                        void changeSessionState(selected, monitorLane(selected) === 'completed')
                      }
                    >
                      {closingIds.has(selected.id)
                        ? '変更中…'
                        : monitorLane(selected) === 'completed'
                          ? '↩ 作業中へ'
                          : '✓ 完了'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="monitor-detail-close"
                    onClick={() => setSelectedId('')}
                  >
                    詳細を閉じる
                  </button>
                </div>
              </div>

              <dl className="monitor-detail-grid">
                {[
                  ['state', '状態', stateLabel(selected)],
                  ['destination', '会話先', conversationLabel(selected)],
                  ['updated', '更新', formatAge(selected.updatedAt || selected.createdAt, clock)],
                  ['turns', '完了ターン数', String(selected.messageCount || 0)],
                  [
                    'processing-time',
                    '累計処理時間',
                    formatSessionProcessingTime(selected.processingTime) || '未取得',
                  ],
                  [
                    'tokens',
                    'トークン使用量',
                    selected.tokenUsage
                      ? `${totalSessionTokens(selected.tokenUsage)?.toLocaleString()}（入力 ${selected.tokenUsage.inputTokens.toLocaleString()} / キャッシュ ${selected.tokenUsage.cachedInputTokens.toLocaleString()} / 出力 ${selected.tokenUsage.outputTokens.toLocaleString()}）`
                      : '未取得',
                  ],
                  [
                    'context',
                    'コンテキスト',
                    formatContextUsage(selected.contextUsage) ?? '未取得',
                  ],
                  ...(typeof selected.estimatedCost?.value === 'number'
                    ? [
                        [
                          'estimated-cost',
                          '推定利用料',
                          formatEstimatedCost(selected.estimatedCost.value),
                        ],
                      ]
                    : []),
                  ...(selected.providerModel
                    ? [['provider-model', 'Agyの報告モデル', selected.providerModel]]
                    : []),
                  ...(selected.providerTitle
                    ? [['provider-title', 'AI側の会話名', selected.providerTitle]]
                    : []),
                ].map(([key, label, value]) => (
                  <div className={`monitor-detail-kv monitor-detail-kv-${key}`} key={key}>
                    <dt>{label}</dt>
                    <dd className="monitor-detail-value">{value}</dd>
                  </div>
                ))}
              </dl>

              {selected.progressCard && (
                <section className="monitor-progress" aria-label="作業の進捗">
                  <div className="monitor-progress-head">
                    <h3>作業の進捗</h3>
                    <span>{formatAge(selected.progressCard.updatedAt, clock)}更新</span>
                  </div>
                  {selected.progressCard.note && (
                    <p className="monitor-progress-note">{selected.progressCard.note}</p>
                  )}
                  <ol className="monitor-progress-list">
                    {selected.progressCard.plan.map((item, index) => (
                      <li
                        className={`monitor-progress-step is-${item.status}`}
                        key={`${index}-${item.step}`}
                      >
                        <span className="monitor-progress-status">
                          {progressStatusLabel(item.status)}
                        </span>
                        <span className="monitor-progress-text">{item.step}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {selected.agentWork?.assignment && (
                <section className="monitor-assignment" aria-label="子への依頼要約">
                  <h3>依頼要約</h3>
                  <p>{selected.agentWork.assignment}</p>
                </section>
              )}
              <section className="monitor-runtime" aria-label="実行設定">
                <h3>このセッションの実行設定</h3>
                <dl>
                  <div>
                    <dt>バックエンド</dt>
                    <dd>{selected.backend?.backend || '-'}</dd>
                  </div>
                  <div>
                    <dt>モデル</dt>
                    <dd>{modelExecutionLabel(selected.modelExecution, selected.backend)}</dd>
                  </div>
                  <div>
                    <dt>effort</dt>
                    <dd>{selected.backend?.effort || '-'}</dd>
                  </div>
                </dl>
              </section>

              <ModelHistory history={selected.modelHistory} />
              <details className="monitor-technical-details">
                <summary>内部ID</summary>
                <dl>
                  {[
                    ['conversation key', selected.contextKey || '-'],
                    ['channel ID', selected.origin?.channelId || '-'],
                    ['thread ID', selected.origin?.threadId || '-'],
                    ['session ID', selected.id],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd className="mono">{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>

              <div className="monitor-events">
                {selected.activity?.history?.length ? (
                  selected.activity.history.slice(-8).map((event, index) => (
                    <div className="monitor-event" key={`${event.at}-${index}`}>
                      <time>{formatTime(event.at)}</time>
                      <span>{event.summary}</span>
                    </div>
                  ))
                ) : (
                  <div className="monitor-event">
                    <span>状態</span>
                    <span>{sessionLine(selected)}</span>
                  </div>
                )}
              </div>
            </article>
          </section>
        )}

        {undoAction && (
          <div className="monitor-undo" role="status">
            <span>
              「{undoAction.title}」を{undoAction.reopen ? '完了' : '作業中'}にしました
            </span>
            <button
              type="button"
              ref={undoButtonRef}
              disabled={closingIds.has(undoAction.session.id) || closingAllWaiting}
              onClick={() => {
                const session = undoAction.session;
                if (session) void changeSessionState(session, undoAction.reopen, true);
              }}
            >
              元に戻す
            </button>
            <button type="button" aria-label="変更通知を閉じる" onClick={() => setUndoAction(null)}>
              ×
            </button>
          </div>
        )}
        <section className="monitor-board" aria-label="sessions">
          {LANES.map((lane) => {
            const laneSessions = sessionsByLane[lane.value];
            const column = (
              <section
                className={`monitor-column monitor-column-${lane.value}`}
                aria-labelledby={`monitor-column-${lane.value}`}
                key={lane.value}
                data-drop-target={Boolean(
                  draggedId &&
                  sessions.some((item) => item.id === draggedId && monitorLane(item) !== lane.value)
                )}
                onDragOver={(event) => {
                  if (draggedId) event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const session = sessions.find((item) => item.id === draggedId);
                  setDraggedId(null);
                  if (session && monitorLane(session) !== lane.value && !isRunning(session)) {
                    void changeSessionState(session, lane.value === 'working');
                  }
                }}
              >
                <header className="monitor-column-header">
                  <div className="monitor-column-title-row">
                    <span className={`monitor-column-dot ${lane.value}`} aria-hidden="true" />
                    <h2 id={`monitor-column-${lane.value}`}>{lane.label}</h2>
                    <span className="monitor-column-count">{laneSessions.length}</span>
                  </div>
                  <p>{lane.description}</p>
                </header>
                <div className="monitor-column-list">
                  {laneSessions.length === 0 ? (
                    <div className="monitor-column-empty">該当するセッションはありません</div>
                  ) : (
                    laneSessions.map((session) => {
                      const running = isRunning(session);
                      const activityState = session.activity?.state;
                      const hasError = activityState === 'error';
                      const wasAborted = activityState === 'aborted';
                      const selectedRow = session.id === selectedId;
                      const progressSummary = sessionProgressSummary(session);
                      const elapsed =
                        session.activity?.active && Number.isFinite(session.activity.startedAt)
                          ? ` ${Math.max(
                              0,
                              Math.floor((clock - (session.activity.startedAt as number)) / 1000)
                            )}s`
                          : session.activity?.active && Number.isFinite(session.activity.elapsedSec)
                            ? ` ${session.activity.elapsedSec}s`
                            : '';

                      return (
                        <article
                          className={[
                            'monitor-session-row',
                            'monitor-session-card',
                            running ? 'running' : '',
                            hasError ? 'error' : '',
                            wasAborted ? 'aborted' : '',
                            selectedRow ? 'selected' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          key={session.id}
                          draggable={
                            !isRunning(session) &&
                            session.scope !== 'scheduler' &&
                            !closingIds.has(session.id) &&
                            !closingAllWaiting
                          }
                          onDragStart={(event) => {
                            if (!window.matchMedia('(pointer: fine)').matches) {
                              event.preventDefault();
                              return;
                            }
                            event.dataTransfer.setData('text/plain', session.id);
                            event.dataTransfer.effectAllowed = 'move';
                            setDraggedId(session.id);
                          }}
                          onDragEnd={() => setDraggedId(null)}
                        >
                          <button
                            type="button"
                            className="monitor-session-open"
                            aria-label={`${session.title || session.id}の詳細を表示`}
                            aria-expanded={selectedRow}
                            onClick={() => setSelectedId(session.id)}
                          >
                            <span
                              className={[
                                'monitor-state-dot',
                                hasError
                                  ? 'error'
                                  : wasAborted
                                    ? 'aborted'
                                    : running
                                      ? 'running'
                                      : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                              aria-hidden="true"
                            />

                            <span className="monitor-session-body">
                              <strong
                                className="monitor-session-title"
                                title={session.title || session.id}
                              >
                                {session.title || session.id}
                              </strong>
                              <span className="monitor-session-activity">
                                {sessionLine(session)}
                              </span>
                              {progressSummary && (
                                <span
                                  className="monitor-session-progress"
                                  aria-label={`作業の進捗: 現在 ${progressSummary.current}、${progressSummary.completed}/${progressSummary.total}完了`}
                                >
                                  <span className="monitor-session-progress-current">
                                    <span>現在</span>
                                    {progressSummary.current}
                                  </span>
                                  <span className="monitor-session-progress-count">
                                    {progressSummary.completed}/{progressSummary.total} 完了
                                  </span>
                                </span>
                              )}
                              {!!session.activity?.toolLines?.length && (
                                <span className="monitor-tool-lines">
                                  {session.activity.toolLines.slice(-3).map((line, index) => (
                                    <code className="monitor-tool-line" key={`${line}-${index}`}>
                                      {line}
                                    </code>
                                  ))}
                                </span>
                              )}
                            </span>

                            <span className="monitor-session-right">
                              <span className="monitor-platform">
                                {platformLabel(session.platform)}
                              </span>
                              <span className="monitor-session-state">
                                {stateLabel(session)}
                                {elapsed}
                              </span>
                              <time>
                                {formatAge(session.updatedAt || session.createdAt, clock)}
                              </time>
                              {(session.tokenUsage || session.processingTime) && (
                                <span className="monitor-session-usage">
                                  {session.tokenUsage && (
                                    <>
                                      {formatSessionTokens(totalSessionTokens(session.tokenUsage))}{' '}
                                      tokens
                                    </>
                                  )}
                                  {session.tokenUsage && session.processingTime && ' / '}
                                  {session.processingTime && (
                                    <>
                                      累計処理 {formatSessionProcessingTime(session.processingTime)}
                                    </>
                                  )}
                                </span>
                              )}
                            </span>
                          </button>
                          <MonitorRelations
                            session={session}
                            parent={
                              session.parentAppSessionId
                                ? sessionById.get(session.parentAppSessionId)
                                : undefined
                            }
                            children={childrenByParent.get(session.id) || []}
                            onSelect={setSelectedId}
                          />
                          {session.scope !== 'scheduler' && (
                            <div className="monitor-card-actions">
                              <button
                                type="button"
                                disabled={
                                  closingIds.has(session.id) || closingAllWaiting || running
                                }
                                title={running ? '実行が終わってから完了にできます' : undefined}
                                data-state-session={session.id}
                                aria-label={`${session.title || session.id}を${lane.value === 'completed' ? '作業中へ戻す' : '完了にする'}`}
                                onClick={() =>
                                  void changeSessionState(session, lane.value === 'completed')
                                }
                              >
                                {closingIds.has(session.id)
                                  ? '変更中…'
                                  : lane.value === 'completed'
                                    ? '↩ 作業中へ'
                                    : running
                                      ? '実行中'
                                      : '✓ 完了'}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
            return column;
          })}
        </section>
      </section>
      <ConfirmDialog
        open={closeAllWaitingOpen}
        title="入力待ちをすべて完了"
        description={
          <>
            入力待ちのセッション{waitingSessions.length}
            件を完了にします。会話履歴は残り、履歴から再開・分岐できます。
          </>
        }
        confirmLabel={`${waitingSessions.length}件を完了にする`}
        busyLabel="変更中…"
        busy={closingAllWaiting}
        onCancel={() => {
          if (!closingAllWaiting) setCloseAllWaitingOpen(false);
        }}
        onConfirm={() => void closeAllWaitingSessions()}
      />
    </main>
  );
}
