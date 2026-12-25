import * as gateway from '../src/remote-worker/gateway.js';
import { afterEach, expect, it, vi } from 'vitest';
import { executeParentInstanceTool, startToolServer, stopToolServer } from '../src/tool-server.js';

afterEach(() => {
  stopToolServer();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('routes worker requests to the parent without a second gateway', async () => {
  const parentInstanceTool = vi.fn(async () => 'worker result');
  await startToolServer({ parentInstanceTool });
  const flags = { action: 'exec', worker: 'mac', 'argv-json': '["df","-h"]' };
  const res = await fetch(process.env.XANGI_TOOL_SERVER + '/api/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'remote_worker', flags }),
  });
  expect(await res.json()).toEqual({ ok: true, result: 'worker result' });
  expect(parentInstanceTool).toHaveBeenCalledWith('remote_worker', flags);
});

it('rejects unconfigured connections, other workers and pairing before gateway access', async () => {
  vi.stubEnv('XANGI_REMOTE_WORKER_CONNECTIONS', 'bot:mac');
  for (const [id, action, worker] of [
    ['other', 'list', 'mac'],
    ['bot', 'exec', 'other'],
    ['bot', 'pair-create', 'mac'],
    ['bot', 'usb-list', 'mac'],
  ]) {
    await expect(
      executeParentInstanceTool('remote_worker', { action, worker }, id)
    ).rejects.toThrow('not allowed');
  }
});

it('filters the list and passes allowed info and exec to the parent gateway', async () => {
  vi.stubEnv('XANGI_REMOTE_WORKER_CONNECTIONS', 'bot:mac,other:linux');
  const run = vi
    .spyOn(gateway, 'executeRemoteWorkerCommand')
    .mockReturnValueOnce(JSON.stringify([{ id: 'mac' }, { id: 'linux' }]))
    .mockReturnValue('ok');
  expect(JSON.parse(await executeParentInstanceTool('remote_worker', {}, 'bot'))).toEqual([
    { id: 'mac' },
  ]);
  for (const action of ['info', 'exec']) {
    const flags = { action, worker: 'mac' };
    await expect(executeParentInstanceTool('remote_worker', flags, 'bot')).resolves.toBe('ok');
    expect(run).toHaveBeenLastCalledWith(null, flags);
  }
});
