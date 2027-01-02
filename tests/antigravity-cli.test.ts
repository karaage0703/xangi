import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AntigravityRunner } from '../src/antigravity-cli.js';
import {
  AntigravityTurnError,
  AntigravityTimeoutError,
  formatAgentErrorForUser,
  isNonRetryableError,
  shouldRetryScheduledError,
} from '../src/errors.js';
import hookTermination from './fixtures/antigravity-hook-termination-1.4.12.json';
import missingConversation from './fixtures/antigravity-missing-conversation-1.5.21.json';
import networkFailure from './fixtures/antigravity-network-error-1.6.4.json';
import printTimeout from './fixtures/antigravity-print-timeout-1.5.0.json';
import { processManager } from '../src/process-manager.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspect } from 'node:util';

vi.mock('child_process', () => {
  const EventEmitter = require('events');
  const { PassThrough } = require('stream');

  class MockProcess extends EventEmitter {
    stdout = new PassThrough();
    stderr = new PassThrough();
    killed = false;

    kill() {
      this.killed = true;
      this.emit('close', 0);
    }
  }

  const mockProcesses: MockProcess[] = [];

  return {
    spawn: vi.fn(() => {
      const process = new MockProcess();
      mockProcesses.push(process);
      return process;
    }),
    getMockProcess: () => mockProcesses.at(-1),
    getMockProcesses: () => mockProcesses,
    resetMockProcesses: () => mockProcesses.splice(0),
  };
});

vi.mock('fs', async () => {
  const actual = await vi.importActual('fs');
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
  };
});

vi.mock('../src/transcript-logger.js', () => ({
  logPrompt: vi.fn(),
  logResponse: vi.fn(),
}));

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('AntigravityRunner', () => {
  const originalEnv = process.env;
  const tempHomes: string[] = [];

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.GEMINI_API_KEY;
    delete process.env.ANTIGRAVITY_API_MODEL;
    delete process.env.ANTIGRAVITY_PRINT_TIMEOUT;
    delete process.env.ANTIGRAVITY_MODE;
    process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS = 'false';
    const { resetMockProcesses } = await import('child_process');
    (resetMockProcesses as () => void)();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = originalEnv;
    for (const home of tempHomes.splice(0)) {
      rmSync(home, { recursive: true, force: true });
    }
    vi.clearAllMocks();
  });

  async function getProcesses(): Promise<any[]> {
    const { getMockProcesses } = await import('child_process');
    return (getMockProcesses as () => any[])();
  }

  it.each([
    ['run', 'gemini-4-neon-xhigh'],
    ['stream', 'gemini-4-hydrogen-xhigh'],
  ] as const)('keeps %s headless and selects XHigh by model ID', async (mode, model) => {
    const { args } = await getSpawnArgs(new AntigravityRunner({ model }), mode);
    expect(args).toContain('-p');
    expect(args).not.toContain('--server');
    expect(args).not.toContain('--no-server');
    expect(args[args.indexOf('--model') + 1]).toBe(model);
    expect(args).not.toContain('--effort');
  });

  it('sends secret diagnostic logs to the null device', async () => {
    const { args } = await getSpawnArgs(new AntigravityRunner({}), 'run', { secret: true });
    expect(args).toEqual(
      expect.arrayContaining(['--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null'])
    );
  });

  it.each(['run', 'stream'] as const)('opts in to API key authentication in %s', async (mode) => {
    process.env.GEMINI_API_KEY = '  agy-test-secret  ';
    const { args, env } = await getSpawnArgs(new AntigravityRunner({}), mode);
    expect(args.slice(0, 2)).toEqual(['--settings', '{"modelProvider":"gemini"}']);
    expect(args.join(' ')).not.toContain('agy-test-secret');
    expect(env.GEMINI_API_KEY).toBe('agy-test-secret');
  });

  it('keeps existing authentication when the key is blank', async () => {
    process.env.GEMINI_API_KEY = '  ';
    const { args, env } = await getSpawnArgs(new AntigravityRunner({}), 'run');
    expect(args).not.toContain('--settings');
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  it.each(['run', 'stream'] as const)(
    'selects the configured API model explicitly in %s',
    async (mode) => {
      process.env.GEMINI_API_KEY = 'agy-test-secret';
      process.env.ANTIGRAVITY_API_MODEL = 'gemini-test-free';
      const { args } = await getSpawnArgs(new AntigravityRunner({}), mode);
      expect(args[args.indexOf('--model') + 1]).toBe('gemini-test-free');
      expect(
        JSON.parse(args[args.indexOf('--settings') + 1]).customModelsConfig.customModels[
          'gemini-test-free'
        ].modelName
      ).toBe('gemini-api://gemini-test-free');
      expect(args.join(' ')).not.toContain('agy-test-secret');
    }
  );

  it('preserves an explicitly selected model over the API model default', async () => {
    process.env.GEMINI_API_KEY = 'agy-test-secret';
    process.env.ANTIGRAVITY_API_MODEL = 'gemini-test-free';
    const { args } = await getSpawnArgs(new AntigravityRunner({ model: 'gemini-explicit' }), 'run');
    expect(args[args.indexOf('--model') + 1]).toBe('gemini-explicit');
  });

  it('ignores the API model when API key mode is disabled', async () => {
    process.env.ANTIGRAVITY_API_MODEL = 'gemini-test-free';
    const { args } = await getSpawnArgs(new AntigravityRunner({}), 'run');
    expect(args).not.toContain('--model');
    expect(args).not.toContain('--settings');
  });

  it.each(['run', 'stream'] as const)(
    'does not retry an API key run after unsupported --settings (%s)',
    async (mode) => {
      process.env.GEMINI_API_KEY = 'agy-test-secret';
      const runner = new AntigravityRunner({});
      const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
      const rejected = expect(promise).rejects.toThrow('agyを更新');
      const proc = await waitForProcess();
      proc.stderr.emit('data', Buffer.from('flag provided but not defined: -settings'));
      proc.emit('close', 2);
      await rejected;
      expect(await getProcesses()).toHaveLength(1);
    }
  );

  it('does not log or expose the key in Agy authentication diagnostics', async () => {
    process.env.GEMINI_API_KEY = 'agy-test-secret';
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const pending = new AntigravityRunner({}).runStream('task', {});
      const rejected = expect(pending).rejects.toThrow('invalid API key [REDACTED]');
      const proc = await waitForProcess();
      proc.stderr.emit('data', Buffer.from('invalid API key agy-test-'));
      proc.stderr.emit('data', Buffer.from('secret'));
      proc.emit('close', 1);
      await rejected;
      expect(log).not.toHaveBeenCalled();
      expect(await getProcesses()).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });

  it.each(['run', 'stream'] as const)(
    'logs bounded, redacted stderr only after success (%s)',
    async (mode) => {
      process.env.GEMINI_API_KEY = 'agy-test-secret';
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const runner = new AntigravityRunner({});
        const pending = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const proc = await waitForProcess();
        proc.stderr.emit('data', Buffer.from('warning for agy-test-'));
        proc.stderr.emit('data', Buffer.from('secret\n' + 'x'.repeat(2000)));
        expect(warn).not.toHaveBeenCalled();
        if (mode === 'stream') {
          proc.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                event: 'result',
                result: { status: 'SUCCESS', response: 'answer', conversation_id: 'conv' },
              }) + '\n'
            )
          );
        } else {
          proc.stdout.emit('data', Buffer.from(success('answer')));
        }
        proc.emit('close', 0);
        await pending;
        expect(warn).toHaveBeenCalledOnce();
        const logged = warn.mock.calls.flat().join(' ');
        expect(logged).toContain('warning for [REDACTED]');
        expect(logged).not.toContain('agy-test-secret');
        expect(logged).not.toContain('\n');
        expect(logged.length).toBeLessThan(1100);
      } finally {
        warn.mockRestore();
      }
    }
  );

  async function waitForProcess(count = 1): Promise<any> {
    for (let i = 0; i < 25; i += 1) {
      const processes = await getProcesses();
      if (processes.length >= count) return processes[count - 1];
      await tick();
    }
    throw new Error(`Expected ${count} agy process(es) to be spawned`);
  }

  async function getSpawnArgs(runner: AntigravityRunner, mode: 'run' | 'stream', options = {}) {
    const { spawn } = await import('child_process');
    const promise =
      mode === 'run' ? runner.run('hello', options) : runner.runStream('hello', {}, options);
    const mockProcess = await waitForProcess();
    const spawnMock = spawn as ReturnType<typeof vi.fn>;
    const callArgs = spawnMock.mock.calls[0];
    const command = callArgs[0] as string;
    const args = callArgs[1] as string[];
    const spawnOptions = callArgs[2] as { cwd?: string; env: NodeJS.ProcessEnv };

    mockProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ status: 'SUCCESS', response: 'ok', conversation_id: 'conv-1' }))
    );
    mockProcess.emit('close', 0);
    await promise;

    return { command, args, cwd: spawnOptions.cwd, env: spawnOptions.env };
  }

  function success(response: string, conversationId?: string) {
    return JSON.stringify({
      status: 'SUCCESS',
      response,
      ...(conversationId ? { conversation_id: conversationId } : {}),
      duration_seconds: 1.2,
      num_turns: 2,
      usage: {
        input_tokens: 3,
        output_tokens: 4,
        thinking_tokens: 2,
        cache_read_tokens: 1,
        total_tokens: 9,
      },
    });
  }

  const agyError = {
    short_error:
      'agent executor error: generating and executing: Error 401, Message: fixture unauthorized, Status: UNAUTHENTICATED, Details: []',
    status: 'UNAUTHENTICATED',
    error_code: 401,
    code_kind: 'http',
    retryable: false,
    error_id: '138ee442-3372-48a7-b37c-157dbec7923d-1',
  };
  const agyErrorLine = (overrides: Record<string, unknown> = {}) =>
    `AGY_ERROR: ${JSON.stringify({ ...agyError, ...overrides })}\n`;

  describe.each(['run', 'stream'])('Agy headless failures (%s)', (mode) => {
    const authRequired =
      "Error: authentication required. Run 'agy login' or 'agy' to log in, then retry.\nerror: authentication failed or timed out";
    it.each([
      ['authentication failed or timed out', authRequired, 'agy login'],
      ['authentication failed or timed out', authRequired, 'GEMINI_API_KEY'],
      ['Error 400: API key not valid. Please pass a valid API key.', '', 'GEMINI_API_KEY'],
      [
        'Error 400: invalid argument',
        'AGY_ERROR: {"short_error":"API_KEY_INVALID"}',
        'GEMINI_API_KEY',
      ],
      ['authentication failed or timed out', '', 'authentication failed or timed out'],
      [
        'The response was blocked by content safety filters.',
        'AGY_ERROR: {"short_error":"output retries exhausted","retryable":true}',
        '安全フィルター',
      ],
    ])('reports headless failure %# without replay', async (detail, stderr, expected) => {
      if (expected === 'GEMINI_API_KEY') process.env.GEMINI_API_KEY = 'agy-test-secret';
      const runner = new AntigravityRunner({});
      const observed = (mode === 'run' ? runner.run('task') : runner.runStream('task', {})).catch(
        (e) => e
      );
      const proc = await waitForProcess();
      const result = {
        conversation_id: '',
        status: 'ERROR',
        response: '',
        error: detail,
        num_turns: 0,
        finished_reason: 'error',
      };
      proc.stdout.emit(
        'data',
        Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
      );
      if (stderr) proc.stderr.emit('data', Buffer.from(stderr + '\n'));
      proc.emit('close', 1);
      const error = await observed;
      expect(formatAgentErrorForUser(error)).toContain(expected);
      if (expected !== 'agy login')
        expect(formatAgentErrorForUser(error)).not.toContain('agy login');
      expect(shouldRetryScheduledError(error)).toBe(false);
      expect(await getProcesses()).toHaveLength(1);
    });

    it('waits for authentication diagnostics even without finished_reason', async () => {
      const runner = new AntigravityRunner({});
      const failure = (mode === 'run' ? runner.run('task') : runner.runStream('task', {})).catch(
        (e) => e
      );
      const proc = await waitForProcess();
      const result = { status: 'ERROR', error: 'authentication failed or timed out' };
      proc.stdout.emit(
        'data',
        Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
      );
      proc.stderr.emit('data', Buffer.from(authRequired + '\n'));
      proc.emit('close', 1);
      const error = await failure;
      expect(formatAgentErrorForUser(error)).toContain('agy login');
      expect(shouldRetryScheduledError(error)).toBe(false);
    });
  });

  it('preserves burst deltas across a split UTF-8 character and coalesced JSONL events', async () => {
    const onText = vi.fn();
    const observed = new AntigravityRunner({}).runStream('task', { onText });
    const proc = await waitForProcess();
    const chunks = ['日'.repeat(32768), '本', '語'];
    const response = chunks.join('');
    const events = chunks.map((text_delta) => ({
      event: 'step_update',
      step_update: { step_type: 'agent_response', text_delta },
    }));
    const data = Buffer.from(
      [...events, { event: 'result', result: { status: 'SUCCESS', response } }]
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n'
    );
    const split = data.indexOf('日') + 1;
    proc.stdout.emit('data', data.subarray(0, split));
    proc.stdout.emit('data', data.subarray(split));
    expect(onText.mock.calls.map(([text]) => text)).toEqual(chunks);
    proc.emit('close', 0);
    await expect(observed).resolves.toMatchObject({ result: response });
  });

  describe.each(['run', 'stream'])('Agy scheduler retries (%s)', (mode) => {
    it('does not replay an Agy 1.6.4 proxy refusal despite retryable=true', async () => {
      const runner = new AntigravityRunner({});
      const observed = (mode === 'run' ? runner.run('task') : runner.runStream('task', {})).catch(
        (e) => e
      );
      const proc = await waitForProcess();
      const capture = mode === 'run' ? networkFailure.json : networkFailure.stream;
      for (const line of capture.stdout) {
        proc.stdout.emit('data', Buffer.from(JSON.stringify(line) + '\n'));
      }
      proc.stderr.emit('data', Buffer.from(capture.stderr));
      proc.emit('close', capture.exitCode);
      const error = await observed;
      expect(error).toBeInstanceOf(AntigravityTurnError);
      expect(error).toMatchObject({
        finishedReason: 'error',
        providerDiagnostic: { antigravity: { retryable: true } },
      });
      expect(shouldRetryScheduledError(error)).toBe(false);
      expect(await getProcesses()).toHaveLength(1);
    });

    it.each([
      ['request timed out', true, 0, undefined, false],
      ['ETIMEDOUT', false, 0, undefined, false],
      ['ETIMEDOUT', true, 1, undefined, true],
      ['ETIMEDOUT', true, 1, 'error', false],
      ['ETIMEDOUT', true, 0, 'interrupted', false],
      ['ETIMEDOUT', true, 0, 'print_timeout', false],
      ['quota exceeded', true, 0, undefined, false],
      ['ETIMEDOUT', undefined, 1, undefined, true],
    ] as const)(
      'checks %s retryable=%s turns=%i reason=%s',
      async (detail, retryable, turns, reason, expected) => {
        const runner = new AntigravityRunner({});
        const observed = (mode === 'run' ? runner.run('task') : runner.runStream('task', {})).catch(
          (e) => e
        );
        const proc = await waitForProcess();
        const result = {
          status: 'ERROR',
          response: '',
          error: detail,
          finished_reason: reason,
          num_turns: turns,
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
        };
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
        );
        proc.stderr.emit(
          'data',
          Buffer.from('AGY_ERROR: ' + JSON.stringify({ short_error: detail, retryable }) + '\n')
        );
        proc.emit('close', 3);
        expect(shouldRetryScheduledError(await observed)).toBe(expected);
        expect(await getProcesses()).toHaveLength(1);
      }
    );
  });

  it('does not replay when only the final stream error contains a partial answer', async () => {
    const observed = new AntigravityRunner({}).runStream('task', {}).catch((e) => e);
    const proc = await waitForProcess();
    const result = { status: 'ERROR', error: 'ETIMEDOUT', response: 'partial answer' };
    proc.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'result', result }) + '\n'));
    proc.stderr.emit(
      'data',
      Buffer.from('AGY_ERROR: {"short_error":"ETIMEDOUT","retryable":true}\n')
    );
    proc.emit('close', 3);
    expect(shouldRetryScheduledError(await observed)).toBe(false);
  });

  it.each([
    ['tool', true],
    ['tool', undefined],
    ['agent_response', undefined],
  ] as const)(
    'does not retry after %s even with zero counters (retryable=%s)',
    async (step_type, retryable) => {
      const observed = new AntigravityRunner({}).runStream('task', {}).catch((e) => e);
      const proc = await waitForProcess();
      proc.stdout.emit(
        'data',
        Buffer.from(
          JSON.stringify({
            event: 'step_update',
            step_update: { step_type, state: 'ACTIVE', text_delta: 'partial' },
          }) + '\n'
        )
      );
      proc.stdout.emit(
        'data',
        Buffer.from(
          '{"event":"result","result":{"status":"ERROR","response":"","error":"ETIMEDOUT","num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"total_tokens":0}}}\n'
        )
      );
      if (retryable)
        proc.stderr.emit(
          'data',
          Buffer.from('AGY_ERROR: {"short_error":"ETIMEDOUT","retryable":true}\n')
        );
      proc.emit('close', 3);
      expect(shouldRetryScheduledError(await observed)).toBe(false);
    }
  );

  it('probes Agy 1.1.9 once and disables slash expansion for run and stream', async () => {
    const { spawn } = await import('child_process');
    delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
    const runner = new AntigravityRunner({});

    let promise: Promise<unknown> = runner.run('first');
    let mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from('  --disable-slash-commands  Disable slash command expansion\n')
    );
    mockProcess.emit('close', 0);

    mockProcess = await waitForProcess(2);
    mockProcess.stdout.emit('data', Buffer.from(success('first answer', 'conv-1')));
    mockProcess.emit('close', 0);
    await promise;

    promise = runner.runStream('second', {});
    mockProcess = await waitForProcess(3);
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          event: 'result',
          result: { conversation_id: 'conv-2', status: 'SUCCESS', response: 'second answer' },
        })}\n`
      )
    );
    mockProcess.emit('close', 0);
    await promise;

    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0][1]).toEqual(['--help']);
    expect(calls[1][1]).toContain('--disable-slash-commands');
    expect(calls[2][1]).toContain('--disable-slash-commands');
  });

  it('omits the slash opt-out flag when an older Agy help does not advertise it', async () => {
    const { spawn } = await import('child_process');
    delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
    const runner = new AntigravityRunner({});
    let promise = runner.run('hello');

    let mockProcess = await waitForProcess();
    mockProcess.stdout.emit('data', Buffer.from('Usage of agy:\n  --print  Print a response\n'));
    mockProcess.emit('close', 0);

    mockProcess = await waitForProcess(2);
    mockProcess.stdout.emit('data', Buffer.from(success('old answer', 'conv-old')));
    mockProcess.emit('close', 0);
    await promise;

    promise = runner.run('again');
    mockProcess = await waitForProcess(3);
    mockProcess.stdout.emit('data', Buffer.from(success('cached old answer', 'conv-old-2')));
    mockProcess.emit('close', 0);
    await promise;

    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[1][1]).not.toContain('--disable-slash-commands');
    expect(calls[2][1]).not.toContain('--disable-slash-commands');
  });

  it.each(['accept-edits', 'auto', 'plan'] as const)(
    'passes explicitly configured %s mode after probing help',
    async (mode) => {
      const { spawn } = await import('child_process');
      const runner = new AntigravityRunner({ antigravityMode: mode });
      let promise = runner.run('hello');
      let proc = await waitForProcess();
      proc.stdout.emit('data', Buffer.from('--mode Set agent execution mode\n'));
      proc.emit('close', 0);
      proc = await waitForProcess(2);
      proc.stdout.emit('data', Buffer.from(success('answer', 'conv-mode')));
      proc.emit('close', 0);
      await promise;

      promise = runner.runStream('next', {}, { skipPermissions: true });
      proc = await waitForProcess(3);
      proc.stdout.emit(
        'data',
        Buffer.from(
          `${JSON.stringify({
            event: 'result',
            result: { status: 'SUCCESS', response: 'next answer' },
          })}\n`
        )
      );
      proc.emit('close', 0);
      await promise;

      const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
      expect(calls).toHaveLength(3);
      expect(calls[0][1]).toEqual(['--help']);
      for (const call of calls.slice(1)) {
        expect(call[1]).toEqual(expect.arrayContaining(['--mode', mode]));
        expect(call[1]).not.toContain('--disable-slash-commands');
      }
      expect(calls[1][1]).not.toContain('--dangerously-skip-permissions');
      expect(calls[2][1]).toContain('--dangerously-skip-permissions');
    }
  );

  it('rejects an unsupported mode before running a real prompt on old Agy', async () => {
    const { spawn } = await import('child_process');
    const promise = new AntigravityRunner({ antigravityMode: 'accept-edits' }).run('do not run');
    const rejected = expect(promise).rejects.toThrow('does not support --mode');
    const proc = await waitForProcess();
    proc.stdout.emit('data', Buffer.from('--model Select model\n'));
    proc.emit('close', 0);
    await rejected;
    expect(spawn).toHaveBeenCalledOnce();
  });

  it.each(['run', 'stream'] as const)(
    'retries help once within the same %s request',
    async (mode) => {
      const { spawn } = await import('child_process');
      const runner = new AntigravityRunner({ antigravityMode: 'auto' });
      const onError = vi.fn();
      const promise = mode === 'run' ? runner.run('hello') : runner.runStream('hello', { onError });
      let proc = await waitForProcess();
      proc.emit('close', 1);
      proc = await waitForProcess(2);
      proc.stdout.emit('data', Buffer.from('--mode Set mode\n'));
      proc.emit('close', 0);
      proc = await waitForProcess(3);
      const result = { status: 'SUCCESS', response: 'recovered' };
      proc.stdout.emit(
        'data',
        Buffer.from(
          `${JSON.stringify(
            mode === 'run'
              ? result
              : {
                  event: 'result',
                  result,
                }
          )}\n`
        )
      );
      proc.emit('close', 0);
      await expect(promise).resolves.toMatchObject({ result: 'recovered' });
      const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
      expect(calls.slice(0, 2).map((call) => call[1])).toEqual([['--help'], ['--help']]);
      expect(calls.filter((call) => call[1].includes('-p'))).toHaveLength(1);
      expect(onError).not.toHaveBeenCalled();
    }
  );

  it('fails after two help attempts and rechecks on the next request', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({ antigravityMode: 'auto' });
    const first = runner.run('first');
    const rejected = expect(first).rejects.toThrow('after two help attempts');
    let proc = await waitForProcess();
    proc.emit('error', new Error('temporary spawn failure'));
    proc = await waitForProcess(2);
    proc.emit('close', 1);
    await rejected;
    expect(spawn).toHaveBeenCalledTimes(2);

    const second = runner.run('second');
    proc = await waitForProcess(3);
    proc.stdout.emit('data', Buffer.from('--mode Set mode\n'));
    proc.emit('close', 0);
    proc = await waitForProcess(4);
    proc.stdout.emit('data', Buffer.from(success('recovered')));
    proc.emit('close', 0);
    await expect(second).resolves.toMatchObject({ result: 'recovered' });
  });

  it('uses normalized runner options instead of reading unvalidated mode environment', () => {
    process.env.ANTIGRAVITY_MODE = 'automatic';
    expect(() => new AntigravityRunner({})).not.toThrow();
  });

  it.each([
    ['  --mode Set agent mode\n', true],
    ['  -m, --mode Set agent mode\n', true],
    ['  --mode=auto Set agent mode\n', true],
    ['  --model Select model\n', false],
    ['  --mode-other A different flag\n', false],
    ['  --other Use --mode with a newer CLI\n', false],
  ] as const)('detects mode only on an exact option definition: %s', async (help, supported) => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({ antigravityMode: 'auto' });
    const promise = runner.run('hello');
    const rejected = supported
      ? undefined
      : expect(promise).rejects.toThrow('does not support --mode');
    let proc = await waitForProcess();
    proc.stdout.emit('data', Buffer.from(help));
    proc.emit('close', 0);
    if (!supported) {
      await rejected;
      expect(spawn).toHaveBeenCalledOnce();
      return;
    }
    proc = await waitForProcess(2);
    proc.stdout.emit('data', Buffer.from(success('answer')));
    proc.emit('close', 0);
    await promise;
    expect((spawn as ReturnType<typeof vi.fn>).mock.calls[1][1]).toEqual(
      expect.arrayContaining(['--mode', 'auto'])
    );
  });

  it('retries timed-out help on exit even when descendants keep the pipes open', async () => {
    vi.useFakeTimers();
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({ antigravityMode: 'auto' });
    const promise = runner.run('hello', { channelId: 'mode-timeout' });
    let proc = await waitForProcess();
    vi.spyOn(proc, 'kill').mockImplementation(() => {
      proc.killed = true;
      return true;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(spawn).toHaveBeenCalledOnce();
    expect(runner.hasRunner('mode-timeout')).toBe(true);
    const timedOutProcess = proc;
    proc.signalCode = 'SIGTERM';
    proc.emit('exit', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(timedOutProcess.stdout.destroyed).toBe(true);
    expect(timedOutProcess.stderr.destroyed).toBe(true);
    proc = await waitForProcess(2);
    // A late close from the old process must not clear the retry's ownership.
    timedOutProcess.emit('close', null);
    expect(runner.hasRunner('mode-timeout')).toBe(true);
    proc.stdout.emit('data', Buffer.from('--mode Set mode\n'));
    proc.emit('close', 0);
    await vi.advanceTimersByTimeAsync(0);
    proc = await waitForProcess(3);
    proc.stdout.emit('data', Buffer.from(success('answer')));
    proc.emit('close', 0);
    await expect(promise).resolves.toMatchObject({ result: 'answer' });
  });

  it('bounds shutdown without retrying when neither exit nor close is emitted', async () => {
    vi.useFakeTimers();
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({ antigravityMode: 'plan' });
    const promise = runner.run('hello');
    const rejected = expect(promise).rejects.toThrow('did not exit after SIGKILL');
    {
      const proc = await waitForProcess();
      const kill = vi.spyOn(proc, 'kill').mockImplementation(() => {
        proc.killed = true;
        return true;
      });
      await vi.advanceTimersByTimeAsync(6_000);
      expect(kill).toHaveBeenCalledWith('SIGKILL');
      expect(proc.stdout.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(proc.stdout.destroyed).toBe(true);
      expect(proc.stderr.destroyed).toBe(true);
    }
    await rejected;
    expect(spawn).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 1, null])(
    'retries help after an early exit (%s) when descendants retain its pipes',
    async (exitCode) => {
      vi.useFakeTimers();
      const { spawn } = await import('child_process');
      const runner = new AntigravityRunner({ antigravityMode: 'auto' });
      const promise = runner.run('hello', { channelId: 'early-exit' });
      const first = await waitForProcess();
      const kill = vi.spyOn(first, 'kill').mockImplementation(() => false);
      first.exitCode = exitCode;
      first.signalCode = exitCode === null ? 'SIGTERM' : null;
      first.emit('exit', exitCode, first.signalCode);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(spawn).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(kill).not.toHaveBeenCalled();
      expect(first.stdout.destroyed).toBe(true);
      expect(first.stderr.destroyed).toBe(true);
      first.emit('close', exitCode);
      expect(runner.hasRunner('early-exit')).toBe(true);
      let proc = await waitForProcess(2);
      proc.stdout.emit('data', Buffer.from('--mode Set mode\n'));
      proc.emit('close', 0);
      await vi.advanceTimersByTimeAsync(0);
      proc = await waitForProcess(3);
      proc.stdout.emit('data', Buffer.from(success('answer')));
      proc.emit('close', 0);
      await expect(promise).resolves.toMatchObject({ result: 'answer' });
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('waits for close after a successful exit to read remaining help output', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({ antigravityMode: 'plan' });
    const promise = runner.run('hello');
    let proc = await waitForProcess();
    proc.emit('exit', 0);
    await Promise.resolve();
    expect(spawn).toHaveBeenCalledOnce();
    proc.stdout.emit('data', Buffer.from('--mode Set mode\n'));
    proc.emit('close', 0);
    proc = await waitForProcess(2);
    proc.stdout.emit('data', Buffer.from(success('answer')));
    proc.emit('close', 0);
    await expect(promise).resolves.toMatchObject({ result: 'answer' });
  });

  it.each([1, 2])(
    'does not retry or start a prompt after cancellation during help attempt %s',
    async (attempt) => {
      const { spawn } = await import('child_process');
      const runner = new AntigravityRunner({ antigravityMode: 'auto' });
      const promise = runner.run('hello', { channelId: 'mode-cancel' });
      const rejected = expect(promise).rejects.toThrow('capability probe was cancelled');
      const first = await waitForProcess();
      if (attempt === 2) {
        first.emit('close', 1);
        await waitForProcess(2);
      }
      expect(runner.cancel('mode-cancel')).toBe(true);
      await rejected;
      expect(spawn).toHaveBeenCalledTimes(attempt);
    }
  );

  it('retries the slash capability probe on the next request after a transient failure', async () => {
    const { spawn } = await import('child_process');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
    const runner = new AntigravityRunner({});
    let promise = runner.run('hello');

    let mockProcess = await waitForProcess();
    mockProcess.emit('error', new Error('help unavailable'));

    mockProcess = await waitForProcess(2);
    mockProcess.stdout.emit('data', Buffer.from(success('fallback answer', 'conv-fallback')));
    mockProcess.emit('close', 0);
    await promise;

    promise = runner.run('again');
    mockProcess = await waitForProcess(3);
    mockProcess.stdout.emit(
      'data',
      Buffer.from('  --disable-slash-commands  Disable slash command expansion\n')
    );
    mockProcess.emit('close', 0);

    mockProcess = await waitForProcess(4);
    mockProcess.stdout.emit('data', Buffer.from(success('recovered answer', 'conv-recovered')));
    mockProcess.emit('close', 0);
    await promise;

    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(4);
    expect(calls[1][1]).not.toContain('--disable-slash-commands');
    expect(calls[2][1]).toEqual(['--help']);
    expect(calls[3][1]).toContain('--disable-slash-commands');
  });

  it('shares a managed in-flight capability probe within the same channel', async () => {
    const { spawn } = await import('child_process');
    delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
    const runner = new AntigravityRunner({});
    const timeoutStarted = vi.fn();
    const timeoutCleared = vi.fn();
    runner.on('timeout-started', timeoutStarted);
    runner.on('timeout-cleared', timeoutCleared);

    const probeRunner = runner as unknown as {
      supportsDisableSlashCommands(channelId?: string): Promise<boolean>;
    };
    const first = probeRunner.supportsDisableSlashCommands('channel-shared');
    const second = probeRunner.supportsDisableSlashCommands('channel-shared');
    const mockProcess = await waitForProcess();

    await tick();
    expect((spawn as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    expect(runner.hasRunner('channel-shared')).toBe(true);
    expect(runner.getTimeoutState('channel-shared').active).toBe(true);
    expect(timeoutStarted).toHaveBeenCalledOnce();

    mockProcess.stdout.emit(
      'data',
      Buffer.from('  --disable-slash-commands  Disable slash command expansion\n')
    );
    mockProcess.emit('close', 0);

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(runner.hasRunner('channel-shared')).toBe(false);
    expect(runner.getTimeoutState('channel-shared').active).toBe(false);
    expect(timeoutCleared).toHaveBeenCalledWith({
      channelId: 'channel-shared',
      reason: 'completed',
    });
  });

  it('does not start a prompt when the slash capability probe is cancelled', async () => {
    const { spawn } = await import('child_process');
    delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello', { channelId: 'channel-1' });

    await waitForProcess();
    expect(runner.cancel('channel-1')).toBe(true);

    await expect(promise).rejects.toThrow('capability probe was cancelled');
    await tick();
    expect((spawn as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it('does not start a prompt when the managed capability probe is stopped', async () => {
    const { spawn } = await import('child_process');
    delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello', { channelId: 'channel-managed-stop' });

    await waitForProcess();
    expect(processManager.stop('channel-managed-stop')).toBe(true);

    await expect(promise).rejects.toThrow('capability probe was cancelled');
    await tick();
    expect((spawn as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it('does not start a prompt after the managed capability probe times out', async () => {
    const { spawn } = await import('child_process');
    delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
    const runner = new AntigravityRunner({ timeoutMs: 5 });
    const promise = runner.run('hello', { channelId: 'channel-probe-timeout' });

    await waitForProcess();
    await expect(promise).rejects.toThrow('capability probe was cancelled');
    await tick();
    expect((spawn as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it('builds headless JSON args with permission skip by default', async () => {
    const runner = new AntigravityRunner({ skipPermissions: true });
    const { command, args } = await getSpawnArgs(runner, 'run');

    expect(command).toBe('agy');
    expect(args).toContain('--dangerously-skip-permissions');
    expect(args[args.indexOf('--print-timeout') + 1]).toBe('3570s');
    expect(args).toContain('-p');
    expect(args[args.indexOf('--output-format') + 1]).toBe('json');
  });

  it('instructs Agy to omit ArtifactMetadata for ordinary workspace writes', async () => {
    const runner = new AntigravityRunner({});
    const { args } = await getSpawnArgs(runner, 'run');
    const prompt = args[args.indexOf('-p') + 1];

    expect(prompt).toContain('omit ArtifactMetadata entirely');
    expect(prompt).toContain('not workspace files');
  });

  it('omits fixed xangi instructions when resuming a provider session', async () => {
    const runner = new AntigravityRunner({});
    const { args } = await getSpawnArgs(runner, 'run', { sessionId: 'conv-existing' });
    const prompt = args[args.indexOf('-p') + 1];

    expect(prompt).toContain('hello');
    expect(prompt).not.toContain('ArtifactMetadata');
    expect(prompt).not.toContain('<system-context>');
  });

  it('allows overriding the Antigravity print timeout', async () => {
    process.env.ANTIGRAVITY_PRINT_TIMEOUT = '30s';
    const runner = new AntigravityRunner({});
    const { args } = await getSpawnArgs(runner, 'run');

    expect(args[args.indexOf('--print-timeout') + 1]).toBe('30s');
  });

  it.each([
    [90_000, '81s'],
    [1_000, '0.9s'],
    [500, '0.45s'],
  ])('reserves startup and shutdown time for a %sms budget', async (timeoutMs, expected) => {
    const runner = new AntigravityRunner({ timeoutMs: timeoutMs as number });
    const { args } = await getSpawnArgs(runner, 'run');

    expect(args[args.indexOf('--print-timeout') + 1]).toBe(expected);
  });

  it('includes model, cwd, add-dir, and conversation args', async () => {
    const runner = new AntigravityRunner({ model: 'gemini-3.5-pro', workdir: '/tmp/project' });
    const { args, cwd } = await getSpawnArgs(runner, 'run', { sessionId: 'sess-prev' });

    expect(args[args.indexOf('--model') + 1]).toBe('gemini-3.5-pro');
    expect(args[args.indexOf('--conversation') + 1]).toBe('sess-prev');
    expect(args[args.indexOf('--add-dir') + 1]).toBe('.');
    expect(cwd).toBe('/tmp/project');
  });

  it('passes supported effort to Antigravity CLI', async () => {
    const runner = new AntigravityRunner({});
    const { args } = await getSpawnArgs(runner, 'run', { effort: 'high' });

    expect(args[args.indexOf('--effort') + 1]).toBe('high');
  });

  it('does not duplicate an effort already encoded in the model ID', async () => {
    const runner = new AntigravityRunner({ model: 'gemini-3.8-flash-high' });
    const { args } = await getSpawnArgs(runner, 'run', { effort: 'high' });

    expect(args).not.toContain('--effort');
  });

  it('uses the Hydrogen XHigh model ID without sending a redundant effort flag', async () => {
    const model = 'gemini-4-hydrogen-xhigh';
    const { args } = await getSpawnArgs(new AntigravityRunner({ model }), 'run');
    expect(args[args.indexOf('--model') + 1]).toBe(model);
    expect(args).not.toContain('--effort');
  });

  it('passes account hiding env by default', async () => {
    const runner = new AntigravityRunner({});
    const { env } = await getSpawnArgs(runner, 'run');

    expect(env.AGY_CLI_HIDE_ACCOUNT_INFO).toBe('true');
  });

  it('uses the Agy 1.1.2 SUCCESS response and conversation id', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit('data', Buffer.from(success('json answer', 'conv-1')));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'json answer', sessionId: 'conv-1' });
  });

  it('preserves native model evidence through non-stream completion', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'SUCCESS',
          response: 'ok',
          conversation_id: 'conv-model',
          model: 'native-model',
        })
      )
    );
    mockProcess.emit('close', 0);
    await expect(promise).resolves.toMatchObject({
      model: 'native-model',
      models: ['native-model'],
    });
  });

  it('reports effort encoded by the provider-confirmed model', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'SUCCESS',
          response: 'ok',
          conversation_id: 'conv-effort',
          model: 'gemini-3.8-flash-low',
        })
      )
    );
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toMatchObject({
      model: 'gemini-3.8-flash-low',
      effort: 'low',
    });
  });

  it('replaces a supplied session id with the JSON conversation id', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello', { sessionId: 'conv-old' });
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit('data', Buffer.from(success('updated', 'conv-new')));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'updated', sessionId: 'conv-new' });
  });

  it('keeps a supplied session id when SUCCESS JSON has no conversation id', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello', { sessionId: 'conv-existing' });
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit('data', Buffer.from(success('continued')));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'continued', sessionId: 'conv-existing' });
  });

  it('run parses plain text output without a second execution', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit('data', Buffer.from('final answer\n'));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'final answer', sessionId: '' });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('treats an ordinary JSON answer without Agy status as legacy output', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('return JSON');
    const mockProcess = await waitForProcess();
    const answer = '{\"weather\":\"sunny\",\"error\":\"none\"}';

    mockProcess.stdout.emit('data', Buffer.from(answer));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: answer, sessionId: '' });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('preserves UTF-8 characters split across stdout chunks', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    const output = '水を落として根張りを活性化するのがベストです\n';

    for (const byte of Buffer.from(output)) {
      mockProcess.stdout.write(Buffer.from([byte]));
    }
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: output.trim(), sessionId: '' });
  });

  it('treats empty output as an Antigravity CLI error', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow('Antigravity CLI returned no output');
  });

  it('includes stderr details when Antigravity exits successfully without output', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    mockProcess.stderr.emit('data', Buffer.from('print mode timed out after 30s\n'));
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow(
      'Antigravity CLI returned no output: print mode timed out after 30s'
    );
  });

  it('infers sessionId from a newly created Antigravity conversation database in legacy mode', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'));
    tempHomes.push(home);
    process.env.HOME = home;
    const conversationsDir = join(home, '.gemini', 'antigravity-cli', 'conversations');
    const conversationId = '12345678-1234-1234-1234-123456789abc';
    const runner = new AntigravityRunner({});

    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    mkdirSync(conversationsDir, { recursive: true });
    writeFileSync(join(conversationsDir, `${conversationId}.db`), '');
    mockProcess.stdout.emit('data', Buffer.from('final answer\n'));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'final answer', sessionId: conversationId });
  });

  it('parses ERROR JSON from stdout on a non-zero exit without retrying', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ status: 'ERROR', error: { message: 'quota exceeded' } }))
    );
    mockProcess.stderr.emit('data', Buffer.from('less useful stderr'));
    mockProcess.emit('close', 1);

    await expect(promise).rejects.toThrow('Antigravity CLI exited with code 1: quota exceeded');
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('treats exit 0 ERROR JSON as a failure', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ status: 'ERROR', error: 'auth failed' }))
    );
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow('auth failed');
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it.each(['run', 'stream'])(
    'uses Agy 1.2.6 stderr on an exit 3 with no stdout in %s',
    async (mode) => {
      const { spawn } = await import('child_process');
      const runner = new AntigravityRunner({});
      const onError = vi.fn();
      const onComplete = vi.fn();
      const promise =
        mode === 'run' ? runner.run('hello') : runner.runStream('hello', { onError, onComplete });
      const mockProcess = await waitForProcess();

      mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
      mockProcess.emit('close', 3);

      const error = (await promise.catch((caught) => caught)) as Error & {
        providerDiagnostic?: { antigravity: typeof agyError };
      };
      expect(error.message).toBe(`Antigravity CLI exited with code 3: ${agyError.short_error}`);
      expect(error.providerDiagnostic?.antigravity).toEqual(agyError);
      expect(error).not.toHaveProperty('retryable');
      expect(spawn).toHaveBeenCalledTimes(1);
      if (mode === 'stream') {
        expect(onError).toHaveBeenCalledOnce();
        expect(onError).toHaveBeenCalledWith(error);
        expect(onComplete).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['run', 'stream'])(
    'uses structured stderr for an empty stdout ERROR envelope in %s',
    async (mode) => {
      const runner = new AntigravityRunner({});
      const onError = vi.fn();
      const promise = mode === 'run' ? runner.run('hello') : runner.runStream('hello', { onError });
      const mockProcess = await waitForProcess();
      const result = { status: 'ERROR', error: '', conversation_id: 'conv-error' };

      mockProcess.stdout.emit(
        'data',
        Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
      );
      mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
      mockProcess.emit('close', 0);

      const error = (await promise.catch((caught) => caught)) as Error;
      expect(error.message).toContain(agyError.short_error);
      expect(error.message).not.toContain('returned ERROR');
      if (mode === 'stream') expect(onError).toHaveBeenCalledOnce();
    }
  );

  it('logs structured stderr diagnostics once with provider metadata', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const runner = new AntigravityRunner({});
      const promise = runner.run('hello');
      const mockProcess = await waitForProcess();

      mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
      mockProcess.emit('close', 3);
      await promise.catch(() => undefined);

      const diagnostics = consoleError.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.startsWith('[antigravity] AGY_ERROR:'));
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toContain('code_kind=http');
      expect(diagnostics[0]).toContain(`error_id=${agyError.error_id}`);
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each(['run', 'stream'])(
    'uses structured stderr when requested JSON stdout is malformed in %s',
    async (mode) => {
      const runner = new AntigravityRunner({});
      const promise = mode === 'run' ? runner.run('hello') : runner.runStream('hello', {});
      const mockProcess = await waitForProcess();

      mockProcess.stdout.emit('data', Buffer.from('{"status":"ERROR"'));
      mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
      mockProcess.emit('close', 0);

      await expect(promise).rejects.toThrow(agyError.short_error);
    }
  );

  it('decodes a mixed, byte-split Unicode structured stderr marker in stream mode', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const runner = new AntigravityRunner({});
    const promise = runner.runStream('hello', {});
    const mockProcess = await waitForProcess();
    const line = agyErrorLine({ short_error: '認証に失敗しました 😀' });
    const bytes = Buffer.from(`ordinary warning\n${line}`);

    for (const byte of bytes) mockProcess.stderr.write(Buffer.from([byte]));
    mockProcess.emit('close', 3);

    await expect(promise).rejects.toThrow(
      'Antigravity CLI exited with code 3: 認証に失敗しました 😀'
    );
  });

  it.each(['run', 'stream'])(
    'does not resend when structured stderr says retryable in %s',
    async (mode) => {
      const { spawn } = await import('child_process');
      const runner = new AntigravityRunner({});
      const promise = mode === 'run' ? runner.run('hello') : runner.runStream('hello', {});
      const mockProcess = await waitForProcess();

      mockProcess.stderr.emit('data', Buffer.from(agyErrorLine({ retryable: true })));
      mockProcess.emit('close', 3);

      const error = (await promise.catch((caught) => caught)) as Error & {
        providerDiagnostic?: { antigravity?: { retryable?: boolean } };
      };
      expect(error.providerDiagnostic?.antigravity?.retryable).toBe(true);
      expect(error).not.toHaveProperty('retryable');
      expect(spawn).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['run', 'stream'])(
    'preserves malformed AGY_ERROR stderr fallback in %s',
    async (mode) => {
      const runner = new AntigravityRunner({});
      const promise = mode === 'run' ? runner.run('hello') : runner.runStream('hello', {});
      const mockProcess = await waitForProcess();

      mockProcess.stderr.emit('data', Buffer.from('AGY_ERROR: {"short_error":\n'));
      mockProcess.emit('close', 3);

      await expect(promise).rejects.toThrow(
        'Antigravity CLI exited with code 3: AGY_ERROR: {"short_error":'
      );
    }
  );

  it('keeps a useful stdout error ahead of structured stderr in run mode', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ status: 'ERROR', error: 'stdout auth detail' }))
    );
    mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
    mockProcess.emit('close', 3);

    await expect(promise).rejects.toThrow('Antigravity CLI exited with code 3: stdout auth detail');
  });

  it('keeps a streamed stdout tool error ahead of structured stderr on a non-zero exit', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.runStream('hello', {});
    const mockProcess = await waitForProcess();
    const events = [
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-tool',
          step_index: 2,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'write_to_file',
          tool_info: { error: { message: 'useful stdout tool error' } },
        },
      },
      {
        event: 'result',
        result: { conversation_id: 'conv-tool', status: 'SUCCESS', response: '' },
      },
    ];

    mockProcess.stdout.emit(
      'data',
      Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`)
    );
    mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
    mockProcess.emit('close', 3);

    const error = (await promise.catch((caught) => caught)) as Error & {
      providerDiagnostic?: { antigravity?: typeof agyError };
    };
    expect(error.message).toBe('Antigravity CLI exited with code 3: useful stdout tool error');
    expect(error.providerDiagnostic?.antigravity).toEqual(agyError);
  });

  it.each(['run', 'stream'])(
    'uses structured stderr when SUCCESS has no response in %s',
    async (mode) => {
      const runner = new AntigravityRunner({});
      const promise = mode === 'run' ? runner.run('hello') : runner.runStream('hello', {});
      const mockProcess = await waitForProcess();
      const result = { status: 'SUCCESS', response: '', conversation_id: 'conv-empty' };

      mockProcess.stdout.emit(
        'data',
        Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
      );
      mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
      mockProcess.emit('close', 0);

      const error = (await promise.catch((caught) => caught)) as Error & {
        providerDiagnostic?: { antigravity?: typeof agyError };
      };
      expect(error.message).toContain(agyError.short_error);
      expect(error.message).not.toContain('SUCCESS JSON without a response');
      expect(error.providerDiagnostic?.antigravity).toEqual(agyError);
    }
  );

  it('rejects a useful streamed stdout error immediately and calls onError once', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const onError = vi.fn();
    const onComplete = vi.fn();
    const promise = runner.runStream('hello', { onError, onComplete });
    const mockProcess = await waitForProcess();
    const result = { status: 'ERROR', error: 'stdout stream detail' };

    mockProcess.stdout.emit(
      'data',
      Buffer.from(`${JSON.stringify({ event: 'result', result })}\n`)
    );
    await expect(promise).rejects.toThrow('stdout stream detail');
    expect(onError).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();

    mockProcess.stderr.emit('data', Buffer.from(agyErrorLine()));
    mockProcess.emit('close', 3);
    await tick();
    expect(onError).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('rejects an unknown status received in the final buffered stream line', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.runStream('hello', {});
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ event: 'result', result: { status: 'PENDING' } }))
    );
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow('unknown stream status: PENDING');
  });

  it.each(['write_to_file', 'write_file'])('recovers JSON %s once', async (tool) => {
    const { spawn } = await import('child_process');
    const { logPrompt, logResponse } = await import('../src/transcript-logger.js');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const runner = new AntigravityRunner({ workdir: '/tmp/project' });
    const promise = runner.run('write the daily memory', {
      appSessionId: 'app-session',
      promptSource: 'schedule',
    });
    let mockProcess = await waitForProcess();
    const artifactError = `declaring permissions: cortex tool ${tool}: /workspace/memory.md is not a valid artifact path; artifacts must be in /home/user/.gemini/antigravity-cli/brain/conv-write/`;

    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'ERROR',
          conversation_id: 'conv-write',
          error: artifactError,
        })
      )
    );
    mockProcess.emit('close', 0);

    mockProcess = await waitForProcess(2);
    const recoveryArgs = (spawn as ReturnType<typeof vi.fn>).mock.calls[1][1] as string[];
    expect(recoveryArgs[recoveryArgs.indexOf('--conversation') + 1]).toBe('conv-write');
    const recoveryPrompt = recoveryArgs[recoveryArgs.indexOf('-p') + 1];
    expect(recoveryPrompt).toContain('Retry that write without the ArtifactMetadata field');
    expect(recoveryPrompt).not.toContain('write the daily memory');

    mockProcess.stdout.emit('data', Buffer.from(success('memory written', 'conv-write')));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'memory written', sessionId: 'conv-write' });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(logPrompt).toHaveBeenCalledTimes(1);
    expect(logPrompt).toHaveBeenCalledWith(
      '/tmp/project',
      'app-session',
      expect.stringContaining('write the daily memory'),
      'schedule'
    );
    expect(logResponse).toHaveBeenCalledOnce();
  });

  it.each([undefined, 'error'])('recovers JSON write on exit 1 (%s)', async (reason) => {
    const { spawn } = await import('child_process');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const runner = new AntigravityRunner({});
    const promise = runner.run('write the daily memory');
    const artifactError =
      'write_file: /workspace/memory.md is not a valid artifact path; artifacts must be in /brain/conv-write/';

    let mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'ERROR',
          finished_reason: reason,
          conversation_id: 'conv-write',
          error: artifactError,
        })
      )
    );
    mockProcess.emit('close', 1);

    mockProcess = await waitForProcess(2);
    const recoveryArgs = (spawn as ReturnType<typeof vi.fn>).mock.calls[1][1] as string[];
    expect(recoveryArgs[recoveryArgs.indexOf('--conversation') + 1]).toBe('conv-write');
    mockProcess.stdout.emit('data', Buffer.from(success('memory written', 'conv-write')));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'memory written', sessionId: 'conv-write' });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('does not replay a scheduled task after its workspace recovery times out', async () => {
    const observed = new AntigravityRunner({}).run('task').catch((e) => e);
    const first = await waitForProcess();
    first.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'ERROR',
          conversation_id: 'conv-write',
          error:
            'write_to_file: /workspace/memory.md is not a valid artifact path; artifacts must be in /brain/conv-write/',
        })
      )
    );
    first.emit('close', 1);
    const recovery = await waitForProcess(2);
    recovery.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'ERROR',
          error: 'ETIMEDOUT',
          response: '',
          num_turns: 0,
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
        })
      )
    );
    recovery.stderr.emit(
      'data',
      Buffer.from('AGY_ERROR: {"short_error":"ETIMEDOUT","retryable":true}\n')
    );
    recovery.emit('close', 3);
    expect(shouldRetryScheduledError(await observed)).toBe(false);
  });

  it('does not repeat workspace write recovery after the continuation fails', async () => {
    const { spawn } = await import('child_process');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const runner = new AntigravityRunner({});
    const promise = runner.run('write the daily memory');
    const artifactError =
      'write_to_file: /workspace/memory.md is not a valid artifact path; artifacts must be in /brain/conv-write/';

    let mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'ERROR',
          conversation_id: 'conv-write',
          error: artifactError,
        })
      )
    );
    mockProcess.emit('close', 0);

    mockProcess = await waitForProcess(2);
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          status: 'ERROR',
          conversation_id: 'conv-write',
          error: artifactError,
        })
      )
    );
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow('is not a valid artifact path');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('fails safely for an unknown JSON status', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();

    mockProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ status: 'PENDING', response: 'ignore me' }))
    );
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow('unknown JSON status: PENDING');
  });

  it.each([
    ['timeout', 'print mode timed out after 30s'],
    ['invalid model', 'invalid model: does-not-exist'],
  ])('does not retry a %s error', async (_name, stderr) => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();

    mockProcess.stderr.emit('data', Buffer.from(stderr));
    mockProcess.emit('close', 1);

    await expect(promise).rejects.toThrow(`Antigravity CLI exited with code 1: ${stderr}`);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('falls back exactly once when an old agy rejects --output-format', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const jsonProcess = await waitForProcess();

    jsonProcess.stderr.emit('data', Buffer.from('flags provided but not defined: -output-format'));
    jsonProcess.emit('close', 2);

    const legacyProcess = await waitForProcess(2);
    legacyProcess.stdout.emit('data', Buffer.from('legacy answer'));
    legacyProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'legacy answer', sessionId: '' });
    expect(spawn).toHaveBeenCalledTimes(2);
    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][1]).toContain('--output-format');
    expect(calls[1][1]).not.toContain('--output-format');
  });

  it('caches legacy capability after an unsupported output-format error', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    let promise = runner.run('first');
    let mockProcess = await waitForProcess();
    mockProcess.stderr.emit('data', Buffer.from("unrecognized flag '--output-format'"));
    mockProcess.emit('close', 1);
    mockProcess = await waitForProcess(2);
    mockProcess.stdout.emit('data', Buffer.from('first legacy answer'));
    mockProcess.emit('close', 0);
    await expect(promise).resolves.toMatchObject({ result: 'first legacy answer' });

    promise = runner.run('second');
    mockProcess = await waitForProcess(3);
    mockProcess.stdout.emit('data', Buffer.from('second legacy answer'));
    mockProcess.emit('close', 0);
    await expect(promise).resolves.toMatchObject({ result: 'second legacy answer' });

    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[2][1]).not.toContain('--output-format');
  });

  it('does not fall back for ordinary non-zero errors', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    mockProcess.stderr.emit('data', Buffer.from('authentication denied'));
    mockProcess.emit('close', 1);

    await expect(promise).rejects.toThrow(
      'Antigravity CLI exited with code 1: authentication denied'
    );
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('does not expose malformed JSON-like output as an answer', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.run('hello');
    const mockProcess = await waitForProcess();
    mockProcess.stdout.emit('data', Buffer.from('{"status":"SUCCESS"'));
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow('Antigravity CLI returned malformed JSON output');
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('streams Agy 1.1.10 text deltas, tool starts, and the root conversation id', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const onText = vi.fn();
    const onToolUse = vi.fn();
    const onBackendReady = vi.fn();
    const onComplete = vi.fn();
    const promise = runner.runStream('hello', {
      onText,
      onToolUse,
      onBackendReady,
      onComplete,
    });
    const mockProcess = await waitForProcess();

    const events = [
      {
        event: 'init',
        conversation_id: 'conv-stream',
        init: { cwd: '/tmp/project', tools: ['list_dir'], permission_mode: 'request-review' },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-stream',
          step_index: 3,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'list_dir',
          tool_info: { name: 'list_dir', parameters: { DirectoryPath: '.' } },
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-stream',
          step_index: 3,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'list_dir',
          tool_info: { name: 'list_dir', parameters: { DirectoryPath: '.' }, output: 'files' },
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-stream',
          step_index: 4,
          state: 'ACTIVE',
          step_type: 'subagent',
          subagent_info: {
            conversation_id: 'conv-child',
            log_uri: 'file:///tmp/conv-child.log',
          },
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-stream',
          step_index: 5,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: '水田',
        },
      },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-stream',
          step_index: 5,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: 'チェック\n',
          usage: {
            input_tokens: 10,
            output_tokens: 4,
            thinking_tokens: 2,
            cache_read_tokens: 3,
            total_tokens: 16,
          },
        },
      },
      {
        event: 'result',
        result: {
          conversation_id: 'conv-stream',
          status: 'SUCCESS',
          response: '水田チェック\n',
          usage: {
            input_tokens: 10,
            output_tokens: 4,
            thinking_tokens: 2,
            cache_read_tokens: 3,
            total_tokens: 16,
          },
        },
      },
    ];
    mockProcess.stdout.emit(
      'data',
      Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`)
    );
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: '水田チェック\n', sessionId: 'conv-stream' });
    expect((spawn as ReturnType<typeof vi.fn>).mock.calls[0][1]).toContain('stream-json');
    expect(onBackendReady).toHaveBeenCalledTimes(1);
    expect(onToolUse).toHaveBeenCalledTimes(1);
    expect(onToolUse).toHaveBeenCalledWith('list_dir', { DirectoryPath: '.' });
    expect(onText.mock.calls).toEqual([
      ['水田', '水田'],
      ['チェック\n', '水田チェック\n'],
    ]);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  describe('workspace tool failure followed by SUCCESS', () => {
    const detail =
      'ArtifactMetadata was provided but /work/a.txt is not a valid artifact path; artifacts must be in /brain/session/';
    const failed = {
      step_type: 'tool',
      state: 'ERROR',
      tool_name: 'write_file',
      conversation_id: 'session',
      tool_info: { parameters: { Path: '/work/a.txt' }, error: { message: detail } },
    };
    function emit(proc: any, event: unknown) {
      proc.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
    }
    function finish(proc: any, response: string, id = 'session', stderr = '') {
      emit(proc, { event: 'result', result: { status: 'SUCCESS', conversation_id: id, response } });
      if (stderr) proc.stderr.emit('data', Buffer.from(stderr));
      proc.emit('close', 0);
    }

    it.each(['run', 'stream'])('recovers the failed write once in %s', async (mode) => {
      const { spawn } = await import('child_process');
      if (mode === 'run') delete process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS;
      const runner = new AntigravityRunner({ workdir: '/work' });
      const onText = vi.fn();
      const result =
        mode === 'run' ? runner.run('original') : runner.runStream('original', { onText });
      const count = mode === 'run' ? 2 : 1;
      if (mode === 'run') {
        const help = await waitForProcess();
        help.stdout.emit(
          'data',
          Buffer.from('  --output-format Output format (text, json, stream-json)\n')
        );
        help.emit('close', 0);
      }
      const first = await waitForProcess(count);
      emit(first, { event: 'step_update', step_update: failed });
      emit(first, {
        event: 'step_update',
        step_update: { step_type: 'agent_response', text_delta: 'Rejected' },
      });
      finish(first, 'Rejected');
      const retry = await waitForProcess(count + 1);
      const args = vi.mocked(spawn).mock.calls[count][1] as string[];
      expect(args).toContain('stream-json');
      expect(args[args.indexOf('--conversation') + 1]).toBe('session');
      expect(args[args.indexOf('-p') + 1]).toContain('Retry that write');
      finish(retry, 'done');
      await expect(result).resolves.toMatchObject({ result: 'done' });
      expect(onText.mock.calls.flat()).not.toContain('Rejected');
      expect(spawn).toHaveBeenCalledTimes(count + 1);
    });

    it('stops after a second structured write failure and suppresses scheduled replay', async () => {
      const runner = new AntigravityRunner({ workdir: '/work' });
      const failedRun = runner.runStream('task', {}).catch((error) => error);
      for (const attempt of [1, 2]) {
        const proc = await waitForProcess(attempt);
        emit(proc, { event: 'step_update', step_update: failed });
        finish(proc, 'Rejected');
      }
      const error = await failedRun;
      expect(formatAgentErrorForUser(error)).toContain('自動回復にも失敗');
      expect(shouldRetryScheduledError(error)).toBe(false);
      expect(await getProcesses()).toHaveLength(2);
    });

    it.each([
      'quoted',
      'different init',
      'other tool',
      'later tool',
      'other conversation',
      'hook',
      'outside',
      'timeout',
    ])('does not retry on %s', async (reason) => {
      const runner = new AntigravityRunner({ workdir: '/work' });
      const result = runner.runStream('task', {});
      const first = await waitForProcess();
      if (reason === 'different init')
        emit(first, { event: 'init', conversation_id: 'other', init: {} });
      if (reason !== 'quoted')
        emit(first, {
          event: 'step_update',
          step_update: {
            ...failed,
            tool_name: reason === 'other tool' ? 'read_file' : 'write_file',
            tool_info:
              reason === 'outside'
                ? {
                    parameters: { Path: '/outside/a.txt' },
                    error: { message: detail.replace('/work/', '/outside/') },
                  }
                : failed.tool_info,
          },
        });
      if (reason === 'later tool')
        emit(first, {
          event: 'step_update',
          step_update: { step_type: 'tool', state: 'DONE', tool_name: 'write_file' },
        });
      const response = 'write_file: ' + detail;
      finish(
        first,
        response,
        reason === 'other conversation' ? 'other' : 'session',
        reason === 'hook'
          ? hookTermination.stderr
          : reason === 'timeout'
            ? '[agy] print timeout after 10s with turn in progress; returning partial output'
            : ''
      );
      expect((await result).result).toContain(response);
      expect(await getProcesses()).toHaveLength(1);
    });
  });

  describe('structured finished_reason', () => {
    describe.each(['run', 'stream'])('Agy diagnostics (%s)', (mode) => {
      it.each([0, 1])('redacts the API key in workspace write errors (exit %i)', async (code) => {
        const key = 'agy-test-secret';
        process.env.GEMINI_API_KEY = key;
        const runner = new AntigravityRunner({});
        const failure = (mode === 'run' ? runner.run('task') : runner.runStream('task', {})).catch(
          (e) => e
        );
        const proc = await waitForProcess();
        emitResult(proc, mode, {
          status: 'ERROR',
          finished_reason: 'error',
          error: `write_file: /workspace/${key}.md is not a valid artifact path; artifacts must be in /brain/`,
        });
        proc.emit('close', code);
        const error = await failure;
        for (const message of [error.message, formatAgentErrorForUser(error)]) {
          expect(message).not.toContain(key);
          expect(message).toContain('/workspace/[REDACTED].md');
        }
      });

      it.each([
        ['connection refused', '', 'connection refused'],
        ['The response was blocked by content safety filters.', '', '安全フィルター'],
        ['', 'API key not valid', 'API key not valid'],
      ])('ignores unrelated API key text for %s', async (detail, response, expected) => {
        process.env.GEMINI_API_KEY = 'agy-test-secret';
        const runner = new AntigravityRunner({});
        const failure = (mode === 'run' ? runner.run('task') : runner.runStream('task', {})).catch(
          (e) => e
        );
        const proc = await waitForProcess();
        emitResult(proc, mode, {
          status: 'ERROR',
          error: detail,
          response,
          finished_reason: 'error',
        });
        if (!response) proc.stderr.emit('data', Buffer.from('tool: API key not valid\n'));
        proc.emit('close', 1);
        const message = formatAgentErrorForUser(await failure);
        expect(message).not.toContain('GEMINI_API_KEY');
        expect(message).toContain(expected);
      });

      it('reports the failed write recovery instead of the internal artifact path', async () => {
        const runner = new AntigravityRunner({});
        const failure = (mode === 'run' ? runner.run('task') : runner.runStream('task', {})).catch(
          (e) => e
        );
        for (const attempt of [1, 2]) {
          const proc = await waitForProcess(attempt);
          emitResult(proc, mode, {
            status: 'ERROR',
            finished_reason: 'error',
            conversation_id: 'write',
            error:
              'write_file: /workspace/a.md is not a valid artifact path; artifacts must be in /brain/write/',
          });
          proc.emit('close', 1);
        }
        const error = await failure;
        expect(formatAgentErrorForUser(error)).toContain('自動回復にも失敗');
        expect(formatAgentErrorForUser(error)).not.toContain('/brain/');
        expect(shouldRetryScheduledError(error)).toBe(false);
        expect(await getProcesses()).toHaveLength(2);
      });
    });

    it.each(
      ['run', 'stream'].flatMap((mode) =>
        [undefined, 'error'].flatMap((reason) => [
          { mode, reason, id: 'existing', stderr: hookTermination.stderr },
          { mode, reason, id: 'other', stderr: '' },
        ])
      )
    )(
      'does not continue a blocked or mismatched write ($mode, $id, $reason)',
      async ({ mode, reason, id, stderr }) => {
        const runner = new AntigravityRunner({});
        const options = { sessionId: 'existing' };
        const promise =
          mode === 'run' ? runner.run('task', options) : runner.runStream('task', {}, options);
        const rejected = expect(promise).rejects.toMatchObject({ retryable: false });
        const proc = await waitForProcess();
        emitResult(proc, mode, {
          status: 'ERROR',
          conversation_id: id,
          finished_reason: reason,
          error:
            'write_file: /workspace/a.md is not a valid artifact path; artifacts must be in /brain/existing/.',
        });
        if (stderr) proc.stderr.emit('data', Buffer.from(stderr));
        proc.emit('close', 3);
        await rejected;
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    it.each(
      ['run', 'stream'].flatMap((mode) => ['', 'error: '].map((prefix) => ({ mode, prefix })))
    )(
      'retries a missing conversation once with the original prompt ($mode, $prefix)',
      async ({ mode, prefix }) => {
        const runner = new AntigravityRunner({ workdir: tmpdir() });
        const { result, stderr, exitCode } = missingConversation;
        const onError = vi.fn();
        const onComplete = vi.fn();
        const onText = vi.fn();
        const options = { sessionId: result.conversation_id, appSessionId: 'app-session' };
        const promise =
          mode === 'run'
            ? runner.run('original task', options)
            : runner.runStream('original task', { onError, onComplete, onText }, options);
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        emitResult(proc, mode, { ...result, error: prefix + result.error });
        proc.stderr.emit('data', Buffer.from(stderr));
        proc.emit('close', exitCode);
        const retry = await waitForProcess(2);
        const { spawn } = await import('child_process');
        const [firstArgs, retryArgs] = vi
          .mocked(spawn)
          .mock.calls.map(([, args]) => args as string[]);
        expect(firstArgs).toContain('--conversation');
        expect(firstArgs.at(-1)).not.toContain('<system-context>');
        expect(retryArgs).not.toContain('--conversation');
        expect(retryArgs.at(-1)).toContain('original task');
        expect(retryArgs.at(-1)).toContain('<system-context>');
        if (mode === 'stream') {
          retry.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                event: 'step_update',
                step_update: { step_type: 'agent_response', text_delta: 'answer' },
              }) + '\n'
            )
          );
        }
        emitResult(retry, mode, {
          status: 'SUCCESS',
          response: 'answer',
          conversation_id: 'new-conversation',
        });
        retry.emit('close', 0);
        const answer = await observed;
        expect(answer).toMatchObject({
          result: '以前の会話が見つからないため、新しい会話で続けました。\n\nanswer',
          sessionId: 'new-conversation',
        });
        expect(onError).not.toHaveBeenCalled();
        if (mode === 'stream') {
          expect(onText).toHaveBeenCalledExactlyOnceWith(
            (answer as { result: string }).result,
            (answer as { result: string }).result
          );
          expect(onComplete).toHaveBeenCalledExactlyOnceWith(answer);
        }
        const { logPrompt, logResponse } = await import('../src/transcript-logger.js');
        expect(logPrompt).toHaveBeenCalledOnce();
        expect(logResponse).toHaveBeenCalledExactlyOnceWith(
          tmpdir(),
          'app-session',
          expect.objectContaining(answer as { result: string; sessionId: string })
        );
        expect(await getProcesses()).toHaveLength(2);
      }
    );

    it.each(['run', 'stream'])('does not retry a failed fresh attempt (%s)', async (mode) => {
      const runner = new AntigravityRunner({});
      const { result, exitCode } = missingConversation;
      const onError = vi.fn();
      const onComplete = vi.fn();
      const options = { sessionId: result.conversation_id };
      const promise =
        mode === 'run'
          ? runner.run('task', options)
          : runner.runStream('task', { onError, onComplete }, options);
      const observed = promise.catch((error: unknown) => error);
      const proc = await waitForProcess();
      emitResult(proc, mode, result);
      proc.emit('close', exitCode);
      const retry = await waitForProcess(2);
      emitResult(retry, mode, { ...result, error: 'upstream request failed' });
      retry.emit('close', exitCode);
      const error = await observed;
      expect(formatAgentErrorForUser(error)).toContain('upstream request failed');
      expect(onComplete).not.toHaveBeenCalled();
      if (mode === 'stream') expect(onError).toHaveBeenCalledExactlyOnceWith(error);
      expect(await getProcesses()).toHaveLength(2);
    });

    it.each(
      ['run', 'stream'].flatMap((mode) =>
        [
          'absent',
          'different',
          'unrelated error',
          'nonzero turns',
          'nonzero usage',
          'unknown usage',
          ...(mode === 'stream' ? ['stream progress'] : []),
        ].map((resume) => ({ mode, resume }))
      )
    )(
      'does not retry without evidence of a matching pre-turn failure ($mode, $resume)',
      async ({ mode, resume }) => {
        const runner = new AntigravityRunner({});
        const { result, stderr, exitCode } = missingConversation;
        const sessionId =
          resume === 'absent'
            ? undefined
            : resume === 'different'
              ? '00000000-0000-4000-8000-000000000002'
              : result.conversation_id;
        const onError = vi.fn();
        const promise =
          mode === 'run'
            ? runner.run('task', { sessionId })
            : runner.runStream('task', { onError }, { sessionId });
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        const failure = resume === 'unrelated error' ? 'upstream request failed' : result.error;
        if (resume === 'stream progress') {
          proc.stdout.emit(
            'data',
            Buffer.from(
              '{"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE","tool_name":"example"}}\n'
            )
          );
        }
        emitResult(proc, mode, {
          ...result,
          error: failure,
          num_turns: resume === 'nonzero turns' ? 1 : result.num_turns,
          usage:
            resume === 'nonzero usage'
              ? { ...result.usage, cache_read_tokens: 1 }
              : resume === 'unknown usage'
                ? undefined
                : result.usage,
        });
        proc.stderr.emit(
          'data',
          Buffer.from(resume === 'unrelated error' ? `error: ${failure}\n` : stderr)
        );
        proc.emit('close', exitCode);
        const error = await observed;
        const message = formatAgentErrorForUser(error);
        expect(message).toContain(failure);
        expect(message).not.toContain('新しい会話で続けました');
        expect(isNonRetryableError(error)).toBe(true);
        expect(await getProcesses()).toHaveLength(1);
        if (mode === 'stream') {
          expect(onError).toHaveBeenCalledExactlyOnceWith(error);
        }
      }
    );

    it.each(['run', 'stream'])(
      'keeps unknown stderr reasons diagnostic-only rather than prohibiting retry (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        proc.stderr.emit(
          'data',
          Buffer.from(
            'AGY_ERROR: {"short_error":"EAI_AGAIN","reason":"temporary_network","retryable":true}\n'
          )
        );
        proc.emit('close', 3);
        const error = await observed;
        expect(error).not.toBeInstanceOf(AntigravityTurnError);
        expect(isNonRetryableError(error)).toBe(false);
        expect(error).toMatchObject({
          providerDiagnostic: {
            antigravity: {
              reason: 'temporary_network',
              retryable: true,
            },
          },
        });
      }
    );

    it.each(['run', 'stream'])(
      'does not use the partial response as an error detail when diagnostics are absent (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        emitResult(proc, mode, {
          status: 'ERROR',
          finished_reason: 'print_timeout',
          response: 'PRIVATE_RESPONSE_ONLY',
        });
        proc.emit('close', 3);
        const error = await observed;
        expect(error).toMatchObject({ partialResponse: 'PRIVATE_RESPONSE_ONLY', retryable: false });
        expect(inspect(error, { depth: null })).not.toContain('PRIVATE_RESPONSE_ONLY');
        expect(JSON.stringify(error)).not.toContain('PRIVATE_RESPONSE_ONLY');
      }
    );

    it.each(['run', 'stream'])(
      'recognizes structured stderr timeouts even without a final result (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        if (mode === 'stream') {
          proc.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                event: 'step_update',
                step_update: {
                  conversation_id: 'partial-session',
                  step_type: 'agent_response',
                  text_delta: 'Partial',
                },
              }) + '\n'
            )
          );
        }
        proc.stderr.emit('data', Buffer.from(printTimeout.json.stderr));
        proc.emit('close', 3);
        const error = await observed;
        expect(error).toBeInstanceOf(AntigravityTimeoutError);
        expect(error).toMatchObject({
          retryable: false,
          partialResponse: mode === 'stream' ? 'Partial' : '',
        });
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    it.each(['run', 'stream'])(
      'does not infer a print timeout from exit code 3 alone (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        proc.stderr.emit(
          'data',
          Buffer.from('AGY_ERROR: {"short_error":"quota exceeded","retryable":false}\n')
        );
        proc.emit('close', 3);
        const error = await observed;
        expect(error).not.toBeInstanceOf(AntigravityTimeoutError);
        expect((error as Error).message).toContain('quota exceeded');
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    it.each(['run', 'stream'])(
      'preserves actual 1.5.0 timeout output and late diagnostics (%s)',
      async (mode) => {
        const fixture = mode === 'run' ? printTimeout.json : printTimeout.stream;
        const runner = new AntigravityRunner({});
        const onError = vi.fn();
        const onComplete = vi.fn();
        const onText = vi.fn();
        const promise =
          mode === 'run'
            ? runner.run('task')
            : runner.runStream('task', { onError, onComplete, onText });
        let settled = false;
        const observed = promise.catch((error: unknown) => {
          settled = true;
          return error;
        });
        const proc = await waitForProcess();
        for (const event of mode === 'run'
          ? [printTimeout.json.stdout]
          : printTimeout.stream.stdout) {
          proc.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
        }
        await tick();
        expect(settled).toBe(false);
        proc.stderr.emit('data', Buffer.from(fixture.stderr));
        proc.emit('close', fixture.exitCode);
        const error = await observed;
        expect(error).toBeInstanceOf(AntigravityTimeoutError);
        const response =
          mode === 'run'
            ? printTimeout.json.stdout.response
            : printTimeout.stream.stdout.at(-1)!.result!.response;
        expect(error).toMatchObject({
          retryable: false,
          finishedReason: 'print_timeout',
          sessionId: 'fixture-conversation',
          partialResponse: response,
          providerDiagnostic: {
            antigravity: {
              status: 'DEADLINE_EXCEEDED',
              reason: 'print_timeout',
              retryable: false,
            },
          },
        });
        expect(formatAgentErrorForUser(error)).not.toContain('AGY_TIMEOUT_PARTIAL_OK');
        expect(inspect(error, { depth: null })).not.toContain('AGY_TIMEOUT_PARTIAL_OK');
        expect(JSON.stringify(error)).not.toContain('AGY_TIMEOUT_PARTIAL_OK');
        expect(formatAgentErrorForUser(error)).toContain('未完了');
        expect(onComplete).not.toHaveBeenCalled();
        if (mode === 'stream') expect(onError).toHaveBeenCalledExactlyOnceWith(error);
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    it.each(['run', 'stream'])(
      'retains terminated-task diagnostics without relying on undocumented task fields (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        const partial = 'Partial answer';
        if (mode === 'stream') {
          proc.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                event: 'step_update',
                step_update: {
                  step_type: 'agent_response',
                  text_delta: partial,
                },
              }) + '\n'
            )
          );
        }
        emitResult(proc, mode, {
          status: 'ERROR',
          finished_reason: 'print_timeout',
          response: mode === 'run' ? partial : '',
          denied_actions: [{ display_name: 'ReadUrlContent' }],
        });
        const diagnostic = {
          short_error: 'print timeout; terminated tasks: example-task',
          reason: 'print_timeout',
          retryable: false,
        };
        proc.stderr.emit('data', Buffer.from(`AGY_ERROR: ${JSON.stringify(diagnostic)}\n`));
        proc.emit('close', 3);
        const error = await observed;
        expect(error).toMatchObject({
          retryable: false,
          partialResponse: expect.stringContaining(partial),
          providerDiagnostic: { antigravity: diagnostic },
        });
        expect(formatAgentErrorForUser(error)).toContain('example-task');
        expect((error as AntigravityTimeoutError).partialResponse).toContain('ReadUrlContent');
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    function emitResult(
      proc: Awaited<ReturnType<typeof waitForProcess>>,
      mode: string,
      result: unknown
    ) {
      proc.stdout.emit(
        'data',
        Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
      );
    }

    it.each(
      ['run', 'stream'].flatMap((mode) =>
        [null, ''].flatMap((reason) =>
          [false, true].map((timeoutWarning) => ({ mode, reason, timeoutWarning }))
        )
      )
    )(
      'treats empty reasons as absent ($mode, reason=$reason, timeout=$timeoutWarning)',
      async ({ mode, reason, timeoutWarning }) => {
        const runner = new AntigravityRunner({});
        const onError = vi.fn();
        const onComplete = vi.fn();
        const promise =
          mode === 'run' ? runner.run('task') : runner.runStream('task', { onError, onComplete });
        const proc = await waitForProcess();
        emitResult(proc, mode, {
          status: 'SUCCESS',
          response: 'answer',
          conversation_id: 'normal-conversation',
          finished_reason: reason,
        });
        if (timeoutWarning) {
          proc.stderr.emit(
            'data',
            Buffer.from(
              '[agy] print timeout after 2s with turn in progress; returning partial output\n'
            )
          );
        }
        proc.emit('close', 0);
        const answer = await promise;
        expect(answer.sessionId).toBe('normal-conversation');
        if (timeoutWarning) {
          expect(answer.result).toContain('answer');
          expect(answer.result).toContain('時間上限に達したため');
        } else {
          expect(answer.result).toBe('answer');
        }
        expect(onError).not.toHaveBeenCalled();
        if (mode === 'stream') expect(onComplete).toHaveBeenCalledOnce();
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    it.each(
      ['run', 'stream'].flatMap((mode) =>
        [null, ''].flatMap((reason) =>
          [
            { status: 'ERROR', code: 0 },
            { status: 'SUCCESS', code: 3 },
          ].map(({ status, code }) => ({ mode, reason, status, code }))
        )
      )
    )(
      'does not hide status/exit errors behind empty reasons ($mode, reason=$reason, status=$status, exit=$code)',
      async ({ mode, reason, status, code }) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const rejected = expect(promise).rejects.toThrow();
        const proc = await waitForProcess();
        emitResult(proc, mode, {
          status,
          response: status === 'SUCCESS' ? 'partial' : '',
          ...(status === 'ERROR' ? { error: 'backend error' } : {}),
          finished_reason: reason,
        });
        proc.emit('close', code);
        await rejected;
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    it.each(['run', 'stream'].flatMap((mode) => [0, 3].map((code) => ({ mode, code }))))(
      'includes a safe unknown reason once ($mode, exit=$code)',
      async ({ mode, code }) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        emitResult(proc, mode, {
          status: 'SUCCESS',
          response: 'partial',
          finished_reason: 'future_reason-2',
        });
        proc.emit('close', code);
        const error = await observed;
        expect(error).toBeInstanceOf(AntigravityTurnError);
        expect((error as Error).message.match(/finished_reason=future_reason-2/g)).toHaveLength(1);
        expect(formatAgentErrorForUser(error)).toContain('finished_reason=future_reason-2');
        expect(isNonRetryableError(error)).toBe(true);
      }
    );

    it.each(
      ['run', 'stream'].flatMap((mode) =>
        ['private/path', 'bad\u001b[31m', 'bad\nline', 'a'.repeat(65)].map((reason) => ({
          mode,
          reason,
        }))
      )
    )('does not expose unsafe/long unknown values ($mode, $reason)', async ({ mode, reason }) => {
      const runner = new AntigravityRunner({});
      const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
      const observed = promise.catch((error: unknown) => error);
      const proc = await waitForProcess();
      emitResult(proc, mode, { status: 'SUCCESS', response: 'partial', finished_reason: reason });
      proc.emit('close', 0);
      const error = await observed;
      expect(error).toBeInstanceOf(AntigravityTurnError);
      expect((error as Error).message).toContain('unrecognized finished_reason');
      expect((error as Error).message).not.toContain(reason);
      expect((error as Error).message).not.toContain('finished_reason=');
    });

    it.each(['run', 'stream'])(
      'does not duplicate the timeout notice when stderr also warns (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const proc = await waitForProcess();
        const result = { status: 'SUCCESS', response: 'partial', finished_reason: 'print_timeout' };
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
        );
        proc.stderr.emit(
          'data',
          Buffer.from(
            '[agy] print timeout after 2s with turn in progress; returning partial output\n'
          )
        );
        proc.emit('close', 0);
        expect((await promise).result.match(/時間上限に達したため/g)).toHaveLength(1);
      }
    );

    it.each(
      ['run', 'stream'].flatMap((mode) =>
        ['', 'Partial answer\n'].flatMap((response) =>
          [false, true].map((denied) => ({ mode, response, denied }))
        )
      )
    )(
      'retains partial output without stderr ($mode, response=$response, denied=$denied)',
      async ({ mode, response, denied }) => {
        const runner = new AntigravityRunner({});
        const onText = vi.fn();
        const onComplete = vi.fn();
        const promise =
          mode === 'run'
            ? runner.run('long task')
            : runner.runStream('long task', { onText, onComplete });
        const proc = await waitForProcess();
        if (mode === 'stream') {
          proc.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                event: 'step_update',
                step_update: { step_type: 'agent_response', text_delta: 'Partial answer\n' },
              }) + '\n'
            )
          );
        }
        const result = {
          status: 'SUCCESS',
          response,
          conversation_id: 'partial-conversation',
          finished_reason: 'print_timeout',
          ...(denied ? { denied_actions: [{ display_name: 'ReadUrlContent' }] } : {}),
        };
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
        );
        proc.emit('close', 0);
        const answer = await promise;
        expect(answer.sessionId).toBe('partial-conversation');
        expect(answer.result).toContain('時間上限に達したため、この回答は未完了です。');
        expect(answer.result.match(/時間上限に達したため/g)).toHaveLength(1);
        if (mode === 'stream' || response) expect(answer.result).toContain('Partial answer');
        if (denied) expect(answer.result).toContain('ReadUrlContent');
        expect(await getProcesses()).toHaveLength(1);
        if (mode === 'stream') {
          expect(onText.mock.calls.map(([text]) => text).join('')).toBe(answer.result);
          expect(onComplete).toHaveBeenCalledOnce();
        }
      }
    );

    it.each(['run', 'stream'])(
      'keeps nonzero print_timeout exits as failures (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
        const rejected = expect(promise).rejects.toMatchObject({ retryable: false });
        const proc = await waitForProcess();
        const result = { status: 'SUCCESS', response: 'partial', finished_reason: 'print_timeout' };
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
        );
        proc.emit('close', 1);
        await rejected;
        expect(await getProcesses()).toHaveLength(1);
      }
    );

    it.each(
      ['run', 'stream'].flatMap((mode) =>
        ['interrupted', 'error', 'future_reason', 42].flatMap((reason) =>
          [0, 3].map((code) => ({ mode, reason, code }))
        )
      )
    )(
      'rejects incomplete turns without retry ($mode, reason=$reason, exit=$code)',
      async ({ mode, reason, code }) => {
        const runner = new AntigravityRunner({});
        const onError = vi.fn();
        const onComplete = vi.fn();
        const promise =
          mode === 'run' ? runner.run('task') : runner.runStream('task', { onError, onComplete });
        const observed = promise.catch((error: unknown) => error);
        const proc = await waitForProcess();
        const result = {
          status: 'SUCCESS',
          response: 'partial',
          conversation_id: 'stopped-conversation',
          finished_reason: reason,
        };
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
        );
        // A legacy warning must not override an explicit interruption/error.
        proc.stderr.emit(
          'data',
          Buffer.from(
            '[agy] print timeout after 2s with turn in progress; returning partial output\n'
          )
        );
        proc.emit('close', code);
        const error = await observed;
        expect(error).toBeInstanceOf(AntigravityTurnError);
        expect(isNonRetryableError(error)).toBe(true);
        expect((error as AntigravityTurnError).sessionId).toBe('stopped-conversation');
        if (reason === 'interrupted') expect(formatAgentErrorForUser(error)).toContain('中断');
        expect(await getProcesses()).toHaveLength(1);
        expect(onComplete).not.toHaveBeenCalled();
        if (mode === 'stream') expect(onError).toHaveBeenCalledOnce();
      }
    );

    it.each(['run', 'stream'])(
      'reports the captured PreInvocation stop without retry and accepts the next turn (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const onError = vi.fn();
        const onComplete = vi.fn();
        const promise =
          mode === 'run'
            ? runner.run('blocked task', { channelId: 'hook-stopped' })
            : runner.runStream(
                'blocked task',
                { onError, onComplete },
                { channelId: 'hook-stopped' }
              );
        const rejected = expect(promise).rejects.toMatchObject({
          message: hookTermination.result.error,
          retryable: false,
        });
        const proc = await waitForProcess();
        const result = hookTermination.result;
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
        );
        proc.stderr.emit('data', Buffer.from(hookTermination.stderr));
        proc.emit('close', hookTermination.exitCode);
        await rejected;
        expect(runner.hasRunner('hook-stopped')).toBe(false);
        expect(await getProcesses()).toHaveLength(1);
        expect(onComplete).not.toHaveBeenCalled();
        if (mode === 'stream') {
          expect(onError).toHaveBeenCalledOnce();
          expect(formatAgentErrorForUser(onError.mock.calls[0][0])).toContain(
            hookTermination.result.error
          );
        }
        const next =
          mode === 'run'
            ? runner.run('next task', { channelId: 'hook-stopped' })
            : runner.runStream('next task', {}, { channelId: 'hook-stopped' });
        const nextProc = await waitForProcess(2);
        const nextResult = {
          status: 'SUCCESS',
          response: 'next answer',
          conversation_id: 'next-conversation',
        };
        nextProc.stdout.emit(
          'data',
          Buffer.from(
            JSON.stringify(mode === 'run' ? nextResult : { event: 'result', result: nextResult }) +
              '\n'
          )
        );
        nextProc.emit('close', 0);
        await expect(next).resolves.toMatchObject({ result: 'next answer' });
      }
    );

    it.each(['run', 'stream'])(
      'does not bypass a stop whose message resembles an artifact or unsupported flag error (%s)',
      async (mode) => {
        const runner = new AntigravityRunner({});
        const promise =
          mode === 'run'
            ? runner.run('task', { sessionId: 'existing' })
            : runner.runStream('task', {}, { sessionId: 'existing' });
        const rejected = expect(promise).rejects.toMatchObject({ retryable: false });
        const proc = await waitForProcess();
        const result = {
          ...hookTermination.result,
          error:
            'write_to_file: /workspace/a.md is not a valid artifact path; artifacts must be in /brain/existing/. flag provided but not defined: -output-format',
        };
        proc.stdout.emit(
          'data',
          Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
        );
        proc.emit('close', 3);
        await rejected;
        expect(await getProcesses()).toHaveLength(1);
      }
    );
  });

  it.each([
    ['run', ''],
    ['run', 'Partial answer\n'],
    ['stream', ''],
    ['stream', 'Partial answer\n'],
  ])('preserves timed out output in %s (%s)', async (mode, response) => {
    const runner = new AntigravityRunner({});
    const onText = vi.fn();
    const onError = vi.fn();
    const onComplete = vi.fn();
    const promise =
      mode === 'run'
        ? runner.run('long task')
        : runner.runStream('long task', { onText, onError, onComplete });
    const proc = await waitForProcess();
    if (mode === 'stream' && response) {
      proc.stdout.emit(
        'data',
        Buffer.from(
          JSON.stringify({
            event: 'step_update',
            step_update: { step_type: 'agent_response', text_delta: response },
          }) + '\n'
        )
      );
    }
    const result = {
      status: 'SUCCESS',
      response,
      conversation_id: 'partial-conversation',
      model: 'gemini-3.5-pro',
    };
    proc.stdout.emit(
      'data',
      Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
    );
    // Different pipes may deliver the warning after the final stdout event, in split chunks.
    proc.stderr.emit('data', Buffer.from('[agy] print timeout after 2s with turn in progress; '));
    proc.stderr.emit('data', Buffer.from('returning partial output\n'));
    proc.emit('close', 0);
    const answer = await promise;
    expect(answer.sessionId).toBe('partial-conversation');
    expect(answer.model).toBe('gemini-3.5-pro');
    expect(answer.models).toEqual(['gemini-3.5-pro']);
    expect(answer.result.startsWith(response)).toBe(true);
    expect(answer.result).toContain('時間上限に達したため、この回答は未完了です。');
    expect(await getProcesses()).toHaveLength(1);
    expect(onError).not.toHaveBeenCalled();
    if (mode === 'stream') {
      expect(onText.mock.calls.map((call) => call[0]).join('')).toBe(answer.result);
      expect(onComplete).toHaveBeenCalledOnce();
    }
  });

  it('retains streamed partial text when the final timeout response is empty', async () => {
    const runner = new AntigravityRunner({});
    const onText = vi.fn();
    const promise = runner.runStream('task', { onText });
    const proc = await waitForProcess();
    proc.stderr.emit(
      'data',
      Buffer.from('[agy] print timeout after 2s with turn in progress; returning partial output\n')
    );
    for (const event of [
      {
        event: 'step_update',
        step_update: { step_type: 'agent_response', text_delta: '途中の回答' },
      },
      {
        event: 'result',
        result: { status: 'SUCCESS', response: '', conversation_id: 'partial-id' },
      },
    ])
      proc.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
    proc.emit('close', 0);
    const result = await promise;
    expect(result.sessionId).toBe('partial-id');
    expect(result.result.startsWith('途中の回答')).toBe(true);
    expect(onText.mock.calls.map((call) => call[0]).join('')).toBe(result.result);
  });

  it.each(['', 'Final answer'])(
    'preserves text with concurrent denial and timeout (final=%s)',
    async (response) => {
      const runner = new AntigravityRunner({});
      const onText = vi.fn();
      const onComplete = vi.fn();
      const promise = runner.runStream('task', { onText, onComplete });
      const proc = await waitForProcess();
      const partial = response || '途中の回答です';
      for (const event of [
        { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: partial } },
        {
          event: 'result',
          result: {
            status: 'SUCCESS',
            response,
            conversation_id: 'denied-timeout',
            denied_actions: [{ action: 'url', display_name: 'ReadUrlContent' }],
          },
        },
      ])
        proc.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
      proc.stderr.emit(
        'data',
        Buffer.from(
          '[agy] print timeout after 2s with turn in progress; returning partial output\n'
        )
      );
      proc.emit('close', 0);
      const result = await promise;
      expect(result.sessionId).toBe('denied-timeout');
      expect(result.result.startsWith(partial)).toBe(true);
      expect(result.result.match(/ReadUrlContent/g)).toHaveLength(1);
      expect(result.result.match(/時間上限に達したため/g)).toHaveLength(1);
      expect(onText.mock.calls.map((call) => call[0]).join('')).toBe(result.result);
      expect(onComplete).toHaveBeenCalledWith(result);
      expect(await getProcesses()).toHaveLength(1);
    }
  );

  it('does not accept a missing result event even when timeout stderr is present', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.runStream('task', {});
    const rejected = expect(promise).rejects.toThrow('without a result event');
    const proc = await waitForProcess();
    proc.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ event: 'init', init: {}, conversation_id: 'conv' }) + '\n')
    );
    proc.stderr.emit(
      'data',
      Buffer.from('[agy] print timeout after 2s with turn in progress; returning partial output\n')
    );
    proc.emit('close', 0);
    await rejected;
  });

  it.each(['run', 'stream'])('keeps nonzero timeout exits as errors in %s', async (mode) => {
    const runner = new AntigravityRunner({});
    const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
    const rejected = expect(promise).rejects.toThrow();
    const proc = await waitForProcess();
    const result = { status: 'SUCCESS', response: 'Partial', conversation_id: 'conv' };
    proc.stdout.emit(
      'data',
      Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
    );
    proc.stderr.emit(
      'data',
      Buffer.from('[agy] print timeout after 2s with turn in progress; returning partial output\n')
    );
    proc.emit('close', 1);
    await rejected;
    expect(await getProcesses()).toHaveLength(1);
  });

  it.each(['run', 'stream'])(
    'does not treat unrelated stderr as a partial timeout in %s',
    async (mode) => {
      const runner = new AntigravityRunner({});
      const promise = mode === 'run' ? runner.run('task') : runner.runStream('task', {});
      const rejected = expect(promise).rejects.toThrow('without a response');
      const proc = await waitForProcess();
      const result = { status: 'SUCCESS', response: '' };
      proc.stdout.emit(
        'data',
        Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
      );
      proc.stderr.emit('data', Buffer.from('A tool mentioned timeout and partial output\n'));
      proc.emit('close', 0);
      await rejected;
    }
  );

  it.each(['run', 'stream'])('reports URL access denial without auto retry in %s', async (mode) => {
    const runner = new AntigravityRunner({});
    const promise = mode === 'run' ? runner.run('read URL') : runner.runStream('read URL', {});
    const proc = await waitForProcess();
    const result = {
      status: 'SUCCESS',
      response: '',
      conversation_id: 'url-conv',
      denied_actions: [{ action: 'url', display_name: 'ReadUrlContent' }],
    };
    proc.stdout.emit(
      'data',
      Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
    );
    proc.emit('close', 0);
    expect((await promise).result).toContain(
      '権限がないため実行されなかった操作があります: ReadUrlContent'
    );
    expect(await getProcesses()).toHaveLength(1);
  });

  it.each(['run', 'stream'])('reports 1.1.27 denied actions without retry in %s', async (mode) => {
    const runner = new AntigravityRunner({});
    const onError = vi.fn();
    const onText = vi.fn();
    const promise =
      mode === 'run'
        ? runner.run('write file')
        : runner.runStream('write file', { onError, onText });
    const proc = await waitForProcess();
    const result = {
      status: 'SUCCESS',
      response: '',
      conversation_id: 'denied-conversation',
      denied_actions: [{ action: 'command', display_name: 'RunCommand' }],
    };
    proc.stdout.emit(
      'data',
      Buffer.from(JSON.stringify(mode === 'run' ? result : { event: 'result', result }) + '\n')
    );
    proc.emit('close', 0);
    const answer = await promise;
    expect(answer).toEqual({
      result: '権限がないため実行されなかった操作があります: RunCommand',
      sessionId: 'denied-conversation',
    });
    expect(await getProcesses()).toHaveLength(1);
    expect(onError).not.toHaveBeenCalled();
    if (mode === 'stream') expect(onText).toHaveBeenCalledWith(answer.result, answer.result);
  });

  it('appends a denial notice after streamed text without replaying the answer', async () => {
    const runner = new AntigravityRunner({});
    const onText = vi.fn();
    const promise = runner.runStream('write file', { onText });
    const proc = await waitForProcess();
    const events = [
      {
        event: 'step_update',
        step_update: { step_type: 'agent_response', text_delta: 'Partial answer\n' },
      },
      {
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: 'Partial answer\n',
          denied_actions: [{ action: 'command', display_name: 'RunCommand' }],
        },
      },
    ];
    proc.stdout.emit(
      'data',
      Buffer.from(events.map((value) => JSON.stringify(value)).join('\n') + '\n')
    );
    proc.emit('close', 0);
    const answer = await promise;
    expect(onText.mock.calls.map((call) => call[0]).join('')).toBe(answer.result);
    expect(answer.result.match(/Partial answer/g)).toHaveLength(1);
    expect(answer.result).toContain('RunCommand');
  });

  it('keeps streamed text when an empty final response reports denied actions', async () => {
    const runner = new AntigravityRunner({});
    const onText = vi.fn();
    const promise = runner.runStream('write file', { onText });
    const proc = await waitForProcess();
    const events = [
      {
        event: 'step_update',
        step_update: { step_type: 'agent_response', text_delta: 'Partial answer\n' },
      },
      {
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: '',
          denied_actions: [{ action: 'command', display_name: 'RunCommand' }],
        },
      },
    ];
    proc.stdout.emit(
      'data',
      Buffer.from(events.map((value) => JSON.stringify(value)).join('\n') + '\n')
    );
    proc.emit('close', 0);
    const answer = await promise;
    expect(onText.mock.calls.map((call) => call[0]).join('')).toBe(answer.result);
    expect(answer.result).toBe(
      'Partial answer\n\n\n権限がないため実行されなかった操作があります: RunCommand'
    );
  });

  it('keeps a tool error non-fatal when Agy later returns an answer', async () => {
    const runner = new AntigravityRunner({});
    const promise = runner.runStream('hello', {});
    const mockProcess = await waitForProcess();
    const events = [
      { event: 'init', conversation_id: 'conv-tool', init: {} },
      {
        event: 'step_update',
        step_update: {
          conversation_id: 'conv-tool',
          step_index: 2,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { error: { type: 'TOOL_ERROR', message: 'permission denied' } },
        },
      },
      {
        event: 'result',
        result: { conversation_id: 'conv-tool', status: 'SUCCESS', response: 'recovered' },
      },
    ];
    mockProcess.stdout.emit(
      'data',
      Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`)
    );
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'recovered', sessionId: 'conv-tool' });
  });

  it('uses the tool error when SUCCESS has no response', async () => {
    const runner = new AntigravityRunner({});
    const onError = vi.fn();
    const promise = runner.runStream('hello', { onError });
    const mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          event: 'step_update',
          step_update: {
            conversation_id: 'conv-tool',
            step_index: 2,
            state: 'ERROR',
            step_type: 'tool',
            tool_name: 'run_command',
            tool_info: { error: { message: 'permission denied' } },
          },
        })}\n${JSON.stringify({
          event: 'result',
          result: { conversation_id: 'conv-tool', status: 'SUCCESS', response: '' },
        })}\n`
      )
    );
    mockProcess.emit('close', 0);

    await expect(promise).rejects.toThrow('permission denied');
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reports a structured Agy 1.1.3 stream error once', async () => {
    const runner = new AntigravityRunner({});
    const onError = vi.fn();
    const promise = runner.runStream('hello', { onError });
    const mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          event: 'result',
          result: {
            conversation_id: '',
            status: 'ERROR',
            response: '',
            error: 'invalid model',
          },
        })}\n`
      )
    );
    mockProcess.emit('close', 1);

    await expect(promise).rejects.toThrow('invalid model');
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it.each(['write_to_file', 'write_file'])('recovers streamed %s once', async (tool) => {
    const { spawn } = await import('child_process');
    const { logPrompt, logResponse } = await import('../src/transcript-logger.js');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const runner = new AntigravityRunner({ workdir: '/tmp/project' });
    const onBackendReady = vi.fn();
    const onText = vi.fn();
    const onComplete = vi.fn();
    const onError = vi.fn();
    const promise = runner.runStream(
      'write the daily memory',
      {
        onBackendReady,
        onText,
        onComplete,
        onError,
      },
      { appSessionId: 'app-session', promptSource: 'web-user' }
    );
    const artifactError = `declaring permissions: cortex tool ${tool}: /workspace/memory.md is not a valid artifact path; artifacts must be in /brain/conv-stream-write/`;

    let mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          event: 'init',
          conversation_id: 'conv-stream-write',
          init: {},
        })}\n${JSON.stringify({
          event: 'result',
          result: {
            conversation_id: 'conv-stream-write',
            status: 'ERROR',
            response: '',
            error: artifactError,
          },
        })}\n`
      )
    );
    mockProcess.emit('close', 0);

    mockProcess = await waitForProcess(2);
    const recoveryArgs = (spawn as ReturnType<typeof vi.fn>).mock.calls[1][1] as string[];
    expect(recoveryArgs[recoveryArgs.indexOf('--conversation') + 1]).toBe('conv-stream-write');
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          event: 'init',
          conversation_id: 'conv-stream-write',
          init: {},
        })}\n${JSON.stringify({
          event: 'result',
          result: {
            conversation_id: 'conv-stream-write',
            status: 'SUCCESS',
            response: 'memory written',
          },
        })}\n`
      )
    );
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({
      result: 'memory written',
      sessionId: 'conv-stream-write',
    });
    expect(onBackendReady).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith('memory written', 'memory written');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(logPrompt).toHaveBeenCalledTimes(1);
    expect(logPrompt).toHaveBeenCalledWith(
      '/tmp/project',
      'app-session',
      expect.stringContaining('write the daily memory'),
      'web-user'
    );
    expect(logResponse).toHaveBeenCalledOnce();
  });

  it.each([undefined, 'error'])('recovers stream write on exit 1 (%s)', async (reason) => {
    const { spawn } = await import('child_process');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const runner = new AntigravityRunner({});
    const onError = vi.fn();
    const promise = runner.runStream('write the daily memory', { onError });
    const artifactError =
      'write_file: /workspace/memory.md is not a valid artifact path; artifacts must be in /brain/conv-stream-write/';

    let mockProcess = await waitForProcess();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          event: 'init',
          conversation_id: 'conv-stream-write',
          init: {},
        })}\n${JSON.stringify({
          event: 'result',
          result: {
            // Only the init event identifies this conversation.
            status: 'ERROR',
            response: '',
            finished_reason: reason,
            error: artifactError,
          },
        })}\n`
      )
    );
    mockProcess.emit('close', 1);

    mockProcess = await waitForProcess(2);
    const recoveryArgs = (spawn as ReturnType<typeof vi.fn>).mock.calls[1][1] as string[];
    expect(recoveryArgs[recoveryArgs.indexOf('--conversation') + 1]).toBe('conv-stream-write');
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          event: 'init',
          conversation_id: 'conv-stream-write',
          init: {},
        })}\n${JSON.stringify({
          event: 'result',
          result: {
            conversation_id: 'conv-stream-write',
            status: 'SUCCESS',
            response: 'memory written',
          },
        })}\n`
      )
    );
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({
      result: 'memory written',
      sessionId: 'conv-stream-write',
    });
    expect(onError).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('recovers a new sessionId from Agy 1.1.2 plain output without re-running', async () => {
    const { spawn } = await import('child_process');
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'));
    tempHomes.push(home);
    process.env.HOME = home;
    const conversationsDir = join(home, '.gemini', 'antigravity-cli', 'conversations');
    const conversationId = '12345678-1234-1234-1234-123456789abc';
    const runner = new AntigravityRunner({});
    const onText = vi.fn();
    const onComplete = vi.fn();
    const promise = runner.runStream('hello', { onText, onComplete });
    const mockProcess = await waitForProcess();
    mkdirSync(conversationsDir, { recursive: true });
    writeFileSync(join(conversationsDir, `${conversationId}.db`), '');
    mockProcess.stdout.emit('data', Buffer.from('legacy line 1\n\nlegacy line 2\n'));
    mockProcess.emit('close', 0);

    const expected = {
      result: 'legacy line 1\n\nlegacy line 2',
      sessionId: conversationId,
    };
    await expect(promise).resolves.toEqual(expected);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(expected);
    expect(onText).toHaveBeenCalledWith(
      'legacy line 1\n\nlegacy line 2',
      'legacy line 1\n\nlegacy line 2'
    );
  });

  it('preserves a resumed sessionId for Agy 1.1.2 plain output without re-running', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const onComplete = vi.fn();
    const promise = runner.runStream('hello again', { onComplete }, { sessionId: 'conv-existing' });
    const mockProcess = await waitForProcess();
    mockProcess.stdout.emit('data', Buffer.from('continued answer\n'));
    mockProcess.emit('close', 0);

    const expected = { result: 'continued answer', sessionId: 'conv-existing' };
    await expect(promise).resolves.toEqual(expected);
    expect(onComplete).toHaveBeenCalledWith(expected);
    expect(spawn).toHaveBeenCalledTimes(1);
    const args = (spawn as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(args[args.indexOf('--conversation') + 1]).toBe('conv-existing');
  });

  it('preserves an ordinary JSON answer returned as Agy 1.1.2 plain output', async () => {
    const runner = new AntigravityRunner({});
    const answer = '{"weather":"sunny","temperature":24}';
    const promise = runner.runStream('return JSON', {});
    const mockProcess = await waitForProcess();
    mockProcess.stdout.emit('data', Buffer.from(`${answer}\n`));
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: answer, sessionId: '' });
  });

  it('caches plain stream capability and uses final JSON on the next stream call', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});

    let promise = runner.runStream('first', {});
    let mockProcess = await waitForProcess();
    mockProcess.stdout.emit('data', Buffer.from('first legacy answer'));
    mockProcess.emit('close', 0);
    await promise;

    promise = runner.runStream('second', {});
    mockProcess = await waitForProcess(2);
    mockProcess.stdout.emit('data', Buffer.from(success('second JSON answer', 'conv-2')));
    mockProcess.emit('close', 0);
    await expect(promise).resolves.toEqual({ result: 'second JSON answer', sessionId: 'conv-2' });

    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][1][calls[0][1].indexOf('--output-format') + 1]).toBe('stream-json');
    expect(calls[1][1][calls[1][1].indexOf('--output-format') + 1]).toBe('json');
  });

  it('falls back once when an older Agy rejects stream output-format', async () => {
    const { spawn } = await import('child_process');
    const runner = new AntigravityRunner({});
    const promise = runner.runStream('hello', {});
    const streamProcess = await waitForProcess();
    streamProcess.stderr.emit(
      'data',
      Buffer.from('flags provided but not defined: -output-format')
    );
    streamProcess.emit('close', 2);

    const legacyProcess = await waitForProcess(2);
    legacyProcess.stdout.emit('data', Buffer.from('old Agy answer'));
    legacyProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'old Agy answer', sessionId: '' });
    expect(spawn).toHaveBeenCalledTimes(2);
    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][1]).toContain('--output-format');
    expect(calls[1][1]).not.toContain('--output-format');
  });
});
