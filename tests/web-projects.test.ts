import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  prependWebProjectPrompt,
  validateWebProjectsState,
} from '../src/web-projects.js';

describe('Web Project validation', () => {
  const directories: string[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('blocks restart before opening an unmigrated legacy file', () => {
    const root = mkdtempSync(join(tmpdir(), 'xangi-web-projects-'));
    directories.push(root);
    writeFileSync(join(root, 'web-projects.json'), JSON.stringify({ version: 1, projects: [] }));
    expect(validateWebProjectsState(root)[0].message).toContain('旧形式');
  });

  it('reports persisted Project issues without changing the state file', () => {
    const root = mkdtempSync(join(tmpdir(), 'xangi-web-projects-'));
    directories.push(root);
    const filePath = join(root, 'web-projects.json');
    const raw = `${JSON.stringify({
      version: 1,
      projects: [
        {
          id: 'legacy-search',
          name: 'Legacy Search',
          prompt: '',
          backend: 'removed-backend',
          createdAt: '2026-08-12T00:00:00.000Z',
          updatedAt: '2026-08-12T00:00:00.000Z',
        },
      ],
    })}\n`;
    writeFileSync(filePath, raw);

    expect(validateWebProjectsState(root)).toEqual([
      expect.objectContaining({
        projectId: 'legacy-search',
        recovery: 'disable-backend-settings',
      }),
    ]);
    expect(readFileSync(filePath, 'utf8')).toBe(raw);
  });
});

describe('prependWebProjectPrompt', () => {
  it('adds only a configured prompt and keeps the user message intact', () => {
    const project = {
      id: 'project-1',
      name: '調査',
      prompt: '一次情報を優先する',
      createdAt: '2026-07-31T00:00:00.000Z',
      updatedAt: '2026-07-31T00:00:00.000Z',
    };

    expect(prependWebProjectPrompt(project, '質問')).toContain('一次情報を優先する');
    expect(prependWebProjectPrompt(project, '質問')).toMatch(/質問$/);
    expect(prependWebProjectPrompt({ ...project, prompt: '' }, '質問')).toBe('質問');
  });
});
