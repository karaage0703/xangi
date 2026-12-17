import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IncompleteAgentTurnError } from '../src/errors.js';
import { CodexRunner } from '../src/codex-cli.js';

const { readContext, saveContext } = vi.hoisted(() => ({
  readContext: vi.fn(async () => ({ usedTokens: 500, contextWindow: 1000 })),
  saveContext: vi.fn(),
}));
vi.mock('../src/usage-monitor.js', () => ({ readCodexContextUsage: readContext }));
vi.mock('../src/sessions.js', () => ({ updateSessionContextUsage: saveContext }));

vi.mock('../src/transcript-logger.js', () => ({
  logPrompt: vi.fn(),
  logResponse: vi.fn(),
}));

// child_process をモック
vi.mock('child_process', () => {
  const EventEmitter = require('events');

  class MockProcess extends EventEmitter {
    stdin = { write: vi.fn(), end: vi.fn() };
    stdout = new EventEmitter();
    stderr = new EventEmitter();
    killed = false;

    kill() {
      this.killed = true;
      this.emit('close', 0);
    }
  }

  let mockProcess: MockProcess;

  return {
    spawn: vi.fn(() => {
      mockProcess = new MockProcess();
      return mockProcess;
    }),
    getMockProcess: () => mockProcess,
  };
});

// fs をモック（buildSystemPrompt でファイル読み込みを防止）
vi.mock('fs', async () => {
  const actual = await vi.importActual('fs');
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
  };
});

describe('CodexRunner buildArgs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  /**
   * spawn に渡された引数を取得するヘルパー
   */
  async function getSpawnArgs(
    runner: CodexRunner,
    prompt: string,
    options?: {
      sessionId?: string;
      secret?: boolean;
      skipPermissions?: boolean;
      effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
    }
  ) {
    const { spawn, getMockProcess } = await import('child_process');

    // run を開始（完了は待たない）
    const runPromise = runner.run(prompt, options);

    // spawn が呼ばれるまで少し待つ
    await new Promise((resolve) => setTimeout(resolve, 50));

    // spawn の呼び出し引数を取得
    const spawnMock = spawn as ReturnType<typeof vi.fn>;
    const callArgs = spawnMock.mock.calls[0];
    const command = callArgs[0] as string;
    const args = callArgs[1] as string[];

    // プロセスを終了させてクリーンアップ
    const mockProcess = (getMockProcess as () => any)();
    mockProcess.emit('close', 0);

    // run の結果を待つ（エラーは無視）
    await runPromise.catch(() => {});

    return { command, args };
  }

  it('uses ephemeral exec without resuming a saved conversation', async () => {
    const { args } = await getSpawnArgs(new CodexRunner({}), 'private', {
      secret: true,
      sessionId: 'old',
    });
    expect(args).toContain('--ephemeral');
    expect(args).not.toContain('resume');
    expect(args).not.toContain('old');
  });

  it('should include basic args', async () => {
    const runner = new CodexRunner({});
    const { command, args } = await getSpawnArgs(runner, 'hello');

    expect(command).toBe('codex');
    const execIndex = args.indexOf('exec');
    expect(args[execIndex + 1]).toBe('--json');
    expect(args).toContain('--sandbox');
    expect(args[args.indexOf('--sandbox') + 1]).toBe('workspace-write');
    expect(args).toContain('--ask-for-approval');
    expect(args[args.indexOf('--ask-for-approval') + 1]).toBe('never');
    expect(args).toContain('--skip-git-repo-check');
  });

  it('should use --dangerously-bypass-approvals-and-sandbox when skipPermissions is true', async () => {
    const runner = new CodexRunner({ skipPermissions: true });
    const { args } = await getSpawnArgs(runner, 'hello');

    expect(args).toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(args).not.toContain('--full-auto');
  });

  it('should use supported fail-closed flags when skipPermissions is false', async () => {
    const runner = new CodexRunner({ skipPermissions: false });
    const { args } = await getSpawnArgs(runner, 'hello');

    expect(args[args.indexOf('--sandbox') + 1]).toBe('workspace-write');
    expect(args[args.indexOf('--ask-for-approval') + 1]).toBe('never');
    expect(args).not.toContain('--full-auto');
    expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  });

  it('should include --model when model is set', async () => {
    const runner = new CodexRunner({ model: 'o3' });
    const { args } = await getSpawnArgs(runner, 'hello');

    const modelIndex = args.indexOf('--model');
    expect(modelIndex).toBeGreaterThan(-1);
    expect(args[modelIndex + 1]).toBe('o3');
  });

  it('should pass effort as model_reasoning_effort config', async () => {
    const runner = new CodexRunner({});
    const { args } = await getSpawnArgs(runner, 'hello', { effort: 'ultra' });

    const configIndex = args.indexOf('--config');
    expect(configIndex).toBeGreaterThan(-1);
    expect(args[configIndex + 1]).toBe('model_reasoning_effort="ultra"');
  });

  it('should place effort config before resume subcommand', async () => {
    const runner = new CodexRunner({});
    const { args } = await getSpawnArgs(runner, 'hello', {
      sessionId: 'abc-123',
      effort: 'high',
    });

    const configIndex = args.indexOf('--config');
    const resumeIndex = args.indexOf('resume');
    expect(configIndex).toBeLessThan(resumeIndex);
    expect(args[configIndex + 1]).toBe('model_reasoning_effort="high"');
  });

  it('should include --cd when workdir is set', async () => {
    const runner = new CodexRunner({ workdir: '/tmp/test' });
    const { args } = await getSpawnArgs(runner, 'hello');

    const cdIndex = args.indexOf('--cd');
    expect(cdIndex).toBeGreaterThan(-1);
    expect(args[cdIndex + 1]).toBe('/tmp/test');
  });

  it('should include resume with sessionId', async () => {
    const runner = new CodexRunner({});
    const { args } = await getSpawnArgs(runner, 'hello', { sessionId: 'abc-123' });

    expect(args).toContain('resume');
    const resumeIndex = args.indexOf('resume');
    expect(args[resumeIndex + 1]).toBe('abc-123');
  });

  it('should place --cd and --model BEFORE resume subcommand', async () => {
    const runner = new CodexRunner({ model: 'o3', workdir: '/tmp/test' });
    const { args } = await getSpawnArgs(runner, 'hello', { sessionId: 'abc-123' });

    const modelIndex = args.indexOf('--model');
    const cdIndex = args.indexOf('--cd');
    const resumeIndex = args.indexOf('resume');

    // --model と --cd は resume の前にあるべき
    expect(modelIndex).toBeLessThan(resumeIndex);
    expect(cdIndex).toBeLessThan(resumeIndex);
  });

  it('should place prompt as the last argument', async () => {
    const runner = new CodexRunner({});
    const { args } = await getSpawnArgs(runner, 'test prompt');

    // 最後の引数がプロンプトを含む
    const lastArg = args[args.length - 1];
    expect(lastArg).toContain('test prompt');
  });

  it('should include platform-specific xangi instructions only in a new session prompt', async () => {
    const runner = new CodexRunner({ platform: 'discord' });
    const { args } = await getSpawnArgs(runner, 'test prompt');

    const lastArg = args[args.length - 1];
    expect(args.join('\n')).not.toContain('developer_instructions=');
    expect(lastArg).toContain('test prompt');
    expect(lastArg).toContain('<system-context>');
    expect(lastArg).toContain('Discord operations');
    expect(lastArg).not.toContain('Slack operations');
  });

  it('should omit fixed xangi instructions from a resumed session prompt', async () => {
    const runner = new CodexRunner({ platform: 'discord' });
    const { args } = await getSpawnArgs(runner, 'test prompt', { sessionId: 'abc-123' });

    expect(args.join('\n')).not.toContain('developer_instructions=');
    expect(args.at(-1)).toContain('test prompt');
    expect(args.at(-1)).not.toContain('<system-context>');
    expect(args.at(-1)).not.toContain('Discord operations');
  });

  it('should place prompt after resume and sessionId', async () => {
    const runner = new CodexRunner({});
    const { args } = await getSpawnArgs(runner, 'test prompt', { sessionId: 'abc-123' });

    const resumeIndex = args.indexOf('resume');
    const lastArg = args[args.length - 1];

    expect(resumeIndex).toBeGreaterThan(-1);
    expect(lastArg).toContain('test prompt');
    // プロンプトは resume + sessionId の後
    expect(args.length - 1).toBeGreaterThan(resumeIndex + 1);
  });

  it('should have correct full arg order with all options', async () => {
    const runner = new CodexRunner({ model: 'o3', workdir: '/tmp/test', skipPermissions: true });
    const { args } = await getSpawnArgs(runner, 'do stuff', { sessionId: 'sess-456' });

    // 期待される順序:
    // exec --json --dangerously-bypass... --skip-git-repo-check --model o3 --cd /tmp/test resume sess-456 <prompt>
    const execIndex = args.indexOf('exec');
    const jsonIndex = args.indexOf('--json');
    const skipGitIndex = args.indexOf('--skip-git-repo-check');
    const modelIndex = args.indexOf('--model');
    const cdIndex = args.indexOf('--cd');
    const resumeIndex = args.indexOf('resume');

    expect(execIndex).toBe(0);
    expect(jsonIndex).toBe(1);
    expect(skipGitIndex).toBeLessThan(modelIndex);
    expect(modelIndex).toBeLessThan(cdIndex);
    expect(cdIndex).toBeLessThan(resumeIndex);
    expect(resumeIndex).toBeLessThan(args.length - 1); // prompt is last
  });
});

describe('CodexRunner エラー本文の救出', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  /**
   * stdout に流すイベントを emit してから code で close する。
   */
  async function emitEventsThenClose(events: object[], code: number, complete = true) {
    const { getMockProcess } = await import('child_process');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const mockProcess = (getMockProcess as () => any)();
    for (const ev of events) {
      mockProcess.stdout.emit('data', Buffer.from(JSON.stringify(ev) + '\n'));
    }
    // Successful CLI fixtures include the protocol's terminal event.
    if (
      code === 0 &&
      complete &&
      !events.some((event) => 'type' in event && event.type === 'turn.completed')
    ) {
      mockProcess.stdout.emit(
        'data',
        Buffer.from(JSON.stringify({ type: 'turn.completed' }) + '\n')
      );
    }
    mockProcess.emit('close', code);
  }

  it.each(['run', 'runStream'] as const)(
    '%s refreshes context for the returned thread',
    async (method) => {
      const runner = new CodexRunner({});
      const options = { appSessionId: 'app', sessionId: 'old' };
      const result =
        method === 'run' ? runner.run('hi', options) : runner.runStream('hi', {}, options);
      await emitEventsThenClose(
        [
          { type: 'thread.started', thread_id: 'new' },
          { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } },
          { type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 12 } },
        ],
        0
      );
      expect((await result).usage?.inputTokens).toBe(120);
      expect(readContext).toHaveBeenCalledExactlyOnceWith('new');
      expect(saveContext).toHaveBeenCalledExactlyOnceWith('app', {
        usedTokens: 500,
        contextWindow: 1000,
        source: 'codex-app-server',
      });
    }
  );

  it('skips context lookup for ephemeral threads', async () => {
    const result = new CodexRunner({}).run('hi', { appSessionId: 'app', secret: true });
    await emitEventsThenClose([{ type: 'thread.started', thread_id: 'private' }], 0);
    await result;
    expect(readContext).not.toHaveBeenCalled();
  });

  it('run keeps the response when context lookup fails', async () => {
    readContext.mockRejectedValueOnce(new Error('unavailable'));
    const result = new CodexRunner({}).run('hi', { appSessionId: 'app' });
    await emitEventsThenClose(
      [
        { type: 'thread.started', thread_id: 'new' },
        { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } },
      ],
      0
    );
    expect((await result).result).toBe('ok');
    expect(readContext).toHaveBeenCalledWith('new');
    expect(saveContext).not.toHaveBeenCalled();
  });

  it('runStream: error イベントの message を exit エラーに含める', async () => {
    const runner = new CodexRunner({});
    let captured: Error | undefined;
    const promise = runner.runStream('hi', { onError: (e) => (captured = e) });

    await emitEventsThenClose(
      [{ type: 'error', message: "You've hit your usage limit. try again at 5:58 AM." }],
      1
    );

    await expect(promise).rejects.toThrow(/exited with code 1/);
    await promise.catch(() => {});
    expect(captured?.message).toContain('usage limit');
    expect(captured?.message).toContain('5:58 AM');
  });

  it('runStream: stale resume error retries with a new session without surfacing onError', async () => {
    const runner = new CodexRunner({});
    const { spawn, getMockProcess } = await import('child_process');
    const errors: Error[] = [];

    const promise = runner.runStream(
      'hi',
      { onError: (e) => errors.push(e) },
      { sessionId: 'old-thread' }
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    const firstProcess = (getMockProcess as () => any)();
    firstProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          type: 'turn.failed',
          error: { message: 'thread/resume failed: no rollout found for thread id old-thread' },
        }) + '\n'
      )
    );
    firstProcess.emit('close', 1);

    await new Promise((resolve) => setTimeout(resolve, 50));
    const secondProcess = (getMockProcess as () => any)();
    secondProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ type: 'thread.started', thread_id: 'new-thread' }) + '\n')
    );
    secondProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }) +
          '\n'
      )
    );
    secondProcess.stdout.emit(
      'data',
      Buffer.from(JSON.stringify({ type: 'turn.completed' }) + '\n')
    );
    secondProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({ result: 'ok', sessionId: 'new-thread' });
    expect(errors).toEqual([]);

    const spawnMock = spawn as ReturnType<typeof vi.fn>;
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(spawnMock.mock.calls[0][1]).toContain('resume');
    expect(spawnMock.mock.calls[1][1]).not.toContain('resume');
    expect(spawnMock.mock.calls[0][1].at(-1)).toContain('hi');
    expect(spawnMock.mock.calls[0][1].at(-1)).not.toContain('<system-context>');
    expect(spawnMock.mock.calls[1][1].at(-1)).toContain('hi');
    expect(spawnMock.mock.calls[1][1].at(-1)).toContain('<system-context>');
  });

  it('runStream: turn.failed イベントの error.message を救出する', async () => {
    const runner = new CodexRunner({});
    const promise = runner.runStream('hi', {});

    await emitEventsThenClose([{ type: 'turn.failed', error: { message: 'rate limited' } }], 1);

    await expect(promise).rejects.toThrow(/rate limited/);
  });

  it('run: error イベントが無ければ従来どおり exit code のみ', async () => {
    const runner = new CodexRunner({});
    const promise = runner.run('hi');

    await emitEventsThenClose([], 1);

    await expect(promise).rejects.toThrow(/Codex CLI exited with code 1/);
  });

  it('run: 空の agent_message は raw JSONL ではなく空文字として返す', async () => {
    const runner = new CodexRunner({});
    const promise = runner.run('hi');

    await emitEventsThenClose(
      [
        { type: 'thread.started', thread_id: 'thread-1' },
        { type: 'turn.started' },
        {
          type: 'item.completed',
          item: {
            id: 'item_0',
            type: 'command_execution',
            command: '/bin/bash -lc true',
            aggregated_output: '',
            exit_code: 0,
            status: 'completed',
          },
        },
        { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: '' } },
      ],
      0
    );

    await expect(promise).resolves.toEqual({ result: '', sessionId: 'thread-1' });
  });

  it('run: turn.completed のusageをRunResultへ載せる', async () => {
    const runner = new CodexRunner({ workdir: '/tmp/test' });
    const promise = runner.run('hi', { appSessionId: 'app-session' });

    await emitEventsThenClose(
      [
        { type: 'thread.started', thread_id: 'thread-1' },
        { type: 'item.completed', item: { type: 'agent_message', text: 'done' } },
        {
          type: 'turn.completed',
          usage: { input_tokens: 120, cached_input_tokens: 100, output_tokens: 12 },
        },
      ],
      0
    );

    await expect(promise).resolves.toEqual({
      result: 'done',
      sessionId: 'thread-1',
      usage: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 12 },
    });
    const { logResponse } = await import('../src/transcript-logger.js');
    expect(logResponse).toHaveBeenCalledWith('/tmp/test', 'app-session', {
      result: 'done',
      sessionId: 'thread-1',
      usage: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 12 },
    });
  });

  it('runStream: turn.completed のusageをtranscriptへ保存する', async () => {
    const runner = new CodexRunner({ workdir: '/tmp/test' });
    const promise = runner.runStream('hi', {}, { appSessionId: 'app-session' });

    await emitEventsThenClose(
      [
        { type: 'thread.started', thread_id: 'thread-1' },
        { type: 'item.completed', item: { type: 'agent_message', text: 'done' } },
        {
          type: 'turn.completed',
          usage: { input_tokens: 120, cached_input_tokens: 100, output_tokens: 12 },
        },
      ],
      0
    );
    await promise;

    const { logResponse } = await import('../src/transcript-logger.js');
    expect(logResponse).toHaveBeenCalledWith('/tmp/test', 'app-session', {
      result: 'done',
      sessionId: 'thread-1',
      usage: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 12 },
    });
  });

  it('runStream: turn.completed と exit 0 で正常完了', async () => {
    const runner = new CodexRunner({});
    const promise = runner.runStream('hi', {});

    await emitEventsThenClose(
      [{ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }],
      0
    );

    const result = await promise;
    expect(result.result).toBe('done');
  });

  it.each(['run', 'runStream'] as const)(
    '%s rejects a progress message plus unfinished tool on exit 0',
    async (method) => {
      const runner = new CodexRunner({});
      const onComplete = vi.fn();
      const onError = vi.fn();
      const { spawn } = await import('child_process');
      const promise =
        method === 'run'
          ? runner.run('task', { sessionId: 'existing', appSessionId: 'test-app' })
          : runner.runStream(
              'task',
              { onComplete, onError },
              { sessionId: 'existing', appSessionId: 'test-app' }
            );
      const assertion = expect(promise).rejects.toBeInstanceOf(IncompleteAgentTurnError);
      await emitEventsThenClose(
        [
          { type: 'thread.started', thread_id: 'existing' },
          { type: 'turn.started' },
          { type: 'item.completed', item: { type: 'agent_message', text: '検証を続けます' } },
          {
            type: 'item.started',
            item: { id: 'tool-pending', type: 'command_execution', command: 'build' },
          },
        ],
        0,
        false
      );
      await assertion;
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(onComplete).not.toHaveBeenCalled();
      const error = await promise.catch((e) => e);
      expect(error.sessionId).toBe('existing');
      const { logResponse } = await import('../src/transcript-logger.js');
      expect(logResponse).not.toHaveBeenCalled();
      if (method === 'runStream') expect(onError).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['run', 'runStream'] as const)(
    '%s does not let an earlier turn completion hide a new unfinished turn',
    async (method) => {
      const runner = new CodexRunner({});
      const promise = method === 'run' ? runner.run('task') : runner.runStream('task', {});
      const assertion = expect(promise).rejects.toBeInstanceOf(IncompleteAgentTurnError);
      await emitEventsThenClose([{ type: 'turn.completed' }, { type: 'turn.started' }], 0, false);
      await assertion;
    }
  );

  it.each(['run', 'runStream'] as const)(
    '%s rejects turn.failed even when exit code is zero',
    async (method) => {
      const runner = new CodexRunner({});
      const promise = method === 'run' ? runner.run('task') : runner.runStream('task', {});
      const assertion = expect(promise).rejects.toThrow('usage limit');
      await emitEventsThenClose(
        [{ type: 'turn.failed', error: { message: 'usage limit reached' } }],
        0,
        false
      );
      await assertion;
    }
  );

  it('does not retry incomplete output whose thread ID resembles a resume failure', async () => {
    const runner = new CodexRunner({});
    const { spawn } = await import('child_process');
    const promise = runner.runStream('task', {}, { sessionId: 'existing' });
    const assertion = expect(promise).rejects.toBeInstanceOf(IncompleteAgentTurnError);
    await emitEventsThenClose(
      [{ type: 'thread.started', thread_id: 'no rollout found' }],
      0,
      false
    );
    await assertion;
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('emits only completed native file changes, including events without tool calls', async () => {
    const runner = new CodexRunner({});
    const onFileChanges = vi.fn();
    const promise = runner.runStream('hi', { onFileChanges });
    await emitEventsThenClose(
      [
        {
          type: 'item.started',
          item: {
            type: 'file_change',
            status: 'in_progress',
            changes: [{ path: 'a', kind: 'add' }],
          },
        },
        {
          type: 'item.completed',
          item: { type: 'file_change', status: 'failed', changes: [{ path: 'bad', kind: 'add' }] },
        },
        {
          type: 'item.completed',
          item: { type: 'file_change', status: 'completed', changes: [{ path: 'a', kind: 'add' }] },
        },
      ],
      0
    );
    await promise;
    expect(onFileChanges).toHaveBeenCalledTimes(1);
    expect(onFileChanges).toHaveBeenCalledWith([
      { path: 'a', operation: 'added', diff: undefined },
    ]);
  });

  it('runStream: Codex tool call event を onToolUse に流す', async () => {
    const runner = new CodexRunner({});
    const tools: Array<{ name: string; input: Record<string, unknown> }> = [];
    const promise = runner.runStream('hi', {
      onToolUse: (name, input) => tools.push({ name, input }),
    });

    await emitEventsThenClose(
      [
        {
          type: 'item.started',
          item: {
            id: 'call-1',
            type: 'function_call',
            name: 'exec_command',
            arguments: '{"cmd":"ls -la"}',
          },
        },
        {
          type: 'item.completed',
          item: {
            id: 'call-1',
            type: 'function_call',
            name: 'exec_command',
            arguments: '{"cmd":"ls -la"}',
          },
        },
        { type: 'item.completed', item: { type: 'agent_message', text: 'done' } },
      ],
      0
    );

    const result = await promise;
    expect(result.result).toBe('done');
    expect(tools).toEqual([{ name: 'exec_command', input: { cmd: 'ls -la' } }]);
  });

  it('runStream: Codex command_execution event を Bash の onToolUse に流す', async () => {
    const runner = new CodexRunner({});
    const tools: Array<{ name: string; input: Record<string, unknown> }> = [];
    const promise = runner.runStream('hi', {
      onToolUse: (name, input) => tools.push({ name, input }),
    });

    await emitEventsThenClose(
      [
        {
          type: 'item.started',
          item: {
            id: 'item_0',
            type: 'command_execution',
            command: '/bin/bash -lc pwd',
            aggregated_output: '',
            exit_code: null,
            status: 'in_progress',
          },
        },
        {
          type: 'item.completed',
          item: {
            id: 'item_0',
            type: 'command_execution',
            command: '/bin/bash -lc pwd',
            aggregated_output: '/tmp\n',
            exit_code: 0,
            status: 'completed',
          },
        },
        { type: 'item.completed', item: { type: 'agent_message', text: 'done' } },
      ],
      0
    );

    const result = await promise;
    expect(result.result).toBe('done');
    expect(tools).toEqual([{ name: 'Bash', input: { command: '/bin/bash -lc pwd' } }]);
  });

  it('runStream: trace callback receives timing-safe tool and usage metadata', async () => {
    const runner = new CodexRunner({});
    const trace: unknown[] = [];
    const promise = runner.runStream('hi', {
      onTraceEvent: (event) => trace.push(event),
    });

    await emitEventsThenClose(
      [
        { type: 'thread.started', thread_id: 'thread-1' },
        { type: 'turn.started' },
        {
          type: 'item.started',
          item: {
            id: 'item_0',
            type: 'command_execution',
            command: '/bin/bash -lc pwd',
            status: 'in_progress',
          },
        },
        {
          type: 'item.completed',
          item: {
            id: 'item_0',
            type: 'command_execution',
            command: '/bin/bash -lc pwd',
            aggregated_output: '/tmp\n',
            exit_code: 0,
            status: 'completed',
          },
        },
        { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'done' } },
        {
          type: 'turn.completed',
          usage: { input_tokens: 120, cached_input_tokens: 100, output_tokens: 12 },
        },
      ],
      0
    );
    await promise;

    expect(trace).toEqual([
      { type: 'turn_started' },
      { type: 'tool_started', toolId: 'item_0', toolName: 'Bash' },
      {
        type: 'tool_completed',
        toolId: 'item_0',
        toolName: 'Bash',
        status: 'completed',
        exitCode: 0,
        outputBytes: 5,
      },
      { type: 'message_completed' },
      {
        type: 'turn_completed',
        usage: { inputTokens: 120, cachedInputTokens: 100, outputTokens: 12 },
      },
    ]);
    expect(JSON.stringify(trace)).not.toContain('/bin/bash');
    expect(JSON.stringify(trace)).not.toContain('/tmp');
  });

  it('runStream: 改行なしの最終イベントも trace callback に流す', async () => {
    const runner = new CodexRunner({});
    const trace: unknown[] = [];
    const promise = runner.runStream('hi', {
      onTraceEvent: (event) => trace.push(event),
    });

    const { getMockProcess } = await import('child_process');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const mockProcess = (getMockProcess as () => any)();
    mockProcess.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }) +
          '\n' +
          JSON.stringify({
            type: 'turn.completed',
            usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 },
          })
      )
    );
    mockProcess.emit('close', 0);

    await expect(promise).resolves.toEqual({
      result: 'done',
      sessionId: '',
      usage: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 },
    });
    expect(trace).toContainEqual({
      type: 'turn_completed',
      usage: { inputTokens: 10, cachedInputTokens: 4, outputTokens: 2 },
    });
  });
});

describe('exec transport retry diagnostics', () => {
  it('emits transient status and clears it on output', () => {
    class TestRunner extends CodexRunner {
      parser(cb: import('../src/agent-runner.js').StreamCallbacks) {
        return this.createStreamParser(cb);
      }
    }
    const onStatus = vi.fn();
    const parser = new TestRunner({}).parser({ onStatus });
    parser.handleStderr?.(
      'WARN codex_core::responses_retry: stream disconnected - retrying sampling request (1/5 in 2s)... turn_id=turn-1 retries=1 max_retries=5 sampling_error=429 Too Many Requests\n'
    );
    expect(onStatus).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'rate_limit', retryAt: expect.any(Number) })
    );
    parser.handleEvent(
      { type: 'item.completed', item: { type: 'agent_message', text: 'done' } },
      'stream'
    );
    expect(onStatus).toHaveBeenLastCalledWith(null);
  });
});
