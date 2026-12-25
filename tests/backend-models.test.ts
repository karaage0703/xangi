import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyGrokModelMetadata,
  discoverBackendModels,
  formatBackendModels,
  parseAntigravityModels,
  parseCodexModels,
  parseCursorModels,
  parseGrokModels,
  parseOpenCodeModels,
  type ModelDiscoveryCommandRunner,
} from '../src/backend-models.js';
import { installExtensionBackendFixture } from './helpers/extension-backend.js';

describe('backend model parsers', () => {
  it('parses Codex app-server model/list response', () => {
    const output = [
      JSON.stringify({ id: 1, result: { userAgent: 'xangi' } }),
      JSON.stringify({ method: 'configWarning', params: {} }),
      JSON.stringify({
        id: 2,
        result: {
          data: [
            {
              id: 'gpt-5.6-sol',
              displayName: 'GPT-5.6-Sol',
              description: 'Latest frontier agentic coding model.',
              isDefault: true,
              supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }],
            },
          ],
        },
      }),
    ].join('\n');

    expect(parseCodexModels(output)).toEqual([
      {
        id: 'gpt-5.6-sol',
        displayName: 'GPT-5.6-Sol',
        description: 'Latest frontier agentic coding model.',
        isDefault: true,
        supportedEfforts: ['low', 'ultra'],
      },
    ]);
  });

  it('parses Cursor account model output', () => {
    expect(
      parseCursorModels(
        'Available models\n\nauto - Auto (current, default)\ngpt-5.6-sol - GPT-5.6 Sol\ngpt-5.6-sol-high - GPT-5.6 Sol 1M High\ngpt-5.6-sol-xhigh - GPT-5.6 Sol 1M Extra High\ncomposer-2.5 - Composer 2.5\n'
      )
    ).toEqual([
      { id: 'auto', displayName: 'Auto', isDefault: true, supportedEfforts: [] },
      {
        id: 'gpt-5.6-sol',
        displayName: 'GPT-5.6 Sol',
        isDefault: false,
        supportedEfforts: ['high', 'xhigh', 'medium'],
      },
      {
        id: 'gpt-5.6-sol-high',
        displayName: 'GPT-5.6 Sol 1M High',
        isDefault: false,
        supportedEfforts: ['high'],
      },
      {
        id: 'gpt-5.6-sol-xhigh',
        displayName: 'GPT-5.6 Sol 1M Extra High',
        isDefault: false,
        supportedEfforts: ['xhigh'],
      },
      {
        id: 'composer-2.5',
        displayName: 'Composer 2.5',
        isDefault: false,
        supportedEfforts: [],
      },
    ]);
  });

  it('parses Grok and legacy Antigravity output', () => {
    expect(
      parseGrokModels(
        'Available models:\n  * grok-4.3 (default)\n  - grok-4.5\n  - grok-build-0.1\n'
      )
    ).toEqual([
      { id: 'grok-4.3', isDefault: true },
      { id: 'grok-4.5', isDefault: false },
      { id: 'grok-build-0.1', isDefault: false },
    ]);
    expect(
      parseAntigravityModels(
        'Available models:\ngemini-3.6-flash-high\nGemini 3.5 Flash (Medium)\n'
      )
    ).toEqual([
      { id: 'gemini-3.6-flash-high', supportedEfforts: ['high'] },
      { id: 'Gemini 3.5 Flash (Medium)', supportedEfforts: ['medium'] },
    ]);
  });

  it('applies Grok model-specific reasoning effort metadata', () => {
    const models = parseGrokModels('  * grok-4.6 (default)\n  - grok-4.5\n');
    expect(
      applyGrokModelMetadata(
        models,
        JSON.stringify({
          models: {
            'grok-4.6': {
              info: {
                supports_reasoning_effort: true,
                reasoning_efforts: [{ value: 'low' }, { value: 'high' }, { value: 'xhigh' }],
              },
            },
            'grok-4.5': {
              info: {
                supports_reasoning_effort: true,
                reasoning_efforts: [{ value: 'low' }, { value: 'high' }],
              },
            },
          },
        })
      )
    ).toEqual([
      { id: 'grok-4.6', isDefault: true, supportedEfforts: ['low', 'high', 'xhigh'] },
      { id: 'grok-4.5', isDefault: false, supportedEfforts: ['low', 'high'] },
    ]);
  });

  it('parses OpenCode provider/model output', () => {
    expect(parseOpenCodeModels('opencode/big-pickle\ndspark/qwen3.8-27b\n')).toEqual([
      { id: 'opencode/big-pickle' },
      { id: 'dspark/qwen3.8-27b' },
    ]);
  });

  it('parses model-specific OpenCode variants from verbose output', () => {
    expect(
      parseOpenCodeModels(
        [
          'openai/gpt-5.4',
          JSON.stringify(
            {
              name: 'GPT-5.4',
              variants: { none: {}, low: {}, high: {}, xhigh: {}, fast: {} },
            },
            null,
            2
          ),
          'anthropic/claude-sonnet-4-6',
          JSON.stringify({ name: 'Claude Sonnet 4.6', variants: { high: {}, max: {} } }, null, 2),
        ].join('\n')
      )
    ).toEqual([
      {
        id: 'openai/gpt-5.4',
        displayName: 'GPT-5.4',
        supportedEfforts: ['none', 'low', 'high', 'xhigh'],
      },
      {
        id: 'anthropic/claude-sonnet-4-6',
        displayName: 'Claude Sonnet 4.6',
        supportedEfforts: ['high', 'max'],
      },
    ]);
  });

  it('parses Antigravity 1.1.12 JSON and tab-delimited model output', () => {
    expect(
      parseAntigravityModels(
        JSON.stringify({
          conversation_id: '',
          status: 'SUCCESS',
          command: {
            name: 'models',
            data: {
              models: [
                { id: 'gemini-3.6-flash-high', label: 'Gemini 3.6 Flash (High)' },
                { id: 'gemini-3.6-flash-medium', label: 'Gemini 3.6 Flash (Medium)' },
              ],
            },
          },
        })
      )
    ).toEqual([
      {
        id: 'gemini-3.6-flash-high',
        displayName: 'Gemini 3.6 Flash (High)',
        supportedEfforts: ['high'],
      },
      {
        id: 'gemini-3.6-flash-medium',
        displayName: 'Gemini 3.6 Flash (Medium)',
        supportedEfforts: ['medium'],
      },
    ]);

    expect(
      parseAntigravityModels(
        'gemini-3.6-flash-high\tGemini 3.6 Flash (High)\ngemini-3.6-flash-medium\tGemini 3.6 Flash (Medium)\n'
      )
    ).toEqual([
      {
        id: 'gemini-3.6-flash-high',
        displayName: 'Gemini 3.6 Flash (High)',
        supportedEfforts: ['high'],
      },
      {
        id: 'gemini-3.6-flash-medium',
        displayName: 'Gemini 3.6 Flash (Medium)',
        supportedEfforts: ['medium'],
      },
    ]);
  });
});

describe('discoverBackendModels', () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', undefined);
    vi.stubEnv('ANTIGRAVITY_API_MODEL', undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('registers the configured API model and marks the returned entry as default', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'agy-test-secret');
    vi.stubEnv('ANTIGRAVITY_API_MODEL', 'gemini-test-free');
    const runner = vi.fn<ModelDiscoveryCommandRunner>().mockResolvedValue({
      stdout: JSON.stringify({
        command: { name: 'models', data: { models: [{ id: 'gemini-test-free' }] } },
      }),
      stderr: '',
    });
    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'available',
      models: [{ id: 'gemini-test-free', isDefault: true }],
    });
    const args = runner.mock.calls[0][1];
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
    expect(settings.customModelsConfig.customModels['gemini-test-free'].modelName).toBe(
      'gemini-api://gemini-test-free'
    );
    expect(args.join(' ')).not.toContain('agy-test-secret');
  });

  it('selects API key mode for Agy model discovery', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'agy-test-secret');
    const runner = vi.fn<ModelDiscoveryCommandRunner>().mockResolvedValue({
      stdout: JSON.stringify({
        command: { name: 'models', data: { models: [{ id: 'gemini-test' }] } },
      }),
      stderr: '',
    });
    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'available',
      models: [{ id: 'gemini-test' }],
    });
    expect(runner).toHaveBeenCalledExactlyOnceWith('agy', [
      '--settings',
      '{"modelProvider":"gemini"}',
      '--output-format',
      'json',
      'models',
    ]);
  });

  it.each(['settings', 'output-format'])(
    'does not retry model discovery in API key mode after an unsupported --%s',
    async (flag) => {
      vi.stubEnv('GEMINI_API_KEY', 'agy-test-secret');
      const runner = vi
        .fn<ModelDiscoveryCommandRunner>()
        .mockRejectedValue(new Error('flag provided but not defined: -' + flag));
      await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
        status: 'unavailable',
        message: expect.stringContaining('agyを更新'),
      });
      expect(runner).toHaveBeenCalledTimes(1);
    }
  );
  it('uses a matching Claude version only for display, preserving selectors and effort', async () => {
    const runner: ModelDiscoveryCommandRunner = async (_, __, input) => ({
      stdout: JSON.stringify({
        type: 'control_response',
        response: {
          request_id: JSON.parse(input!).request_id,
          subtype: 'success',
          response: {
            models: [
              {
                value: 'opus',
                displayName: 'Opus',
                description: 'Opus 5.6 · For complex work',
                supportedEffortLevels: ['high'],
              },
              { value: 'example[1m]', displayName: 'Example', description: 'Example 12.3.4' },
              { value: 'old', displayName: 'Old 4.1', description: 'Old 4.1 · Details' },
              { value: 'other', displayName: 'Other', description: 'Price 2.0 · Other 9.9' },
              { value: 'basic', displayName: 'Basic', description: 'Basic 2.0x faster' },
              { value: 'unlabelled', description: 'Private diagnostic' },
            ],
          },
        },
      }),
      stderr: '',
    });
    const result = await discoverBackendModels('claude-code', { runner });
    expect(result.models.map(({ id, displayName }) => [id, displayName])).toEqual([
      ['opus', 'Opus 5.6'],
      ['example[1m]', 'Example 12.3.4'],
      ['old', 'Old 4.1'],
      ['other', 'Other'],
      ['basic', 'Basic'],
      ['unlabelled', undefined],
    ]);
    expect(formatBackendModels(result)).toContain('`opus` — Opus 5.6 [effort: high]');
  });

  it('reads Claude CLI selection values and effort metadata without a prompt', async () => {
    const runner = vi.fn<ModelDiscoveryCommandRunner>(async (_, __, input) => {
      const request = JSON.parse(input!.trim());
      expect(request).toMatchObject({
        type: 'control_request',
        request: { subtype: 'initialize' },
      });
      const reply = (request_id: string, models: unknown[]) =>
        JSON.stringify({
          type: 'control_response',
          response: { request_id, subtype: 'success', response: { models } },
        });
      return {
        stdout: [
          'diagnostic',
          reply('unrelated', [{ value: 'ignore' }]),
          reply(request.request_id, [
            { value: 'default', supportedEffortLevels: ['medium'] },
            {
              value: 'custom[1m]',
              resolvedModel: 'custom',
              displayName: 'Custom',
              description: 'Long',
              supportedEffortLevels: ['low', 'high', 'unknown'],
            },
            { value: 'small', supportsEffort: false },
            { value: 'custom[1m]' },
            null,
            { value: '  ' },
          ]),
        ].join('\n'),
        stderr: '',
      };
    });
    const result = await discoverBackendModels('claude-code', { runner });
    expect(runner).toHaveBeenCalledWith(
      'claude',
      expect.arrayContaining([
        '--input-format',
        'stream-json',
        '--no-session-persistence',
        '--strict-mcp-config',
      ]),
      expect.stringMatching(/\n$/)
    );
    expect(result.status).toBe('available');
    expect(result.models).toMatchObject([
      { id: 'default', isDefault: true, supportedEfforts: ['medium'] },
      {
        id: 'custom[1m]',
        displayName: 'Custom',
        description: 'Long',
        supportedEfforts: ['low', 'high'],
      },
      { id: 'small', supportedEfforts: [] },
    ]);
  });

  it.each(['bad JSON', 'missing models', 'CLI failed'])(
    'reports Claude discovery failure without leaking diagnostics: %s',
    async (reason) => {
      const runner: ModelDiscoveryCommandRunner = async (_, __, input) => {
        if (reason === 'CLI failed') throw new Error('private diagnostic');
        return {
          stdout:
            reason === 'bad JSON'
              ? 'private diagnostic'
              : JSON.stringify({
                  type: 'control_response',
                  response: {
                    request_id: JSON.parse(input!).request_id,
                    subtype: 'success',
                    response: {},
                  },
                }),
          stderr: '',
        };
      };
      const result = await discoverBackendModels('claude-code', { runner });
      expect(result).toMatchObject({
        status: 'unavailable',
        models: [],
        source: expect.stringContaining('Claude'),
      });
      expect(result.message).not.toContain('private diagnostic');
    }
  );

  it('reports that extension backends have no model list', async () => {
    await installExtensionBackendFixture();
    const runner = vi.fn<ModelDiscoveryCommandRunner>();
    const result = await discoverBackendModels('example-backend', { runner });

    expect(result).toMatchObject({ status: 'unsupported', models: [] });
    expect(runner).not.toHaveBeenCalled();
  });

  it('uses GitHub Copilot SDK model effort metadata', async () => {
    const result = await discoverBackendModels('github-copilot', {
      copilotModelLister: async () => [
        {
          id: 'auto',
          name: 'Auto',
          capabilities: {
            supports: { vision: false, reasoningEffort: false },
            limits: { max_context_window_tokens: 1 },
          },
        },
        {
          id: 'gpt-test',
          name: 'GPT Test',
          capabilities: {
            supports: { vision: false, reasoningEffort: true },
            limits: { max_context_window_tokens: 1 },
          },
          supportedReasoningEfforts: ['low', 'high', 'xhigh'],
        },
      ],
    });

    expect(result).toMatchObject({
      status: 'available',
      source: 'GitHub Copilot SDK listModels',
      models: [
        { id: 'auto', supportedEfforts: [] },
        { id: 'gpt-test', supportedEfforts: ['low', 'high', 'xhigh'] },
      ],
    });
  });

  it('uses each backend official CLI command', async () => {
    const runner = vi.fn<ModelDiscoveryCommandRunner>(async (command) => {
      if (command === 'codex') {
        return {
          stdout: JSON.stringify({
            id: 2,
            result: { data: [{ id: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol' }] },
          }),
          stderr: '',
        };
      }
      if (command === 'cursor-agent') {
        return { stdout: 'auto - Auto (current, default)\n', stderr: '' };
      }
      if (command === 'grok') {
        return { stdout: '  * grok-4.3 (default)\n  - grok-4.5\n', stderr: '' };
      }
      if (command === 'opencode') {
        return { stdout: 'opencode/big-pickle\ndspark/qwen3.8-27b\n', stderr: '' };
      }
      return {
        stdout: JSON.stringify({
          status: 'SUCCESS',
          command: {
            name: 'models',
            data: {
              models: [{ id: 'gemini-3.6-flash-high', label: 'Gemini 3.6 Flash (High)' }],
            },
          },
        }),
        stderr: 'Fetching available models...\n',
      };
    });

    await expect(discoverBackendModels('codex', { runner })).resolves.toMatchObject({
      status: 'available',
      source: 'codex app-server model/list',
    });
    await expect(discoverBackendModels('cursor', { runner })).resolves.toMatchObject({
      status: 'available',
      source: 'cursor-agent models',
    });
    await expect(
      discoverBackendModels('grok', {
        runner,
        grokModelMetadataReader: async () => {
          throw new Error('not available in fixture');
        },
      })
    ).resolves.toMatchObject({
      status: 'available',
      source: 'grok models',
      models: [
        { id: 'grok-4.3', isDefault: true },
        { id: 'grok-4.5', isDefault: false },
      ],
    });
    await expect(discoverBackendModels('opencode', { runner })).resolves.toMatchObject({
      status: 'available',
      source: 'opencode models --verbose',
      models: [{ id: 'opencode/big-pickle' }, { id: 'dspark/qwen3.8-27b' }],
    });
    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'available',
      source: 'agy --output-format json models',
    });

    expect(runner.mock.calls.map(([command, args]) => [command, args])).toEqual([
      ['codex', ['app-server', '--stdio']],
      ['cursor-agent', ['models']],
      ['grok', ['models']],
      ['opencode', ['models', '--verbose']],
      ['agy', ['--output-format', 'json', 'models']],
    ]);
  });

  it('falls back to legacy agy models only when output-format is unsupported', async () => {
    const runner = vi
      .fn<ModelDiscoveryCommandRunner>()
      .mockRejectedValueOnce(new Error('flags provided but not defined: -output-format'))
      .mockResolvedValueOnce({
        stdout: 'gemini-3.6-flash-high\tGemini 3.6 Flash (High)\n',
        stderr: '',
      });

    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'available',
      source: 'agy models (legacy fallback)',
      models: [
        {
          id: 'gemini-3.6-flash-high',
          displayName: 'Gemini 3.6 Flash (High)',
          supportedEfforts: ['high'],
        },
      ],
    });
    expect(runner.mock.calls.map(([command, args]) => [command, args])).toEqual([
      ['agy', ['--output-format', 'json', 'models']],
      ['agy', ['models']],
    ]);
  });

  it('preserves an Antigravity JSON error message', async () => {
    const runner = vi.fn<ModelDiscoveryCommandRunner>().mockResolvedValue({
      stdout: JSON.stringify({
        status: 'ERROR',
        error: { code: 'quota_exceeded', message: 'Daily quota exceeded' },
      }),
      stderr: '',
    });

    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'unavailable',
      source: 'agy --output-format json models',
      models: [],
      message: 'Daily quota exceeded',
    });
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['an empty string', ''],
  ])('does not treat error: %s in a success response as an Antigravity error', async (_, error) => {
    const runner = vi.fn<ModelDiscoveryCommandRunner>().mockResolvedValue({
      stdout: JSON.stringify({
        status: 'SUCCESS',
        error,
        message: 'Models fetched successfully',
        response: 'gemini-3.6-flash-high\tGemini 3.6 Flash (High)\n',
        command: {
          name: 'models',
          data: {
            models: [{ id: 'gemini-3.6-flash-high', label: 'Gemini 3.6 Flash (High)' }],
          },
        },
      }),
      stderr: '',
    });

    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'available',
      models: [
        {
          id: 'gemini-3.6-flash-high',
          displayName: 'Gemini 3.6 Flash (High)',
          supportedEfforts: ['high'],
        },
      ],
    });
  });

  it('preserves structured Antigravity JSON error details without a message', async () => {
    const runner = vi.fn<ModelDiscoveryCommandRunner>().mockResolvedValue({
      stdout: JSON.stringify({
        status: 'ERROR',
        error: { code: 'internal_error', request_id: 'request-123' },
      }),
      stderr: '',
    });

    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'unavailable',
      models: [],
      message: '{"code":"internal_error","request_id":"request-123"}',
    });
  });

  it('does not retry agy model discovery after an ordinary failure', async () => {
    const runner = vi
      .fn<ModelDiscoveryCommandRunner>()
      .mockRejectedValue(new Error('network down'));

    await expect(discoverBackendModels('antigravity', { runner })).resolves.toMatchObject({
      status: 'unavailable',
      models: [],
      message: 'network down',
    });
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('reports unauthenticated Grok as unavailable instead of showing a guessed model', async () => {
    const runner: ModelDiscoveryCommandRunner = async () => ({
      stdout: 'You are not authenticated.\nDefault model: grok-4.5\n  * grok-4.5 (default)\n',
      stderr: '',
    });

    const result = await discoverBackendModels('grok', { runner });
    expect(result.status).toBe('unavailable');
    expect(result.models).toEqual([]);
  });

  it('uses Ollama then OpenAI-compatible local endpoints', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: 'local-model' }] }), { status: 200 })
      );

    const result = await discoverBackendModels('local-llm', { fetchFn });
    expect(result).toMatchObject({
      status: 'available',
      source: 'OpenAI-compatible /v1/models',
      models: [{ id: 'local-model' }],
    });
  });
});

describe('backend model formatting', () => {
  it('distinguishes Agy model variants from independently selectable efforts', () => {
    const models = parseAntigravityModels(
      JSON.stringify({
        command: {
          name: 'models',
          data: {
            models: [
              { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
              { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
              { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
            ],
          },
        },
      })
    );
    const output = formatBackendModels({
      backend: 'antigravity',
      source: 'agy',
      status: 'available',
      models,
    });
    expect(output).toContain('Gemini 4 Neon (XHigh) [モデルIDで指定]');
    expect(output).toContain('Gemini 4 Hydrogen (XHigh) [モデルIDで指定]');
    expect(output).not.toContain('[effort: xhigh]');
    expect(output).toContain('Gemini 4 Carbon (High) [effort: high]');
  });

  it('formats every model returned by provider discovery', () => {
    const output = formatBackendModels({
      backend: 'codex',
      source: 'codex app-server model/list',
      status: 'available',
      models: [{ id: 'gpt-5.6-sol', isDefault: true }, { id: 'gpt-5.6-terra' }],
    });

    expect(output).toContain('gpt-5.6-terra');
    expect(output).toContain('gpt-5.6-sol');
  });
});
