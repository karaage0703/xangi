import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs, { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  isSessionRelatedError,
  formatLlmError,
  LocalLlmRunner,
  loadMessagesFromTranscript,
  loadContextBudget,
  planSessionCompaction,
  compactSessionWithCheckpoint,
} from '../src/local-llm/runner.js';
import {
  logCompactionCheckpoint,
  readSessionMessages,
  type TranscriptEntry,
} from '../src/transcript-logger.js';
import * as tools from '../src/local-llm/tools.js';
import { LLMClient } from '../src/local-llm/llm-client.js';
import {
  FRIENDLY_FALLBACK_MESSAGE,
  StreamingDriftBuffer,
} from '../src/local-llm/pseudo-toolcall.js';

describe('isSessionRelatedError', () => {
  it('should return true for "context length exceeded"', () => {
    expect(isSessionRelatedError(new Error('context length exceeded'))).toBe(true);
  });

  it('should return true for "too many tokens"', () => {
    expect(isSessionRelatedError(new Error('too many tokens'))).toBe(true);
  });

  it('should return true for "max_tokens exceeded"', () => {
    expect(isSessionRelatedError(new Error('max_tokens exceeded'))).toBe(true);
  });

  it('should return true for "context window"', () => {
    expect(isSessionRelatedError(new Error('context window full'))).toBe(true);
  });

  it('should return true for "invalid message format"', () => {
    expect(isSessionRelatedError(new Error('invalid message format'))).toBe(true);
  });

  it('should return true for "malformed request"', () => {
    expect(isSessionRelatedError(new Error('malformed request'))).toBe(true);
  });

  it('should return true for "400 Bad Request"', () => {
    expect(isSessionRelatedError(new Error('400 Bad Request'))).toBe(true);
  });

  it('should return true for "422 Unprocessable"', () => {
    expect(isSessionRelatedError(new Error('422 Unprocessable Entity'))).toBe(true);
  });

  it('should return false for "network error"', () => {
    expect(isSessionRelatedError(new Error('network error'))).toBe(false);
  });

  it('should return false for "random error"', () => {
    expect(isSessionRelatedError(new Error('random error'))).toBe(false);
  });

  it('should return false for non-Error values', () => {
    expect(isSessionRelatedError('string error')).toBe(false);
    expect(isSessionRelatedError(null)).toBe(false);
    expect(isSessionRelatedError(undefined)).toBe(false);
    expect(isSessionRelatedError(42)).toBe(false);
  });
});

describe('formatLlmError', () => {
  it('should format ECONNREFUSED error', () => {
    const result = formatLlmError(new Error('ECONNREFUSED'));
    expect(result).toContain('LLMサーバーに接続できませんでした');
  });

  it('should not report a generic fetch failure as a stopped server', () => {
    const result = formatLlmError(new TypeError('fetch failed'));
    expect(result).toContain('通信が一時的に失敗');
    expect(result).not.toContain('サーバーが起動しているか');
  });

  it('should inspect a nested ECONNREFUSED cause', () => {
    const cause = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    const error = new TypeError('fetch failed', { cause });
    const result = formatLlmError(error);
    expect(result).toContain('サーバーが起動しているか');
  });

  it('should format timeout error', () => {
    const result = formatLlmError(new Error('request timeout'));
    expect(result).toContain('タイムアウト');
  });

  it('should format 401 auth error', () => {
    const result = formatLlmError(new Error('401 Unauthorized'));
    expect(result).toContain('認証');
  });

  it('should format 429 rate limit error', () => {
    const result = formatLlmError(new Error('429 Too Many Requests'));
    expect(result).toContain('レートリミット');
  });

  it('should format 500 internal error', () => {
    const result = formatLlmError(new Error('500 Internal Server Error'));
    expect(result).toContain('内部エラー');
  });

  it('should format unknown error with message', () => {
    const result = formatLlmError(new Error('unknown'));
    expect(result).toContain('LLMエラー: unknown');
  });

  it('should handle non-Error values', () => {
    const result = formatLlmError('not an error');
    expect(result).toContain('予期しないエラー');
  });
});

describe('LocalLlmRunner mode', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'LOCAL_LLM_MODE',
    'LOCAL_LLM_TOOLS',
    'LOCAL_LLM_BASE_URL',
    'LOCAL_LLM_MODEL',
    'LOCAL_LLM_NUM_CTX',
    'LOCAL_LLM_COMPACTION_THRESHOLD_RATIO',
    'LOCAL_LLM_COMPACTION_KEEP_TOKENS',
    'LOCAL_LLM_CONTEXT_KEEP_LAST',
  ];

  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
    }
    // テスト用にデフォルト値を設定
    process.env.LOCAL_LLM_BASE_URL = 'http://localhost:11434';
    process.env.LOCAL_LLM_MODEL = 'test-model';
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('should default to all features enabled', () => {
    delete process.env.LOCAL_LLM_MODE;
    const runner = new LocalLlmRunner({ workdir: '/tmp', model: 'test' });
    expect(runner.enableTools).toBe(true);
    expect(runner.enableSkills).toBe(true);
    expect(runner.enableXangiCommands).toBe(true);
  });

  it('should fall back to agent defaults when removed LOCAL_LLM_MODE=lite is set', () => {
    process.env.LOCAL_LLM_MODE = 'lite';
    const runner = new LocalLlmRunner({ workdir: '/tmp', model: 'test' });
    expect(runner.enableTools).toBe(true);
    expect(runner.enableSkills).toBe(true);
    expect(runner.enableXangiCommands).toBe(true);
    expect(runner.startupMode).toBe('agent');
  });

  it('should use chat defaults when LOCAL_LLM_MODE=chat', () => {
    process.env.LOCAL_LLM_MODE = 'chat';
    const runner = new LocalLlmRunner({ workdir: '/tmp', model: 'test' });
    expect(runner.enableTools).toBe(false);
    expect(runner.enableSkills).toBe(false);
    expect(runner.enableXangiCommands).toBe(false);
  });

  it('should keep tools disabled in chat despite an explicit tools override', () => {
    process.env.LOCAL_LLM_MODE = 'chat';
    process.env.LOCAL_LLM_TOOLS = 'true';
    const runner = new LocalLlmRunner({ workdir: '/tmp', model: 'test' });
    expect(runner.enableTools).toBe(false);
    expect(runner.enableSkills).toBe(false);
  });

  it('should disable the streaming tool loop for a per-call chat mode override', async () => {
    process.env.LOCAL_LLM_MODE = 'agent';
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-chat-override-'));
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const chat = vi.fn().mockResolvedValue({
      content: '非stream短いタイトル',
      finishReason: 'stop',
      toolCalls: [],
    });
    const chatStream = vi.fn(async function* () {
      yield '短いタイトル';
    });
    (runner as unknown as { llm: { chat: typeof chat; chatStream: typeof chatStream } }).llm = {
      chat,
      chatStream,
    };

    try {
      const result = await runner.runStream(
        'タイトルを生成',
        {},
        {
          sessionId: 'title-chat-mode',
          channelId: 'title-chat-mode',
          localLlmMode: 'chat',
        }
      );
      expect(result.result).toBe('短いタイトル');
      expect(chat).not.toHaveBeenCalled();
      expect(chatStream).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ tools: undefined, toolChoice: 'none' })
      );

      const nonStreamResult = await runner.run('タイトルを生成', {
        sessionId: 'title-chat-mode-non-stream',
        channelId: 'title-chat-mode-non-stream',
        localLlmMode: 'chat',
      });
      expect(nonStreamResult.result).toBe('非stream短いタイトル');
      expect(chat).toHaveBeenCalledWith(
        expect.any(Array),
        expect.not.objectContaining({ tools: expect.anything() })
      );
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  it('compacts before the next main chat call and sends the checkpoint with the live tail', async () => {
    process.env.LOCAL_LLM_MODE = 'chat';
    process.env.LOCAL_LLM_NUM_CTX = '1000';
    process.env.LOCAL_LLM_COMPACTION_THRESHOLD_RATIO = '0.002';
    process.env.LOCAL_LLM_COMPACTION_KEEP_TOKENS = '1';
    process.env.LOCAL_LLM_CONTEXT_KEEP_LAST = '1';
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-compaction-integration-'));
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const messageSnapshots: Array<import('../src/local-llm/types.js').LLMMessage[]> = [];
    const responses = ['initial answer', 'Goal: continue the integration test', 'continued answer'];
    const chat = vi.fn(async (messages: import('../src/local-llm/types.js').LLMMessage[]) => {
      messageSnapshots.push(structuredClone(messages));
      return {
        content: responses[messageSnapshots.length - 1],
        finishReason: 'stop',
        toolCalls: [],
      };
    });
    (runner as unknown as { llm: { chat: typeof chat } }).llm = { chat };

    try {
      const options = {
        sessionId: 'compaction-integration',
        channelId: 'compaction-integration',
        appSessionId: 'compaction-integration',
      };
      await runner.run('first question', options);
      const result = await runner.run('second question', options);

      expect(result.result).toBe('continued answer');
      expect(chat).toHaveBeenCalledTimes(3);
      expect(chat.mock.calls[1][1]).toMatchObject({ toolChoice: 'none', temperature: 0 });
      expect(messageSnapshots[2]).toEqual([
        {
          role: 'user',
          content: '[Conversation checkpoint]\nGoal: continue the integration test',
        },
        expect.objectContaining({
          role: 'user',
          content: expect.stringContaining('second question'),
        }),
      ]);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });
});

describe('LocalLlmRunner image attachments', () => {
  it('adds images and keeps a non-image attachment in the message exactly once', () => {
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-image-message-'));
    const imagePath = join(workdir, 'photo.png');
    const documentPath = join(workdir, 'report.pdf');
    writeFileSync(imagePath, 'image-bytes');
    writeFileSync(documentPath, 'document');
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const internalRunner = runner as unknown as {
      buildUserMessage(prompt: string): {
        role: string;
        content: string;
        images?: Array<{ base64: string; mimeType: string }>;
      };
    };

    try {
      const message = internalRunner.buildUserMessage(
        `確認して\n\n[Attachment]\n  - ${imagePath}\n  - ${documentPath}`
      );
      expect(message).toEqual({
        role: 'user',
        content: `確認して\n\n[Attachment]\n  - ${documentPath}`,
        images: [{ base64: Buffer.from('image-bytes').toString('base64'), mimeType: 'image/png' }],
      });
      expect(message.content.split(documentPath)).toHaveLength(2);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  it('sends a valid image after a missing file and preserves rejected attachment text', () => {
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-image-message-'));
    const imagePath = join(workdir, 'photo.png');
    const documentPath = join(workdir, 'missing.pdf');
    writeFileSync(imagePath, 'image-bytes');
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const internalRunner = runner as unknown as {
      buildUserMessage(prompt: string): {
        role: string;
        content: string;
        images?: Array<{ base64: string; mimeType: string }>;
      };
    };

    try {
      const message = internalRunner.buildUserMessage(
        `確認して\n\n[Attachment]\n  - ${documentPath}\n  - ${imagePath}`
      );
      expect(message).toEqual({
        role: 'user',
        content: `確認して\n\n[Attachment]\n  - ${documentPath}`,
        images: [{ base64: Buffer.from('image-bytes').toString('base64'), mimeType: 'image/png' }],
      });
      expect(message.content.split(documentPath)).toHaveLength(2);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  it('restores an attachment marker when image encoding fails', () => {
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-image-failure-'));
    const imagePath = join(workdir, 'photo.png');
    writeFileSync(imagePath, 'image-bytes');
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const internalRunner = runner as unknown as {
      buildUserMessage(prompt: string): {
        role: string;
        content: string;
        images?: Array<{ base64: string; mimeType: string }>;
      };
    };
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('read failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const message = internalRunner.buildUserMessage(`画像を確認して\n[Attachment] ${imagePath}`);
      expect(message).toEqual({
        role: 'user',
        content: `画像を確認して\n[Attachment] ${imagePath}`,
      });
    } finally {
      read.mockRestore();
      warn.mockRestore();
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  it('accepts Web uploads from the startup workspace when the runner uses another workspace', () => {
    const startupWorkspace = mkdtempSync(join(tmpdir(), 'xangi-startup-workspace-'));
    const runnerWorkdir = mkdtempSync(join(tmpdir(), 'xangi-project-workspace-'));
    const uploadDir = join(startupWorkspace, 'tmp', 'web-uploads');
    mkdirSync(uploadDir, { recursive: true });
    const imagePath = join(uploadDir, 'photo.png');
    writeFileSync(imagePath, 'image-bytes');
    const originalWorkspacePath = process.env.WORKSPACE_PATH;
    process.env.WORKSPACE_PATH = startupWorkspace;
    const runner = new LocalLlmRunner({ workdir: runnerWorkdir, model: 'test' });
    const internalRunner = runner as unknown as {
      buildUserMessage(prompt: string): {
        role: string;
        content: string;
        images?: Array<{ base64: string; mimeType: string }>;
      };
    };

    try {
      const message = internalRunner.buildUserMessage(`[Attachment] ${imagePath}`);
      expect(message.content).toBe('');
      expect(message.images).toEqual([
        { base64: Buffer.from('image-bytes').toString('base64'), mimeType: 'image/png' },
      ]);
    } finally {
      if (originalWorkspacePath === undefined) delete process.env.WORKSPACE_PATH;
      else process.env.WORKSPACE_PATH = originalWorkspacePath;
      rmSync(startupWorkspace, { recursive: true, force: true });
      rmSync(runnerWorkdir, { recursive: true, force: true });
    }
  });
});

describe('Local LLM agent step limit', () => {
  const saved = process.env.LOCAL_LLM_AGENT_STEPS;

  afterEach(() => {
    if (saved === undefined) delete process.env.LOCAL_LLM_AGENT_STEPS;
    else process.env.LOCAL_LLM_AGENT_STEPS = saved;
  });

  it('is unlimited by default and accepts a positive steps limit', async () => {
    const { loadAgentStepLimit } = await import('../src/local-llm/runner.js');
    expect(loadAgentStepLimit({})).toBeUndefined();
    expect(loadAgentStepLimit({ LOCAL_LLM_AGENT_STEPS: '0' })).toBeUndefined();
    expect(loadAgentStepLimit({ LOCAL_LLM_AGENT_STEPS: '24' })).toBe(24);
    expect(loadAgentStepLimit({ LOCAL_LLM_AGENT_STEPS: '-1' })).toBeUndefined();
    expect(loadAgentStepLimit({ LOCAL_LLM_AGENT_STEPS: '1.5' })).toBeUndefined();
  });

  it('feeds a validation error back to the model so it can correct and retry', async () => {
    delete process.env.LOCAL_LLM_AGENT_STEPS;
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-agent-tool-retry-'));
    const validPath = join(workdir, 'valid.txt');
    writeFileSync(validPath, 'retry succeeded');
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    let calls = 0;

    (
      runner as unknown as {
        llm: { chat: (messages: Array<{ role: string; content: string }>) => Promise<unknown> };
      }
    ).llm = {
      chat: async (messages) => {
        calls++;
        if (calls === 1) {
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [
              {
                id: 'invalid-call',
                name: 'read',
                arguments: { path: join(workdir, 'missing.txt') },
              },
            ],
          };
        }
        if (calls === 2) {
          expect(messages.at(-1)).toMatchObject({
            role: 'tool',
            content: expect.stringContaining('Error:'),
          });
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [{ id: 'corrected-call', name: 'read', arguments: { path: validPath } }],
          };
        }
        expect(messages.at(-1)).toMatchObject({
          role: 'tool',
          content: expect.stringContaining('retry succeeded'),
        });
        return { content: '修正して再実行できました', finishReason: 'stop', toolCalls: [] };
      },
    };

    try {
      const { result } = await runner.run('ツールを実行して', {
        sessionId: 'agent-tool-retry',
        channelId: 'agent-tool-retry',
      });
      expect(result).toBe('修正して再実行できました');
      expect(calls).toBe(3);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  it('does not stop after the former fixed 10 tool rounds when no limit is configured', async () => {
    delete process.env.LOCAL_LLM_AGENT_STEPS;
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-agent-steps-'));
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    let calls = 0;
    (runner as unknown as { llm: { chat: () => Promise<unknown> } }).llm = {
      chat: async () => {
        calls++;
        if (calls <= 12) {
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [{ id: `call-${calls}`, name: 'glob', arguments: { pattern: '*.none' } }],
          };
        }
        return { content: '12 rounds completed', finishReason: 'stop', toolCalls: [] };
      },
    };

    try {
      const { result } = await runner.run('keep working', {
        sessionId: 'agent-steps-unlimited',
        channelId: 'agent-steps-unlimited',
      });
      expect(result).toBe('12 rounds completed');
      expect(calls).toBe(13);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  it('forces a tool-free status summary when the configured limit is reached', async () => {
    process.env.LOCAL_LLM_AGENT_STEPS = '2';
    const workdir = mkdtempSync(join(tmpdir(), 'xangi-agent-steps-limit-'));
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const optionsSeen: Array<{ toolChoice?: string }> = [];
    let calls = 0;
    (
      runner as unknown as {
        llm: { chat: (_messages: unknown, options?: { toolChoice?: string }) => Promise<unknown> };
      }
    ).llm = {
      chat: async (_messages, options) => {
        optionsSeen.push(options ?? {});
        calls++;
        if (calls <= 2) {
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [{ id: `call-${calls}`, name: 'glob', arguments: { pattern: '*.none' } }],
          };
        }
        return {
          content: 'completed: inspection; remaining: implementation',
          finishReason: 'stop',
        };
      },
    };

    try {
      const { result } = await runner.run('limited work', {
        sessionId: 'agent-steps-limited',
        channelId: 'agent-steps-limited',
      });
      expect(result).toContain('remaining: implementation');
      expect(calls).toBe(3);
      expect(optionsSeen.at(-1)?.toolChoice).toBe('none');
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });
});

describe('loadMessagesFromTranscript', () => {
  let workdir: string;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'xangi-test-'));
    mkdirSync(join(workdir, 'logs', 'sessions'), { recursive: true });
  });

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  function writeJsonl(appSessionId: string, entries: TranscriptEntry[]): void {
    const path = join(workdir, 'logs', 'sessions', `${appSessionId}.jsonl`);
    const lines = entries.map((e) => JSON.stringify(e)).join('\n');
    writeFileSync(path, entries.length > 0 ? lines + '\n' : '');
  }

  it('returns empty array when no jsonl exists', () => {
    expect(loadMessagesFromTranscript(workdir, 'nonexistent')).toEqual([]);
  });

  it('restores user and assistant messages preserving order', () => {
    writeJsonl('sess1', [
      { id: 'm1', role: 'user', content: 'こんにちは', createdAt: '2026-05-17T15:21:00Z' },
      {
        id: 'm2',
        role: 'assistant',
        content: { result: 'やあ', sessionId: 'abc' },
        createdAt: '2026-05-17T15:21:01Z',
      },
      { id: 'm3', role: 'user', content: 'YouTubeまとめて', createdAt: '2026-05-17T15:22:00Z' },
    ]);

    const restored = loadMessagesFromTranscript(workdir, 'sess1');
    expect(restored).toEqual([
      { role: 'user', content: 'こんにちは', transcriptEntryId: 'm1' },
      { role: 'assistant', content: 'やあ', transcriptEntryId: 'm2' },
      { role: 'user', content: 'YouTubeまとめて', transcriptEntryId: 'm3' },
    ]);
  });

  it('skips error entries', () => {
    writeJsonl('sess2', [
      { id: 'm1', role: 'user', content: 'q1', createdAt: '2026-05-17T15:00:00Z' },
      { id: 'm2', role: 'error', content: 'LLM failed', createdAt: '2026-05-17T15:00:01Z' },
      {
        id: 'm3',
        role: 'assistant',
        content: { result: 'a1', sessionId: 'x' },
        createdAt: '2026-05-17T15:00:02Z',
      },
    ]);

    const restored = loadMessagesFromTranscript(workdir, 'sess2');
    expect(restored.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('accepts assistant content as plain string', () => {
    writeJsonl('sess3', [
      {
        id: 'm1',
        role: 'assistant',
        content: 'plain text response',
        createdAt: '2026-05-17T15:00:00Z',
      },
    ]);

    const restored = loadMessagesFromTranscript(workdir, 'sess3');
    expect(restored).toEqual([
      { role: 'assistant', content: 'plain text response', transcriptEntryId: 'm1' },
    ]);
  });

  it('skips entries with empty content', () => {
    writeJsonl('sess4', [
      { id: 'm1', role: 'user', content: '', createdAt: '2026-05-17T15:00:00Z' },
      {
        id: 'm2',
        role: 'assistant',
        content: { sessionId: 'x' },
        createdAt: '2026-05-17T15:00:01Z',
      },
      { id: 'm3', role: 'user', content: 'real', createdAt: '2026-05-17T15:00:02Z' },
    ]);

    const restored = loadMessagesFromTranscript(workdir, 'sess4');
    expect(restored).toEqual([{ role: 'user', content: 'real', transcriptEntryId: 'm3' }]);
  });

  it('does not include tool_calls or images in restored messages', () => {
    writeJsonl('sess5', [
      { id: 'm1', role: 'user', content: 'hi', createdAt: '2026-05-17T15:00:00Z' },
    ]);
    const restored = loadMessagesFromTranscript(workdir, 'sess5');
    expect(restored[0].toolCalls).toBeUndefined();
    expect(restored[0].images).toBeUndefined();
  });

  it('restores the latest checkpoint summary plus entries from its boundary', () => {
    writeJsonl('sess6', [
      { id: 'm1', role: 'user', content: 'old q', createdAt: '2026-05-17T15:00:00Z' },
      {
        id: 'm2',
        role: 'assistant',
        content: { result: 'old a' },
        createdAt: '2026-05-17T15:00:01Z',
      },
      { id: 'm3', role: 'user', content: 'kept q', createdAt: '2026-05-17T15:01:00Z' },
      {
        id: 'm4',
        role: 'assistant',
        content: { result: 'kept a' },
        createdAt: '2026-05-17T15:01:01Z',
      },
    ]);
    expect(
      logCompactionCheckpoint(workdir, 'sess6', {
        version: 1,
        summary: 'Goal: continue the kept task',
        firstKeptMessageId: 'm3',
        createdAt: '2026-09-17T00:00:00.000Z',
        estimatedTokensBefore: 40_000,
        estimatedTokensAfter: 12_000,
        messageCountBefore: 4,
        messageCountAfter: 3,
        trigger: 'tokens',
      })
    ).toBe(true);

    expect(loadMessagesFromTranscript(workdir, 'sess6')).toEqual([
      {
        role: 'user',
        content: '[Conversation checkpoint]\nGoal: continue the kept task',
      },
      { role: 'user', content: 'kept q', transcriptEntryId: 'm3' },
      { role: 'assistant', content: 'kept a', transcriptEntryId: 'm4' },
    ]);
  });
});

describe('local-llm runner: cache-aware session compaction', () => {
  function makeSession(
    messages: import('../src/local-llm/types.js').LLMMessage[]
  ): import('../src/local-llm/runner.js').Session {
    return {
      messages,
      updatedAt: Date.now(),
      activeToolNames: new Set(),
      recentToolCallSigs: [],
      recentToolLoopEntries: [],
      idempotentResultCache: new Map(),
    };
  }

  it('plans one batch at a user boundary without splitting a tool call/result group', () => {
    const messages = [
      { role: 'user' as const, content: 'old request '.repeat(40), transcriptEntryId: 'u1' },
      {
        role: 'assistant' as const,
        content: '',
        toolCalls: [{ id: 't1', name: 'read', arguments: { path: '/tmp/a' } }],
      },
      { role: 'tool' as const, content: 'old result '.repeat(80), toolCallId: 't1' },
      { role: 'assistant' as const, content: 'old answer '.repeat(20) },
      { role: 'user' as const, content: 'current request', transcriptEntryId: 'u2' },
    ];
    const budget = {
      ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '1000' } as NodeJS.ProcessEnv),
      compactionThresholdTokens: 10,
      compactionKeepTokens: 20,
      contextKeepLast: 1,
      maxSessionMessages: 100,
    };

    const plan = planSessionCompaction(messages, budget);

    expect(plan?.prefix.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(plan?.tail).toEqual([messages[4]]);
    expect(plan?.firstKeptMessageId).toBe('u2');
  });

  it('uses the message-count fallback even when the token tail would cover all history', () => {
    const messages: import('../src/local-llm/types.js').LLMMessage[] = [];
    for (let turn = 1; turn <= 30; turn++) {
      messages.push({ role: 'user', content: 'q', transcriptEntryId: `u${turn}` });
      messages.push({ role: 'assistant', content: 'a' });
    }
    const budget = {
      ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '131072' } as NodeJS.ProcessEnv),
      maxSessionMessages: 50,
      contextKeepLast: 10,
    };

    const plan = planSessionCompaction(messages, budget);

    expect(plan?.trigger).toBe('messages');
    expect(plan?.prefix).toHaveLength(50);
    expect(plan?.tail).toHaveLength(10);
    expect(plan?.firstKeptMessageId).toBe('u26');
  });

  it('estimates vision input by image count instead of encoded base64 length', () => {
    const messages: import('../src/local-llm/types.js').LLMMessage[] = [];
    for (let turn = 1; turn <= 8; turn++) {
      messages.push({
        role: 'user',
        content: 'screen',
        images: [{ base64: 'x'.repeat(200_000), mimeType: 'image/jpeg' }],
        transcriptEntryId: `u${turn}`,
      });
      messages.push({ role: 'assistant', content: 'short reply' });
    }
    const budget = loadContextBudget({ LOCAL_LLM_NUM_CTX: '131072' } as NodeJS.ProcessEnv);

    expect(planSessionCompaction(messages, budget)).toBeNull();

    for (let turn = 9; turn <= 20; turn++) {
      messages.push({
        role: 'user',
        content: 'screen',
        images: [{ base64: 'x'.repeat(200_000), mimeType: 'image/jpeg' }],
        transcriptEntryId: `u${turn}`,
      });
      messages.push({ role: 'assistant', content: 'short reply' });
    }
    expect(planSessionCompaction(messages, budget)?.trigger).toBe('tokens');
  });

  it('compacts atomically and removes images only from the summary request', async () => {
    const messages = [
      {
        role: 'user' as const,
        content: 'old image request '.repeat(30),
        images: [{ base64: 'secret-base64', mimeType: 'image/png' }],
        transcriptEntryId: 'u1',
      },
      { role: 'assistant' as const, content: 'old answer '.repeat(40) },
      { role: 'user' as const, content: 'latest request', transcriptEntryId: 'u2' },
    ];
    const session = makeSession(messages);
    const budget = {
      ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '1000' } as NodeJS.ProcessEnv),
      compactionThresholdTokens: 10,
      compactionKeepTokens: 20,
      contextKeepLast: 1,
      maxSessionMessages: 100,
    };
    const persisted: unknown[] = [];

    const result = await compactSessionWithCheckpoint(session, budget, {
      summarize: async (summaryMessages) => {
        expect(summaryMessages[0].images).toBeUndefined();
        expect(summaryMessages[0].content).toContain('[image omitted from checkpoint]');
        return 'Goal: answer the latest request';
      },
      persist: (checkpoint) => {
        persisted.push(checkpoint);
        return true;
      },
      now: 1000,
    });

    expect(result.status).toBe('compacted');
    expect(session.messages).toEqual([
      {
        role: 'user',
        content: '[Conversation checkpoint]\nGoal: answer the latest request',
      },
      messages[2],
    ]);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({ firstKeptMessageId: 'u2' });
  });

  it('keeps the original history and applies cooldown when summarization fails', async () => {
    const messages = [
      { role: 'user' as const, content: 'old '.repeat(100), transcriptEntryId: 'u1' },
      { role: 'assistant' as const, content: 'answer '.repeat(100) },
      { role: 'user' as const, content: 'latest', transcriptEntryId: 'u2' },
    ];
    const session = makeSession(messages);
    const original = structuredClone(messages);
    const budget = {
      ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '1000' } as NodeJS.ProcessEnv),
      compactionThresholdTokens: 10,
      compactionKeepTokens: 20,
      compactionCooldownMs: 60_000,
      contextKeepLast: 1,
      maxSessionMessages: 100,
    };
    let calls = 0;

    const first = await compactSessionWithCheckpoint(session, budget, {
      summarize: async () => {
        calls += 1;
        throw new Error('summary unavailable');
      },
      persist: () => true,
      now: 1000,
    });
    const second = await compactSessionWithCheckpoint(session, budget, {
      summarize: async () => {
        calls += 1;
        return 'should not run';
      },
      persist: () => true,
      now: 2000,
    });

    expect(first.status).toBe('failed');
    expect(second.status).toBe('cooldown');
    expect(calls).toBe(1);
    expect(session.messages).toEqual(original);
  });

  it('does not persist a checkpoint containing DeepSeek tool-call markup', async () => {
    const messages = [
      { role: 'user' as const, content: 'old '.repeat(100), transcriptEntryId: 'u1' },
      { role: 'assistant' as const, content: 'answer '.repeat(100) },
      { role: 'user' as const, content: 'latest', transcriptEntryId: 'u2' },
    ];
    const budget = {
      ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '1000' } as NodeJS.ProcessEnv),
      compactionThresholdTokens: 10,
      compactionKeepTokens: 20,
      contextKeepLast: 1,
      maxSessionMessages: 100,
    };
    for (const summary of [
      '<｜DSML｜ calls>\n<｜DSML｜ invoke name="exec">x</｜DSML｜ invoke>\n</｜DSML｜ calls>',
      '｜DSML｜ parameter name="command">ls',
      '｜parameter name="path">/etc/hostname',
      '<｜tool_calls><｜invoke name="read">x</｜invoke></｜tool_calls>',
    ]) {
      const session = makeSession(structuredClone(messages));
      const persist = vi.fn(() => true);
      const result = await compactSessionWithCheckpoint(session, budget, {
        summarize: async () => summary,
        persist,
        now: 1000,
      });
      expect(result.status).toBe('failed');
      expect(persist).not.toHaveBeenCalled();
      expect(session.messages).toEqual(messages);
    }
  });

  it('keeps the original history when checkpoint persistence fails', async () => {
    const messages = [
      { role: 'user' as const, content: 'old '.repeat(100), transcriptEntryId: 'u1' },
      { role: 'assistant' as const, content: 'answer '.repeat(100) },
      { role: 'user' as const, content: 'latest', transcriptEntryId: 'u2' },
    ];
    const session = makeSession(messages);
    const original = structuredClone(messages);
    const budget = {
      ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '1000' } as NodeJS.ProcessEnv),
      compactionThresholdTokens: 10,
      compactionKeepTokens: 20,
      contextKeepLast: 1,
      maxSessionMessages: 100,
    };

    const result = await compactSessionWithCheckpoint(session, budget, {
      summarize: async () => 'summary that must not be installed',
      persist: () => false,
      now: 1000,
    });

    expect(result.status).toBe('failed');
    expect(result.error).toContain('persist');
    expect(session.messages).toEqual(original);
  });

  it('leaves several image turns of headroom after each compaction', async () => {
    const budget = loadContextBudget({ LOCAL_LLM_NUM_CTX: '40960' });
    const session = makeSession([]);
    const compactedAt: number[] = [];
    for (let turn = 1; turn <= 60; turn++) {
      session.messages.push({
        role: 'user',
        content: 'screen context '.repeat(75),
        images: [{ base64: 'image', mimeType: 'image/jpeg' }],
        transcriptEntryId: `u${turn}`,
      });
      const previousPrefix = session.messages[0];
      const result = await compactSessionWithCheckpoint(session, budget, {
        summarize: async () => 'Game progress and relevant facts. '.repeat(10),
        persist: () => true,
        now: turn * 1000,
      });
      if (result.status === 'compacted') {
        compactedAt.push(turn);
        expect(result.checkpoint!.estimatedTokensAfter).toBeLessThan(4096);
        expect(session.messages.filter((message) => message.images)).toHaveLength(1);
      } else {
        expect(result.status).toBe('skipped');
        expect(session.messages[0]).toBe(previousPrefix);
      }
      expect(session.messages.at(-1)?.transcriptEntryId).toBe(`u${turn}`);
      session.messages.push({ role: 'assistant', content: 'reply '.repeat(15) });
    }
    expect(compactedAt.length).toBeGreaterThan(1);
    expect(compactedAt.length).toBeLessThanOrEqual(15);
    for (let i = 1; i < compactedAt.length; i++) {
      expect(compactedAt[i] - compactedAt[i - 1]).toBeGreaterThanOrEqual(4);
    }
  });

  it('keeps an oversized latest turn intact without re-summarizing a checkpoint alone', async () => {
    const budget = loadContextBudget({ LOCAL_LLM_NUM_CTX: '40960' });
    const latest = {
      role: 'user' as const,
      content: 'x'.repeat(50000),
      transcriptEntryId: 'latest',
    };
    const session = makeSession([
      { role: 'user', content: 'old conversation', transcriptEntryId: 'old' },
      { role: 'assistant', content: 'old answer' },
      latest,
    ]);
    let summaries = 0;
    const options = {
      summarize: async () => {
        summaries++;
        return 'Prior facts';
      },
      persist: () => true,
    };
    expect((await compactSessionWithCheckpoint(session, budget, options)).status).toBe('compacted');
    expect(session.messages.at(-1)).toBe(latest);
    expect((await compactSessionWithCheckpoint(session, budget, options)).status).toBe('skipped');
    expect(summaries).toBe(1);
  });

  it('applies the token budget even for message-count compaction with tools', () => {
    const budget = { ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '40960' }), maxSessionMessages: 4 };
    const messages: import('../src/local-llm/types.js').LLMMessage[] = [
      { role: 'user', content: 'old', transcriptEntryId: 'old' },
      { role: 'assistant', content: 'x'.repeat(15000) },
      { role: 'user', content: 'current', transcriptEntryId: 'current' },
      { role: 'assistant', content: '', toolCalls: [{ id: 't', name: 'read', arguments: {} }] },
      { role: 'tool', content: 'result', toolCallId: 't' },
    ];
    const plan = planSessionCompaction(messages, budget);
    expect(plan?.trigger).toBe('messages');
    expect(plan?.tail).toEqual(messages.slice(2));
  });

  it('does not rewrite a growing 60-turn prefix below the compaction threshold', () => {
    const messages: import('../src/local-llm/types.js').LLMMessage[] = [];
    const budget = {
      ...loadContextBudget({ LOCAL_LLM_NUM_CTX: '131072' } as NodeJS.ProcessEnv),
      maxSessionMessages: 200,
      contextMaxChars: 1_000_000,
    };

    for (let turn = 1; turn <= 60; turn++) {
      messages.push({
        role: 'user',
        content: `question ${turn}`,
        transcriptEntryId: `u${turn}`,
      });
      messages.push({ role: 'assistant', content: `answer ${turn}` });
      expect(planSessionCompaction(messages, budget)).toBeNull();
    }

    expect(messages[0]).toEqual({
      role: 'user',
      content: 'question 1',
      transcriptEntryId: 'u1',
    });
  });
});

describe('local-llm runner: idempotent tool cache', () => {
  function makeSession(): import('../src/local-llm/runner.js').Session {
    return {
      messages: [],
      updatedAt: Date.now(),
      activeToolNames: new Set(),
      recentToolCallSigs: [],
      idempotentResultCache: new Map(),
    };
  }

  describe('isIdempotentToolCall', () => {
    it('does not cache wc -c command', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'echo "test" | wc -c' })).toBe(false);
    });

    it('does not cache base64 encode', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'echo "test" | base64' })).toBe(false);
    });

    it('does not cache sha256sum and md5sum', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'echo "test" | sha256sum' })).toBe(false);
      expect(isIdempotentToolCall('exec', { command: 'echo "test" | md5sum' })).toBe(false);
    });

    it('does not cache python urllib.parse.quote', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(
        isIdempotentToolCall('exec', {
          command: `python3 -c "import urllib.parse; print(urllib.parse.quote('test'))"`,
        })
      ).toBe(false);
    });

    it('does not cache python hashlib usage', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(
        isIdempotentToolCall('exec', {
          command: `python3 -c "import hashlib; print(hashlib.md5(b'x').hexdigest())"`,
        })
      ).toBe(false);
    });

    it('does not cache script field (bash tool)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('bash', { script: 'echo "x" | wc -c' })).toBe(false);
    });

    it('does not cache code field (python tool)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(
        isIdempotentToolCall('python', {
          code: `import hashlib\nprint(hashlib.md5(b'x').hexdigest())`,
        })
      ).toBe(false);
    });

    it('returns false for git push (side effect)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'git push origin main' })).toBe(false);
    });

    it('returns false for curl (network)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'curl https://example.com' })).toBe(false);
    });

    it('returns false for redirect to file (>)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'echo "test" > /tmp/file' })).toBe(false);
    });

    it('returns false for append to file (>>)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'echo "test" >> /tmp/file' })).toBe(false);
    });

    it('returns false for rm', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'rm /tmp/foo' })).toBe(false);
    });

    it('returns false for docker', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'docker compose up -d' })).toBe(false);
    });

    it('returns false for empty/null/non-object args', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', {})).toBe(false);
      expect(isIdempotentToolCall('exec', null)).toBe(false);
      expect(isIdempotentToolCall('exec', 'string')).toBe(false);
      expect(isIdempotentToolCall('exec', undefined)).toBe(false);
    });

    it('returns false for unrelated command (no idempotent pattern)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      expect(isIdempotentToolCall('exec', { command: 'ls -la /tmp' })).toBe(false);
    });

    it('prioritizes side-effect over idempotent pattern (mixed)', async () => {
      const { isIdempotentToolCall } = await import('../src/local-llm/runner.js');
      // wc -c は冪等パターンだが、>> redirect 混じりなので副作用優先で false
      expect(
        isIdempotentToolCall('exec', { command: 'echo "test" | wc -c >> /tmp/count.log' })
      ).toBe(false);
    });
  });

  describe('cacheIdempotentResult / getCachedIdempotentResult', () => {
    it('returns undefined on cache miss', async () => {
      const { getCachedIdempotentResult } = await import('../src/local-llm/runner.js');
      const session = makeSession();
      expect(getCachedIdempotentResult(session, 'unknown::{}')).toBeUndefined();
    });

    it('stores and retrieves result by signature', async () => {
      const { cacheIdempotentResult, getCachedIdempotentResult, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const sig = toolCallSignature('exec', { command: 'echo "x" | wc -c' });
      cacheIdempotentResult(session, sig, '2\n');
      expect(getCachedIdempotentResult(session, sig)).toBe('2\n');
    });

    it('evicts oldest entry (FIFO) when cache exceeds limit (32)', async () => {
      const { cacheIdempotentResult, getCachedIdempotentResult, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      for (let i = 0; i < 33; i++) {
        const sig = toolCallSignature('exec', { command: `echo "${i}" | wc -c` });
        cacheIdempotentResult(session, sig, `out${i}`);
      }
      const firstSig = toolCallSignature('exec', { command: 'echo "0" | wc -c' });
      expect(getCachedIdempotentResult(session, firstSig)).toBeUndefined();
      const lastSig = toolCallSignature('exec', { command: 'echo "32" | wc -c' });
      expect(getCachedIdempotentResult(session, lastSig)).toBe('out32');
    });

    it('handles missing idempotentResultCache (backward compat for restored sessions)', async () => {
      const { cacheIdempotentResult, getCachedIdempotentResult } =
        await import('../src/local-llm/runner.js');
      const session = {
        messages: [],
        updatedAt: Date.now(),
        activeToolNames: new Set(),
        recentToolCallSigs: [],
        recentToolLoopEntries: [],
        idempotentResultCache: undefined as unknown as Map<string, string>,
      } as import('../src/local-llm/runner.js').Session;
      expect(getCachedIdempotentResult(session, 'sig')).toBeUndefined();
      cacheIdempotentResult(session, 'sig', 'out');
      expect(getCachedIdempotentResult(session, 'sig')).toBe('out');
    });
  });
});

describe('local-llm runner: normalized signature + similarity loop detection (PR-A)', () => {
  function makeSession(): import('../src/local-llm/runner.js').Session {
    return {
      messages: [],
      updatedAt: Date.now(),
      activeToolNames: new Set(),
      recentToolCallSigs: [],
      recentToolLoopEntries: [],
      idempotentResultCache: new Map(),
    };
  }

  describe('normalizeSignature', () => {
    it('lowercases the input', async () => {
      const { normalizeSignature } = await import('../src/local-llm/runner.js');
      expect(normalizeSignature('Tool_search::{"query":"ArXiv"}')).toBe('tool search query arxiv');
    });

    it('replaces digits with n (integers and decimals)', async () => {
      const { normalizeSignature } = await import('../src/local-llm/runner.js');
      expect(normalizeSignature('search::{"k":42,"r":3.14}')).toBe('search k n r n');
    });

    it('collapses ASCII punctuation to spaces and compresses whitespace', async () => {
      const { normalizeSignature } = await import('../src/local-llm/runner.js');
      expect(normalizeSignature('a,b,,c   d')).toBe('a b c d');
    });

    it('keeps non-ASCII characters as-is', async () => {
      const { normalizeSignature } = await import('../src/local-llm/runner.js');
      expect(normalizeSignature('検索::"arxiv 論文"')).toContain('arxiv 論文');
      expect(normalizeSignature('検索::"arxiv 論文"')).toContain('検索');
    });

    it('returns empty string for empty input', async () => {
      const { normalizeSignature } = await import('../src/local-llm/runner.js');
      expect(normalizeSignature('')).toBe('');
    });
  });

  describe('trigrams', () => {
    it('returns trigram set with space padding', async () => {
      const { trigrams } = await import('../src/local-llm/runner.js');
      const grams = trigrams('abc');
      // padded ' abc ', trigrams: ' ab', 'abc', 'bc '
      expect(grams.has(' ab')).toBe(true);
      expect(grams.has('abc')).toBe(true);
      expect(grams.has('bc ')).toBe(true);
    });

    it('returns empty Set for empty string', async () => {
      const { trigrams } = await import('../src/local-llm/runner.js');
      expect(trigrams('').size).toBe(0);
    });

    it('handles single character', async () => {
      const { trigrams } = await import('../src/local-llm/runner.js');
      // padded ' a ', single trigram ' a '
      expect(trigrams('a').size).toBeGreaterThanOrEqual(1);
    });
  });

  describe('jaccardSimilarity', () => {
    it('returns 1 for identical strings', async () => {
      const { jaccardSimilarity } = await import('../src/local-llm/runner.js');
      expect(jaccardSimilarity('hello world', 'hello world')).toBe(1);
    });

    it('returns 1 for both empty strings', async () => {
      const { jaccardSimilarity } = await import('../src/local-llm/runner.js');
      expect(jaccardSimilarity('', '')).toBe(1);
    });

    it('returns high similarity for near-duplicate strings', async () => {
      const { jaccardSimilarity } = await import('../src/local-llm/runner.js');
      const sim = jaccardSimilarity(
        'tool_search query arxiv paper',
        'tool_search query arxiv papers'
      );
      expect(sim).toBeGreaterThan(0.8);
    });

    it('returns low similarity for unrelated strings', async () => {
      const { jaccardSimilarity } = await import('../src/local-llm/runner.js');
      const sim = jaccardSimilarity('abcdef', 'xyzwvu');
      expect(sim).toBeLessThan(0.2);
    });

    it('is symmetric', async () => {
      const { jaccardSimilarity } = await import('../src/local-llm/runner.js');
      const a = 'foo bar baz';
      const b = 'foo bar qux';
      expect(jaccardSimilarity(a, b)).toBe(jaccardSimilarity(b, a));
    });
  });

  describe('countSimilarMatches', () => {
    it('counts entries meeting the threshold', async () => {
      const { countSimilarMatches } = await import('../src/local-llm/runner.js');
      const sigs = [
        'tool search query arxiv paper',
        'tool search query arxiv papers',
        'tool search query arxiv articles',
        'unrelated stuff foo bar',
      ];
      const target = 'tool search query arxiv paper';
      const count = countSimilarMatches(sigs, target, 0.6);
      // First 3 should match (arxiv variants), unrelated should not
      expect(count).toBeGreaterThanOrEqual(3);
    });

    it('returns 0 when no entries meet the threshold', async () => {
      const { countSimilarMatches } = await import('../src/local-llm/runner.js');
      expect(countSimilarMatches(['abc', 'def'], 'xyz', 0.9)).toBe(0);
    });

    it('uses default threshold (0.85) when omitted', async () => {
      const { countSimilarMatches } = await import('../src/local-llm/runner.js');
      const sigs = ['hello world', 'hello world'];
      expect(countSimilarMatches(sigs, 'hello world')).toBe(2);
    });
  });

  describe('recordToolCallAndDetectLoop', () => {
    it('returns kind=none for the first call', async () => {
      const { recordToolCallAndDetectLoop, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const sig = toolCallSignature('exec', { command: 'ls' });
      expect(recordToolCallAndDetectLoop(session, sig).kind).toBe('none');
    });

    it('detects exact loop after 3 identical calls', async () => {
      const { recordToolCallAndDetectLoop, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const sig = toolCallSignature('tool_search', { query: 'arxiv' });
      const r1 = recordToolCallAndDetectLoop(session, sig);
      const r2 = recordToolCallAndDetectLoop(session, sig);
      const r3 = recordToolCallAndDetectLoop(session, sig);
      expect(r1.kind).toBe('none');
      expect(r2.kind).toBe('none');
      expect(r3.kind).toBe('exact');
      expect(r3.repeats).toBe(3);
    });

    it('detects similar loop with near-duplicate args (3rd call)', async () => {
      const { recordToolCallAndDetectLoop, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      // 3 different but very similar queries (Jaccard >= 0.85 each pair)
      const s1 = toolCallSignature('tool_search', { query: 'arxiv recent papers' });
      const s2 = toolCallSignature('tool_search', { query: 'arxiv recent papers!' });
      const s3 = toolCallSignature('tool_search', { query: 'arxiv recent paper' });
      const r1 = recordToolCallAndDetectLoop(session, s1);
      recordToolCallAndDetectLoop(session, s2);
      const r3 = recordToolCallAndDetectLoop(session, s3);
      expect(r1.kind).toBe('none');
      // r2 may or may not fire similar (depends on threshold). 3rd should fire.
      expect(r3.kind).toBe('similar');
      expect(r3.repeats ?? 0).toBeGreaterThanOrEqual(3);
    });

    it('does not fire similar for unrelated calls', async () => {
      const { recordToolCallAndDetectLoop, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const calls = [
        toolCallSignature('exec', { command: 'ls -la' }),
        toolCallSignature('read', { path: '/foo' }),
        toolCallSignature('write', { path: '/bar', content: 'xyz' }),
      ];
      for (const sig of calls) {
        expect(recordToolCallAndDetectLoop(session, sig).kind).toBe('none');
      }
    });

    it('exact detection takes precedence over similar', async () => {
      const { recordToolCallAndDetectLoop, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const sig = toolCallSignature('exec', { command: 'echo test | wc -c' });
      recordToolCallAndDetectLoop(session, sig);
      recordToolCallAndDetectLoop(session, sig);
      const r3 = recordToolCallAndDetectLoop(session, sig);
      expect(r3.kind).toBe('exact');
    });

    it('returns boolean true via recordToolCallAndCheckLoop wrapper on either kind', async () => {
      const { recordToolCallAndCheckLoop, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const sig = toolCallSignature('tool_search', { query: 'foo' });
      recordToolCallAndCheckLoop(session, sig);
      recordToolCallAndCheckLoop(session, sig);
      expect(recordToolCallAndCheckLoop(session, sig)).toBe(true);
    });

    it('starts a fresh loop window after a successful file mutation', async () => {
      const { recordToolCallAndDetectLoop, resetToolLoopHistoryAfterMutation, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const testSig = toolCallSignature('exec', { command: 'npm test' });

      recordToolCallAndDetectLoop(session, testSig);
      recordToolCallAndDetectLoop(session, testSig);
      resetToolLoopHistoryAfterMutation(session, 'edit');

      expect(recordToolCallAndDetectLoop(session, testSig).kind).toBe('none');
      expect(session.recentToolCallSigs).toEqual([testSig]);
      expect(session.recentToolLoopEntries).toHaveLength(1);
    });

    it('does not reset the loop window after a read-only tool', async () => {
      const { recordToolCallAndDetectLoop, resetToolLoopHistoryAfterMutation, toolCallSignature } =
        await import('../src/local-llm/runner.js');
      const session = makeSession();
      const sig = toolCallSignature('exec', { command: 'npm test' });

      recordToolCallAndDetectLoop(session, sig);
      recordToolCallAndDetectLoop(session, sig);
      resetToolLoopHistoryAfterMutation(session, 'read');

      expect(recordToolCallAndDetectLoop(session, sig).kind).toBe('exact');
    });
  });
});

describe('local-llm runner: compactOldToolResults (Prune)', () => {
  function makeSessionWith(
    messages: Array<Record<string, unknown>>
  ): import('../src/local-llm/runner.js').Session {
    return {
      messages: messages as never,
      updatedAt: Date.now(),
      activeToolNames: new Set(),
      recentToolCallSigs: [],
      recentToolLoopEntries: [],
      idempotentResultCache: new Map(),
    };
  }

  const bigBody = (n: number, fill: string = 'x') => fill.repeat(n);

  it('returns 0 compacted when message count <= recentKeepCount', async () => {
    const { compactOldToolResults } = await import('../src/local-llm/runner.js');
    const session = makeSessionWith([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'yo' },
    ]);
    const result = compactOldToolResults(session, 10);
    expect(result.compactedCount).toBe(0);
    expect(result.bytesReclaimed).toBe(0);
  });

  it('preserves recent N tool results (within recentKeepCount)', async () => {
    const { compactOldToolResults } = await import('../src/local-llm/runner.js');
    // 直近 2 件は保護、それ以前の tool 結果のみ圧縮対象
    const session = makeSessionWith([
      { role: 'user', content: 'q1' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 't1', name: 'exec', arguments: { command: 'ls' } }],
      },
      { role: 'tool', content: bigBody(1000), toolCallId: 't1' }, // 古い、圧縮対象
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'q2' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 't2', name: 'exec', arguments: { command: 'pwd' } }],
      },
      { role: 'tool', content: bigBody(1000), toolCallId: 't2' }, // 直近、保護
    ]);
    const result = compactOldToolResults(session, 2);
    expect(result.compactedCount).toBe(1);
    expect((session.messages[2] as { content: string }).content).toContain('[exec]');
    expect((session.messages[2] as { content: string }).content).toContain('pruned from old turn');
    expect((session.messages[6] as { content: string }).content.length).toBe(1000); // 直近保護
  });

  it('skips tool results shorter than 200 chars (already cheap)', async () => {
    const { compactOldToolResults } = await import('../src/local-llm/runner.js');
    const session = makeSessionWith([
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 't1', name: 'exec', arguments: { command: 'echo' } }],
      },
      { role: 'tool', content: 'short result', toolCallId: 't1' }, // 短い、スキップ
      { role: 'user', content: 'q2' },
      { role: 'user', content: 'q3' },
      { role: 'user', content: 'q4' },
      { role: 'user', content: 'q5' },
      { role: 'user', content: 'q6' },
      { role: 'user', content: 'q7' },
      { role: 'user', content: 'q8' },
      { role: 'user', content: 'q9' },
      { role: 'user', content: 'q10' },
      { role: 'user', content: 'q11' },
    ]);
    const result = compactOldToolResults(session, 2);
    expect(result.compactedCount).toBe(0); // 短すぎてスキップ
    expect((session.messages[1] as { content: string }).content).toBe('short result');
  });

  it('dedups same-path read tool results, keeping the latest', async () => {
    const { compactOldToolResults } = await import('../src/local-llm/runner.js');
    const path = '/tmp/foo.md';
    const session = makeSessionWith([
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'r1', name: 'read', arguments: { path } }],
      },
      { role: 'tool', content: bigBody(1500, 'a'), toolCallId: 'r1' }, // 1 回目、deduped 候補
      { role: 'user', content: 'reread' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'r2', name: 'read', arguments: { path } }],
      },
      { role: 'tool', content: bigBody(1500, 'b'), toolCallId: 'r2' }, // 2 回目、最新 (古い範囲内ならこっちが残る)
      // 直近 2 件保護で oldIndexEnd = 7 - 2 = 5、index 5 以降は保護
      { role: 'user', content: 'q3' },
      { role: 'assistant', content: 'done' },
    ]);
    const result = compactOldToolResults(session, 2);
    // r1 は deduped、r2 は古い範囲内の最新なので [read] (M chars, pruned from old turn) になる
    expect(result.compactedCount).toBe(2);
    expect((session.messages[1] as { content: string }).content).toContain('deduped');
    expect((session.messages[1] as { content: string }).content).toContain(path);
    expect((session.messages[4] as { content: string }).content).toContain('[read]');
    expect((session.messages[4] as { content: string }).content).toContain('pruned from old turn');
  });

  it('is idempotent (already pruned messages are skipped on second pass)', async () => {
    const { compactOldToolResults } = await import('../src/local-llm/runner.js');
    const session = makeSessionWith([
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 't1', name: 'exec', arguments: { command: 'ls' } }],
      },
      { role: 'tool', content: bigBody(500), toolCallId: 't1' },
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'user', content: 'c' },
    ]);
    const first = compactOldToolResults(session, 2);
    expect(first.compactedCount).toBe(1);
    const firstContent = (session.messages[1] as { content: string }).content;
    const second = compactOldToolResults(session, 2);
    expect(second.compactedCount).toBe(0); // 既に pruned、再度スキップ
    expect((session.messages[1] as { content: string }).content).toBe(firstContent);
  });

  it('handles tool message without toolCallId gracefully', async () => {
    const { compactOldToolResults } = await import('../src/local-llm/runner.js');
    const session = makeSessionWith([
      { role: 'tool', content: bigBody(1000) }, // toolCallId なし
      { role: 'user', content: 'q1' },
      { role: 'user', content: 'q2' },
      { role: 'user', content: 'q3' },
    ]);
    const result = compactOldToolResults(session, 2);
    expect(result.compactedCount).toBe(1);
    expect((session.messages[0] as { content: string }).content).toContain('[tool]');
  });
});

describe('non-streaming path drift strip (executeAgentLoop / run)', () => {
  // scheduler / slash 経路は run() = 非ストリーミングループ (executeAgentLoop) を通る。
  // このループは drift strip を持たず、`<|channel>thought<channel|>` 等の擬似テキストが
  // 出力に漏れていた。executeStreamLoop と対称に finalizeNonStreamContent で
  // strip するようにした回帰テスト。
  let workdir: string;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'xangi-drift-'));
    mkdirSync(join(workdir, 'logs', 'sessions'), { recursive: true });
    process.env.LOCAL_LLM_MODE = 'chat'; // enableTools=false → 単発 chat 経路
  });

  afterEach(() => {
    delete process.env.LOCAL_LLM_MODE;
    rmSync(workdir, { recursive: true, force: true });
  });

  function makeRunnerReturning(content: string): LocalLlmRunner {
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    // 実ネットワークを使わず固定応答を返す mock に差し替える
    (runner as unknown as { llm: { chat: () => Promise<unknown> } }).llm = {
      chat: async () => ({
        content,
        finishReason: 'stop',
        toolCalls: [],
      }),
    };
    return runner;
  }

  it('strips Harmony channel drift leaked on the non-streaming path', async () => {
    const drift = '<|channel>thought\n<channel|>今日の予定を確認したにゃ🐾\n\n📅 予定はXX';
    const runner = makeRunnerReturning(drift);
    const { result } = await runner.run('予定教えて', { sessionId: 's1', channelId: 'c1' });
    expect(result).not.toContain('<|channel>');
    expect(result).not.toContain('<channel|>');
    expect(result).toContain('今日の予定を確認したにゃ');
  });

  it('replaces drift-only output with friendly fallback (not empty → no misleading ✅)', async () => {
    const runner = makeRunnerReturning('<|channel>thought\n<channel|>');
    const { result } = await runner.run('q', { sessionId: 's2', channelId: 'c2' });
    expect(result).toBe(FRIENDLY_FALLBACK_MESSAGE);
    expect(result.trim().length).toBeGreaterThan(0);
  });

  it('does not return DeepSeek DSML to the user in chat mode', async () => {
    const runner = makeRunnerReturning(
      '<｜DSML｜ calls><｜DSML｜ invoke name="exec">x</｜DSML｜ invoke></｜DSML｜ calls>'
    );
    const { result } = await runner.run('q', { sessionId: 'dsml', channelId: 'dsml' });
    expect(result).toBe(FRIENDLY_FALLBACK_MESSAGE);
  });

  it('leaves clean content untouched', async () => {
    const runner = makeRunnerReturning('明日は晴れ、最高25℃だよ');
    const { result } = await runner.run('天気は？', { sessionId: 's3', channelId: 'c3' });
    expect(result).toBe('明日は晴れ、最高25℃だよ');
  });
});

describe('LocalLlmRunner token usage', () => {
  let workdir: string;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'xangi-token-usage-'));
    vi.stubEnv('LOCAL_LLM_MODE', 'chat');
    vi.stubEnv('LOCAL_LLM_THINKING', 'false');
    vi.stubEnv('LOCAL_LLM_BASE_URL', 'http://localhost:8001');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(workdir, { recursive: true, force: true });
  });

  function run(streaming = true) {
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const options = {
      channelId: 'usage',
      appSessionId: 'usage',
      localLlmMode: 'chat' as const,
    };
    return streaming ? runner.runStream('q', {}, options) : runner.run('q', options);
  }

  function recordedUsage() {
    const response = readSessionMessages(workdir, 'usage').find(
      (entry) => entry.role === 'assistant'
    );
    return (response?.content as { usage?: unknown } | undefined)?.usage;
  }

  it.each([
    {
      provider: 'OpenAI-compatible',
      port: 8001,
      endpoint: '/v1/chat/completions',
      payload: {
        choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 12,
          prompt_tokens_details: { cached_tokens: 80 },
        },
      },
      expected: { inputTokens: 120, cachedInputTokens: 80, outputTokens: 12 },
    },
    {
      provider: 'Ollama',
      port: 11434,
      endpoint: '/api/chat',
      payload: { message: { content: 'answer' }, prompt_eval_count: 12, eval_count: 0 },
      expected: { inputTokens: 12, outputTokens: 0 },
    },
    {
      provider: 'OpenAI-compatible with incomplete counts',
      port: 8001,
      endpoint: '/v1/chat/completions',
      payload: {
        choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120 },
      },
      expected: undefined,
    },
    {
      provider: 'Ollama without counts',
      port: 11434,
      endpoint: '/api/chat',
      payload: { message: { content: 'answer' } },
      expected: undefined,
    },
  ])(
    'records non-streaming usage from $provider',
    async ({ port, endpoint, payload, expected }) => {
      const baseUrl = `http://localhost:${port}`;
      vi.stubEnv('LOCAL_LLM_BASE_URL', baseUrl);
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(payload));

      const result = await run(false);

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe(baseUrl + endpoint);
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ stream: false });
      expect(result.result).toBe('answer');
      expect(result.usage).toEqual(expected);
      expect(recordedUsage()).toEqual(expected);
    }
  );

  it('persists OpenAI-compatible usage from the final SSE event', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          'data: {"choices":[{"delta":{"content":"answer"}}],"usage":null}\n\n' +
            'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":12,"prompt_tokens_details":{"cached_tokens":80}}}\n\n' +
            'data: [DONE]\n\n'
        )
      );

    const result = await run();

    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
      stream_options: { include_usage: true },
    });
    expect(result.result).toBe('answer');
    expect(result.usage).toEqual({ inputTokens: 120, cachedInputTokens: 80, outputTokens: 12 });
    expect(recordedUsage()).toEqual(result.usage);
  });

  it('persists Ollama usage from the final NDJSON object without a trailing newline', async () => {
    vi.stubEnv('LOCAL_LLM_BASE_URL', 'http://localhost:11434');
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          '{"message":{"content":"answer"},"done":false}\n' +
            '{"done":true,"prompt_eval_count":12,"eval_count":4}'
        )
      );

    const result = await run();

    expect(fetch.mock.calls[0][0]).toBe('http://localhost:11434/api/chat');
    expect(result.result).toBe('answer');
    expect(recordedUsage()).toEqual({ inputTokens: 12, outputTokens: 4 });
  });

  it('keeps usage unmeasured when an older server rejects the option and omits counts', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Unknown field: stream_options', { status: 400 }))
      .mockResolvedValueOnce(
        new Response('data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: [DONE]\n\n')
      );

    const result = await run();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).not.toHaveProperty('stream_options');
    expect(result.result).toBe('answer');
    expect(result.usage).toBeUndefined();
    expect(recordedUsage()).toBeUndefined();
  });

  it('adds usage from the empty stream and the non-streaming fallback once each', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response('data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":0}}\n\n')
      )
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        })
      );

    const result = await run();

    expect(result.result).toBe('answer');
    expect(recordedUsage()).toEqual({ inputTokens: 20, outputTokens: 2 });
  });

  it('omits the turn total when the stream lacked usage but its fallback reported counts', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('data: [DONE]\n\n'))
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        })
      );

    const result = await run();

    expect(result.result).toBe('answer');
    expect(result.usage).toBeUndefined();
    expect(recordedUsage()).toBeUndefined();
  });
});

describe('streaming drift-dropped-to-empty recovery (executeStreamLoop / runStream)', () => {
  // StreamingDriftBuffer が最終応答の strict drift を stream 途中で drop すると fullText が
  // 空になり、containsPseudoToolCall も false になるため rescue ループも fallback も発火せず、
  // 呼び出し側の空応答 fallback（誤った成功マーク）に落ちていた。
  // drift drop を下流に伝え、(1) plain text 再生成を促す (2) 最終的に空なら友好的 fallback。
  let workdir: string;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'xangi-streamdrift-'));
    mkdirSync(join(workdir, 'logs', 'sessions'), { recursive: true });
    delete process.env.LOCAL_LLM_MODE; // 既定: enableTools=true → tool ループ → final stream
  });

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  // chatStream を呼び出し回数ごとに別シーケンスで返す mock を仕込んだ runner を作る
  function makeStreamRunner(streamsPerCall: string[][]): LocalLlmRunner {
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    let streamCall = 0;
    (
      runner as unknown as {
        llm: {
          chat: () => Promise<unknown>;
          chatStream: (m: unknown, o?: unknown) => AsyncGenerator<string>;
        };
      }
    ).llm = {
      // tool ループは即 break させる（toolCalls 無し）
      chat: async () => ({ content: '', toolCalls: [], finishReason: 'stop' }),
      chatStream: async function* () {
        const chunks = streamsPerCall[Math.min(streamCall, streamsPerCall.length - 1)];
        streamCall++;
        for (const c of chunks) yield c;
      },
    };
    return runner;
  }

  it('reuses a clean terminal chat response without an extra final model call', async () => {
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    let streamCalls = 0;
    (
      runner as unknown as {
        llm: {
          chat: () => Promise<unknown>;
          chatStream: () => AsyncGenerator<string>;
        };
      }
    ).llm = {
      chat: async () => ({
        content: '実装とテストが完了しました。',
        toolCalls: [],
        finishReason: 'stop',
      }),
      chatStream: async function* () {
        streamCalls++;
        yield 'この再生成は不要';
      },
    };
    let streamed = '';

    const { result } = await runner.runStream(
      '実装して',
      { onText: (chunk) => (streamed += chunk) },
      { sessionId: 'terminal-reuse', channelId: 'terminal-reuse' }
    );

    expect(result).toBe('実装とテストが完了しました。');
    expect(streamed).toBe(result);
    expect(streamCalls).toBe(0);
  });

  it('falls back to a friendly message (not empty → no ✅) when every stream is drift-only', async () => {
    // 毎回 strict drift だけを吐く → hold buffer が drop → 空 → retry 上限 → 友好的 fallback
    const runner = makeStreamRunner([['<|channel>thought\n<channel|>']]);
    const { result } = await runner.runStream(
      '明日の天気合ってる？',
      {},
      {
        sessionId: 'st1',
        channelId: 'ch1',
      }
    );
    expect(result).toBe(FRIENDLY_FALLBACK_MESSAGE);
    expect(result).not.toBe('');
  });

  it('recovers the real answer when a retry produces clean plain text', async () => {
    // 1 回目: drift-only（drop → 空）→ 再生成プロンプト → 2 回目: クリーンな本文
    const runner = makeStreamRunner([
      ['<|channel>thought\n<channel|>'],
      ['明日は晴れ時々曇り、最高20℃だよ🐾'],
    ]);
    const { result } = await runner.runStream(
      '明日の天気合ってる？',
      {},
      {
        sessionId: 'st2',
        channelId: 'ch2',
      }
    );
    expect(result).toBe('明日は晴れ時々曇り、最高20℃だよ🐾');
  });

  it('複数 chunk の Step XML を表示せず plain text 回答へ再生成する', async () => {
    const runner = makeStreamRunner([
      [
        '<tool_call>',
        '\n<function=exec>',
        '\n<parameter=command>',
        '\npwd',
        '\n</parameter>',
        '\n</function>',
        '\n</tool_call>',
      ],
      ['該当する記録は見つからなかったよ。'],
    ]);
    let streamed = '';

    const { result } = await runner.runStream(
      '国歌を探して',
      { onText: (chunk) => (streamed += chunk) },
      { sessionId: 'st-xml', channelId: 'ch-xml' }
    );

    expect(result).toBe('該当する記録は見つからなかったよ。');
    expect(streamed).toBe('該当する記録は見つからなかったよ。');
    expect(streamed).not.toContain('<tool_call>');
    expect(streamed).not.toContain('<function=');
  });

  it('最終回答の system prompt からツール利用指示を外す', async () => {
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    let finalSystemPrompt = '';
    (
      runner as unknown as {
        llm: {
          chat: () => Promise<unknown>;
          chatStream: (m: unknown, o?: { systemPrompt?: string }) => AsyncGenerator<string>;
        };
      }
    ).llm = {
      chat: async () => ({ content: '', toolCalls: [], finishReason: 'stop' }),
      chatStream: async function* (_messages, options) {
        finalSystemPrompt = options?.systemPrompt ?? '';
        yield '調査結果は見つからなかったよ。';
      },
    };

    await runner.runStream('国歌を探して', {}, { sessionId: 'st3', channelId: 'ch3' });

    expect(finalSystemPrompt).not.toContain('## Tool usage rules');
    expect(finalSystemPrompt).toContain('Do not generate tool calls');
  });
});

describe('turn tool permissions', () => {
  let workdir: string;
  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'xangi-turn-tools-'));
    vi.stubEnv('LOCAL_LLM_MODE', 'agent');
    vi.stubEnv('LOCAL_LLM_TOOLS', 'true');
    vi.stubEnv('LOCAL_LLM_SKILLS', 'false');
    vi.stubEnv('LOCAL_LLM_XANGI_COMMANDS', 'false');
    vi.stubEnv('XANGI_HOOKS_ENABLED', 'false');
    vi.spyOn(tools, 'executeTool').mockResolvedValue({ success: true, output: 'dummy' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(workdir, { recursive: true, force: true });
  });

  it.each([false, true])('checks structured calls on each turn (stream=%s)', async (stream) => {
    const call = { id: 'dummy', name: 'read', arguments: { path: 'dummy' } };
    const chat = vi
      .spyOn(LLMClient.prototype, 'chat')
      .mockResolvedValue({ content: 'done', finishReason: 'stop' });
    vi.spyOn(LLMClient.prototype, 'chatStream').mockImplementation(async function* () {
      yield 'done';
    });
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    for (const localLlmMode of ['agent', 'chat'] as const) {
      vi.mocked(tools.executeTool).mockClear();
      chat.mockResolvedValueOnce({
        content: 'done',
        finishReason: 'tool_calls',
        toolCalls: [call],
      });
      const options = { localLlmMode, channelId: 'same-channel' };
      const result = stream
        ? await runner.runStream('test', {}, options)
        : await runner.run('test', options);
      expect(result.result).toBe('done');
      expect(tools.executeTool).toHaveBeenCalledTimes(localLlmMode === 'chat' ? 0 : 1);
    }
  });

  it('never dispatches split stream fragments in chat with the real presentation filter', async () => {
    vi.spyOn(LLMClient.prototype, 'chatStream').mockImplementation(async function* () {
      yield* 'call:read{path:dummy}';
    });
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const result = await runner.runStream('test', {}, { localLlmMode: 'chat' });
    expect(result.failed).not.toBe(true);
    expect(tools.executeTool).not.toHaveBeenCalled();
  });

  it.each(['chat', 'agent'] as const)('checks pseudo-call rescue in %s', async (localLlmMode) => {
    // Let a complete pseudo-call reach rescue even when the presentation filter would drop it.
    vi.spyOn(StreamingDriftBuffer.prototype, 'feed').mockImplementation((chunk) => ({
      release: chunk,
      dropped: false,
    }));
    vi.spyOn(LLMClient.prototype, 'chat').mockResolvedValue({ content: '', finishReason: 'stop' });
    let streams = 0;
    vi.spyOn(LLMClient.prototype, 'chatStream').mockImplementation(async function* () {
      yield streams++ === 0 ? 'call:read{path:dummy}' : 'done';
    });
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const result = await runner.runStream('test', {}, { localLlmMode });
    expect(result.failed).not.toBe(true);
    expect(tools.executeTool).toHaveBeenCalledTimes(localLlmMode === 'chat' ? 0 : 1);
  });
});
