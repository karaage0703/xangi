import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Opt in only with a trusted Agy 1.6.0+ executable. Never inherit login or model credentials.
const agy = process.env.XANGI_TEST_AGY_SHARED_SERVER;
it.skipIf(!agy || process.platform === 'win32')(
  'keeps Agy print mode independent of interactive shared-server settings',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'xangi-agy-server-'));
    const run = (args: string[]) =>
      spawnSync(agy!, args, {
        cwd: home,
        env: {
          HOME: home,
          TMPDIR: home,
          PATH: '/usr/bin:/bin',
          GEMINI_API_KEY: 'dummy-local-test-key',
        },
        encoding: 'utf8',
        timeout: 10000,
      });
    try {
      for (const format of ['json', 'stream-json']) {
        const print = ['--output-format', format, '--print-timeout', '2s', '-p', '/config'];
        const forced = run(['--server', ...print]);
        expect(forced.status).not.toBe(0);
        expect(forced.stderr).toContain(
          '--server is only supported for interactive local sessions'
        );
        for (const sharedServer of ['off', 'attach', 'auto-start']) {
          const settings = JSON.stringify({ sharedServer, modelProvider: 'gemini' });
          const result = run(['--settings', settings, ...print]);
          expect(result.status, result.error?.message ?? result.stderr).toBe(0);
          const last = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
          const response = format === 'json' ? last : last.result;
          expect(response.status).toBe('SUCCESS');
          expect(response.command.name).toBe('config');
          expect(response.response).toContain('sharedServer\t' + sharedServer + '\n');
          const status = run(['server', 'status']);
          expect(status.status).toBe(0);
          expect(status.stdout + status.stderr).toContain('Status: inactive');
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  150_000
);
