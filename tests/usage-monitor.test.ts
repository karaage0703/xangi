import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import {
  parseCodexContextUsage,
  parseCodexRateLimits,
  parseCodexRolloutContextUsage,
  parseCopilotQuota,
  parseAntigravityStatus,
  parseAgyUsageOutput,
  applyAntigravitySessionUsage,
  parseClaudeUsage,
  readCodexContextUsage,
  readClaudeUsage,
  readAntigravityUsage,
  resetAntigravityUsageState,
} from '../src/usage-monitor.js';
import { extractClaudeContextUsage } from '../src/claude-code.js';
import {
  clearSessions,
  createSession,
  getSessionEntry,
  initSessions,
  setProviderSessionId,
} from '../src/sessions.js';

function claudeOutput(response: unknown): string {
  return `${JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', request_id: '1', response },
  })}\n`;
}

describe('usage monitor parsers', () => {
  it('parses supported Copilot account quota snapshots', () => {
    expect(
      parseCopilotQuota(
        {
          quotaSnapshots: {
            chat: {
              hasQuota: true,
              remainingPercentage: 84.6,
              resetDate: '2026-09-01T00:00:00.000Z',
            },
            premium_interactions: { hasQuota: false, remainingPercentage: 0 },
          },
        },
        Date.parse('2026-08-28T00:00:00.000Z')
      )
    ).toEqual([
      {
        id: 'copilot',
        label: 'GitHub Copilot',
        windows: [
          {
            label: 'Chat / AI Credits',
            usedPercent: 15.4,
            resetsAt: Date.parse('2026-09-01T00:00:00.000Z') / 1000,
          },
        ],
      },
    ]);
  });

  it('omits a Copilot reset date that is not in the future', () => {
    const now = Date.parse('2026-08-28T01:45:03.832Z');
    expect(
      parseCopilotQuota(
        {
          quotaSnapshots: {
            chat: {
              hasQuota: true,
              remainingPercentage: 84.6,
              resetDate: '2026-08-28T01:45:03.832Z',
            },
          },
        },
        now
      )
    ).toEqual([
      {
        id: 'copilot',
        label: 'GitHub Copilot',
        windows: [{ label: 'Chat / AI Credits', usedPercent: 15.4, resetsAt: undefined }],
      },
    ]);
  });

  it('parses Antigravity official statusline quota and context', () => {
    expect(
      parseAntigravityStatus({
        conversation_id: 'conversation-1',
        plan_tier: 'Pro',
        context_window: {
          context_window_size: 1_000_000,
          used_percentage: 12.5,
          current_usage: { input_tokens: 100, output_tokens: 20 },
        },
        cost: 0.012345678,
        quota: {
          '3p-5h': {
            remaining_fraction: 1,
            reset_time: '2026-08-31T08:00:06.000Z',
          },
          '3p-weekly': {
            remaining_fraction: 1,
            reset_time: '2026-09-02T00:00:00.000Z',
          },
          'gemini-5h': {
            remaining_fraction: 0.95,
            reset_time: '2026-08-31T08:00:06.000Z',
          },
          'gemini-weekly': {
            remaining_fraction: 0.9035936,
            reset_time: '2026-09-01T00:00:00.000Z',
          },
        },
      })
    ).toEqual({
      conversationId: 'conversation-1',
      context: { usedTokens: 120, contextWindow: 1_000_000, providerPercent: 12.5 },
      estimatedCost: 0.012345678,
      groups: [
        {
          id: 'gemini',
          label: 'Gemini共通枠',
          planType: 'Pro',
          windows: [
            {
              label: '5時間',
              usedPercent: 5,
              windowDurationMins: 300,
              resetsAt: Date.parse('2026-08-31T08:00:06.000Z') / 1000,
            },
            {
              label: '週次',
              usedPercent: 9.64064,
              windowDurationMins: 10_080,
              resetsAt: Date.parse('2026-09-01T00:00:00.000Z') / 1000,
            },
          ],
        },
        {
          id: 'third-party',
          label: 'Claude・GPT共通枠',
          planType: 'Pro',
          windows: [
            {
              label: '5時間',
              usedPercent: 0,
              windowDurationMins: 300,
              resetsAt: Date.parse('2026-08-31T08:00:06.000Z') / 1000,
            },
            {
              label: '週次',
              usedPercent: 0,
              windowDurationMins: 10_080,
              resetsAt: Date.parse('2026-09-02T00:00:00.000Z') / 1000,
            },
          ],
        },
      ],
    });
  });

  it('maps window durations for known Antigravity quota buckets', () => {
    const { groups } = parseAntigravityStatus({
      quota: {
        'gemini-5h': { remaining_fraction: 1 },
        'gemini-weekly': { remaining_fraction: 1 },
        '3p-5h': { remaining_fraction: 1 },
        '3p-weekly': { remaining_fraction: 1 },
      },
    });

    expect(
      Object.fromEntries(
        groups.flatMap((group) =>
          group.windows.map((window) => [`${group.id}:${window.label}`, window.windowDurationMins])
        )
      )
    ).toEqual({
      'gemini:5時間': 300,
      'gemini:週次': 10_080,
      'third-party:5時間': 300,
      'third-party:週次': 10_080,
    });
  });

  it('clears stale Antigravity usage after its reported reset time', () => {
    const { groups } = parseAntigravityStatus(
      {
        quota: {
          'gemini-weekly': {
            remaining_fraction: 0.7779,
            reset_time: '2026-09-11T05:15:22.000Z',
          },
        },
      },
      Date.parse('2026-09-11T06:29:00.000Z')
    );

    expect(groups[0]?.windows).toEqual([
      {
        label: '週次',
        usedPercent: 0,
        windowDurationMins: 10_080,
        resetsAt: undefined,
      },
    ]);
  });

  it('infers window durations only from delimited Antigravity quota bucket tokens', () => {
    const { groups } = parseAntigravityStatus({
      quota: {
        'future-weekly': { remaining_fraction: 1 },
        'future-5h': { remaining_fraction: 1 },
        'future-15h': { remaining_fraction: 1 },
        weekend: { remaining_fraction: 1 },
      },
    });

    expect(
      Object.fromEntries(
        groups.map((group) => [
          group.id,
          {
            label: group.windows[0]?.label,
            windowDurationMins: group.windows[0]?.windowDurationMins,
          },
        ])
      )
    ).toEqual({
      'future-weekly': { label: '週次', windowDurationMins: 10_080 },
      'future-5h': { label: 'future-5h', windowDurationMins: 300 },
      'future-15h': { label: 'future-15h', windowDurationMins: undefined },
      weekend: { label: 'weekend', windowDurationMins: undefined },
    });
  });

  it('keeps unknown Antigravity quota buckets and ignores unavailable cost', () => {
    expect(
      parseAntigravityStatus({
        cost: 'not-reported',
        quota: {
          'future-daily': {
            remaining_fraction: 0.5,
            reset_time: '2026-09-01T00:00:00.000Z',
          },
          invalid: { reset_time: '2026-09-01T00:00:00.000Z' },
        },
      })
    ).toEqual({
      conversationId: undefined,
      context: undefined,
      groups: [
        {
          id: 'future-daily',
          label: 'future-daily',
          planType: undefined,
          windows: [
            {
              label: 'future-daily',
              usedPercent: 50,
              resetsAt: Date.parse('2026-09-01T00:00:00.000Z') / 1000,
            },
          ],
        },
      ],
    });
  });

  it('stores provider renames without replacing the xangi title, even without quota', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'xangi-antigravity-title-'));
    clearSessions();
    initSessions(dataDir);
    const appId = createSession('title-context', {
      platform: 'web',
      backend: 'antigravity',
      title: 'My title',
    });
    setProviderSessionId(appId, 'title-conversation', 'antigravity');
    for (const title of ['Provider title', 'Renamed title']) {
      applyAntigravitySessionUsage(
        parseAntigravityStatus({ conversation_id: 'title-conversation', conversation_title: title })
      );
      expect(getSessionEntry(appId)?.providerTitle).toBe(title);
      expect(getSessionEntry(appId)?.title).toBe('My title');
    }
    applyAntigravitySessionUsage(parseAntigravityStatus({ conversation_id: 'title-conversation' }));
    applyAntigravitySessionUsage(
      parseAntigravityStatus({ conversation_id: 'other', conversation_title: 'Wrong title' })
    );
    expect(getSessionEntry(appId)?.providerTitle).toBe('Renamed title');
    clearSessions();
  });

  it.each([
    ['a'.repeat(1000), 'a'.repeat(50)],
    ['a'.repeat(49) + '\uD83D\uDE00tail', 'a'.repeat(49)],
    ['a'.repeat(48) + '\uD83D\uDE00tail', 'a'.repeat(48) + '\uD83D\uDE00'],
  ])(
    'bounds provider titles without splitting surrogate pairs (case %#)',
    async (title, expected) => {
      const dataDir = await mkdtemp(join(tmpdir(), 'xangi-provider-title-limit-'));
      clearSessions();
      initSessions(dataDir);
      const appId = createSession('title-limit', {
        platform: 'web',
        backend: 'antigravity',
        title: 'My title',
      });
      setProviderSessionId(appId, 'title-limit-conversation', 'antigravity');
      applyAntigravitySessionUsage(
        parseAntigravityStatus({
          conversation_id: 'title-limit-conversation',
          conversation_title: `  ${title}  `,
        })
      );
      expect(getSessionEntry(appId)?.providerTitle).toBe(expected);
      expect(getSessionEntry(appId)?.title).toBe('My title');
      clearSessions();
    }
  );

  it('persists Antigravity cost when a status update omits context', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'xangi-antigravity-cost-'));
    clearSessions();
    initSessions(dataDir);
    const appId = createSession('antigravity-cost', {
      platform: 'web',
      backend: 'antigravity',
    });
    setProviderSessionId(appId, 'conversation-cost', 'antigravity');

    const result = applyAntigravitySessionUsage(
      parseAntigravityStatus({ conversation_id: 'conversation-cost', cost: 0.25 })
    );

    expect(result).toEqual({ contextUpdated: false, costUpdated: true });
    expect(getSessionEntry(appId)?.estimatedCost).toMatchObject({
      value: 0.25,
      source: 'antigravity-statusline',
    });
    expect(getSessionEntry(appId)?.contextUsage).toBeUndefined();
    clearSessions();
  });

  it('attributes Antigravity usage to the latest session after resume', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'xangi-antigravity-resume-'));
    clearSessions();
    initSessions(dataDir);
    const sourceId = createSession('antigravity-source', {
      platform: 'web',
      backend: 'antigravity',
    });
    setProviderSessionId(sourceId, 'conversation-resumed', 'antigravity');
    const resumedId = createSession('antigravity-resumed', {
      platform: 'web',
      backend: 'antigravity',
    });
    setProviderSessionId(resumedId, 'conversation-resumed', 'antigravity');

    const result = applyAntigravitySessionUsage(
      parseAntigravityStatus({
        conversation_id: 'conversation-resumed',
        context_window: {
          context_window_size: 1_000_000,
          current_usage: { input_tokens: 200, output_tokens: 50 },
        },
        cost: 0.5,
      })
    );

    expect(result).toEqual({ contextUpdated: true, costUpdated: true });
    expect(getSessionEntry(sourceId)?.contextUsage).toBeUndefined();
    expect(getSessionEntry(sourceId)?.estimatedCost).toBeUndefined();
    expect(getSessionEntry(resumedId)?.contextUsage).toMatchObject({ usedTokens: 250 });
    expect(getSessionEntry(resumedId)?.estimatedCost).toMatchObject({ value: 0.5 });
    clearSessions();
  });

  it('parses and deduplicates named Codex account limit buckets', () => {
    const snapshot = {
      limitId: 'codex',
      limitName: 'Codex',
      planType: 'pro',
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_800_000_000 },
      secondary: { usedPercent: 34, windowDurationMins: 10_080, resetsAt: 1_800_100_000 },
    };
    const output = `${JSON.stringify({ id: 3, result: { rateLimits: snapshot, rateLimitsByLimitId: { codex: snapshot } } })}\n`;

    expect(parseCodexRateLimits(output)).toEqual([
      {
        id: 'codex',
        label: 'Codex',
        planType: 'pro',
        windows: [
          { label: '5時間', usedPercent: 12, windowDurationMins: 300, resetsAt: 1_800_000_000 },
          { label: '週次', usedPercent: 34, windowDurationMins: 10_080, resetsAt: 1_800_100_000 },
        ],
      },
    ]);
  });

  it('uses the last request rather than cumulative thread tokens for context', () => {
    const output = `${JSON.stringify({
      method: 'thread/tokenUsage/updated',
      params: {
        tokenUsage: {
          total: { totalTokens: 900_000 },
          last: { totalTokens: 120_000 },
          modelContextWindow: 258_400,
        },
      },
    })}\n`;
    expect(parseCodexContextUsage(output)).toEqual({ usedTokens: 120_000, contextWindow: 258_400 });
  });

  it('reads the latest token count from the rollout returned by thread/resume', async () => {
    const threadId = '01a03d46-4176-7322-91e8-c4facd4903aa';
    const codexHome = await mkdtemp(join(tmpdir(), 'xangi-codex-'));
    const sessionsDir = join(codexHome, 'sessions', '2026', '08', '26');
    await mkdir(sessionsDir, { recursive: true });
    const rolloutPath = join(sessionsDir, `rollout-${threadId}.jsonl`);
    const rollout = [
      { type: 'session_meta', payload: { id: threadId } },
      {
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { last_token_usage: { total_tokens: 23_935 }, model_context_window: 258_400 },
        },
      },
    ]
      .map(JSON.stringify)
      .join('\n');
    await writeFile(rolloutPath, `${rollout}\n`);
    const appServerOutput = [
      { id: 1, result: { codexHome } },
      { id: 2, result: { thread: { path: rolloutPath } } },
    ]
      .map(JSON.stringify)
      .join('\n');

    await expect(readCodexContextUsage(threadId, async () => appServerOutput)).resolves.toEqual({
      usedTokens: 23_935,
      contextWindow: 258_400,
    });
    expect(parseCodexRolloutContextUsage(rollout, threadId)).toEqual({
      usedTokens: 23_935,
      contextWindow: 258_400,
    });
  });

  it('rejects a rollout outside the Codex sessions directory', async () => {
    const threadId = '01a03d46-4176-7322-91e8-c4facd4903aa';
    const codexHome = await mkdtemp(join(tmpdir(), 'xangi-codex-'));
    await mkdir(join(codexHome, 'sessions'));
    const rolloutPath = join(codexHome, `rollout-${threadId}.jsonl`);
    await writeFile(rolloutPath, '{}\n');
    const output = [
      { id: 1, result: { codexHome } },
      { id: 2, result: { thread: { path: rolloutPath } } },
    ]
      .map(JSON.stringify)
      .join('\n');
    await expect(readCodexContextUsage(threadId, async () => output)).resolves.toBeUndefined();
  });

  it('derives Claude context from the final iteration and model window', () => {
    expect(
      extractClaudeContextUsage({
        usage: {
          iterations: [
            { input_tokens: 10, cache_read_input_tokens: 20 },
            { input_tokens: 100, cache_read_input_tokens: 2_000, cache_creation_input_tokens: 300 },
          ],
        },
        modelUsage: { 'claude-opus': { contextWindow: 200_000 } },
      })
    ).toEqual({ contextTokens: 2_400, contextWindow: 200_000 });
  });

  it('parses Claude get_usage five-hour and weekly windows with plan type', () => {
    const output = claudeOutput({
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 42, resets_at: '2026-09-01T12:00:00.000Z' },
        seven_day: { utilization: 61, resets_at: '2026-09-05T12:00:00.000Z' },
      },
    });

    expect(parseClaudeUsage(output)).toEqual([
      {
        id: 'claude',
        label: 'アカウント枠',
        planType: 'max',
        windows: [
          {
            label: '5時間',
            usedPercent: 42,
            windowDurationMins: 300,
            resetsAt: Date.parse('2026-09-01T12:00:00.000Z') / 1000,
          },
          {
            label: '週次',
            usedPercent: 61,
            windowDurationMins: 10_080,
            resetsAt: Date.parse('2026-09-05T12:00:00.000Z') / 1000,
          },
        ],
      },
    ]);
  });

  it('includes model-scoped weekly windows labeled by display name', () => {
    const output = claudeOutput({
      subscription_type: 'pro',
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 10, resets_at: '2026-09-01T12:00:00.000Z' },
        model_scoped: [
          { display_name: 'Opus', utilization: 88, resets_at: '2026-09-05T12:00:00.000Z' },
        ],
      },
    });

    const groups = parseClaudeUsage(output);
    expect(groups[0].windows).toContainEqual({
      label: 'Opus週次',
      usedPercent: 88,
      windowDurationMins: 10_080,
      resetsAt: Date.parse('2026-09-05T12:00:00.000Z') / 1000,
    });
  });

  it('never surfaces unreleased codename keys or extra usage', () => {
    const output = claudeOutput({
      subscription_type: 'max',
      rate_limits_available: true,
      member_dashboard_available: true,
      rate_limits: {
        five_hour: { utilization: 20, resets_at: '2026-09-01T12:00:00.000Z' },
        seven_day: { utilization: 30, resets_at: '2026-09-05T12:00:00.000Z' },
        seven_day_opus: { utilization: 40, resets_at: '2026-09-05T12:00:00.000Z' },
        model_scoped: [
          { display_name: 'Opus', utilization: 50, resets_at: '2026-09-05T12:00:00.000Z' },
        ],
        nimbus_quill: { utilization: 5, resets_at: '2026-09-05T12:00:00.000Z' },
        extra_usage: { used_credits: 12.34, limit_dollars: 20, remaining_dollars: 7.66 },
      },
    });

    const groups = parseClaudeUsage(output);
    const labels = groups[0].windows.map((window) => window.label);
    expect(labels).toEqual(['5時間', '週次', 'Opus週次']);
    const serialized = JSON.stringify(groups);
    expect(serialized).not.toContain('nimbus_quill');
    expect(serialized).not.toContain('used_credits');
    expect(serialized).not.toContain('12.34');
    expect(serialized).not.toContain('member_dashboard_available');
  });

  it('returns no groups when rate limits are unavailable', () => {
    const output = claudeOutput({
      subscription_type: null,
      rate_limits_available: false,
      rate_limits: null,
    });
    expect(parseClaudeUsage(output)).toEqual([]);
  });

  it('returns no groups for a control error response', () => {
    const errorOutput = `${JSON.stringify({
      type: 'control_response',
      response: { subtype: 'error', request_id: '1', error: 'boom' },
    })}\n`;
    expect(parseClaudeUsage(errorOutput)).toEqual([]);

    const mismatchedRequestId = `${JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: '2',
        response: {
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 10, resets_at: null } },
        },
      },
    })}\n`;
    expect(parseClaudeUsage(mismatchedRequestId)).toEqual([]);
  });

  it('clamps utilization and omits pace for null reset times', () => {
    const output = claudeOutput({
      subscription_type: 'pro',
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 150, resets_at: null },
      },
    });

    expect(parseClaudeUsage(output)).toEqual([
      {
        id: 'claude',
        label: 'アカウント枠',
        planType: 'pro',
        windows: [
          { label: '5時間', usedPercent: 100, windowDurationMins: 300, resetsAt: undefined },
        ],
      },
    ]);
  });

  it('ignores surrounding stream noise and malformed model-scoped entries', () => {
    const output = [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'probe' }),
      '{"type":"system","truncated',
      claudeOutput({
        subscription_type: 'pro',
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 7, resets_at: 'not-a-timestamp' },
          model_scoped: [
            { display_name: 'Opus', utilization: 20, resets_at: '2026-09-05T12:00:00.000Z' },
            { display_name: 42, utilization: 99, resets_at: '2026-09-05T12:00:00.000Z' },
          ],
        },
      }).trim(),
    ].join('\n');

    expect(parseClaudeUsage(output)).toEqual([
      {
        id: 'claude',
        label: 'アカウント枠',
        planType: 'pro',
        windows: [
          { label: '5時間', usedPercent: 7, windowDurationMins: 300, resetsAt: undefined },
          {
            label: 'Opus週次',
            usedPercent: 20,
            windowDurationMins: 10_080,
            resetsAt: Date.parse('2026-09-05T12:00:00.000Z') / 1000,
          },
        ],
      },
    ]);
  });

  it('reads Claude usage through an injected runner', async () => {
    await expect(
      readClaudeUsage(async () =>
        claudeOutput({
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 15, resets_at: '2026-09-01T12:00:00.000Z' },
          },
        })
      )
    ).resolves.toEqual({
      id: 'claude-code',
      label: 'Claude Code',
      sourceType: 'live',
      sourceUpdatedAt: expect.any(String),
      groups: [
        {
          id: 'claude',
          label: 'アカウント枠',
          planType: 'max',
          windows: [
            {
              label: '5時間',
              usedPercent: 15,
              windowDurationMins: 300,
              resetsAt: Date.parse('2026-09-01T12:00:00.000Z') / 1000,
            },
          ],
        },
      ],
    });

    await expect(
      readClaudeUsage(async () =>
        claudeOutput({
          subscription_type: null,
          rate_limits_available: false,
          rate_limits: null,
        })
      )
    ).rejects.toThrow(/no account rate limits/);
  });

  it('parses live agy usage command JSON output into sorted groups', () => {
    const sampleOutput = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.48,
                  reset_time: '2026-10-07T03:00:37Z',
                },
                {
                  id: 'gemini-5h',
                  window: '5h',
                  remaining_fraction: 0.8938,
                  reset_time: '2026-10-05T22:42:29Z',
                },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-weekly',
                  window: 'weekly',
                  remaining_fraction: 1,
                  reset_time: '2026-10-12T19:35:16Z',
                },
                {
                  id: '3p-5h',
                  window: '5h',
                  remaining_fraction: 1,
                  reset_time: '2026-10-06T00:35:16Z',
                },
              ],
            },
          ],
        },
      },
    });

    const groups = parseAgyUsageOutput(sampleOutput);
    expect(groups).toEqual([
      {
        id: 'gemini',
        label: 'Gemini共通枠',
        windows: [
          {
            label: '5時間',
            usedPercent: 10.62,
            windowDurationMins: 300,
            resetsAt: Date.parse('2026-10-05T22:42:29Z') / 1000,
          },
          {
            label: '週次',
            usedPercent: 52,
            windowDurationMins: 10_080,
            resetsAt: Date.parse('2026-10-07T03:00:37Z') / 1000,
          },
        ],
      },
      {
        id: 'third-party',
        label: 'Claude・GPT共通枠',
        windows: [
          {
            label: '5時間',
            usedPercent: 0,
            windowDurationMins: 300,
            resetsAt: Date.parse('2026-10-06T00:35:16Z') / 1000,
          },
          {
            label: '週次',
            usedPercent: 0,
            windowDurationMins: 10_080,
            resetsAt: Date.parse('2026-10-12T19:35:16Z') / 1000,
          },
        ],
      },
    ]);
  });

  it('rejects invalid agy usage output', () => {
    expect(() => parseAgyUsageOutput('invalid json')).toThrow(/Invalid JSON/);
    expect(() => parseAgyUsageOutput(JSON.stringify({ status: 'ERROR' }))).toThrow(/status: ERROR/);
    expect(() =>
      parseAgyUsageOutput(JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [] } } }))
    ).toThrow(/no groups/);
  });

  async function argonUsageFixture() {
    // Captured with Agy 1.4.0; usage fractions are replaced with deterministic values.
    return JSON.parse(
      await readFile(new URL('./fixtures/antigravity-usage-1.4.0.json', import.meta.url), 'utf8')
    );
  }

  it('separates Argon from shared Gemini quota using real 1.4.0 bucket IDs', async () => {
    const groups = parseAgyUsageOutput(JSON.stringify(await argonUsageFixture()));

    expect(groups.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: 'gemini', label: 'Gemini共通枠' },
      { id: 'gemini-argon', label: 'Gemini 4 Argon' },
      { id: 'third-party', label: 'Claude・GPT共通枠' },
    ]);
    expect(new Set(groups.map((group) => group.id)).size).toBe(groups.length);
    expect(groups[1]).toEqual({
      id: 'gemini-argon',
      label: 'Gemini 4 Argon',
      description: '専用枠',
      windows: [
        {
          label: '週次',
          usedPercent: 30,
          windowDurationMins: 10_080,
          resetsAt: Date.parse('2026-10-24T04:40:11Z') / 1000,
        },
      ],
    });
  });

  it('identifies quotas by bucket IDs even when all live group names say Gemini', async () => {
    const fixture = await argonUsageFixture();
    for (const group of fixture.command.data.groups) group.name = 'Gemini Models';
    const groups = parseAgyUsageOutput(JSON.stringify(fixture));
    expect(groups.map((group) => group.id)).toEqual(['gemini', 'gemini-argon', 'third-party']);
  });

  it('keeps unknown Gemini quota groups distinct instead of treating them as shared quota', async () => {
    const fixture = await argonUsageFixture();
    fixture.command.data.groups.push({
      name: 'Gemini Future',
      description: 'Separate future quota',
      buckets: [{ id: 'gemini-future-weekly', window: 'weekly', remaining_fraction: 0.6 }],
    });
    const groups = parseAgyUsageOutput(JSON.stringify(fixture));
    expect(new Set(groups.map((group) => group.id)).size).toBe(4);
    expect(groups.at(-1)).toMatchObject({
      label: 'Gemini Future',
      description: 'Separate future quota',
      windows: [{ label: '週次', usedPercent: 40 }],
    });
  });

  it.each([undefined, null, 42, true, { text: 'not a string' }, ['not a string'], '   '])(
    'ignores non-text and empty descriptions for unknown quotas: %j',
    (description) => {
      const groups = parseAgyUsageOutput(
        JSON.stringify({
          status: 'SUCCESS',
          command: {
            data: {
              groups: [
                {
                  name: 'Future quota',
                  description,
                  buckets: [{ id: 'future-weekly', window: 'weekly', remaining_fraction: 0.5 }],
                },
              ],
            },
          },
        })
      );
      expect(groups[0]).not.toHaveProperty('description');
      expect(groups[0].windows[0].usedPercent).toBe(50);
    }
  );

  it('trims and bounds unknown quota descriptions without splitting Unicode characters', () => {
    const parseDescription = (description: string) =>
      parseAgyUsageOutput(
        JSON.stringify({
          status: 'SUCCESS',
          command: {
            data: {
              groups: [
                {
                  name: 'Future quota',
                  description,
                  buckets: [{ id: 'future-weekly', remaining_fraction: 1 }],
                },
              ],
            },
          },
        })
      )[0].description;
    expect(parseDescription('  future quota details\n')).toBe('future quota details');
    expect(parseDescription(`  ${'a'.repeat(299)}😀trailing text  `)).toBe(`${'a'.repeat(299)}😀`);
  });

  it('uses the same Argon quota identity and windows for live and statusline data', async () => {
    const fixture = await argonUsageFixture();
    const quota = Object.fromEntries(
      fixture.command.data.groups.flatMap((group: { buckets: { id: string }[] }) =>
        group.buckets.map((bucket) => [bucket.id, bucket])
      )
    );
    const snapshot = parseAntigravityStatus({ plan_tier: 'Google AI Pro', quota });
    expect(snapshot.groups.map(({ planType: _plan, ...group }) => group)).toEqual(
      parseAgyUsageOutput(JSON.stringify(fixture))
    );
  });

  it('does not invent an Argon bucket for Ultra or catalogs reporting only shared Gemini quota', async () => {
    const fixture = await argonUsageFixture();
    fixture.command.data.groups = fixture.command.data.groups.filter(
      (group: { name: string }) => group.name !== 'Gemini 4 Argon'
    );
    fixture.command.data.groups[0].description =
      'Models within this group: Gemini Flash, Gemini Pro, Gemini 4 Argon';
    expect(parseAgyUsageOutput(JSON.stringify(fixture)).map((group) => group.id)).toEqual([
      'gemini',
      'third-party',
    ]);
    expect(
      parseAntigravityStatus({
        plan_tier: 'Google AI Ultra',
        quota: { 'gemini-weekly': { remaining_fraction: 0.5 } },
      }).groups
    ).toMatchObject([{ id: 'gemini', label: 'Gemini共通枠' }]);
  });

  it('reads Antigravity usage with live probe, single-flighting, and caching', async () => {
    resetAntigravityUsageState();
    let runnerCallCount = 0;
    const mockRunner = async () => {
      runnerCallCount++;
      return JSON.stringify({
        status: 'SUCCESS',
        command: {
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-5h',
                    window: '5h',
                    remaining_fraction: 0.9,
                    reset_time: '2026-10-05T22:42:29Z',
                  },
                ],
              },
            ],
          },
        },
      });
    };

    // 並行呼び出し（single-flightの検証）
    const [res1, res2] = await Promise.all([
      readAntigravityUsage(mockRunner, 1000),
      readAntigravityUsage(mockRunner, 1000),
    ]);

    expect(runnerCallCount).toBe(1);
    expect(res1.sourceType).toBe('live');
    expect(res1.sourceUpdatedAt).toBeDefined();
    expect(res2).toEqual(res1);

    // キャッシュ期間内（60秒以内）の再呼び出し
    const res3 = await readAntigravityUsage(mockRunner, 30_000);
    expect(runnerCallCount).toBe(1);
    expect(res3).toEqual(res1);

    // キャッシュ期限切れ後の再呼び出し
    const res4 = await readAntigravityUsage(mockRunner, 70_000);
    expect(runnerCallCount).toBe(2);
    expect(res4.sourceType).toBe('live');
  });

  it('keeps Agy percentages independent of raw capacity and invalid token counts', () => {
    const parse = (current_usage?: unknown, used_percentage = 50) =>
      parseAntigravityStatus({
        context_window: { context_window_size: 1_000_000, used_percentage, current_usage },
      }).context;
    expect(
      parse({
        input_tokens: 300000,
        output_tokens: 5000,
        cache_creation_input_tokens: 5000,
        cache_read_input_tokens: 90000,
      })
    ).toEqual({
      usedTokens: 400000,
      contextWindow: 1000000,
      providerPercent: 50,
    });
    for (const usage of [undefined, {}, { input_tokens: -1 }, { input_tokens: '100' }]) {
      expect(parse(usage)).toEqual({ contextWindow: 1000000, providerPercent: 50 });
    }
    expect(parse({}, NaN)).toBeUndefined();
    expect(parse({ input_tokens: 0 }, 0)?.usedTokens).toBe(0);
  });

  it('stores the Agy statusline model separately from execution evidence', () => {
    const parsed = parseAntigravityStatus({
      conversation_id: 'model-conversation',
      model: { id: 'gemini-4-neon-high', display_name: 'Gemini 4 Neon (High)' },
    });
    expect(parsed.providerModel).toBe('Gemini 4 Neon (High) · gemini-4-neon-high');
    expect(
      parseAntigravityStatus({ model: { id: 'Auto', display_name: 'Auto' } }).providerModel
    ).toBeUndefined();
    expect(
      parseAntigravityStatus({ model: { id: 'bad\nvalue', display_name: {} } }).providerModel
    ).toBeUndefined();
    expect(
      parseAntigravityStatus({ model: { id: 'Old label', display_name: 'Old label' } })
        .providerModel
    ).toBe('Old label');
  });

  it('updates Agy session context even when live account usage succeeds', async () => {
    resetAntigravityUsageState();
    const dir = await mkdtemp(join(tmpdir(), 'xangi-agy-live-'));
    vi.stubEnv('DATA_DIR', dir);
    try {
      clearSessions();
      initSessions(dir);
      const id = createSession('agy-live', { platform: 'web', backend: 'antigravity' });
      setProviderSessionId(id, 'live-id', 'antigravity');
      await writeFile(
        join(dir, 'antigravity-status.json'),
        JSON.stringify({
          conversation_id: 'live-id',
          model: { id: 'gemini-4-neon-high' },
          cost: 0.5,
          context_window: { context_window_size: 1000, used_percentage: 50 },
        })
      );
      const result = await readAntigravityUsage(async () =>
        JSON.stringify({
          status: 'SUCCESS',
          command: {
            data: {
              groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', remaining_fraction: 0.9 }] }],
            },
          },
        })
      );
      expect(result.sourceType).toBe('live');
      expect(getSessionEntry(id)?.providerModel).toBe('gemini-4-neon-high');
      expect(getSessionEntry(id)?.contextUsage).toMatchObject({
        providerPercent: 50,
        contextWindow: 1000,
      });
      expect(
        applyAntigravitySessionUsage({
          conversationId: 'live-id',
          context: { providerPercent: 50, usedTokens: undefined, contextWindow: 1000 },
          estimatedCost: 0.5,
        })
      ).toEqual({ contextUpdated: false, costUpdated: false });
      applyAntigravitySessionUsage(
        parseAntigravityStatus({ conversation_id: 'live-id', model: { id: 'Auto' } })
      );
      expect(getSessionEntry(id)?.providerModel).toBeUndefined();
      applyAntigravitySessionUsage(
        parseAntigravityStatus({ conversation_id: 'live-id', model: { id: 'gemini-4-neon-high' } })
      );
      expect(getSessionEntry(id)?.providerModel).toBe('gemini-4-neon-high');
      setProviderSessionId(id, 'next-id', 'antigravity');
      expect(getSessionEntry(id)?.providerModel).toBeUndefined();
    } finally {
      clearSessions();
      vi.unstubAllEnvs();
      resetAntigravityUsageState();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not read personal account usage in Agy API key mode', async () => {
    resetAntigravityUsageState();
    const runner = vi.fn(async () => '');
    vi.stubEnv('GEMINI_API_KEY', 'agy-test-secret');
    try {
      await expect(readAntigravityUsage(runner)).rejects.toThrow('API');
      expect(runner).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('falls back to snapshot when agy live runner fails', async () => {
    resetAntigravityUsageState();
    const failingRunner = async () => {
      throw new Error('Command failed: agy not found');
    };

    const tempDir = await mkdtemp(join(tmpdir(), 'xangi-antigravity-test-'));
    const previousDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tempDir;

    try {
      await writeFile(
        join(tempDir, 'antigravity-status.json'),
        JSON.stringify({
          quota: {
            'gemini-5h': {
              remaining_fraction: 0.85,
              reset_time: new Date(Date.now() + 3600 * 1000).toISOString(),
            },
            'gemini-argon-wtu-weekly': {
              remaining_fraction: 0.7,
              reset_time: new Date(Date.now() + 86400 * 1000).toISOString(),
            },
          },
        }),
        'utf8'
      );

      const result = await readAntigravityUsage(failingRunner);
      expect(result.id).toBe('antigravity');
      expect(result.sourceType).toBe('snapshot');
      expect(result.sourceUpdatedAt).toBeDefined();
      expect(result.groups[0]?.windows[0]?.usedPercent).toBe(15);
      expect(result.groups[1]).toMatchObject({
        id: 'gemini-argon',
        label: 'Gemini 4 Argon',
        description: '専用枠',
        windows: [{ label: '週次', usedPercent: 30 }],
      });
    } finally {
      if (previousDataDir !== undefined) {
        process.env.DATA_DIR = previousDataDir;
      } else {
        delete process.env.DATA_DIR;
      }
    }
  });
});
