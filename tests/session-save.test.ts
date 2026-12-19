import { expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activateSession,
  createSession,
  getActiveSessionId,
  initSessions,
  updateSessionTitle,
} from '../src/sessions.js';

const fault = vi.hoisted(() => ({ partial: false }));
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>();
  return {
    ...fs,
    writeFileSync(path: string, data: string, options: BufferEncoding) {
      if (!fault.partial) return fs.writeFileSync(path, data, options);
      fs.writeFileSync(path, data.slice(0, 10), options);
      throw new Error('simulated partial write');
    },
  };
});

it('preserves the active route on missing resume and the previous snapshot on partial write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-save-'));
  const path = join(dir, 'sessions.json');
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    initSessions(dir);
    const id = createSession('thread');
    activateSession('thread', 'missing');
    expect.soft(getActiveSessionId('thread')).toBe(id);
    const before = readFileSync(path, 'utf8');
    fault.partial = true;
    updateSessionTitle(id, 'changed');
    expect(errors).toHaveBeenCalled();
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    initSessions(dir);
    expect(getActiveSessionId('thread')).toBe(id);
  } finally {
    fault.partial = false;
    errors.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
