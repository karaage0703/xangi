import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectCatalog } from '../src/project-catalog.js';

describe('shared projects and agents', () => {
  const roots: string[] = [];
  const root = () => {
    const p = mkdtempSync(join(tmpdir(), 'catalog-'));
    roots.push(p);
    return p;
  };
  afterEach(() => roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })));
  it('persists default identity and workspace without copying global AI settings', () => {
    const dir = root();
    const catalog = new ProjectCatalog(dir);
    catalog.saveDefaultAgent({ name: 'borot', workspaceId: 'writing', backend: 'codex' });
    const reloaded = new ProjectCatalog(dir);
    expect(reloaded.defaultAgent()).toMatchObject({ id: 'xangi:default', name: 'borot', workspaceId: 'writing' });
    expect(reloaded.defaultAgent().backend).toBeUndefined();
    expect(reloaded.teamAgents().filter(a => a.id === 'xangi:default')).toHaveLength(1);
    expect(reloaded.execution(undefined, 'xangi:default')?.name).toBe('borot');
    expect(reloaded.agents()).toHaveLength(0);
  });
  it.each([
    ['projects', 'goal'], ['projects', 'materials'], ['agents', 'expertise'], ['agents', 'role'],
  ])('rejects retired %s.%s without overwriting instructions', (collection, field) => {
    const dir = root();
    const catalog = new ProjectCatalog(dir);
    catalog.saveAgent({ name: 'Writer', prompt: 'individual' });
    catalog.create({ name: 'Talk', prompt: 'shared' });
    const file = join(dir, 'project-catalog.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw[collection][0][field] = 'keep me';
    const before = JSON.stringify(raw);
    writeFileSync(file, before);
    expect(() => new ProjectCatalog(dir)).toThrow('旧形式');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
  it('selects any agent independently of projects and keeps child instructions separate', () => {
    const catalog = new ProjectCatalog(root());
    const a = catalog.saveAgent({ name: 'Writer', role: 'write', prompt: 'individual' });
    const p = catalog.create({ name: 'Team', prompt: 'shared' });
    expect(catalog.execution(p.id)?.prompt).toBe('shared');
    expect(catalog.execution(p.id, a.id)?.prompt).toBe('shared\n\nwrite\n\nindividual');
    expect(catalog.execution(undefined, a.id)?.prompt).toBe('write\n\nindividual');
    expect(catalog.get(p.id)).not.toHaveProperty('agentIds');
    expect(catalog.get(p.id)).not.toHaveProperty('defaultAgentId');
    expect(() => catalog.execution(p.id, 'missing')).toThrow('見つかりません');
    catalog.removeAgent(a.id);
    expect(catalog.get(p.id)?.prompt).toBe('shared');
  });

  it('does not shadow an old Web Project file with an empty catalog', () => {
    const dir = root();
    const old = join(dir, 'web-projects.json');
    const before = JSON.stringify({ version: 1, projects: [] });
    writeFileSync(old, before);
    expect(() => new ProjectCatalog(dir)).toThrow('旧形式');
    expect(readFileSync(old, 'utf8')).toBe(before);
    expect(() => readFileSync(join(dir, 'project-catalog.json'))).toThrow('ENOENT');
  });
  it('requires separated prompts and ignores stale Web Project backups after migration', () => {
    const dir = root();
    new ProjectCatalog(dir).create({ name: 'Current', prompt: 'keep' });
    writeFileSync(join(dir, 'web-projects.json'), '{}');
    expect(new ProjectCatalog(dir).list()[0].prompt).toBe('keep');
    const file = join(dir, 'project-catalog.json');
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    delete raw.projectPromptsSeparated;
    writeFileSync(file, JSON.stringify(raw));
    expect(() => new ProjectCatalog(dir)).toThrow('旧形式');
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(raw));
  });
  it('reuses an agent in two projects without sharing project-specific context', () => {
    const catalog = new ProjectCatalog(root());
    const a = catalog.saveAgent({
      name: 'Writer',
      role: 'write',
      prompt: 'short sentences',
      backend: 'codex',
    });
    const b = catalog.saveAgent({ name: 'Reviewer', prompt: 'review only' });
    const p = catalog.create({
      name: 'Talk',
      prompt: 'Japanese talk source',
      agentIds: [a.id, b.id],
      defaultAgentId: a.id,
    });
    const q = catalog.create({
      name: 'Book',
      prompt: 'book only',
      agentIds: [a.id],
      defaultAgentId: a.id,
    });
    expect(catalog.execution(p.id)?.prompt).toContain('talk source');
    expect(catalog.execution(p.id)?.prompt).not.toContain('review only');
    expect(catalog.execution(q.id)?.prompt).not.toContain('talk source');
    catalog.saveAgent({ prompt: 'updated' }, a.id);
    expect(catalog.execution(p.id, a.id)?.prompt).toContain('updated');
    expect(catalog.execution(q.id, a.id)?.prompt).toContain('updated');
    expect(catalog.execution(q.id, b.id)?.prompt).toBe('book only\n\nreview only');
    catalog.removeAgent(a.id);
    expect(catalog.agent(a.id)).toBeUndefined();
  });
  it('imports Studio projects idempotently without merging equal names', () => {
    const dir = root();
    let catalog = new ProjectCatalog(dir);
    const original = catalog.create({ name: 'Talk' });
    const imported = catalog.importStudio({ legacyId: 'studio-old', name: 'talk' });
    expect(imported.id).not.toBe(original.id);
    catalog = new ProjectCatalog(dir);
    expect(catalog.importStudio({ legacyId: 'studio-old', name: 'Talk' }).id).toBe(imported.id);
    expect(catalog.list()).toHaveLength(2);
  });
  it('persists agent workspace and Local LLM settings across reload and ignores project workspace', () => {
    const dir = root();
    const catalog = new ProjectCatalog(dir);
    const a = catalog.saveAgent({
      name: 'Chat agent',
      backend: 'local-llm',
      workspaceId: 'child',
      localLlmMode: 'chat',
      localLlmReasoningEffort: 'low',
    });
    const p = catalog.create({
      name: 'Shared',
      workspaceId: 'parent',
      agentIds: [a.id],
      defaultAgentId: a.id,
    });
    const reloaded = new ProjectCatalog(dir);
    for (const projectId of [p.id, undefined]) {
      expect(reloaded.execution(projectId, a.id)).toMatchObject({
        workspaceId: 'child',
        localLlmMode: 'chat',
        localLlmReasoningEffort: 'low',
      });
    }
    const before = readFileSync(join(dir, 'project-catalog.json'), 'utf8');
    for (const invalid of [
      { localLlmMode: 'bad' },
      { localLlmReasoningEffort: 'bad' },
      { workspaceId: 42 },
      { backend: 'codex' },
    ]) {
      expect(() => reloaded.saveAgent(invalid, a.id)).toThrow();
      expect(readFileSync(join(dir, 'project-catalog.json'), 'utf8')).toBe(before);
    }
    reloaded.saveAgent(
      { backend: 'codex', localLlmMode: null, localLlmReasoningEffort: null },
      a.id
    );
    expect(reloaded.agent(a.id)?.localLlmMode).toBeUndefined();
  });
});

it('ignores the retired Project channel stored by an older release', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-sync-'));
  try {
    const catalog = new ProjectCatalog(dir);
    const project = catalog.create({ name: 'Project' });
    const file = join(dir, 'project-catalog.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.projects[0].channel = { platform: 'slack', channelId: 'C1' };
    writeFileSync(file, JSON.stringify(data));
    expect(new ProjectCatalog(dir).get(project.id)).not.toHaveProperty('channel');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
