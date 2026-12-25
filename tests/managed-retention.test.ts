import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanupManagedVersions } from '../src/installer/retention.js';
import { acquireUpdateLock } from '../src/installer/updater.js';

let root: string;
afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
});

async function setup() {
  root = await mkdtemp(join(tmpdir(), 'managed versions-'));
  const versions = join(root, 'versions');
  for (const name of ['1.0.0', '2.0.0', '3.0.0', '4.0.0', 'backup']) {
    const dir = join(versions, name);
    for (const file of ['dist/index.js', 'runtime/bin/node']) {
      await mkdir(join(dir, file, '..'), { recursive: true });
      await writeFile(join(dir, file), '');
    }
  }
  await mkdir(join(versions, '0.1.0'));
  await symlink(root, join(versions, '0.2.0'));
  await symlink('versions/4.0.0', join(root, 'current'));
  await symlink('versions/3.0.0', join(root, 'previous'));
  const current = join(versions, '4.0.0');
  const healthy = async () => true;
  const active = async () => [
    join(versions, '2.0.0/runtime/bin/node'),
    join(current, 'runtime/bin/node'),
  ];
  return { current, healthy, active, list: async () => (await readdir(versions)).sort() };
}

it('removes accumulated bundles only after readiness, retaining live workers and unrelated entries', async () => {
  const { current, healthy, active, list } = await setup();
  await cleanupManagedVersions(current, healthy, active);
  expect(await list()).toEqual(['0.1.0', '0.2.0', '2.0.0', '3.0.0', '4.0.0', 'backup']);
  await cleanupManagedVersions(current, healthy, async () => [join(current, 'runtime/bin/node')]);
  expect(await list()).not.toContain('2.0.0');
});

it('skips unhealthy, superseded, locked or incomplete installations', async () => {
  const { current, healthy, active, list } = await setup();
  const before = await list();
  await cleanupManagedVersions(current, async () => false, active);
  await cleanupManagedVersions(join(root, 'versions/2.0.0'), healthy, active);
  const release = await acquireUpdateLock({ appRoot: root, updateLock: join(root, 'update.lock') });
  try {
    await cleanupManagedVersions(current, healthy, active);
  } finally {
    await release();
  }
  await rm(join(root, 'previous'));
  await cleanupManagedVersions(current, healthy, active);
  expect(await list()).toEqual(before);
});

it('fails closed without failing startup when the process scan fails', async () => {
  const { current, healthy, list } = await setup();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await cleanupManagedVersions(current, healthy, async () => {
    throw new Error('scan failed');
  });
  expect(warn).toHaveBeenCalled();
  expect(await list()).toContain('1.0.0');
});
