import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAgyUsageProbe } from '../src/usage-monitor.js';

vi.mock('node:child_process', { spy: true });

function respond(code: number, stdout = '', stderr = '') {
  vi.mocked(spawn).mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      child.emit('close', code);
    });
    return child as unknown as ReturnType<typeof spawn>;
  });
}

describe('Agy usage command', () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.mocked(spawn)
      .mockReset()
      .mockImplementation(() => {
        throw new Error('Unexpected usage probe');
      });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses the native usage command first and returns its output', async () => {
    respond(0, 'native JSON');
    await expect(runAgyUsageProbe()).resolves.toBe('native JSON');
    expect(vi.mocked(spawn).mock.calls.map(([, args]) => args)).toEqual([
      ['usage', '--output-format', 'json'],
    ]);
  });

  it.each([
    {
      format: 'Agy 1.5.25 unknown-argument diagnostic',
      code: 2,
      stderr:
        'Error: unexpected argument "usage".\n' +
        'Prompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.\n',
    },
    {
      format: 'alternative unknown-command diagnostic',
      code: 1,
      stderr: 'Error: unknown command "usage" for "agy"',
    },
  ])('falls back when the usage subcommand is rejected ($format)', async ({ code, stderr }) => {
    respond(code, '', stderr);
    respond(0, 'legacy JSON');
    await expect(runAgyUsageProbe()).resolves.toBe('legacy JSON');
    expect(vi.mocked(spawn).mock.calls.map(([, args]) => args)).toEqual([
      ['usage', '--output-format', 'json'],
      ['--print', '/usage', '--output-format', 'json'],
    ]);
  });

  it.each(['Authentication required', '503 service unavailable', 'Error: unknown command "other"'])(
    'does not fall back for other failures: %s',
    async (error) => {
      respond(1, '', error);
      await expect(runAgyUsageProbe()).rejects.toThrow(error);
      expect(spawn).toHaveBeenCalledOnce();
    }
  );

  it('never starts a usage probe with a Gemini API key configured', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    await expect(runAgyUsageProbe()).rejects.toThrow('disabled in API key mode');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('does not start a legacy probe after the shared timeout budget is exhausted', async () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(100);
    try {
      respond(1, '', 'Error: unexpected argument "usage".');
      await expect(runAgyUsageProbe(100)).rejects.toThrow('timed out after 100ms');
      expect(spawn).toHaveBeenCalledOnce();
    } finally {
      now.mockRestore();
    }
  });
});
