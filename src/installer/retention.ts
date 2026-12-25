import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, readlink, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isSemVer } from './manifest.js';
import { acquireUpdateLock, UpdateInProgressError } from './updater.js';

async function healthy(): Promise<boolean> {
  // The tool server also runs when the web UI is disabled.
  const url = process.env.XANGI_TOOL_SERVER;
  if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) return false;
  const response = await fetch(url + '/health', {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  return response.ok && (await response.json()).status === 'ok';
}

// argv can contain app/current even after that link has been switched.
// Inspect the actual executable and working directory of same-user processes.
async function activePaths(): Promise<string[]> {
  const uid = process.getuid?.();
  if (uid === undefined) return [];
  if (process.platform === 'darwin') {
    const { stdout } = await promisify(execFile)(
      '/usr/sbin/lsof',
      ['-nP', '-a', '-u', String(uid), '-d', 'cwd,txt', '-Fn'],
      { timeout: 10000, maxBuffer: 16 * 1024 * 1024 }
    );
    return stdout
      .split('\n')
      .filter((line) => line.startsWith('n'))
      .map((line) => line.slice(1));
  }
  if (process.platform !== 'linux') return [];
  const paths: string[] = [];
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    const dir = join('/proc', pid);
    try {
      if ((await stat(dir)).uid !== uid) continue;
      paths.push(await readlink(join(dir, 'exe')));
      paths.push(await readlink(join(dir, 'cwd')));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') continue;
      // The per-user systemd manager and PAM helper may deny ptrace access even to their owner.
      if (code === 'EACCES') {
        const name = (await readFile(join(dir, 'comm'), 'utf8')).trim();
        if (name === 'systemd' || name === '(sd-pam)') continue;
      }
      throw error;
    }
  }
  return paths;
}

async function isBundle(dir: string): Promise<boolean> {
  try {
    return (
      (await lstat(join(dir, 'runtime/bin/node'))).isFile() &&
      (await lstat(join(dir, 'dist/index.js'))).isFile()
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function cleanupManagedVersions(
  running = resolve(import.meta.dirname, '../..'),
  checkHealth = healthy,
  scan = activePaths
): Promise<void> {
  try {
    const versions = dirname(running);
    const appRoot = dirname(versions);
    if (basename(versions) !== 'versions' || !isSemVer(basename(running)) || !(await checkHealth()))
      return;
    const release = await acquireUpdateLock({ appRoot, updateLock: join(appRoot, 'update.lock') });
    try {
      if ((await realpath(versions)) !== versions) return;
      const current = join(appRoot, 'current');
      const previous = join(appRoot, 'previous');
      if (!(await lstat(current)).isSymbolicLink() || (await realpath(current)) !== running) return;
      const previousLink = await lstat(previous).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (!previousLink?.isSymbolicLink()) return;
      const prior = await realpath(previous);
      if (dirname(prior) !== versions || prior === running || !isSemVer(basename(prior))) return;
      const candidates = (await readdir(versions, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && isSemVer(entry.name))
        .map((entry) => join(versions, entry.name))
        .filter((dir) => dir !== running && dir !== prior);
      if (!candidates.length) return;
      const paths = await scan();
      if (!paths.includes(join(running, 'runtime/bin/node'))) return;
      for (const dir of candidates) {
        if (paths.some((path) => path === dir || path.startsWith(dir + '/'))) continue;
        if (await isBundle(dir)) await rm(dir, { recursive: true, force: true });
      }
    } finally {
      await release();
    }
  } catch (error) {
    if (!(error instanceof UpdateInProgressError))
      console.warn('[xangi] Version cleanup skipped', error);
  }
}
