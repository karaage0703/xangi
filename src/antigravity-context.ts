import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { antigravityApiKey } from './antigravity-auth.js';
import { getSafeEnv } from './safe-env.js';
import { configuredBackendCommand } from './setup/backend-executable.js';
import { getSessionEntry, updateSessionContextUsage } from './sessions.js';

type Context = { usedTokens: number; contextWindow: number };

export function parseAgyContextReport(text: string): Context | undefined {
  // Totals include earlier calls. Only the Context row measures the current window.
  const match = /^- Context: (\d+) \/ (\d+) tokens \(\d+(?:\.\d+)?%\)\r?$/m.exec(text);
  if (!match) return;
  const usedTokens = Number(match[1]);
  const contextWindow = Number(match[2]);
  if (
    !Number.isSafeInteger(usedTokens) ||
    !Number.isSafeInteger(contextWindow) ||
    contextWindow <= 0 ||
    usedTokens > contextWindow
  )
    return;
  return { usedTokens, contextWindow };
}

async function probe(sessionId: string, cwd: string): Promise<Context | undefined> {
  const env = getSafeEnv();
  const command = configuredBackendCommand('agy', env);
  // Older servers may resume unrelated interrupted sessions on startup.
  const { stdout } = await promisify(execFile)(command, ['--version'], {
    cwd,
    env,
    timeout: 3000,
    maxBuffer: 4096,
  });
  const version = /^1\.(\d+)\.(\d+)$/.exec(stdout.trim());
  if (!version || Number(version[1]) < 5 || (Number(version[1]) === 5 && Number(version[2]) < 31))
    return;
  return new Promise((resolve) => {
    const child = spawn(
      command,
      ['acp', '--disable-telemetry', '--include-default-customizations=false'],
      { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] }
    );
    let done = false;
    const timer = setTimeout(() => finish(), 10000);
    function finish(value?: Context) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      const kill = setTimeout(() => child.kill('SIGKILL'), 1000);
      kill.unref();
      child.once('close', () => clearTimeout(kill));
      resolve(value);
    }
    child.on('error', () => finish());
    child.stdin.on('error', () => finish());
    child.stdout.on('error', () => finish());
    child.once('close', () => finish());
    const send = (id: number, method: string, params: object) =>
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    let initialized = false,
      resumed = false,
      advertised = false,
      requested = false;
    let report = '';
    let bytes = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      if ((bytes += chunk.length) > 512 * 1024) finish();
    });
    const lines = createInterface({ input: child.stdout });
    lines.on('error', () => finish());
    lines.on('line', (line) => {
      if (done) return;
      try {
        const msg = JSON.parse(line);
        if (msg.error || (msg.method && msg.id !== undefined)) return finish();
        if (msg.id === 1 && !initialized) {
          if (!msg.result?.agentCapabilities?.sessionCapabilities?.resume) return finish();
          initialized = true;
          send(2, 'session/resume', { sessionId, cwd, mcpServers: [] });
        } else if (msg.id === 2 && initialized) {
          if (msg.result?.sessionId !== sessionId) return finish();
          resumed = true;
        } else if (
          msg.method === 'session/update' &&
          initialized &&
          msg.params?.sessionId === sessionId
        ) {
          const u = msg.params.update;
          if (u.sessionUpdate === 'available_commands_update') {
            advertised = u.availableCommands.some((c: { name: string }) => c.name === 'usage');
            if (!advertised) return finish();
          }
          if (requested && u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text')
            report += u.content.text;
        } else if (msg.id === 3 && requested) {
          return finish(
            msg.result?.stopReason === 'end_turn' ? parseAgyContextReport(report) : undefined
          );
        }
        // Never pass /usage as an ordinary model prompt, or replay session history.
        if (resumed && advertised && !requested) {
          requested = true;
          send(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: '/usage' }] });
        }
      } catch {
        finish();
      }
    });
    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  });
}

export async function refreshAgyContext(
  appId: string,
  sessionId: string,
  cwd: string,
  startedAt: number
): Promise<void> {
  if (antigravityApiKey()) return;
  const entry = getSessionEntry(appId);
  const agent = entry?.agent;
  if (
    !entry ||
    agent?.backend !== 'antigravity' ||
    agent.providerSessionId !== sessionId ||
    (entry.contextUsage && Date.parse(entry.contextUsage.updatedAt) >= startedAt)
  )
    return;
  const previous = entry.contextUsage;
  const turn = entry.modelExecution?.turnId;
  const context = await probe(sessionId, cwd);
  const current = getSessionEntry(appId);
  if (
    context &&
    current?.agent?.backend === 'antigravity' &&
    current.agent.providerSessionId === sessionId &&
    current.contextUsage === previous &&
    current.modelExecution?.turnId === turn
  )
    updateSessionContextUsage(appId, { ...context, source: 'antigravity-acp' });
}
