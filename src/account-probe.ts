import { spawn } from 'node:child_process';
import { configuredBackendCommand } from './setup/backend-executable.js';
import { getSafeEnv } from './safe-env.js';
const TIMEOUT_MS = 5000;
const CLAUDE_TIMEOUT_MS = 10_000;
export function runJsonLinesProbe(
  command: string,
  args: string[],
  label: string,
  timeoutMs: number,
  input: string,
  done: (stdout: string) => boolean
): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = getSafeEnv();
    const child = spawn(configuredBackendCommand(command, env), args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (error) reject(error);
      else resolve(stdout);
    };
    const timer = setTimeout(() => finish(new Error(`${label} timed out`)), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (done(stdout)) finish();
    });
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (!settled)
        finish(code === 0 ? undefined : new Error(stderr.trim() || `${command} exited ${code}`));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.write(input);
  });
}

export function runCodexAppServer(
  input: string,
  done: (stdout: string) => boolean
): Promise<string> {
  return runJsonLinesProbe('codex', ['app-server'], 'Codex usage probe', TIMEOUT_MS, input, done);
}

export function runClaudeCli(input: string, done: (stdout: string) => boolean): Promise<string> {
  return runJsonLinesProbe(
    'claude',
    [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      // 枠の取得だけが目的なので、MCPサーバの起動とセッション記録は行わない
      '--strict-mcp-config',
      '--no-session-persistence',
    ],
    'Claude usage probe',
    CLAUDE_TIMEOUT_MS,
    input,
    done
  );
}

export function jsonLines(output: string): unknown[] {
  return output.split('\n').flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

export function codexAppServerInput(request: Record<string, unknown>): string {
  return `${[
    {
      method: 'initialize',
      id: 1,
      params: {
        clientInfo: {
          name: 'xangi-usage-monitor',
          title: 'xangi usage monitor',
          version: '0.1.0',
        },
        capabilities: { experimentalApi: true },
      },
    },
    { method: 'initialized', params: {} },
    request,
  ]
    .map((value) => JSON.stringify(value))
    .join('\n')}\n`;
}
