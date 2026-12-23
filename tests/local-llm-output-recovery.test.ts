import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tools from '../src/local-llm/tools.js';
import { LLMClient } from '../src/local-llm/llm-client.js';
import { LocalLlmRunner } from '../src/local-llm/runner.js';
import type { LLMChatResponse } from '../src/local-llm/types.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('output limit preservation', () => {
  it.each(['openai', 'ollama'])(
    'preserves length alongside a parsed tool call: %s',
    async (provider) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify(
            provider === 'openai'
              ? {
                  choices: [
                    {
                      finish_reason: 'length',
                      message: {
                        content: '',
                        tool_calls: [
                          {
                            id: 't',
                            function: { name: 'write', arguments: '{"path":"/tmp/file"}' },
                          },
                        ],
                      },
                    },
                  ],
                }
              : {
                  done_reason: 'length',
                  message: {
                    content: '',
                    tool_calls: [{ function: { name: 'write', arguments: { path: '/tmp/file' } } }],
                  },
                }
          ),
          { status: 200 }
        )
      );
      const c = new LLMClient(
        provider === 'openai' ? 'http://localhost:8001' : 'http://localhost:11434',
        'test'
      );
      const r = await c.chat([{ role: 'user', content: 'test' }]);
      expect(r.finishReason).toBe('length');
      expect(r.toolCalls?.[0].arguments).toEqual({ path: '/tmp/file' });
    }
  );
});

describe('agent output recovery', () => {
  let workdir: string;
  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'xangi-output-limit-'));
    vi.stubEnv('LOCAL_LLM_MODE', 'agent');
    vi.stubEnv('LOCAL_LLM_TOOL_SEARCH_ENABLED', 'false');
    vi.stubEnv('LOCAL_LLM_SKILLS', 'false');
    vi.stubEnv('LOCAL_LLM_XANGI_COMMANDS', 'false');
  });
  afterEach(() => rmSync(workdir, { recursive: true, force: true }));
  it('recovers through the real client when the server rejects non-leading system messages', async () => {
    vi.stubEnv('LOCAL_LLM_BASE_URL', 'http://localhost:8001');
    const path = join(workdir, 'recovered.txt');
    const forbidden = join(workdir, 'partial.txt');
    const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body);
      if (body.messages.slice(1).some((m: { role: string }) => m.role === 'system')) {
        return new Response('System message must be at the beginning.', { status: 400 });
      }
      const step = requests.length;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: step === 1 ? 'length' : step === 2 ? 'tool_calls' : 'stop',
              message:
                step < 3
                  ? {
                      content: '',
                      tool_calls: [
                        {
                          id: step === 1 ? 'partial' : 'complete',
                          type: 'function',
                          function: {
                            name: 'write',
                            arguments: JSON.stringify({
                              path: step === 1 ? forbidden : path,
                              content: 'complete',
                            }),
                          },
                        },
                      ],
                    }
                  : { content: 'done' },
            },
          ],
        }),
        { status: 200 }
      );
    });
    const runner = new LocalLlmRunner({ workdir, model: 'qwen3.8-27b' });
    const result = await runner.run('write', { sessionId: 'wire', channelId: 'wire' });
    expect(result.failed).not.toBe(true);
    expect(result.result).toBe('done');
    expect(requests).toHaveLength(3);
    expect(requests[1].messages.at(-1)).toMatchObject({ role: 'user' });
    expect(requests[1].messages.at(-1)?.content).toContain('small section');
    expect(existsSync(forbidden)).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('complete');
  });
  it('shrinks both retries without usage and keeps the original evidence and a single hint', async () => {
    const path = join(workdir, 'source.txt');
    const source = 'start' + 'x'.repeat(3000) + 'end';
    writeFileSync(path, source);
    const chat = vi
      .spyOn(LLMClient.prototype, 'chat')
      .mockResolvedValueOnce({
        content: '',
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'source', name: 'read', arguments: { path } }],
      })
      .mockResolvedValueOnce({ content: '', finishReason: 'length' })
      .mockResolvedValueOnce({ content: '', finishReason: 'length' })
      .mockResolvedValueOnce({ content: 'done', finishReason: 'stop' });
    const runner = new LocalLlmRunner({ workdir, model: 'test' });
    const result = await runner.run('read', { sessionId: 'unknown', channelId: 'unknown' });
    expect(result.result).toBe('done');
    const [original, first, second] = chat.mock.calls.slice(1).map(([messages]) => {
      const text = messages.find((m) => m.toolCallId === 'source')!.content;
      expect(text).toMatch(/^start.*end$/s);
      return { text, hints: messages.filter((m) => m.role === 'runtime').length };
    });
    expect(original).toEqual({ text: source, hints: 0 });
    expect(first.hints).toBe(1);
    expect(second.hints).toBe(1);
    expect(first.text.length).toBeLessThan(source.length);
    expect(second.text.length).toBeLessThan(first.text.length);
  });
  for (const streaming of [false, true]) {
    it(`budgets a single long tool round before sending (stream=${streaming})`, async () => {
      vi.stubEnv('LOCAL_LLM_NUM_CTX', '32768');
      const calls = Array.from({ length: 12 }, (_, i) => {
        const path = join(workdir, String(i));
        writeFileSync(path, 'Venue ' + i + ' 営業案内。施設情報。'.repeat(385) + ' source-' + i);
        return { id: String(i), name: 'read', arguments: { path } };
      });
      const execute = vi.spyOn(tools, 'executeTool');
      const chat = vi
        .spyOn(LLMClient.prototype, 'chat')
        .mockResolvedValueOnce({ content: '', toolCalls: calls, finishReason: 'tool_calls' })
        .mockImplementation(async (messages, options) => {
          const results = messages.filter((m) => m.role === 'tool');
          expect(results).toHaveLength(12);
          for (const [i, m] of results.entries()) {
            expect(m.content.startsWith('Venue ' + i + ' ')).toBe(true);
            expect(m.content.endsWith('source-' + i)).toBe(true);
          }
          expect(
            results.reduce((n, m) => n + m.content.length, 0) + (options?.maxTokens ?? 8192)
          ).toBeLessThan(32768);
          return { content: 'done', finishReason: 'stop' };
        });
      const runner = new LocalLlmRunner({ workdir, model: 'test' });
      const opts = { sessionId: 'many', channelId: 'many' };
      const result = streaming
        ? await runner.runStream('compare', {}, opts)
        : await runner.run('compare', opts);
      expect(result.result).toBe('done');
      expect(chat).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledTimes(12);
    });
    it(`recovers a provider context rejection without repeating reads (stream=${streaming})`, async () => {
      const path = join(workdir, 'evidence');
      writeFileSync(path, 'x'.repeat(3500));
      const execute = vi.spyOn(tools, 'executeTool');
      const chat = vi
        .spyOn(LLMClient.prototype, 'chat')
        .mockResolvedValueOnce({
          content: '',
          toolCalls: [{ id: 'a', name: 'read', arguments: { path } }],
          finishReason: 'tool_calls',
        })
        .mockRejectedValueOnce(new Error('LLM API error 400: {"type":"exceed_context_size_error"}'))
        .mockResolvedValueOnce({ content: 'done', finishReason: 'stop' });
      const runner = new LocalLlmRunner({ workdir, model: 'test' });
      const opts = { sessionId: 'overflow', channelId: 'overflow' };
      const result = streaming
        ? await runner.runStream('compare', {}, opts)
        : await runner.run('compare', opts);
      expect(result.result).toBe('done');
      expect(chat.mock.calls[2][0].find((m) => m.role === 'tool')!.content.length).toBeLessThan(
        3500
      );
      expect(execute).toHaveBeenCalledTimes(1);
    });
    it(`honors cancellation during regeneration (stream=${streaming})`, async () => {
      const path = join(workdir, 'cancelled.txt');
      const runner = new LocalLlmRunner({ workdir, model: 'test' });
      const chat = vi
        .spyOn(LLMClient.prototype, 'chat')
        .mockResolvedValueOnce({ content: '', finishReason: 'length' })
        .mockImplementationOnce(async () => {
          runner.cancel('cancel');
          return {
            content: '',
            finishReason: 'tool_calls',
            toolCalls: [{ id: 'late', name: 'write', arguments: { path, content: 'late' } }],
          };
        });
      const options = { sessionId: 'cancel', channelId: 'cancel' };
      await expect(
        streaming ? runner.runStream('write', {}, options) : runner.run('write', options)
      ).rejects.toThrow('Request cancelled by user');
      expect(chat).toHaveBeenCalledTimes(2);
      expect(existsSync(path)).toBe(false);
    });
    it(`makes room for an answer without replaying completed reads (stream=${streaming})`, async () => {
      vi.stubEnv('LOCAL_LLM_NUM_CTX', '32768');
      vi.stubEnv('LOCAL_LLM_OUTPUT_BUDGET_TOKENS', '1024');
      vi.stubEnv('LOCAL_LLM_SAFETY_MARGIN_TOKENS', '0');
      const old = 'Source A: ' + 'x'.repeat(3700) + ' open Sunday';
      const latest = 'Source B: open 9-5' + 'y'.repeat(1400);
      const calls = [old, latest].map((content, i) => {
        const path = join(workdir, `source-${i}.txt`);
        writeFileSync(path, content);
        return { id: String(i), name: 'read', arguments: { path } };
      });
      const execute = vi.spyOn(tools, 'executeTool');
      const chat = vi
        .spyOn(LLMClient.prototype, 'chat')
        .mockResolvedValueOnce({ content: '', finishReason: 'tool_calls', toolCalls: calls })
        .mockImplementation(async (messages) => {
          const results = messages.filter((m) => m.role === 'tool');
          expect(results.map((m) => m.toolCallId)).toEqual(['0', '1']);
          expect(messages.flatMap((m) => m.toolCalls ?? [])).toEqual(calls);
          expect(results[0].content).toContain('Source A');
          expect(results[0].content).toContain('open Sunday');
          expect(results[1].content).toBe(latest);
          // Synthetic fixed prompt cost plus variable tool text and retry instructions.
          const chars = messages
            .filter((m) => m.role === 'tool' || m.role === 'runtime')
            .reduce((sum, m) => sum + m.content.length, 0);
          const inputTokens = 30733 + Math.ceil(chars / 3);
          if (32768 - inputTokens < 1024) {
            return {
              content: 'discard',
              finishReason: 'length',
              usage: { inputTokens, outputTokens: 200 },
            };
          }
          return { content: 'Sunday 9-5', finishReason: 'stop' };
        });
      const runner = new LocalLlmRunner({ workdir, model: 'test' });
      const options = { sessionId: 'near', channelId: 'near' };
      const result = streaming
        ? await runner.runStream('hours?', {}, options)
        : await runner.run('hours?', options);
      expect(result.result).toBe('Sunday 9-5');
      expect(chat).toHaveBeenCalledTimes(3);
      expect(execute).toHaveBeenCalledTimes(2);
    });
    for (const reason of ['length', 'missing'] as const) {
      it(`discards ${reason} calls and recovers with a small real write (stream=${streaming})`, async () => {
        const path = join(workdir, 'result.txt');
        const forbidden = join(workdir, 'must-not-exist.txt');
        const partial: LLMChatResponse = {
          content: 'discard this',
          finishReason: reason === 'length' ? 'length' : 'tool_calls',
          toolCalls: [
            {
              id: 'bad',
              name: 'write',
              arguments:
                reason === 'length' ? { path: forbidden, content: 'partial' } : { path: forbidden },
            },
          ],
          usage: { outputTokens: 8192 },
        };
        const chat = vi
          .spyOn(LLMClient.prototype, 'chat')
          .mockResolvedValueOnce(partial)
          .mockImplementationOnce(async (messages) => {
            expect(messages.some((m) => m.toolCalls?.some((c) => c.id === 'bad'))).toBe(false);
            expect(messages.at(-1)?.content).toContain('small section');
            expect(messages.at(-1)?.role).toBe('runtime');
            return {
              content: '',
              finishReason: 'tool_calls',
              toolCalls: [{ id: 'good', name: 'write', arguments: { path, content: 'complete' } }],
            };
          })
          .mockResolvedValue({ content: 'done', finishReason: 'stop' });
        const runner = new LocalLlmRunner({ workdir, model: 'test' });
        const options = { sessionId: 'recovery', channelId: 'recovery' };
        const result = streaming
          ? await runner.runStream('write', {}, options)
          : await runner.run('write', options);
        expect(result.result).toBe('done');
        expect(existsSync(forbidden)).toBe(false);
        expect(readFileSync(path, 'utf8')).toBe('complete');
        expect(chat).toHaveBeenCalledTimes(3);
      });
    }
    it(`stops after two retries without writing (stream=${streaming})`, async () => {
      const path = join(workdir, 'forbidden');
      const chat = vi.spyOn(LLMClient.prototype, 'chat').mockResolvedValue({
        content: 'unfinished',
        finishReason: 'length',
        toolCalls: [{ id: 'bad', name: 'write', arguments: { path, content: 'partial' } }],
      });
      const runner = new LocalLlmRunner({ workdir, model: 'test' });
      const options = { sessionId: 'limit', channelId: 'limit' };
      const result = await (streaming
        ? runner.runStream('write', {}, options)
        : runner.run('write', options));
      expect(result.failed).toBe(true);
      expect(result.result).toContain('2回の再生成');
      expect(chat).toHaveBeenCalledTimes(3);
      expect(existsSync(path)).toBe(false);
    });
  }
});
