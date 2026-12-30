import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRunStore } from '../src/agent-runs.js';
import {
  checkAgentParents,
  discordChildSummary,
  parentDeliveryDue,
  parentWatchSettings,
} from '../src/agent-parent-watch.js';
let dir: string;
let store: AgentRunStore;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-04T00:00:00Z'));
  dir = mkdtempSync(join(tmpdir(), 'parent-watch-'));
  store = AgentRunStore.fromDataDir(dir);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});
const create = () =>
  store.create({
    task: 'test',
    backend: 'codex',
    workspaceId: 'default',
    workspacePath: dir,
    appSessionId: 'child',
    parentContextKey: 'C123:123.456',
    parentPlatform: 'slack',
  });
const destination = (run: ReturnType<typeof create>) => ({
  parent: run.parentContextKey,
  platform: run.parentPlatform,
});
it('recovers unsent terminal results and persists bounded retries across restart', async () => {
  const run = create();
  store.markFailed(run.id, 'provider missing');
  const notify = vi.fn();
  const send = vi.fn();
  await checkAgentParents({ store, destination, notify, send });
  expect(notify).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 3; i++) {
    expect(parentDeliveryDue(store.get(run.id)!)).toBe(true);
    store.markParentDeliveryAttempt(run.id);
    store.setParentDeliveryError(run.id, 'transport failed');
    expect(parentDeliveryDue(store.get(run.id)!)).toBe(false);
    vi.advanceTimersByTime(30_000);
  }
  store = AgentRunStore.fromDataDir(dir);
  expect(parentDeliveryDue(store.get(run.id)!)).toBe(false);
  await checkAgentParents({ store, destination, notify, send });
  await checkAgentParents({ store, destination, notify, send });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][2]).toContain('provider missing');
  expect(store.get(run.id)?.parentNotifiedAt).toBeUndefined();
  store.markRunning(run.id);
  store.markFailed(run.id, 'new failure');
  expect(parentDeliveryDue(store.get(run.id)!)).toBe(true);
});
it('reports running work without model polling at the configurable interval', async () => {
  const run = create();
  store.markRunning(run.id);
  const notify = vi.fn();
  const send = vi.fn().mockResolvedValue(undefined);
  const opts = { store, destination, notify, send, progressMs: 60_000 };
  await checkAgentParents(opts);
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  await checkAgentParents(opts);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][2]).toContain(`・${run.id}: 実行中（開始から約1分）`);
  expect(notify).not.toHaveBeenCalled();
  await checkAgentParents(opts);
  expect(send).toHaveBeenCalledTimes(1);
  store.markFailed(run.id, 'failed');
  await checkAgentParents(opts);
  expect(notify).toHaveBeenCalledTimes(1);
});
it('validates interval settings and honors custom retry timing', () => {
  expect(parentWatchSettings({})).toEqual({ checkMs: 30000, progressMs: 180000 });
  expect(
    parentWatchSettings({
      AGENT_PARENT_CHECK_INTERVAL_MS: '5000',
      AGENT_PARENT_PROGRESS_INTERVAL_MS: '60000',
    })
  ).toEqual({ checkMs: 5000, progressMs: 60000 });
  expect(() => parentWatchSettings({ AGENT_PARENT_CHECK_INTERVAL_MS: '0' })).toThrow();
  const run = create();
  store.markFailed(run.id, 'error');
  store.markParentDeliveryAttempt(run.id);
  vi.advanceTimersByTime(5000);
  expect(parentDeliveryDue(store.get(run.id)!, Date.now(), 5000)).toBe(true);
  expect(parentDeliveryDue(store.get(run.id)!)).toBe(false);
});

it('never recovers untracked historical results or progress, even with old attempts', async () => {
  const run = create();
  store.markFailed(run.id, 'old error');
  const path = join(dir, 'agent-runs.json');
  const state = JSON.parse(readFileSync(path, 'utf8'));
  delete state.runs[0].parentDeliveryTracked;
  state.runs[0].parentDeliveryAttempts = 3;
  writeFileSync(path, JSON.stringify(state));
  store = AgentRunStore.fromDataDir(dir);
  const notify = vi.fn();
  const send = vi.fn();
  expect(parentDeliveryDue(store.get(run.id)!)).toBe(false);
  await checkAgentParents({ store, destination, notify, send });
  expect(notify).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  store.markRunning(run.id);
  store.markFailed(run.id, 'explicit new execution');
  expect(parentDeliveryDue(store.get(run.id)!)).toBe(true);
});

it('does not repeat a fallback when two watcher passes overlap', async () => {
  for (const run of [create(), create()]) {
    store.markFailed(run.id, 'failure');
    for (let i = 0; i < 3; i++) store.markParentDeliveryAttempt(run.id);
  }
  const send = vi.fn().mockResolvedValue(undefined);
  const opts = { store, destination, notify: vi.fn(), send };
  await Promise.all([checkAgentParents(opts), checkAgentParents(opts)]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(new Set(send.mock.calls.map((call) => call[2])).size).toBe(2);
});

it('drops progress for work completed during another notification', async () => {
  const run = store.markRunning(create().id);
  const other = store.markFailed(create().id, 'failure');
  for (let i = 0; i < 3; i++) store.markParentDeliveryAttempt(other.id);
  vi.advanceTimersByTime(180000);
  const send = vi.fn(async () => {
    store.markSucceeded(run.id, { result: 'done', sessionId: 'provider' });
  });
  await checkAgentParents({ store, destination, notify: vi.fn(), send });
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.get(run.id)?.parentProgressAt).toBeUndefined();
});

it('numbers identical Discord assignments and links each to its own work thread', async () => {
  const urls = ['111', '222', '333'].map((id) => 'https://discord.com/channels/123/' + id);
  for (const url of urls) {
    const run = store.create({
      task: 'internal instructions',
      workPresentation: { assignment: '表示の確認をお願いします。詳細は別途' },
      agentId: 'shared-agent',
      backend: 'codex',
      workspaceId: 'default',
      workspacePath: dir,
      appSessionId: url,
      parentContextKey: 'parent',
      parentPlatform: 'discord',
    });
    store.setWorkThread(run.id, {
      platform: 'discord',
      channelId: '123',
      threadId: url.slice(-3),
      url,
    });
    store.markRunning(run.id);
  }
  vi.advanceTimersByTime(180_000);
  const send = vi.fn();
  await checkAgentParents({ store, destination, notify: vi.fn(), send });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][2].split('\n').slice(1)).toEqual(
    urls.map((url, i) => `${i + 1}. [表示の確認](${url}) — 実行中（開始から約3分）`)
  );
});

it('keeps numbering across Discord messages and renders unlinked queued work safely', async () => {
  for (let i = 0; i < 64; i++) {
    store.create({
      task: '@everyone [確認] ' + '長'.repeat(40),
      backend: 'codex',
      workspaceId: 'default',
      workspacePath: dir,
      appSessionId: 'child-' + i,
      parentContextKey: 'parent',
      parentPlatform: 'discord',
    });
  }
  vi.advanceTimersByTime(180_000);
  const send = vi.fn();
  await checkAgentParents({ store, destination, notify: vi.fn(), send });
  expect(send.mock.calls.length).toBeGreaterThan(1);
  const lines = send.mock.calls.flatMap(([, , message]) => {
    expect(message.length).toBeLessThanOrEqual(2000);
    return message.split('\n').slice(1);
  });
  expect(lines).toHaveLength(64);
  lines.forEach((line, i) => {
    expect(line).toBe(
      `${i + 1}. ＠everyone ［確認］ ${'長'.repeat(20)}… — 実行待ち（開始から約3分）`
    );
  });
});

it('reports each measured duration independently and excludes unrelated work', () => {
  const run = create();
  const done = { ...run, completedAt: run.createdAt, status: 'succeeded' as const };
  const summary = discordChildSummary(
    [{ ...done, durationMs: 65000 }, { ...done, id: 'short', appSessionId: 'short-session', durationMs: 0 }],
    [
      { ...done, id: 'failed', delegationRootId: run.id, status: 'failed', durationMs: 3702000 },
      { ...done, id: 'missing', teamTurnId: 'turn', parentAppSessionId: run.appSessionId },
      { ...done, id: 'other', teamTurnId: 'turn', parentAppSessionId: 'elsewhere' },
      { ...done, id: 'older', delegationRootId: run.id, createdAt: '2026-10-03T23:00:00Z' },
    ],
    () => '@everyone'
  );
  expect(summary.split('\n')).toEqual([
    '⏱ 子Agentの作業時間',
    '1. ＠everyone・test — 完了（1分05秒）',
    '2. ＠everyone・test — 失敗（1時間1分42秒）',
    '3. ＠everyone・test — 完了（計測なし）',
    '4. ＠everyone・test — 完了（1秒未満）',
  ]);
});
