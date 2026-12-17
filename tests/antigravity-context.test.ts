import { DynamicRunnerManager } from '../src/dynamic-runner.js';
import { BackendResolver } from '../src/backend-resolver.js';
import type { Config } from '../src/config.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAgyContextReport, refreshAgyContext } from '../src/antigravity-context.js';
import {
  createSession,
  initSessions,
  setProviderSessionId,
  setSession,
  getSessionEntry,
  clearSessions,
  updateSessionContextUsageByProviderSession,
} from '../src/sessions.js';

let dir: string, id: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agy-context-'));
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('XANGI_BACKEND_EXECUTABLE', join(dir, 'agy'));
  initSessions(dir);
  id = createSession('test', { platform: 'web', backend: 'antigravity', title: 'test' });
  setProviderSessionId(id, 'session', 'antigravity');
});
afterEach(() => {
  clearSessions();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function fake(mode = 'success') {
  writeFileSync(
    join(dir, 'agy'),
    `#!/usr/bin/env node
const mode=${JSON.stringify(mode)};
if(process.argv[2]==='--version'){console.log(mode==='old'?'1.5.30':'1.5.32');process.exit(0)}
const send=x=>console.log(JSON.stringify(x));
const update=(update,sessionId='session')=>send({method:'session/update',params:{sessionId,update}});
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 require('fs').appendFileSync('calls',method+'\\n');
 if(id===1)send({id,result:{agentCapabilities:{sessionCapabilities:{resume:{}}}}});
 if(id===2){
   update({sessionUpdate:'available_commands_update',availableCommands:mode==='unsupported'?[]:[{name:'usage'}]});
   send({id,result:{sessionId:mode==='mismatch'?'other':params.sessionId}});
 }
 if(id===3 && params.prompt[0].text==='/usage'){
   const chunk=text=>({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
   update(chunk('- Context: 1 / 100 tokens (1%)\\n'),'other');
   update(chunk('- Total: 880000 tokens\\n- Context: 63966 / '));
   update(chunk('1048576 tokens (6%)'));
   send({id,result:{stopReason:mode==='cancel'?'cancelled':'end_turn'}});
 }
});
`,
    { mode: 0o755 }
  );
}

it('uses only the current context and ignores old snapshots', async () => {
  fake();
  await refreshAgyContext(id, 'session', dir, Date.now());
  expect(readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')).toEqual([
    'initialize',
    'session/resume',
    'session/prompt',
  ]);
  expect(getSessionEntry(id)?.contextUsage).toMatchObject({
    usedTokens: 63966,
    contextWindow: 1048576,
    source: 'antigravity-acp',
  });
  const snapshot = {
    source: 'antigravity-statusline' as const,
    providerPercent: 30,
    contextWindow: 1000,
  };
  expect(updateSessionContextUsageByProviderSession('antigravity', 'session', snapshot, 1)).toBe(
    false
  );
  expect(
    updateSessionContextUsageByProviderSession(
      'antigravity',
      'session',
      snapshot,
      Date.now() + 1000
    )
  ).toBe(true);
});
it.each(['old', 'unsupported', 'mismatch', 'api', 'fresh'])(
  'does not prompt when %s',
  async (mode) => {
    fake(mode);
    if (mode === 'api') vi.stubEnv('GEMINI_API_KEY', 'test');
    if (mode === 'fresh')
      updateSessionContextUsageByProviderSession('antigravity', 'session', {
        source: 'antigravity-statusline',
        contextWindow: 1000,
        providerPercent: 20,
      });
    await refreshAgyContext(id, 'session', dir, 0);
    const path = join(dir, 'calls');
    if (mode === 'unsupported' || mode === 'mismatch')
      expect(readFileSync(path, 'utf8')).not.toContain('session/prompt');
    else expect(existsSync(path)).toBe(false);
    expect(getSessionEntry(id)?.contextUsage?.source).not.toBe('antigravity-acp');
  }
);
it.each(['cancel', 'changed', 'backend'])('discards %s measurements', async (mode) => {
  fake(mode);
  const result = refreshAgyContext(id, 'session', dir, Date.now());
  if (mode === 'changed') setProviderSessionId(id, 'next', 'antigravity');
  if (mode === 'backend') setProviderSessionId(id, 'session', 'codex');
  await result;
  expect(getSessionEntry(id)?.contextUsage).toBeUndefined();
});
it.each([
  '- Total: 400 / 1000 tokens (40%)',
  '- Context: 0 / 0 tokens (0%)',
  '- Context: 200 / 100 tokens (200%)',
  '- Context: 10 / 9007199254740992 tokens (0%)',
])('ignores %s', (text) => expect(parseAgyContextReport(text)).toBeUndefined());

it.each(['run', 'runStream'] as const)('refreshes after %s completes', async (method) => {
  fake();
  const config = {
    agent: { backend: 'antigravity', config: { workdir: dir }, platform: 'web' },
    discord: { enabled: false },
    slack: { enabled: false },
    line: { enabled: false },
    scheduler: { enabled: false },
    claudeCode: {},
  } as Config;
  const manager = new DynamicRunnerManager(config, new BackendResolver(config));
  const run = async () => ({ result: 'ok', sessionId: 'session' });
  Object.assign(manager, { defaultRunner: { run, runStream: run } });
  try {
    const options = { appSessionId: id, channelId: 'test' };
    const result =
      method === 'run'
        ? await manager.run('test', options)
        : await manager.runStream('test', {}, options);
    expect(result.result).toBe('ok');
    await vi.waitFor(() => expect(getSessionEntry(id)?.contextUsage?.usedTokens).toBe(63966), {
      timeout: 4000,
    });
  } finally {
    manager.shutdown();
  }
});

it('keeps the measurement when Discord records the same provider session again', async () => {
  fake();
  const appId = createSession('discord-test', { platform: 'discord', backend: 'antigravity' });
  setProviderSessionId(appId, 'session', 'antigravity');
  const pending = refreshAgyContext(appId, 'session', dir, Date.now());
  setSession('discord-test', 'session');
  await pending;
  expect(getSessionEntry(appId)?.contextUsage?.usedTokens).toBe(63966);
});
