import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALL_AGENT_BACKENDS,
  EFFORT_LEVELS,
  type AgentBackend,
  type EffortLevel,
  type LocalLlmReasoningEffort,
} from './config.js';

import type { LocalLlmMode } from './backend-resolver.js';
import { LOCAL_LLM_REASONING_EFFORTS } from './local-llm/reasoning-effort.js';

const PROJECTS_FILE = 'web-projects.json';
const PROJECTS_VERSION = 1;
const MAX_NAME_LENGTH = 80;
const MAX_PROMPT_LENGTH = 20_000;
const MAX_MODEL_LENGTH = 200;

export interface WebProjectBackendSettings {
  backend?: AgentBackend;
  model?: string;
  effort?: EffortLevel;
}

interface WebProjectBackendInput {
  backend?: AgentBackend | null;
  model?: string | null;
  effort?: EffortLevel | null;
}

export interface WebProject {
  defaultAgentId?: string;
  team?: import('./teams.js').TeamSnapshot;
  id: string;
  name: string;
  prompt: string;
  account?: string;
  backend?: AgentBackend;
  model?: string;
  effort?: EffortLevel;
  localLlmMode?: LocalLlmMode;
  localLlmReasoningEffort?: LocalLlmReasoningEffort;
  /** エージェントの作業場所。 */
  workspaceId?: string;
  createdAt: string;
  updatedAt: string;
}

interface PersistedWebProjects {
  version: 1;
  projects: WebProject[];
}

export interface WebProjectStateIssue {
  projectId?: string;
  projectName?: string;
  message: string;
  recovery: 'disable-backend-settings' | 'skip-project';
}

export const LEGACY_PROJECT_ERROR =
  '旧形式のProject・Agent・Team設定です。バックアップを取り、移行対応版で変換してから更新してください';

export function validateWebProjectsState(dataDir: string): WebProjectStateIssue[] {
  const catalogPath = join(dataDir, 'project-catalog.json');
  if (existsSync(catalogPath)) return validateProjectCatalogRaw(readFileSync(catalogPath, 'utf8'));
  const filePath = join(dataDir, PROJECTS_FILE);
  if (!existsSync(filePath)) return [];
  const issues: WebProjectStateIssue[] = [];
  try {
    parseProjects(readFileSync(filePath, 'utf8'), (issue) => issues.push(issue));
  } catch (error) {
    issues.push({
      message: error instanceof Error ? error.message : String(error),
      recovery: 'skip-project',
    });
  }
  if (!issues.length) issues.push({ message: LEGACY_PROJECT_ERROR, recovery: 'skip-project' });
  return issues;
}

export function validateProjectCatalogRaw(raw: string): WebProjectStateIssue[] {
  const issues: WebProjectStateIssue[] = [];
  try {
    const state = JSON.parse(raw);
    if (state.version !== 1 || !Array.isArray(state.projects) || !Array.isArray(state.agents))
      throw new Error('project-catalog形式が不正です');
    if (
      state.projectPromptsSeparated !== true ||
      Object.hasOwn(state, 'parties') ||
      state.projects.some((p: object) => 'goal' in p || 'materials' in p) ||
      state.agents.some((a: object) => 'expertise' in a || 'role' in a) ||
      state.teams?.some(
        (team: import('./teams.js').Team) =>
          team.leadership !== 'caller' || team.members.some((member) => member.reportsTo)
      )
    )
      throw new Error(LEGACY_PROJECT_ERROR);
    for (const items of [state.projects, state.agents])
      parseProjects(JSON.stringify({ version: 1, projects: items }), (issue) => issues.push(issue));
    for (const agent of state.agents) {
      normalizeAgentOptions(agent);
    }
  } catch (error) {
    issues.push({
      message: error instanceof Error ? error.message : String(error),
      recovery: 'skip-project',
    });
  }
  return issues;
}

export class WebProjectError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export function prependWebProjectPrompt(project: WebProject | undefined, prompt: string): string {
  if (!project?.prompt.trim()) return prompt;
  return `<web-project-context name=${JSON.stringify(project.name)}>\n${project.prompt}\n</web-project-context>\n\n${prompt}`;
}

function parseProjects(
  raw: string,
  onIssue: (issue: WebProjectStateIssue) => void = () => {}
): PersistedWebProjects {
  const parsed = JSON.parse(raw) as Partial<PersistedWebProjects>;
  if (parsed.version !== PROJECTS_VERSION || !Array.isArray(parsed.projects)) {
    throw new Error('形式が不正です');
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  const projects: WebProject[] = [];
  for (const candidate of parsed.projects) {
    const projectId = candidate && typeof candidate.id === 'string' ? candidate.id : undefined;
    const projectName =
      candidate && typeof candidate.name === 'string' ? candidate.name.trim() : undefined;
    try {
      if (
        !candidate ||
        typeof candidate.id !== 'string' ||
        typeof candidate.name !== 'string' ||
        typeof candidate.prompt !== 'string' ||
        typeof candidate.createdAt !== 'string' ||
        typeof candidate.updatedAt !== 'string'
      ) {
        throw new Error('Project項目が不正です');
      }
      const name = normalizeName(candidate.name);
      const normalizedName = name.toLocaleLowerCase();
      if (ids.has(candidate.id) || names.has(normalizedName)) {
        throw new Error('Project IDまたは名前が重複しています');
      }
      const prompt = normalizePrompt(candidate.prompt);

      let backendSettings: WebProjectBackendSettings = {};
      try {
        backendSettings = normalizeBackendSettings(candidate);
      } catch (error) {
        onIssue({
          projectId: candidate.id,
          projectName: name,
          message: error instanceof Error ? error.message : String(error),
          recovery: 'disable-backend-settings',
        });
      }
      ids.add(candidate.id);
      names.add(normalizedName);
      projects.push({
        id: candidate.id,
        name,
        prompt,
        ...backendSettings,
        workspaceId: normalizeWorkspaceId(candidate.workspaceId),
        createdAt: candidate.createdAt,
        updatedAt: candidate.updatedAt,
      });
    } catch (error) {
      onIssue({
        projectId,
        projectName,
        message: error instanceof Error ? error.message : String(error),
        recovery: 'skip-project',
      });
    }
  }
  return { version: PROJECTS_VERSION, projects };
}

export function normalizeName(value: string): string {
  const name = value.trim();
  if (!name) throw new WebProjectError('Project名を入力してください', 400);
  if (name.length > MAX_NAME_LENGTH) {
    throw new WebProjectError(`Project名は${MAX_NAME_LENGTH}文字以内にしてください`, 400);
  }
  if (
    [...name].some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    })
  ) {
    throw new WebProjectError('Project名に制御文字は使えません', 400);
  }
  return name;
}

export function normalizePrompt(value: string): string {
  const prompt = value.trim();
  if (prompt.length > MAX_PROMPT_LENGTH) {
    throw new WebProjectError(`追加プロンプトは${MAX_PROMPT_LENGTH}文字以内にしてください`, 400);
  }
  return prompt;
}

function normalizeWorkspaceId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new WebProjectError('workspaceIdが不正です', 400);
  const normalized = value.trim();
  // eslint-disable-next-line no-control-regex
  if (!normalized || normalized.length > 200 || /[\0-\x1f\x7f]/.test(normalized)) {
    throw new WebProjectError('workspaceIdが不正です', 400);
  }
  return normalized;
}

export function normalizeBackendSettings(input: WebProjectBackendInput): WebProjectBackendSettings {
  const backend = input.backend || undefined;
  if (backend !== undefined && !ALL_AGENT_BACKENDS.includes(backend)) {
    throw new WebProjectError('Projectのバックエンドが不正です', 400);
  }
  const model = input.model?.trim() || undefined;
  if (model && (model.length > MAX_MODEL_LENGTH || hasControlCharacter(model))) {
    throw new WebProjectError(`モデルIDは${MAX_MODEL_LENGTH}文字以内で入力してください`, 400);
  }
  const effort = input.effort || undefined;
  if (effort !== undefined && !EFFORT_LEVELS.includes(effort)) {
    throw new WebProjectError('Projectのeffortが不正です', 400);
  }
  if (!backend && (model || effort)) {
    throw new WebProjectError('モデルまたはeffortを設定するにはバックエンドが必要です', 400);
  }
  if (
    backend === 'openrouter' &&
    (!model || !model.includes('/') || /\s/.test(model) || model.startsWith('openrouter/'))
  ) {
    throw new WebProjectError(
      'OpenRouterの具体的なモデルID（provider/model）を指定してください',
      400
    );
  }
  return { backend, model, effort };
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

export function normalizeAgentOptions(input: Record<string, unknown>) {
  const mode = input.localLlmMode === '' ? undefined : (input.localLlmMode ?? undefined);
  const reasoning =
    input.localLlmReasoningEffort === '' ? undefined : (input.localLlmReasoningEffort ?? undefined);
  if (mode !== undefined && mode !== 'agent' && mode !== 'chat')
    throw new WebProjectError('Local LLMモードが不正です', 400);
  if (
    reasoning !== undefined &&
    !LOCAL_LLM_REASONING_EFFORTS.includes(reasoning as LocalLlmReasoningEffort)
  )
    throw new WebProjectError('Local LLMの推論強度が不正です', 400);
  if ((mode || reasoning) && input.backend !== 'local-llm' && input.backend !== 'openrouter')
    throw new WebProjectError(
      '動作モード・推論強度にはlocal-llmまたはopenrouterを指定してください',
      400
    );
  return {
    workspaceId: normalizeWorkspaceId(input.workspaceId as string | undefined) || 'default',
    localLlmMode: mode as LocalLlmMode | undefined,
    localLlmReasoningEffort: reasoning as LocalLlmReasoningEffort | undefined,
  };
}
