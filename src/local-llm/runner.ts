import { isSecretSession } from '../secret.js';
import { privacyConsole as console } from '../privacy-console.js';
import { openRouterRunnerEnv } from '../openrouter.js';
import { ProviderModels } from '../provider-model.js';
/**
 * ローカルLLMバックエンド — xangi本体に統合
 *
 * Ollama等のOpenAI互換APIを直接叩いてエージェントループを実行する。
 * 外部HTTPサーバー不要。
 */
import { EventEmitter } from 'events';
import { realpathSync } from 'fs';
import { resolve } from 'path';
import type { AgentRunner, RunOptions, RunResult, StreamCallbacks } from '../agent-runner.js';
import { TimeoutController } from '../timeout-controller.js';
import type { LocalLlmMode } from '../backend-resolver.js';
import type { AgentConfig } from '../config.js';
import { LOCAL_LLM_REASONING_EFFORTS, type LocalLlmReasoningEffort } from './reasoning-effort.js';
import type {
  LLMMessage,
  LLMImageContent,
  LLMTool,
  LLMToolCall,
  LLMChatOptions,
  LLMChatResponse,
} from './types.js';
import { LLMClient } from './llm-client.js';
import { formatErrorDiagnostic, isTransientNetworkError } from '../errors.js';
import { extractAttachmentPaths, encodeImageToBase64, getMimeType } from './image-utils.js';
import { getAttachmentDownloadDir } from '../file-utils.js';
import { loadWorkspaceContext } from './context.js';
import {
  getAllTools,
  toLLMTools,
  executeTool,
  registerDynamicTools,
  loadAlwaysLoadedToolNames,
  getActiveTools,
  getDeferredToolCatalog,
} from './tools.js';
import { loadSkills } from '../skills.js';
import { CHAT_SYSTEM_PROMPT_PERSISTENT, buildXangiCommands } from '../base-runner.js';
import type { ChatPlatform } from '../prompts/index.js';
import { TOOLS_USAGE_PROMPT } from '../prompts/index.js';
import {
  logPrompt,
  logResponse,
  logError,
  readSessionMessages,
  logCompactionCheckpoint,
  readLatestCompactionCheckpoint,
  type TranscriptCompactionCheckpoint,
  type TranscriptEntry,
} from '../transcript-logger.js';
import { getXangiTools } from './xangi-tools.js';
import { prependRuntimeContext } from '../runtime-context.js';
import {
  containsPseudoToolCall,
  parsePseudoToolCall,
  isSafeForRescue,
  buildStructuredFeedback,
  StreamingDriftBuffer,
  FRIENDLY_FALLBACK_MESSAGE,
} from './pseudo-toolcall.js';
import { stripToolCallArtifacts } from '../tool-call-sanitize.js';
import { createReloadingStopHookRunner, type ReloadingStopHookRunner } from '../hooks.js';
import {
  ToolTrajectoryLogger,
  loggerOptionsFromEnv,
  type TrajectoryCommon,
} from '../tool-trajectory/index.js';

const MAX_TOOL_OUTPUT_CHARS = 8000;

const STEP_LIMIT_PROMPT = `You have reached the configured agent step limit. Do not call tools. Give the user a concise status summary that clearly states what you completed, what remains, and the safest next action.`;

export const CONVERSATION_CHECKPOINT_PREFIX = '[Conversation checkpoint]\n';

const COMPACTION_SYSTEM_PROMPT = `Create a compact handoff checkpoint for the conversation prefix you receive.

Preserve only information needed to continue the conversation correctly. Use these headings when applicable:
- Goal
- Constraints
- Progress
- Key decisions
- Next steps
- Critical context

Preserve exact file paths, function names, commands, identifiers, errors, and unresolved requests. Do not invent facts. Do not answer the user or call tools. You have no tools available for this request. Write only the checkpoint in plain text; do not generate tool calls or tool-call markup.`;

/**
 * 1ターン内のagentic iteration上限。
 * 未指定 / 0 は無制限で、timeout・abort・tool loop detector を安全弁にする。
 */
export function loadAgentStepLimit(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env.LOCAL_LLM_AGENT_STEPS?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return undefined;
  return parsed === 0 ? undefined : parsed;
}

/** 1 token あたりの文字数概算（日本語混じり保守側） */
const CHARS_PER_TOKEN = 3;

/**
 * コンテキスト関連の設定（env から読み込み）
 * - LOCAL_LLM_CONTEXT_MAX_CHARS: 明示指定（最優先）
 * - 未指定時: LOCAL_LLM_NUM_CTX - SYSTEM_PROMPT_BUDGET - OUTPUT_BUDGET - SAFETY_MARGIN から逆算
 */
export interface ContextBudget {
  contextMaxChars: number;
  contextKeepLast: number;
  toolResultMaxChars: number;
  maxSessionMessages: number;
  compactionThresholdRatio: number;
  compactionThresholdTokens: number;
  compactionKeepTokens: number;
  compactionCooldownMs: number;
  /** 1画像あたりのcontext token概算。base64長はvision token数と比例しない。 */
  imageEstimateTokens: number;
  /** 計算根拠（log/test 用） */
  source: 'explicit' | 'derived';
  numCtx?: number;
  systemPromptBudgetTokens?: number;
  outputBudgetTokens?: number;
  safetyMarginTokens?: number;
}

/** 環境変数から context budget 設定を読み込む */
export function loadContextBudget(env: NodeJS.ProcessEnv = process.env): ContextBudget {
  const contextKeepLast = env.LOCAL_LLM_CONTEXT_KEEP_LAST
    ? parseInt(env.LOCAL_LLM_CONTEXT_KEEP_LAST, 10)
    : 10;
  const toolResultMaxChars = env.LOCAL_LLM_TOOL_RESULT_MAX_CHARS
    ? parseInt(env.LOCAL_LLM_TOOL_RESULT_MAX_CHARS, 10)
    : 4000;
  const maxSessionMessages = env.LOCAL_LLM_MAX_SESSION_MESSAGES
    ? parseInt(env.LOCAL_LLM_MAX_SESSION_MESSAGES, 10)
    : 50;
  const numCtxRaw = env.LOCAL_LLM_NUM_CTX ? parseInt(env.LOCAL_LLM_NUM_CTX, 10) : 32768;
  const numCtx = Number.isSafeInteger(numCtxRaw) && numCtxRaw > 1 ? numCtxRaw : 32768;
  const thresholdRatioRaw = env.LOCAL_LLM_COMPACTION_THRESHOLD_RATIO
    ? parseFloat(env.LOCAL_LLM_COMPACTION_THRESHOLD_RATIO)
    : 0.3;
  const compactionThresholdRatio =
    Number.isFinite(thresholdRatioRaw) && thresholdRatioRaw > 0 && thresholdRatioRaw < 1
      ? thresholdRatioRaw
      : 0.3;
  const compactionThresholdTokens = Math.max(2, Math.floor(numCtx * compactionThresholdRatio));
  const defaultKeepTokens = Math.min(12_000, Math.max(2_000, Math.floor(numCtx * 0.1)));
  const keepTokensRaw = env.LOCAL_LLM_COMPACTION_KEEP_TOKENS
    ? parseInt(env.LOCAL_LLM_COMPACTION_KEEP_TOKENS, 10)
    : defaultKeepTokens;
  const requestedKeepTokens =
    Number.isSafeInteger(keepTokensRaw) && keepTokensRaw > 0 ? keepTokensRaw : defaultKeepTokens;
  const compactionKeepTokens = Math.min(
    requestedKeepTokens,
    Math.max(1, Math.floor(compactionThresholdTokens / 2))
  );
  const cooldownRaw = env.LOCAL_LLM_COMPACTION_COOLDOWN_MS
    ? parseInt(env.LOCAL_LLM_COMPACTION_COOLDOWN_MS, 10)
    : 60_000;
  const compactionCooldownMs =
    Number.isSafeInteger(cooldownRaw) && cooldownRaw >= 0 ? cooldownRaw : 60_000;
  const imageEstimateRaw = env.LOCAL_LLM_IMAGE_ESTIMATE_TOKENS
    ? parseInt(env.LOCAL_LLM_IMAGE_ESTIMATE_TOKENS, 10)
    : 2048;
  const imageEstimateTokens =
    Number.isSafeInteger(imageEstimateRaw) && imageEstimateRaw > 0 ? imageEstimateRaw : 2048;

  const outputBudgetTokens = env.LOCAL_LLM_OUTPUT_BUDGET_TOKENS
    ? parseInt(env.LOCAL_LLM_OUTPUT_BUDGET_TOKENS, 10)
    : 4096;
  const safetyMarginTokens = env.LOCAL_LLM_SAFETY_MARGIN_TOKENS
    ? parseInt(env.LOCAL_LLM_SAFETY_MARGIN_TOKENS, 10)
    : 1000;

  // 明示優先: LOCAL_LLM_CONTEXT_MAX_CHARS
  if (env.LOCAL_LLM_CONTEXT_MAX_CHARS) {
    const explicit = parseInt(env.LOCAL_LLM_CONTEXT_MAX_CHARS, 10);
    if (!Number.isNaN(explicit) && explicit > 0) {
      return {
        contextMaxChars: explicit,
        contextKeepLast,
        toolResultMaxChars,
        maxSessionMessages,
        compactionThresholdRatio,
        compactionThresholdTokens,
        compactionKeepTokens,
        compactionCooldownMs,
        imageEstimateTokens,
        source: 'explicit',
        numCtx,
        outputBudgetTokens,
        safetyMarginTokens,
      };
    }
  }

  // 逆算: NUM_CTX から - SYSTEM_BUDGET - OUTPUT_BUDGET - SAFETY
  const systemPromptBudgetTokens = env.LOCAL_LLM_SYSTEM_PROMPT_BUDGET_TOKENS
    ? parseInt(env.LOCAL_LLM_SYSTEM_PROMPT_BUDGET_TOKENS, 10)
    : 8000;
  const historyTokens = numCtx - systemPromptBudgetTokens - outputBudgetTokens - safetyMarginTokens;
  const minChars = 8000; // 最低保証
  const derivedChars = historyTokens > 0 ? historyTokens * CHARS_PER_TOKEN : minChars;
  const contextMaxChars = Math.max(derivedChars, minChars);

  return {
    contextMaxChars,
    contextKeepLast,
    toolResultMaxChars,
    maxSessionMessages,
    compactionThresholdRatio,
    compactionThresholdTokens,
    compactionKeepTokens,
    compactionCooldownMs,
    imageEstimateTokens,
    source: 'derived',
    numCtx,
    systemPromptBudgetTokens,
    outputBudgetTokens,
    safetyMarginTokens,
  };
}

/**
 * 古い tool 結果メッセージを 1 行サマリに置換して context を圧縮する (Prune)。
 *
 * - 直近 `recentKeepCount` 件は保護 (本文を保持)
 * - それより古い tool 結果は `[<tool_name>] (M chars, pruned from old turn)` に置換
 * - 同一 file path の `read` 重複は最新のみ本文を残し、それ以外は `(deduped - see latest read of same path below)` に置換
 *
 * Hermes Agent / sst/opencode の context_compressor / overflow.ts を参考にした
 * 上流対策。LLM が tool 結果を呼び出すたびに増える context を、古い分から構造的に
 * 圧縮することで KV cache 効率と LLM の集中を改善する。head/tail 切り詰め
 * (`trimToolResult`) より粒度が粗いが、古い結果は本文不要という前提で削り込む。
 *
 * - 本文が極端に短い結果 (200 char 未満) は元から圧縮済 / コスト低なのでスキップ
 * - 既に「(... chars, pruned from old turn)」サマリ形式 (再呼出による idempotent) もスキップ
 */
export function compactOldToolResults(
  session: Session,
  recentKeepCount: number
): { compactedCount: number; bytesReclaimed: number } {
  const messages = session.messages;
  if (messages.length <= recentKeepCount) {
    return { compactedCount: 0, bytesReclaimed: 0 };
  }

  const oldIndexEnd = messages.length - recentKeepCount;

  // assistant の toolCalls から tool_call_id → name / args のマップを構築
  const callIdToName = new Map<string, string>();
  const callIdToArgs = new Map<string, unknown>();
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        callIdToName.set(tc.id, tc.name);
        callIdToArgs.set(tc.id, tc.arguments);
      }
    }
  }

  // 同一 file path の read 重複検出: 古い範囲内での「最新の index」を記録
  const latestReadIdxByPath = new Map<string, number>();
  for (let i = 0; i < oldIndexEnd; i++) {
    const msg = messages[i];
    if (msg.role !== 'tool' || !msg.toolCallId) continue;
    const name = callIdToName.get(msg.toolCallId);
    if (name !== 'read') continue;
    const args = callIdToArgs.get(msg.toolCallId);
    if (!args || typeof args !== 'object') continue;
    const path = (args as Record<string, unknown>).path;
    if (typeof path !== 'string') continue;
    latestReadIdxByPath.set(path, i);
  }

  let compactedCount = 0;
  let bytesReclaimed = 0;
  const PRUNE_MIN_BYTES = 200; // これより短い結果はスキップ
  const ALREADY_PRUNED_MARKER = ', pruned from old turn)';

  for (let i = 0; i < oldIndexEnd; i++) {
    const msg = messages[i];
    if (msg.role !== 'tool') continue;
    const originalSize = msg.content.length;
    if (originalSize < PRUNE_MIN_BYTES) continue;
    if (msg.content.endsWith(ALREADY_PRUNED_MARKER)) continue;

    const name = msg.toolCallId ? (callIdToName.get(msg.toolCallId) ?? 'tool') : 'tool';

    let summary: string;
    if (name === 'read' && msg.toolCallId) {
      const args = callIdToArgs.get(msg.toolCallId);
      const path =
        args && typeof args === 'object'
          ? ((args as Record<string, unknown>).path as unknown)
          : undefined;
      if (typeof path === 'string' && latestReadIdxByPath.get(path) !== i) {
        summary = `[read] path=${path} (${originalSize} chars, deduped - see latest read of same path below)`;
      } else {
        summary = `[read] (${originalSize} chars${ALREADY_PRUNED_MARKER}`;
      }
    } else {
      summary = `[${name}] (${originalSize} chars${ALREADY_PRUNED_MARKER}`;
    }
    msg.content = summary;
    compactedCount += 1;
    bytesReclaimed += originalSize - summary.length;
  }

  return { compactedCount, bytesReclaimed };
}

/** ツール結果を切り詰める（head/tail方式、karaagebot準拠） */
function trimToolResult(content: string, maxChars: number = MAX_TOOL_OUTPUT_CHARS): string {
  if (content.length <= maxChars) return content;
  const headChars = Math.floor(maxChars * 0.4);
  const tailChars = Math.floor(maxChars * 0.4);
  return (
    content.slice(0, headChars) +
    `\n\n... [${content.length - headChars - tailChars} chars truncated] ...\n\n` +
    content.slice(-tailChars)
  );
}

/** Trim only retry copies, oldest first. Keep tool IDs and both ends of each source. */
function makeAnswerRoom(
  messages: LLMMessage[],
  budget: ContextBudget,
  inputTokens: number | undefined,
  hint: LLMMessage,
  attempt: number
): LLMMessage[] {
  // Without provider usage, aim to reclaim one answer budget. Token counts are estimates.
  const available = inputTokens && budget.numCtx ? budget.numCtx - inputTokens : 0;
  let needed =
    (budget.outputBudgetTokens ?? 4096) +
    (budget.safetyMarginTokens ?? 1000) +
    (attempt === 0 ? estimateMessageTokens(hint) : 0) -
    available;
  const maxChars = attempt === 0 ? 1024 : 512;
  return messages.map((message) => {
    if (needed <= 0 || message.role !== 'tool' || message.content.length <= maxChars) {
      return message;
    }
    const trimmed = { ...message, content: trimToolResult(message.content, maxChars) };
    needed -= estimateMessageTokens(message) - estimateMessageTokens(trimmed);
    return trimmed;
  });
}

/** セッション（会話履歴） */
export interface Session {
  messages: LLMMessage[];
  updatedAt: number;
  /**
   * tool_search でアクティブ化された tool 名のセット。
   * 起動時 default は LOCAL_LLM_ALWAYS_LOADED_TOOLS から計算。
   * tool_search 実行で動的に拡張される（per-session）。
   */
  activeToolNames: Set<string>;
  /**
   * 直近の tool_call シグネチャ履歴 (name + args の正規化キー)。
   * 同一シグネチャが連続するとループ状態と判定し、tool 実行をスキップして
   * 「Repeated call: 別アプローチ取れ」を tool result に差し替える。
   */
  recentToolCallSigs: string[];
  /**
   * Similar-loop history, independently bounded by similarWindow. Tool identity and
   * read targets remain intact; only other arguments use fuzzy similarity.
   */
  recentToolLoopEntries: ToolLoopEntry[];
  /**
   * 冪等な tool_call (wc -c / base64 / hash / URL encode 等) の結果キャッシュ。
   * 同一シグネチャが args 微差で再呼出されたら exec せずキャッシュ返却。
   * 冪等・低価値 tool は 2 回目以降キャッシュ再利用する戦略。
   */
  idempotentResultCache: Map<string, string>;
  /**
   * 現在のターン (run()/runStream() 1 回) で実際に実行されたツール名（実行順、重複あり）。
   * Stop hook の `tools_called` ペイロードに使う。ターン開始時にリセットされる。
   * deny / ループ遮断されたツールは「実行」に数えない（冪等キャッシュ HIT は数える）。
   */
  lastTurnToolNames?: string[];
  /** compaction失敗後に再試行できる時刻。失敗ターンごとの要約連打を防ぐ。 */
  compactionRetryAfter?: number;
}

export interface SessionCompactionPlan {
  prefix: LLMMessage[];
  tail: LLMMessage[];
  firstKeptMessageId: string;
  estimatedTokensBefore: number;
  trigger: 'tokens' | 'messages' | 'chars';
}

export interface SessionCompactionResult {
  status: 'skipped' | 'cooldown' | 'compacted' | 'failed';
  checkpoint?: TranscriptCompactionCheckpoint;
  error?: string;
}

function estimateMessageTokens(message: LLMMessage, imageEstimateTokens = 2048): number {
  const toolCalls = message.toolCalls ? JSON.stringify(message.toolCalls) : '';
  const textTokens = Math.ceil((message.content.length + toolCalls.length) / CHARS_PER_TOKEN);
  const imageTokens = (message.images?.length ?? 0) * imageEstimateTokens;
  return Math.max(1, textTokens + imageTokens);
}

function estimateMessagesTokens(
  messages: readonly LLMMessage[],
  imageEstimateTokens = 2048
): number {
  return messages.reduce(
    (sum, message) => sum + estimateMessageTokens(message, imageEstimateTokens),
    0
  );
}

/**
 * 履歴を一度だけ置換するためのprefix/tail境界を計画する。
 * tailは必ずtranscript IDを持つuser messageから始め、tool call/resultを分断しない。
 */
export function planSessionCompaction(
  messages: readonly LLMMessage[],
  budget: ContextBudget
): SessionCompactionPlan | null {
  const estimatedTokensBefore = estimateMessagesTokens(messages, budget.imageEstimateTokens);
  const totalChars = messages.reduce((sum, message) => sum + message.content.length, 0);
  const trigger =
    estimatedTokensBefore >= budget.compactionThresholdTokens
      ? 'tokens'
      : messages.length > budget.maxSessionMessages
        ? 'messages'
        : totalChars > budget.contextMaxChars
          ? 'chars'
          : null;
  if (!trigger || messages.length < 2) return null;

  // Keep complete user turns within the token target. The latest turn is
  // indivisible, even when that turn alone exceeds the target.
  const boundaries = messages.flatMap((message, index) =>
    message.role === 'user' && message.transcriptEntryId ? [index] : []
  );
  if (boundaries.length === 0) return null;
  let boundary = boundaries[boundaries.length - 1];
  let suffixTokens = estimateMessagesTokens(messages.slice(boundary), budget.imageEstimateTokens);
  const fallbackStart = Math.max(0, messages.length - Math.max(1, budget.contextKeepLast));
  for (let turn = boundaries.length - 2; turn >= 0; turn--) {
    const start = boundaries[turn];
    const turnTokens = estimateMessagesTokens(
      messages.slice(start, boundary),
      budget.imageEstimateTokens
    );
    if (suffixTokens + turnTokens > budget.compactionKeepTokens) break;
    // Message/character limits remain fallback triggers for very small turns.
    if (trigger !== 'tokens' && boundary <= fallbackStart) break;
    suffixTokens += turnTokens;
    boundary = start;
  }
  if (boundary <= 0) return null;
  // A checkpoint alone contains no new history to summarize. In particular,
  // do not repeatedly summarize it while retaining an oversized latest turn.
  if (
    messages
      .slice(0, boundary)
      .every(
        (message) =>
          !message.transcriptEntryId && message.content.startsWith(CONVERSATION_CHECKPOINT_PREFIX)
      )
  )
    return null;

  return {
    prefix: messages.slice(0, boundary),
    tail: messages.slice(boundary),
    firstKeptMessageId: messages[boundary].transcriptEntryId as string,
    estimatedTokensBefore,
    trigger,
  };
}

function prepareMessagesForCompaction(messages: readonly LLMMessage[]): LLMMessage[] {
  const prepared = messages.map((message) => ({
    ...message,
    content:
      message.images && message.images.length > 0
        ? `${message.content}\n[image omitted from checkpoint]`
        : message.content,
    images: undefined,
    toolCalls: message.toolCalls?.map((toolCall) => ({
      ...toolCall,
      arguments: { ...toolCall.arguments },
    })),
  }));
  const temporarySession: Session = {
    messages: prepared,
    updatedAt: 0,
    activeToolNames: new Set(),
    recentToolCallSigs: [],
    recentToolLoopEntries: [],
    idempotentResultCache: new Map(),
  };
  compactOldToolResults(temporarySession, 0);
  return temporarySession.messages;
}

/**
 * 要約生成とcheckpoint保存の両方が成功した時だけsession.messagesを置換する。
 * 失敗時は原履歴を保持し、cooldown中は再試行しない。
 */
export async function compactSessionWithCheckpoint(
  session: Session,
  budget: ContextBudget,
  options: {
    summarize: (messages: LLMMessage[]) => Promise<string>;
    persist: (checkpoint: TranscriptCompactionCheckpoint) => boolean;
    now?: number;
  }
): Promise<SessionCompactionResult> {
  const now = options.now ?? Date.now();
  if ((session.compactionRetryAfter ?? 0) > now) return { status: 'cooldown' };

  const plan = planSessionCompaction(session.messages, budget);
  if (!plan) return { status: 'skipped' };

  try {
    const summary = (await options.summarize(prepareMessagesForCompaction(plan.prefix))).trim();
    if (!summary) throw new Error('compaction returned an empty summary');
    if (
      containsPseudoToolCall(summary) ||
      /^\s*｜+(?:DSML｜+\s*)?(?:tool_calls|calls|invoke|parameter)/m.test(summary)
    ) {
      throw new Error('compaction returned pseudo tool calls');
    }

    const compactedMessages: LLMMessage[] = [
      { role: 'user', content: `${CONVERSATION_CHECKPOINT_PREFIX}${summary}` },
      ...plan.tail,
    ];
    const checkpoint: TranscriptCompactionCheckpoint = {
      version: 1,
      summary,
      firstKeptMessageId: plan.firstKeptMessageId,
      createdAt: new Date(now).toISOString(),
      estimatedTokensBefore: plan.estimatedTokensBefore,
      estimatedTokensAfter: estimateMessagesTokens(compactedMessages, budget.imageEstimateTokens),
      messageCountBefore: session.messages.length,
      messageCountAfter: compactedMessages.length,
      trigger: plan.trigger,
    };
    if (!options.persist(checkpoint)) {
      throw new Error('failed to persist compaction checkpoint');
    }

    session.messages = compactedMessages;
    session.compactionRetryAfter = undefined;
    return { status: 'compacted', checkpoint };
  } catch (error) {
    session.compactionRetryAfter = now + budget.compactionCooldownMs;
    return {
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 同一 tool_call が何回連続したらループと判定するか */
const REPEATED_TOOL_CALL_THRESHOLD = 3;

/** 直近 tool_call シグネチャを何件保持するか */
const RECENT_TOOL_CALL_BUFFER = 8;

/** 冪等キャッシュの上限 (FIFO で古いものから捨てる) */
const IDEMPOTENT_CACHE_LIMIT = 32;

/** 正規化シグネチャの Jaccard 類似度の発火閾値 (0..1) */
const SIMILAR_SIGNATURE_THRESHOLD = 0.85;

/**
 * 直近の正規化シグネチャ群と類似度しきい値を超えるエントリが何件あったら
 * 類似ループと判定するか (今回を含めず、過去履歴中の件数)。
 * 値 2 = 過去 2 件以上類似 → 今回で 3 件目 → 発火 (完全一致 3 回と同等の厳しさ)。
 */
const SIMILAR_LOOP_MATCH_COUNT = 2;

export interface ToolLoopConfig {
  similarEnabled: boolean;
  similarThreshold: number;
  similarMatchCount: number;
  similarWindow: number;
}

interface ToolLoopEntry {
  toolName: string;
  normSig: string;
  readPath?: string;
}

const DEFAULT_TOOL_LOOP_CONFIG: Readonly<ToolLoopConfig> = {
  similarEnabled: true,
  similarThreshold: SIMILAR_SIGNATURE_THRESHOLD,
  similarMatchCount: SIMILAR_LOOP_MATCH_COUNT,
  similarWindow: RECENT_TOOL_CALL_BUFFER,
};

/** Read once per runner. Invalid numeric settings fall back together to valid defaults. */
export function loadToolLoopConfig(env: NodeJS.ProcessEnv = process.env): ToolLoopConfig {
  const number = (key: string, fallback: number): number => {
    const raw = env[key]?.trim();
    if (!raw) return fallback;
    return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ? Number(raw) : NaN;
  };
  const similarEnabled = env.LOCAL_LLM_LOOP_SIMILAR?.trim().toLowerCase() !== 'off';
  const similarThreshold = number('LOCAL_LLM_LOOP_SIMILAR_THRESHOLD', SIMILAR_SIGNATURE_THRESHOLD);
  const similarMatchCount = number('LOCAL_LLM_LOOP_SIMILAR_MATCH_COUNT', SIMILAR_LOOP_MATCH_COUNT);
  const similarWindow = number('LOCAL_LLM_LOOP_WINDOW', RECENT_TOOL_CALL_BUFFER);
  if (
    !Number.isFinite(similarThreshold) ||
    similarThreshold <= 0 ||
    similarThreshold > 1 ||
    !Number.isSafeInteger(similarMatchCount) ||
    similarMatchCount < 1 ||
    !Number.isSafeInteger(similarWindow) ||
    similarWindow < similarMatchCount ||
    similarWindow > 1024
  ) {
    return { ...DEFAULT_TOOL_LOOP_CONFIG, similarEnabled };
  }
  return { similarEnabled, similarThreshold, similarMatchCount, similarWindow };
}

/**
 * tool_call をシグネチャ文字列に正規化する (順序非依存)。
 * args が object なら key sort、それ以外は JSON.stringify。
 */
export function toolCallSignature(name: string, args: unknown): string {
  let normalizedArgs: string;
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(args as Record<string, unknown>).sort()) {
      sorted[k] = (args as Record<string, unknown>)[k];
    }
    normalizedArgs = JSON.stringify(sorted);
  } else {
    normalizedArgs = JSON.stringify(args ?? null);
  }
  return `${name}::${normalizedArgs}`;
}

/**
 * 末尾の同一シグネチャ連続回数を返す。
 * 例: [a, b, b, b] → 3 (末尾 b が 3 回連続)
 */
export function countTrailingRepeats(sigs: string[], target: string): number {
  let count = 0;
  for (let i = sigs.length - 1; i >= 0; i--) {
    if (sigs[i] === target) count++;
    else break;
  }
  return count;
}

/**
 * セッションに tool_call シグネチャを記録 + 完全一致ループ判定。
 *
 * 後方互換のため boolean を返す wrapper。詳細な kind ('exact'/'similar') が
 * 必要な場合は recordToolCallAndDetectLoop を直接使う。
 *
 * @returns true = exact または similar のいずれかでループ検出
 */
export function recordToolCallAndCheckLoop(session: Session, sig: string): boolean {
  return recordToolCallAndDetectLoop(session, sig).kind !== 'none';
}

/** ループ検出時に LLM に返す tool result メッセージ */
export function repeatedToolCallErrorMessage(toolName: string, repeats: number): string {
  return `Tool '${toolName}' has been called ${repeats} times consecutively with identical arguments. This is a loop. Stop calling this tool with these args. Try one of:
1. Call this tool with different arguments
2. Call a different tool from the active tool list
3. Stop calling tools and respond to the user in plain text — even if you can't fully answer, explain what you tried and what's missing.`;
}

/**
 * 類似ループ検出時に LLM に返す tool result メッセージ。
 * 「args 微差を試しても結果は変わらない、別 intent / 別 tool / 終了 を選べ」。
 */
export function similarToolCallErrorMessage(toolName: string, count: number): string {
  return `Tool '${toolName}' has been called with similar (normalized) arguments ${count} times within the recent window. Small wording tweaks won't change the result. Stop calling this tool with near-duplicate args. Try one of:
1. Call this tool with a substantially different intent or arguments
2. Call a different tool from the active tool list
3. Stop calling tools and respond to the user in plain text — explain what you tried and what's missing.`;
}

/** ループ検出の種類: 'none' = 未検出 / 'exact' = 完全一致 / 'similar' = 類似一致 */
export type LoopKind = 'none' | 'exact' | 'similar';

/**
 * tool_call シグネチャを「意図の同一性」レベルに正規化する。
 * - lowercase
 * - 数字 (整数/小数) を 'N' に置換
 * - ASCII 句読点を空白に置換 → 連続空白を 1 個に圧縮
 * - 前後空白を trim
 *
 * これで「args 微差で同じ意図」を Jaccard 類似度で検出しやすい形に揃える。
 */
export function normalizeSignature(sig: string): string {
  return sig
    .toLowerCase()
    .replace(/\d+(?:\.\d+)?/g, 'n')
    .replace(/[`~!@#$%^&*()_\-+=[\]{};':"\\|,.<>/?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 文字 trigram の Set を返す (短い文字列でも 1 個以上は出る、空文字列は空 Set) */
export function trigrams(s: string): Set<string> {
  const grams = new Set<string>();
  if (s.length === 0) return grams;
  const padded = ` ${s} `;
  for (let i = 0; i < padded.length - 2; i++) {
    grams.add(padded.slice(i, i + 3));
  }
  return grams;
}

/**
 * 文字 trigram ベースの Jaccard 類似度 (0..1)。
 * 言語非依存、計算 O(N+M)、短い tool_call args なら数 μs。
 * - 同一文字列: 1
 * - 完全に重複なし: 0
 * - 両方空文字列: 1 (扱いを定義)
 */
export function jaccardSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const A = trigrams(a);
  const B = trigrams(b);
  if (A.size === 0 && B.size === 0) return 1;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  const union = A.size + B.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * normSigs (過去の正規化シグネチャ群) のうち target との Jaccard 類似度が
 * threshold 以上のエントリ数を返す。
 */
export function countSimilarMatches(
  normSigs: string[],
  target: string,
  threshold: number = SIMILAR_SIGNATURE_THRESHOLD
): number {
  let count = 0;
  for (const ns of normSigs) {
    if (jaccardSimilarity(ns, target) >= threshold) count++;
  }
  return count;
}

function toolLoopEntry(sig: string, workspace: string): ToolLoopEntry {
  const separator = sig.indexOf('::');
  const toolName = separator < 0 ? '' : sig.slice(0, separator);
  const entry: ToolLoopEntry = { toolName, normSig: normalizeSignature(sig) };
  if (toolName === 'read') {
    try {
      const args = JSON.parse(sig.slice(separator + 2)) as { path?: unknown } | null;
      if (typeof args?.path === 'string' && args.path) {
        const path = resolve(workspace, args.path);
        entry.readPath = path;
        try {
          entry.readPath = realpathSync(path);
        } catch {
          // Missing/inaccessible paths still have a stable, case-sensitive lexical identity.
        }
      }
    } catch {
      // Non-JSON signatures can still use the generic similarity guard.
    }
  }
  return entry;
}

/**
 * セッションに tool_call シグネチャを記録 + ループ判定。
 *
 * - exact: 完全一致が REPEATED_TOOL_CALL_THRESHOLD (=3) 回連続
 * - similar: 同じ tool の引数を設定された履歴・閾値で比較する。
 *   read は正規化で識別情報を失わず、解決した対象パスの一致だけを数える。
 *
 * exact が優先 (完全に同一 args の繰り返しは確実なループ判定)。
 */
export function recordToolCallAndDetectLoop(
  session: Session,
  sig: string,
  config: Readonly<ToolLoopConfig> = DEFAULT_TOOL_LOOP_CONFIG,
  workspace: string = process.cwd()
): { kind: LoopKind; repeats?: number } {
  // exact 用バッファ更新
  const priorRepeats = countTrailingRepeats(session.recentToolCallSigs, sig);
  session.recentToolCallSigs.push(sig);
  if (session.recentToolCallSigs.length > RECENT_TOOL_CALL_BUFFER) {
    session.recentToolCallSigs.shift();
  }

  if (priorRepeats + 1 >= REPEATED_TOOL_CALL_THRESHOLD) {
    return { kind: 'exact', repeats: priorRepeats + 1 };
  }

  if (!config.similarEnabled) return { kind: 'none' };

  // similar 用: 既存バッファ (push 前の履歴) と比較してから今回を push
  const entry = toolLoopEntry(sig, workspace);
  if (!session.recentToolLoopEntries) session.recentToolLoopEntries = [];
  const similarPriorCount = session.recentToolLoopEntries.filter((prior) => {
    if (prior.toolName !== entry.toolName) return false;
    if (entry.readPath !== undefined || prior.readPath !== undefined) {
      return prior.readPath === entry.readPath;
    }
    return jaccardSimilarity(prior.normSig, entry.normSig) >= config.similarThreshold;
  }).length;
  session.recentToolLoopEntries.push(entry);
  if (session.recentToolLoopEntries.length > config.similarWindow) {
    session.recentToolLoopEntries.shift();
  }

  if (similarPriorCount >= config.similarMatchCount) {
    // 過去 N 件と類似 (今回含めると N+1 件目)
    return { kind: 'similar', repeats: similarPriorCount + 1 };
  }

  return { kind: 'none' };
}

/**
 * A successful file mutation changes the state that a later verification command observes.
 * Start a fresh loop-detection window so "edit -> rerun the same test" is not mistaken for
 * repeating an ineffective call. Shell commands are re-executed so external changes are observed.
 */
export function resetToolLoopHistoryAfterMutation(session: Session, toolName: string): void {
  if (toolName !== 'write' && toolName !== 'edit') return;
  session.recentToolCallSigs.length = 0;
  session.recentToolLoopEntries.length = 0;
}

/** Shell results depend on mutable files, environment and external processes. Do not cache them. */
export function isIdempotentToolCall(name: string, args: unknown): boolean {
  void name;
  void args;
  return false;
}

/** 冪等キャッシュから結果を取得 (HIT なら exec をスキップして即返却) */
export function getCachedIdempotentResult(session: Session, sig: string): string | undefined {
  return session.idempotentResultCache?.get(sig);
}

/**
 * 冪等 tool_call の結果をキャッシュに保存。
 * 上限 IDEMPOTENT_CACHE_LIMIT を超えたら最古エントリから削除 (FIFO)。
 */
export function cacheIdempotentResult(session: Session, sig: string, output: string): void {
  if (!session.idempotentResultCache) {
    session.idempotentResultCache = new Map();
  }
  if (session.idempotentResultCache.size >= IDEMPOTENT_CACHE_LIMIT) {
    const firstKey = session.idempotentResultCache.keys().next().value;
    if (firstKey !== undefined) session.idempotentResultCache.delete(firstKey);
  }
  session.idempotentResultCache.set(sig, output);
}

/** モード別の機能フラグ */
interface ModeFlags {
  tools: boolean;
  skills: boolean;
  xangiCommands: boolean;
}

// The final stream has no tool schemas even for agent turns. Check the turn permission
// at dispatch for both structured calls and pseudo-call rescue.
function executeTurnTool(toolsEnabled: boolean, ...args: Parameters<typeof executeTool>) {
  if (!toolsEnabled) throw new Error('Tool execution is disabled for this turn');
  return executeTool(...args);
}

/** モード別 defaults（agent/chat） */
const MODE_DEFAULTS: Record<LocalLlmMode, ModeFlags> = {
  agent: { tools: true, skills: true, xangiCommands: true },
  chat: { tools: false, skills: false, xangiCommands: false },
};

/** LLMエラーがセッション履歴に起因するかを判定 */
export function isSessionRelatedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('context length') ||
    msg.includes('too many tokens') ||
    msg.includes('max_tokens') ||
    msg.includes('context window') ||
    msg.includes('invalid message') ||
    msg.includes('malformed') ||
    msg.includes('400') ||
    msg.includes('422')
  );
}

/** ユーザー向けエラーメッセージを生成 */
/**
 * transcript-logger の jsonl からセッション履歴を LLMMessage[] に変換して復元する。
 *
 * プロセス再起動などで session.messages がメモリ上から失われたあと、xangi が
 * Discord/Slack の同じチャンネル（= 同じ appSessionId）で再起動した直後の最初の
 * リクエストで「過去の会話履歴を覚えていない」と振る舞ってしまうのを防ぐ。
 *
 * 制約:
 * - role: 'user' | 'assistant' のみ採用（'error' は無視）
 * - assistant の content は logResponse で {result, sessionId} 形式に保存される → result を抽出
 * - tool 呼び出しの中間メッセージは jsonl に記録されないので復元できない
 * - 画像添付（images）も raw データが残っていないので復元しない
 */
export function loadMessagesFromTranscript(workdir: string, appSessionId: string): LLMMessage[] {
  if (isSecretSession(appSessionId)) return [];
  let entries: TranscriptEntry[];
  try {
    entries = readSessionMessages(workdir, appSessionId);
  } catch (err) {
    console.warn(
      `[local-llm] Failed to read transcript for ${appSessionId}: ${err instanceof Error ? err.message : String(err)}`
    );
    return [];
  }

  const checkpoint = readLatestCompactionCheckpoint(workdir, appSessionId);
  let entriesToRestore = entries;
  const restored: LLMMessage[] = [];
  if (checkpoint) {
    const boundary = entries.findIndex((entry) => entry.id === checkpoint.firstKeptMessageId);
    if (boundary >= 0) {
      restored.push({
        role: 'user',
        content: `${CONVERSATION_CHECKPOINT_PREFIX}${checkpoint.summary}`,
      });
      entriesToRestore = entries.slice(boundary);
    }
  }

  for (const e of entriesToRestore) {
    if (e.role !== 'user' && e.role !== 'assistant') continue;
    let content = '';
    if (typeof e.content === 'string') {
      content = e.content;
    } else if (e.content && typeof e.content === 'object') {
      const rec = e.content as Record<string, unknown>;
      if (typeof rec.result === 'string') {
        content = rec.result;
      }
    }
    if (!content) continue;
    restored.push({ role: e.role, content, transcriptEntryId: e.id });
  }
  return restored;
}

export function formatLlmError(err: unknown): string {
  if (!(err instanceof Error)) return 'LLMとの通信中に予期しないエラーが発生しました。';
  const msg = err.message;
  const diagnostic = formatErrorDiagnostic(err);
  if (diagnostic.includes('ECONNREFUSED')) {
    return 'LLMサーバーに接続できませんでした。サーバーが起動しているか確認してください。';
  }
  if (/timeout|aborted/i.test(diagnostic)) {
    return 'LLMからの応答がタイムアウトしました。しばらくしてから再試行してください。';
  }
  if (isTransientNetworkError(err)) {
    return 'LLMとの通信が一時的に失敗しました。しばらくしてから再試行してください。';
  }
  if (msg.includes('401') || msg.includes('403')) {
    return 'LLMサーバーへの認証に失敗しました。APIキーを確認してください。';
  }
  if (msg.includes('429')) {
    return 'LLMサーバーのレートリミットに達しました。しばらくしてから再試行してください。';
  }
  if (msg.includes('500') || msg.includes('502') || msg.includes('503')) {
    return 'LLMサーバーで内部エラーが発生しました。しばらくしてから再試行してください。';
  }
  return `LLMエラー: ${msg}`;
}

export class LocalLlmRunner extends EventEmitter implements AgentRunner {
  private readonly skipPermissions: boolean;
  private readonly llm: LLMClient;
  private readonly workdir: string;
  private readonly sessions = new Map<string, Session>();
  private readonly sessionTtlMs = 60 * 60 * 1000; // 1時間
  private readonly activeAbortControllers = new Map<string, AbortController>();
  private readonly channelSessionIds = new Map<string, string>();
  /**
   * per-call の構造化添付ファイル収集（channelId キー）。
   * attach 系ツール（send_file）が attachFile コールバック経由で realpath を積み、
   * run()/runStream() が RunResult.attachments として返す。
   * activeAbortControllers と同じく per-channel 直列実行を前提に channelId でキーする。
   */
  private readonly pendingAttachments = new Map<string, Set<string>>();
  private readonly pendingModels = new Map<string, ProviderModels>();
  /** The total for the turn, or null if a completed request did not report usage. */
  private readonly pendingUsage = new Map<
    string,
    { inputTokens: number; cachedInputTokens?: number; outputTokens: number } | null
  >();
  /** 個別機能フラグ */
  readonly enableTools: boolean;
  readonly enableSkills: boolean;
  readonly enableXangiCommands: boolean;
  /** Context budget（env から動的計算） */
  readonly contextBudget: ContextBudget;
  private readonly requestMaxTokens: number;
  /** agentic iteration 上限。undefined はモデルが終了を選ぶまで継続 */
  readonly agentStepLimit: number | undefined;
  /** Similar-loop overrides resolved once; exact repetition protection is always enabled. */
  readonly toolLoopConfig: Readonly<ToolLoopConfig>;
  /** 起動時に解決された LocalLlmMode（per-call override がなければこれを使う） */
  readonly startupMode: LocalLlmMode;
  /** 起動時 flags（per-call override がない時のフォールバック） */
  private readonly startupFlags!: ModeFlags;
  /** tool_search 機能の有効/無効 */
  readonly toolSearchEnabled: boolean;
  /** 起動時の常駐 tool 名（per-session active set 初期値） */
  private readonly defaultActiveToolNames: Set<string>;
  /** チャンネル別タイムアウト管理（UI の +5m / 残り表示 / 自動 abort 連動） */
  private readonly timeoutController: TimeoutController;
  /**
   * 単独運用プラットフォーム ('discord' / 'slack' / 'web' / 'line')。
   * undefined なら Discord + Slack 両方のコマンドを注入する従来挙動。
   * `buildXangiCommands(this.platform)` で system prompt を組み立てる際に使う。
   */
  private readonly platform?: ChatPlatform;
  /** tool-trajectory ロガー (env XANGI_TOOL_TRAJECTORY_LOG=false で disabled) */
  private readonly trajectoryLogger: ToolTrajectoryLogger;
  /** appSessionId → 現在の turn_index (run() / runStream() 呼出ごとに +1) */
  private readonly turnIndexByAppSession = new Map<string, number>();
  /** session_start を発火済みの appSessionId 集合 (1 session 1 回のみ emit) */
  private readonly sessionStartEmitted = new Set<string>();
  /** trajectory 共通 fields 用に保持 (constructor で確定) */
  private readonly modelName: string;
  private readonly baseUrlForTrajectory: string;
  private readonly featuresForTrajectory: string[];
  /**
   * Stop hook ランナー。hooksが有効なら設定未定義でもreloaderを保持し、各gate前の
   * 追加・削除を反映する。blockならフィードバックを注入して1回だけ継続ラウンドを回す。
   */
  private readonly stopHooks: ReloadingStopHookRunner | null;

  private readonly provider: 'local-llm' | 'openrouter';

  constructor(config: AgentConfig & { platform?: ChatPlatform; provider?: 'openrouter' }) {
    super();
    this.skipPermissions = config.skipPermissions ?? process.env.SKIP_PERMISSIONS !== 'false';
    this.platform = config.platform;
    this.provider = config.provider ?? 'local-llm';
    const env = config.provider === 'openrouter' ? openRouterRunnerEnv(process.env) : process.env;
    const baseUrl = (env.LOCAL_LLM_BASE_URL || 'http://localhost:11434').replace(/\/$/, '');
    const model = config.model || env.LOCAL_LLM_MODEL || '';
    const apiKey = env.LOCAL_LLM_API_KEY || '';
    const thinking = env.LOCAL_LLM_THINKING === 'true';
    const maxTokens = env.LOCAL_LLM_MAX_TOKENS ? parseInt(env.LOCAL_LLM_MAX_TOKENS, 10) : 8192;
    const numCtx = env.LOCAL_LLM_NUM_CTX ? parseInt(env.LOCAL_LLM_NUM_CTX, 10) : undefined;
    const temperature =
      env.LOCAL_LLM_TEMPERATURE !== undefined ? parseFloat(env.LOCAL_LLM_TEMPERATURE) : undefined;
    const reasoningEffortRaw = env.LOCAL_LLM_REASONING_EFFORT?.trim().toLowerCase();
    const reasoningEffort = LOCAL_LLM_REASONING_EFFORTS.includes(
      reasoningEffortRaw as LocalLlmReasoningEffort
    )
      ? (reasoningEffortRaw as LocalLlmReasoningEffort)
      : undefined;
    if (reasoningEffortRaw && !reasoningEffort) {
      console.warn(
        `[local-llm] Ignoring invalid LOCAL_LLM_REASONING_EFFORT='${reasoningEffortRaw}'. ` +
          `Expected: ${LOCAL_LLM_REASONING_EFFORTS.join(', ')}`
      );
    }

    // 個別フラグ（環境変数で制御、未設定時はLOCAL_LLM_MODEから推定）
    const modeEnv = (env.LOCAL_LLM_MODE || '').toLowerCase();
    const defaults = MODE_DEFAULTS[modeEnv as LocalLlmMode] || MODE_DEFAULTS.agent;
    this.startupMode =
      modeEnv === 'agent' || modeEnv === 'chat' ? (modeEnv as LocalLlmMode) : 'agent';

    this.enableTools = this.startupMode !== 'chat' && env.LOCAL_LLM_TOOLS !== 'false';
    this.enableSkills =
      env.LOCAL_LLM_SKILLS !== undefined ? env.LOCAL_LLM_SKILLS !== 'false' : defaults.skills;
    this.enableXangiCommands =
      env.LOCAL_LLM_XANGI_COMMANDS !== undefined
        ? env.LOCAL_LLM_XANGI_COMMANDS !== 'false'
        : defaults.xangiCommands;
    this.llm = new LLMClient(
      baseUrl,
      model,
      apiKey,
      thinking,
      maxTokens,
      numCtx,
      temperature,
      reasoningEffort,
      config.provider
    );
    this.workdir = config.workdir || process.cwd();

    // Stop hooks (ターン終了ゲート)。設定変更は再起動せず次のgateで反映
    this.stopHooks = createReloadingStopHookRunner(this.workdir);

    // Context budget を env から計算（明示優先、未指定なら NUM_CTX から逆算）
    this.contextBudget = loadContextBudget(env);
    this.requestMaxTokens = maxTokens;
    this.agentStepLimit = loadAgentStepLimit(env);
    this.toolLoopConfig = loadToolLoopConfig(env);

    // tool_search 機能の制御
    this.toolSearchEnabled = env.LOCAL_LLM_TOOL_SEARCH_ENABLED !== 'false';
    if (this.toolSearchEnabled) {
      // 常駐 tool 名（env LOCAL_LLM_ALWAYS_LOADED_TOOLS、未指定なら builtin core + tool_search）
      this.defaultActiveToolNames = loadAlwaysLoadedToolNames(env);
    } else {
      // 無効時は全 tool を常駐扱い（従来挙動）
      this.defaultActiveToolNames = new Set(getAllTools().map((t) => t.name));
    }

    // ツールモードが有効ならxangiコマンドをツールとして登録
    if (this.enableTools) {
      const dynamicTools = [];

      if (this.enableXangiCommands) {
        const xangiTools = getXangiTools(this.platform);
        dynamicTools.push(...xangiTools);
        console.log(
          `[local-llm] Xangi commands registered as tools: ${xangiTools.map((t) => t.name).join(', ')}`
        );
      }

      if (dynamicTools.length > 0) {
        registerDynamicTools(dynamicTools);
      }
    }

    const features =
      [
        this.enableTools && 'tools',
        this.enableSkills && 'skills',
        this.enableXangiCommands && 'xangi-commands',
      ]
        .filter(Boolean)
        .join(', ') || 'chat-only';
    console.log(
      `[local-llm] LLM: ${baseUrl} (model: ${model}, thinking: ${thinking}, features: ${features})`
    );

    // 起動時 flags を保存（per-call override が無い時に使う）
    this.startupFlags = {
      tools: this.enableTools,
      skills: this.enableSkills,
      xangiCommands: this.enableXangiCommands,
    };

    // Context budget を起動時に表示
    const cb = this.contextBudget;
    if (cb.source === 'derived') {
      console.log(
        `[local-llm] Context budget (derived from NUM_CTX=${cb.numCtx}): contextMaxChars=${cb.contextMaxChars} ` +
          `(historyTokens=${cb.numCtx! - cb.systemPromptBudgetTokens! - cb.outputBudgetTokens! - cb.safetyMarginTokens!}, ` +
          `system=${cb.systemPromptBudgetTokens}, output=${cb.outputBudgetTokens}, safety=${cb.safetyMarginTokens}), ` +
          `keepLast=${cb.contextKeepLast}, toolResultMax=${cb.toolResultMaxChars}, maxMsgs=${cb.maxSessionMessages}, ` +
          `compactAt=${cb.compactionThresholdTokens} tokens, compactKeep=${cb.compactionKeepTokens} tokens`
      );
    } else {
      console.log(
        `[local-llm] Context budget (explicit): contextMaxChars=${cb.contextMaxChars}, ` +
          `keepLast=${cb.contextKeepLast}, toolResultMax=${cb.toolResultMaxChars}, maxMsgs=${cb.maxSessionMessages}, ` +
          `compactAt=${cb.compactionThresholdTokens} tokens, compactKeep=${cb.compactionKeepTokens} tokens`
      );
    }

    // タイムアウト管理: web-chat / xangi-pets が SSE 経由で残り時間表示・延長を行うため、
    // TimeoutController の timeout-* イベントを自身の emit に bubble する。
    this.timeoutController = new TimeoutController();
    for (const evt of ['timeout-started', 'timeout-extended', 'timeout-cleared'] as const) {
      this.timeoutController.on(evt, (payload) => this.emit(evt, payload));
    }

    // tool-trajectory ロガー: observability log (drift / loop / tool_search 等の発火を記録)
    // 起動時に古いログを TTL + size cap で prune する (fail-safe)
    this.modelName = model;
    this.baseUrlForTrajectory = baseUrl;
    this.featuresForTrajectory = features === 'chat-only' ? [] : features.split(', ');
    this.trajectoryLogger = new ToolTrajectoryLogger(loggerOptionsFromEnv(this.workdir));
    try {
      const pruned = this.trajectoryLogger.prune();
      if (pruned.removed > 0) {
        console.log(
          `[tool-trajectory] startup prune: removed ${pruned.removed} file(s), freed ${(pruned.freedBytes / 1024 / 1024).toFixed(2)} MB`
        );
      }
    } catch (err) {
      console.warn(
        `[tool-trajectory] startup prune failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (this.trajectoryLogger.enabled) {
      console.log(
        `[tool-trajectory] enabled (workdir=${this.workdir}/logs/tool-trajectory). Disable with XANGI_TOOL_TRAJECTORY_LOG=false`
      );
    }
  }

  /** trajectory 共通 fields を組み立てる helper */
  private trajectoryCommon(
    appSessionId: string,
    channelId?: string,
    round?: number
  ): TrajectoryCommon {
    return {
      appSessionId,
      platform: this.platform,
      backend: this.provider,
      model: this.modelName,
      channelId,
      turnIndex: this.turnIndexByAppSession.get(appSessionId),
      round,
    };
  }

  /** session_start を 1 回だけ emit する。各 run() / runStream() の冒頭で呼ぶ */
  private maybeEmitSessionStart(appSessionId: string, channelId?: string): void {
    if (this.sessionStartEmitted.has(appSessionId)) return;
    this.sessionStartEmitted.add(appSessionId);
    this.trajectoryLogger.logSessionStart(this.trajectoryCommon(appSessionId, channelId), {
      baseUrl: this.baseUrlForTrajectory,
      features: this.featuresForTrajectory,
      logger: {
        enabled: this.trajectoryLogger.enabled,
        sanitize_version: 1,
      },
    });
  }

  /** turn_index を +1 して新しい値を返す (run / runStream 冒頭) */
  private bumpTurnIndex(appSessionId: string): number {
    const cur = this.turnIndexByAppSession.get(appSessionId) ?? -1;
    const next = cur + 1;
    this.turnIndexByAppSession.set(appSessionId, next);
    return next;
  }

  /**
   * per-call mode override を解決する
   * - callMode 指定時: MODE_DEFAULTS[mode] を直接適用（起動時の個別 env 上書きは無視）
   * - 未指定時: 起動時の flags を使う
   */
  private resolveCallModeFlags(callMode?: LocalLlmMode): ModeFlags {
    if (callMode && (callMode === 'agent' || callMode === 'chat')) {
      return { ...MODE_DEFAULTS[callMode] };
    }
    return { ...this.startupFlags };
  }

  /** この channel の per-call 添付収集 Set を初期化（空にする）。 */
  private resetAttachments(channelId: string): void {
    this.pendingAttachments.set(channelId, new Set());
  }

  private addUsage(channelId: string, { usage }: { usage?: LLMChatResponse['usage'] }): void {
    const total = this.pendingUsage.get(channelId);
    if (total === null) return;
    const { inputTokens, outputTokens, cachedInputTokens } = usage ?? {};
    if (
      inputTokens === undefined ||
      outputTokens === undefined ||
      !Number.isSafeInteger(inputTokens) ||
      inputTokens < 0 ||
      !Number.isSafeInteger(outputTokens) ||
      outputTokens < 0
    ) {
      this.pendingUsage.set(channelId, null);
      return;
    }
    const cached =
      cachedInputTokens !== undefined &&
      Number.isSafeInteger(cachedInputTokens) &&
      cachedInputTokens >= 0 &&
      cachedInputTokens <= inputTokens
        ? cachedInputTokens
        : undefined;
    this.pendingUsage.set(channelId, {
      inputTokens: (total?.inputTokens ?? 0) + inputTokens,
      outputTokens: (total?.outputTokens ?? 0) + outputTokens,
      cachedInputTokens:
        cached !== undefined && (!total || total.cachedInputTokens !== undefined)
          ? (total?.cachedInputTokens ?? 0) + cached
          : undefined,
    });
  }

  private currentUsage(channelId: string) {
    return this.pendingUsage.get(channelId) ?? undefined;
  }

  private prepareTurn(
    rawPrompt: string,
    options?: RunOptions
  ): {
    sessionId: string;
    channelId: string;
    appSid: string;
    session: Session;
    callFlags: ModeFlags;
    systemPrompt: string;
    llmTools: LLMTool[];
    userMsg: LLMMessage;
  } {
    const sessionId = options?.sessionId || crypto.randomUUID();
    this.cleanupSessions();
    const channelId = options?.channelId || sessionId;
    const appSid = options?.appSessionId || channelId;
    const session = this.getOrCreateSession(sessionId, appSid);
    this.channelSessionIds.set(channelId, sessionId);
    session.lastTurnToolNames = [];
    this.resetAttachments(channelId);
    this.pendingUsage.delete(channelId);
    this.pendingModels.set(channelId, new ProviderModels());
    this.maybeEmitSessionStart(appSid, channelId);
    this.bumpTurnIndex(appSid);

    const callFlags = this.resolveCallModeFlags(options?.localLlmMode);
    const systemPrompt = this.buildSystemPrompt(callFlags);
    const llmTools = callFlags.tools ? toLLMTools(getAllTools()) : [];
    const prompt = prependRuntimeContext(rawPrompt, this.workdir);
    const userMsg = this.buildUserMessage(prompt);
    const promptEntry = logPrompt(this.workdir, appSid, prompt, options?.promptSource);
    userMsg.transcriptEntryId = promptEntry.id;
    session.messages.push(userMsg);

    return { sessionId, channelId, appSid, session, callFlags, systemPrompt, llmTools, userMsg };
  }

  /** この channel に積まれた構造化添付（realpath）を配列で返す。 */
  private drainAttachments(channelId: string): string[] {
    return [...(this.pendingAttachments.get(channelId) ?? [])];
  }

  private startTurnTimeout(channelId: string): AbortController {
    const controller = new AbortController();
    this.activeAbortControllers.set(channelId, controller);
    this.timeoutController.start(channelId, () =>
      this.activeAbortControllers.get(channelId)?.abort()
    );
    return controller;
  }

  private finishTurn(channelId: string): void {
    this.activeAbortControllers.delete(channelId);
    this.pendingAttachments.delete(channelId);
    this.pendingUsage.delete(channelId);
    this.pendingModels.delete(channelId);
    this.timeoutController.clear(channelId, 'error');
  }

  private async maybeCompactSession(
    session: Session,
    appSessionId: string,
    channelId: string,
    abortController: AbortController
  ): Promise<void> {
    const startedAt = Date.now();
    const result = await compactSessionWithCheckpoint(session, this.contextBudget, {
      summarize: async (messages) => {
        const response = await this.llm.chat(messages, {
          systemPrompt: COMPACTION_SYSTEM_PROMPT,
          toolChoice: 'none',
          maxTokens: 2048,
          temperature: 0,
          reasoningEffort: 'none',
          signal: abortController.signal,
          onModel: (model) => this.pendingModels.get(channelId)?.add(model),
        });
        abortController.signal.throwIfAborted();
        this.addUsage(channelId, response);
        return response.content;
      },
      persist: (checkpoint) => logCompactionCheckpoint(this.workdir, appSessionId, checkpoint),
    });

    if (result.status === 'compacted' && result.checkpoint) {
      console.log(
        `[local-llm] Compacted session ${appSessionId}: ` +
          `${result.checkpoint.messageCountBefore} -> ${result.checkpoint.messageCountAfter} messages, ` +
          `~${result.checkpoint.estimatedTokensBefore} -> ~${result.checkpoint.estimatedTokensAfter} tokens`
      );
      this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(appSessionId, channelId), {
        event: 'context_compaction',
        details: {
          outcome: 'compacted',
          trigger: result.checkpoint.trigger,
          duration_ms: Date.now() - startedAt,
          first_kept_message_id: result.checkpoint.firstKeptMessageId,
          messages_before: result.checkpoint.messageCountBefore,
          messages_after: result.checkpoint.messageCountAfter,
          estimated_tokens_before: result.checkpoint.estimatedTokensBefore,
          estimated_tokens_after: result.checkpoint.estimatedTokensAfter,
        },
      });
    } else if (result.status === 'failed') {
      console.warn(
        `[local-llm] Context compaction failed; keeping original history: ${result.error}`
      );
      this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(appSessionId, channelId), {
        event: 'context_compaction',
        details: {
          outcome: 'failed',
          duration_ms: Date.now() - startedAt,
          error: result.error,
          cooldown_ms: this.contextBudget.compactionCooldownMs,
        },
      });
    }
  }

  async run(rawPrompt: string, options?: RunOptions): Promise<RunResult> {
    const { sessionId, channelId, appSid, session, callFlags, systemPrompt, llmTools, userMsg } =
      this.prepareTurn(rawPrompt, options);

    const abortController = this.startTurnTimeout(channelId);

    try {
      await this.maybeCompactSession(session, appSid, channelId, abortController);
      let result = await this.executeAgentLoop(
        session,
        systemPrompt,
        llmTools,
        callFlags.tools,
        channelId,
        sessionId,
        abortController,
        options,
        appSid
      );

      // ターン終了ゲート: Stop hook が block したら 1 回だけ継続ラウンド
      // (executeAgentLoop は assistant message を内部で push するため pushRetryToHistory=false)
      // ツール無効モード (chat) では継続ラウンドでフィードバックに対処する手段
      // (schedule_add 等) が無いため、ゲート自体をスキップする
      abortController.signal.throwIfAborted();
      if (callFlags.tools) {
        result = await this.applyStopHookGate(
          session,
          result,
          { channelId, appSid },
          { pushRetryToHistory: false },
          () =>
            this.executeAgentLoop(
              session,
              systemPrompt,
              llmTools,
              callFlags.tools,
              channelId,
              sessionId,
              abortController,
              options,
              appSid
            )
        );
      }

      abortController.signal.throwIfAborted();
      session.updatedAt = Date.now();

      // トランスクリプトにレスポンスを記録
      logResponse(this.workdir, appSid, {
        result,
        sessionId,
        usage: this.currentUsage(channelId),
      });

      this.timeoutController.clear(channelId, 'completed');
      return {
        result,
        sessionId,
        attachments: this.drainAttachments(channelId),
        usage: this.currentUsage(channelId),
        ...this.pendingModels.get(channelId)?.result(),
      };
    } catch (err) {
      this.rethrowUserCancellation(session, abortController.signal);
      // セッション履歴に起因するエラーの場合、セッションをクリアしてリトライ
      if (
        !abortController.signal.aborted &&
        session.messages.length > 1 &&
        isSessionRelatedError(err)
      ) {
        console.warn(
          `[local-llm] Session-related error, retrying with fresh session: ${err instanceof Error ? err.message : String(err)}`
        );
        logError(
          this.workdir,
          appSid,
          `Session resume failed, retrying: ${err instanceof Error ? err.message : String(err)}`
        );
        this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(appSid, channelId), {
          event: 'session_retry',
          details: { reason: err instanceof Error ? err.message : String(err) },
        });

        // セッションをクリアして最後のユーザーメッセージだけ残す
        session.messages = [userMsg];

        try {
          const retryAbortController = abortController;

          const result = await this.executeAgentLoop(
            session,
            systemPrompt,
            llmTools,
            callFlags.tools,
            channelId,
            sessionId,
            retryAbortController,
            options,
            appSid
          );

          abortController.signal.throwIfAborted();
          session.updatedAt = Date.now();
          logResponse(this.workdir, appSid, {
            result,
            sessionId,
            usage: this.currentUsage(channelId),
          });

          this.timeoutController.clear(channelId, 'completed');
          return {
            result,
            sessionId,
            attachments: this.drainAttachments(channelId),
            ...this.pendingModels.get(channelId)?.result(),
          };
        } catch (retryErr) {
          this.rethrowUserCancellation(session, abortController.signal);
          const errorMsg = formatLlmError(retryErr);
          logError(
            this.workdir,
            appSid,
            `LLM chat retry failed: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`
          );
          return {
            result: errorMsg,
            sessionId,
            failed: true,
            ...this.pendingModels.get(channelId)?.result(),
          };
        }
      }

      const errorMsg = formatLlmError(err);
      logError(
        this.workdir,
        appSid,
        `LLM chat error: ${err instanceof Error ? err.message : String(err)}`
      );
      return {
        result: errorMsg,
        sessionId,
        failed: true,
        ...this.pendingModels.get(channelId)?.result(),
      };
    } finally {
      this.finishTurn(channelId);
    }
  }

  async runStream(
    rawPrompt: string,
    callbacks: StreamCallbacks,
    options?: RunOptions
  ): Promise<RunResult> {
    const { sessionId, channelId, appSid, session, callFlags, systemPrompt, llmTools, userMsg } =
      this.prepareTurn(rawPrompt, options);
    this.pendingModels.set(channelId, new ProviderModels(callbacks.onModel));
    const finalSystemPrompt = callFlags.tools
      ? this.buildFinalResponseSystemPrompt(callFlags)
      : systemPrompt;
    const abortController = this.startTurnTimeout(channelId);

    try {
      await this.maybeCompactSession(session, appSid, channelId, abortController);
      let fullText = await this.executeStreamLoop(
        session,
        systemPrompt,
        finalSystemPrompt,
        llmTools,
        callFlags.tools,
        channelId,
        sessionId,
        abortController,
        callbacks,
        options,
        appSid
      );

      session.messages.push({ role: 'assistant', content: fullText });

      // ターン終了ゲート: Stop hook が block したら 1 回だけ継続ラウンド
      // (executeStreamLoop は assistant message を push しないため pushRetryToHistory=true)
      // ツール無効モード (chat) では継続ラウンドでフィードバックに対処する手段
      // (schedule_add 等) が無いため、ゲート自体をスキップする
      abortController.signal.throwIfAborted();
      if (callFlags.tools) {
        fullText = await this.applyStopHookGate(
          session,
          fullText,
          { channelId, appSid },
          { pushRetryToHistory: true },
          () =>
            this.executeStreamLoop(
              session,
              systemPrompt,
              finalSystemPrompt,
              llmTools,
              callFlags.tools,
              channelId,
              sessionId,
              abortController,
              callbacks,
              options,
              appSid
            )
        );
      }

      abortController.signal.throwIfAborted();
      session.updatedAt = Date.now();

      // トランスクリプトにレスポンスを記録
      logResponse(this.workdir, appSid, {
        result: fullText,
        sessionId,
        usage: this.currentUsage(channelId),
      });

      this.timeoutController.clear(channelId, 'completed');
      const result: RunResult = {
        result: fullText,
        sessionId,
        attachments: this.drainAttachments(channelId),
        usage: this.currentUsage(channelId),
        ...this.pendingModels.get(channelId)?.result(),
      };
      callbacks.onTraceEvent?.({ type: 'turn_completed', usage: result.usage });
      callbacks.onComplete?.(result);
      return result;
    } catch (err) {
      this.rethrowUserCancellation(session, abortController.signal);
      // セッション履歴に起因するエラーの場合、セッションをクリアしてリトライ
      if (
        !abortController.signal.aborted &&
        session.messages.length > 1 &&
        isSessionRelatedError(err)
      ) {
        console.warn(
          `[local-llm] Session-related stream error, retrying with fresh session: ${err instanceof Error ? err.message : String(err)}`
        );
        logError(
          this.workdir,
          appSid,
          `Session resume failed (stream), retrying: ${err instanceof Error ? err.message : String(err)}`
        );
        this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(appSid, channelId), {
          event: 'session_retry',
          details: { reason: err instanceof Error ? err.message : String(err), stream: true },
        });

        // セッションをクリアして最後のユーザーメッセージだけ残す
        session.messages = [userMsg];

        try {
          const retryAbortController = abortController;

          const fullText = await this.executeStreamLoop(
            session,
            systemPrompt,
            finalSystemPrompt,
            llmTools,
            callFlags.tools,
            channelId,
            sessionId,
            retryAbortController,
            callbacks,
            options,
            appSid
          );

          session.messages.push({ role: 'assistant', content: fullText });
          abortController.signal.throwIfAborted();
          session.updatedAt = Date.now();
          logResponse(this.workdir, appSid, {
            result: fullText,
            sessionId,
            usage: this.currentUsage(channelId),
          });

          this.timeoutController.clear(channelId, 'completed');
          const result: RunResult = {
            result: fullText,
            sessionId,
            attachments: this.drainAttachments(channelId),
            ...this.pendingModels.get(channelId)?.result(),
          };
          callbacks.onComplete?.(result);
          return result;
        } catch (retryErr) {
          this.rethrowUserCancellation(session, abortController.signal);
          const error = retryErr instanceof Error ? retryErr : new Error(String(retryErr));
          const errorMsg = formatLlmError(retryErr);
          logError(this.workdir, appSid, `LLM stream retry failed: ${error.message}`);
          callbacks.onError?.(error);
          return {
            result: errorMsg,
            sessionId,
            failed: true,
            ...this.pendingModels.get(channelId)?.result(),
          };
        }
      }

      const error = err instanceof Error ? err : new Error(String(err));
      const errorMsg = formatLlmError(err);
      logError(this.workdir, appSid, `LLM stream error: ${error.message}`);
      callbacks.onError?.(error);
      return {
        result: errorMsg,
        sessionId,
        failed: true,
        ...this.pendingModels.get(channelId)?.result(),
      };
    } finally {
      this.finishTurn(channelId);
    }
  }

  private rethrowUserCancellation(session: Session, signal: AbortSignal): void {
    if (!signal.aborted) return;
    let lastCallIndex = session.messages.length - 1;
    while (lastCallIndex >= 0 && !session.messages[lastCallIndex].toolCalls?.length)
      lastCallIndex--;
    if (lastCallIndex >= 0) {
      const answered = new Set(
        session.messages.slice(lastCallIndex + 1).map((message) => message.toolCallId)
      );
      for (const call of session.messages[lastCallIndex].toolCalls ?? []) {
        if (!answered.has(call.id)) {
          session.messages.push({
            role: 'tool',
            toolCallId: call.id,
            content:
              'Turn interrupted. This tool did not return a result; effects may be incomplete. Do not assume success.',
          });
        }
      }
    }
    if (signal.reason instanceof Error && signal.reason.message === 'Request cancelled by user') {
      throw signal.reason;
    }
  }

  cancel(channelId?: string): boolean {
    if (channelId) {
      const controller = this.activeAbortControllers.get(channelId);
      if (controller) {
        controller.abort(new Error('Request cancelled by user'));
        this.activeAbortControllers.delete(channelId);
        this.timeoutController.clear(channelId, 'error');
        return true;
      }
      return false;
    }
    // channelId不明の場合は全部止める
    if (this.activeAbortControllers.size > 0) {
      for (const [id, controller] of this.activeAbortControllers) {
        controller.abort(new Error('Request cancelled by user'));
        this.activeAbortControllers.delete(id);
        this.timeoutController.clear(id, 'error');
      }
      return true;
    }
    return false;
  }

  destroy(channelId: string): boolean {
    this.cancel(channelId);
    const sessionId = this.channelSessionIds.get(channelId);
    this.sessions.delete(sessionId ?? channelId);
    this.channelSessionIds.delete(channelId);
    return true;
  }

  /**
   * Local LLM はリクエストレベルのタイムアウトを持たないため (HTTP fetch のみ)、
   * 動的延長機能は未サポート。AgentRunner interface の整合のためスタブを提供する。
   * フロント側は reason='unsupported' を見て +5m ボタンを隠す or disabled にできる。
   */
  getTimeoutState(channelId?: string): import('../agent-runner.js').TimeoutState {
    if (!channelId) return { active: false };
    return this.timeoutController.getState(channelId);
  }

  extendTimeout(
    channelId: string | undefined,
    additionalMs?: number
  ): import('../agent-runner.js').ExtendTimeoutResult {
    if (!channelId) return { ok: false, reason: 'no_active_request' };
    return this.timeoutController.extend(channelId, additionalMs);
  }

  hasRunner(channelId: string): boolean {
    return this.activeAbortControllers.has(channelId);
  }

  /**
   * エージェントループ（run用）: ツール呼び出しを含む非ストリーミング実行
   * ツール無効時は1回のLLM呼び出しで完了する。
   */
  private async executeToolCalls(
    session: Session,
    toolCalls: LLMToolCall[],
    toolsEnabled: boolean,
    channelId: string,
    logId: string,
    round: number,
    options: RunOptions | undefined,
    mediaPaths: string[],
    signal: AbortSignal,
    callbacks?: StreamCallbacks
  ): Promise<void> {
    const imageResults: LLMMessage[] = [];
    const trajectory = this.trajectoryCommon(logId, options?.channelId, round);
    const toolContext = {
      signal,
      workspace: this.workdir,
      skipPermissions: options?.skipPermissions ?? this.skipPermissions,
      channelId: options?.channelId,
      platform: this.platform,
      activateTools: (names: string[]) => {
        for (const name of names) session.activeToolNames.add(name);
        console.log(
          `[local-llm] tool_search activated: ${names.join(', ')} (active: ${session.activeToolNames.size})`
        );
      },
      attachFile: (path: string) => this.pendingAttachments.get(channelId)?.add(path),
      trajectoryLogToolSearch: (event: {
        query: string;
        candidates: Array<{ name: string; type: 'tool' | 'skill'; score: number }>;
        activated_tools: string[];
        activated_skills?: string[];
      }) => this.trajectoryLogger.logToolSearch(trajectory, event),
    };

    for (const toolCall of toolCalls) {
      signal.throwIfAborted();
      console.log(
        `[local-llm] Tool call: ${toolCall.name}(${JSON.stringify(toolCall.arguments).slice(0, 200)})`
      );
      callbacks?.onToolUse?.(toolCall.name, toolCall.arguments);
      const signature = toolCallSignature(toolCall.name, toolCall.arguments);
      const loop = recordToolCallAndDetectLoop(
        session,
        signature,
        this.toolLoopConfig,
        this.workdir
      );
      const startedAt = Date.now();
      let result;
      if (loop.kind !== 'none') {
        const repeats = loop.repeats ?? REPEATED_TOOL_CALL_THRESHOLD;
        const error =
          loop.kind === 'exact'
            ? repeatedToolCallErrorMessage(toolCall.name, repeats)
            : similarToolCallErrorMessage(toolCall.name, repeats);
        console.warn(
          `[local-llm] Tool call loop detected (${loop.kind}, ${repeats}x): ${signature.slice(0, 200)}`
        );
        this.trajectoryLogger.logLoopDetected(trajectory, {
          loop_kind: loop.kind,
          signature,
          tool_name: toolCall.name,
          action: 'blocked',
          repeats,
        });
        result = { success: false, output: '', error };
      } else {
        (session.lastTurnToolNames ??= []).push(toolCall.name);
        const cached = getCachedIdempotentResult(session, signature);
        if (cached !== undefined) {
          console.log(`[local-llm] Idempotent cache hit (skip exec): ${signature.slice(0, 200)}`);
          this.trajectoryLogger.logLoopDetected(trajectory, {
            loop_kind: 'idempotent_cache_hit',
            signature,
            tool_name: toolCall.name,
            action: 'cached',
          });
          result = { success: true, output: cached };
        } else {
          result = await executeTurnTool(
            toolsEnabled,
            toolCall.name,
            toolCall.arguments,
            toolContext
          );
          if (result.success) resetToolLoopHistoryAfterMutation(session, toolCall.name);
          if (result.success && isIdempotentToolCall(toolCall.name, toolCall.arguments)) {
            cacheIdempotentResult(session, signature, result.output);
            this.trajectoryLogger.logRunnerEvent(trajectory, {
              event: 'idempotent_cache_store',
              details: { tool_name: toolCall.name },
            });
          }
        }
      }
      const rawOutput = result.success
        ? result.output
        : `Error: ${result.error ?? 'Unknown error'}${result.output ? `\nOutput: ${result.output}` : ''}`;
      const content = trimToolResult(rawOutput, this.contextBudget.toolResultMaxChars);
      this.trajectoryLogger.logToolCall(trajectory, {
        tool_call_id: toolCall.id,
        tool_name: toolCall.name,
        args: toolCall.arguments,
        result: result.success ? rawOutput : undefined,
        error: result.success ? undefined : rawOutput,
        duration_ms: Date.now() - startedAt,
        status: result.success ? 'success' : 'error',
      });
      if (!result.success)
        logError(this.workdir, logId, `Tool ${toolCall.name} failed: ${rawOutput}`);
      console.log(
        `[local-llm] Tool result: ${result.success ? 'OK' : 'FAIL'} (${content.length} chars)`
      );
      session.messages.push({ role: 'tool', content, toolCallId: toolCall.id });
      if (result.success && result.images?.length) {
        imageResults.push({
          role: 'runtime',
          content: `[Image tool result: ${toolCall.name}] ${content}`,
          images: result.images,
        });
      }
      for (const match of rawOutput.matchAll(/^MEDIA:(.+)$/gm)) {
        const path = match[1].trim();
        if (!mediaPaths.includes(path)) {
          mediaPaths.push(path);
          console.log(`[local-llm] Media path detected from tool result: ${path}`);
        }
      }
    }
    // Complete all tool responses before appending a user-compatible image message.
    // OpenAI-compatible providers do not universally accept images in tool messages.
    session.messages.push(...imageResults);
  }

  /** Bound the wire copy, including the active turn which checkpoint compaction cannot split. */
  private prepareToolRequest(
    messages: LLMMessage[],
    options: LLMChatOptions
  ): [LLMMessage[], LLMChatOptions] {
    if (
      this.provider !== 'local-llm' ||
      (!options.tools?.length && !messages.some((m) => m.role === 'tool'))
    )
      return [messages, options];
    const b = this.contextBudget;
    const limit = (b.numCtx ?? 32768) - (b.safetyMarginTokens ?? 1000);
    const maximum = options.maxTokens ?? this.requestMaxTokens;
    const reserve = Math.min(maximum, b.outputBudgetTokens ?? 4096);
    // Approximate template overhead and count non-ASCII text more conservatively than the history heuristic.
    const tokens = (text: string) =>
      Math.ceil((text.length + 2 * (text.match(/[^\p{ASCII}]/gu)?.length ?? 0)) / 3);
    const cost = (m: LLMMessage) =>
      tokens(m.content) +
      tokens(JSON.stringify([m.toolCallId, m.toolCalls, m.reasoningDetails])) +
      16 +
      (m.images?.length ?? 0) * b.imageEstimateTokens;
    let used =
      tokens(options.systemPrompt ?? '') +
      tokens(JSON.stringify(options.toolChoice === 'none' ? [] : (options.tools ?? []))) +
      64 +
      messages.reduce((sum, m) => sum + cost(m), 0);
    let copy = messages;
    for (const size of [1024, 256]) {
      if (used + reserve <= limit) break;
      copy = copy.map((m) => {
        if (used + reserve <= limit || m.role !== 'tool' || m.content.length <= size) return m;
        const short = { ...m, content: trimToolResult(m.content, size) };
        used += cost(short) - cost(m);
        return short;
      });
    }
    if (used >= limit)
      throw new Error('入力がローカルLLMの推定上限を超えました。添付や指示を短くしてください。');
    return [copy, { ...options, maxTokens: Math.min(maximum, limit - used) }];
  }

  private async chatWithinBudget(
    messages: LLMMessage[],
    options: LLMChatOptions
  ): Promise<LLMChatResponse> {
    let request = this.prepareToolRequest(messages, options);
    for (;;) {
      options.signal?.throwIfAborted();
      try {
        return await this.llm.chat(...request);
      } catch (error) {
        if (
          this.provider !== 'local-llm' ||
          !(error instanceof Error) ||
          !/exceed_context_size_error|context_length_exceeded|exceeds the available context|maximum context length/i.test(
            error.message
          ) ||
          !messages.some((m) => m.role === 'tool')
        )
          throw error;
        // Only retry if the next request is strictly smaller. Never replay a tool.
        const size = [1024, 256].find((n) =>
          request[0].some((m) => m.role === 'tool' && m.content.length > n)
        );
        if (!size) {
          throw new Error(
            '入力を短縮しても推論サーバーの上限を超えました。ツールの再実行を防ぐため停止しました。',
            { cause: error }
          );
        }
        request = [
          request[0].map((m) =>
            m.role === 'tool' && m.content.length > size
              ? { ...m, content: trimToolResult(m.content, size) }
              : m
          ),
          request[1],
        ];
      }
    }
  }

  /** Discard incomplete generations before recording or executing any tool call. */
  private async chatWithOutputRecovery(
    session: Session,
    options: LLMChatOptions,
    channelId: string,
    logId: string
  ): Promise<LLMChatResponse> {
    let messages = session.messages;
    const hint: LLMMessage = {
      role: 'runtime',
      content:
        'Previous output incomplete. No calls from it ran. Answer briefly if evidence suffices. Otherwise retry one small complete action with all required arguments (especially content/new_string). For edits write a small section, never a suffix of discarded output. Do not repeat completed actions.',
    };
    for (let attempt = 0; ; attempt++) {
      options.signal?.throwIfAborted();
      const response = await this.chatWithinBudget(
        attempt === 0 ? messages : [...messages, hint],
        options
      );
      options.signal?.throwIfAborted();
      const missing = (response.toolCalls ?? []).flatMap((call) => {
        const schema = options.tools?.find((tool) => tool.name === call.name)?.parameters;
        const required = Array.isArray(schema?.required) ? schema.required : [];
        return required
          .filter((key): key is string => typeof key === 'string')
          .filter((key) => !Object.prototype.hasOwnProperty.call(call.arguments ?? {}, key))
          .map((key) => `${call.name}.${key}`);
      });
      if (response.finishReason !== 'length' && missing.length === 0) return response;
      this.addUsage(channelId, response);
      this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(logId, channelId), {
        event: 'incomplete_generation',
        details: {
          finish_reason: response.finishReason,
          input_tokens: response.usage?.inputTokens,
          output_tokens: response.usage?.outputTokens,
          missing_arguments: missing,
          retry: attempt,
          tool_count: response.toolCalls?.length ?? 0,
        },
      });
      if (attempt >= 2) {
        throw new Error(
          'LLMの出力が途中で切れたか、ツールの必須引数が欠けています。2回の再生成でも回復せず停止しました。不完全な呼び出しは実行していません。'
        );
      }
      if (response.finishReason === 'length') {
        messages = makeAnswerRoom(
          messages,
          this.contextBudget,
          response.usage?.inputTokens,
          hint,
          attempt
        );
      }
    }
  }

  private async executeAgentLoop(
    session: Session,
    systemPrompt: string,
    llmTools: ReturnType<typeof toLLMTools>,
    toolsEnabled: boolean,
    channelId: string,
    sessionId: string,
    abortController: AbortController,
    options?: RunOptions,
    appSessionId?: string
  ): Promise<string> {
    abortController.signal.throwIfAborted();
    const logId = appSessionId || channelId;
    // ツール無効: 1回のLLM呼び出しで完了
    if (!toolsEnabled || llmTools.length === 0) {
      let response;
      try {
        response = await this.chatWithinBudget(session.messages, {
          systemPrompt,
          signal: abortController.signal,
          onModel: (model) => this.pendingModels.get(channelId)?.add(model),
          reasoningEffort: options?.localLlmReasoningEffort,
        });
      } catch (err) {
        abortController.signal.throwIfAborted();
        const errorMsg = formatErrorDiagnostic(err);
        console.error(`[local-llm] LLM chat call failed: ${errorMsg}`);
        logError(this.workdir, logId, `LLM chat call failed: ${errorMsg}`);
        throw err;
      }
      abortController.signal.throwIfAborted();
      this.addUsage(channelId, response);
      session.messages.push({
        role: 'assistant',
        content: response.content,
        reasoningDetails: response.reasoningDetails,
      });

      // 非ストリーミング経路でも drift strip を適用する（executeStreamLoop と対称）。
      // Local LLMでは擬似テキスト (`<|channel>thought<channel|>` 等) が漏れうるため。
      return this.finalizeNonStreamContent(response.content);
    }

    let toolRounds = 0;
    let finalContent = '';
    const pendingMediaPaths: string[] = [];

    while (true) {
      abortController.signal.throwIfAborted();
      // 各 iteration の頭で active tools を再計算（tool_search で拡張された分を反映）
      const iterTools = this.toolSearchEnabled
        ? toLLMTools(getActiveTools(session.activeToolNames))
        : llmTools;

      let response;
      try {
        response = await this.chatWithOutputRecovery(
          session,
          {
            systemPrompt,
            tools: iterTools.length > 0 ? iterTools : undefined,
            signal: abortController.signal,
            onModel: (model) => this.pendingModels.get(channelId)?.add(model),
            reasoningEffort: options?.localLlmReasoningEffort,
          },
          channelId,
          logId
        );
      } catch (err) {
        abortController.signal.throwIfAborted();
        const errorMsg = formatErrorDiagnostic(err);
        console.error(`[local-llm] LLM chat call failed: ${errorMsg}`);
        logError(this.workdir, logId, `LLM chat call failed: ${errorMsg}`);
        throw err;
      }
      abortController.signal.throwIfAborted();
      this.addUsage(channelId, response);

      if (
        response.finishReason === 'stop' ||
        !response.toolCalls ||
        response.toolCalls.length === 0
      ) {
        finalContent = response.content;
        session.messages.push({
          role: 'assistant',
          content: response.content,
          reasoningDetails: response.reasoningDetails,
        });
        break;
      }

      // ツール呼び出し
      session.messages.push({
        role: 'assistant',
        content: response.content ?? '',
        toolCalls: response.toolCalls,
        reasoningDetails: response.reasoningDetails,
      });

      await this.executeToolCalls(
        session,
        response.toolCalls,
        toolsEnabled,
        channelId,
        logId,
        toolRounds,
        options,
        pendingMediaPaths,
        abortController.signal
      );

      toolRounds++;
      if (this.agentStepLimit !== undefined && toolRounds >= this.agentStepLimit) {
        console.warn(`[local-llm] Agent step limit reached (${this.agentStepLimit})`);
        session.messages.push({ role: 'runtime', content: STEP_LIMIT_PROMPT });
        const summary = await this.chatWithinBudget(session.messages, {
          systemPrompt,
          tools: iterTools.length > 0 ? iterTools : undefined,
          toolChoice: 'none',
          signal: abortController.signal,
          onModel: (model) => this.pendingModels.get(channelId)?.add(model),
          reasoningEffort: options?.localLlmReasoningEffort,
        });
        this.addUsage(channelId, summary);
        finalContent = summary.content;
        session.messages.push({ role: 'assistant', content: finalContent });
        break;
      }
    }

    // drift strip を MEDIA 追記の前に適用する（executeStreamLoop と同じ順序）。
    // scheduler / slash command 経路はこの非ストリーミングループを通るため、ここで
    // strip しないと `<|channel>thought<channel|>` 等の擬似テキストが Discord に漏れる。
    finalContent = this.finalizeNonStreamContent(finalContent);

    // ツール結果から検出したMEDIA:パスを最終応答に追記
    if (pendingMediaPaths.length > 0) {
      finalContent += '\n' + pendingMediaPaths.map((p) => `MEDIA:${p}`).join('\n');
    }

    return finalContent;
  }

  /**
   * ターン終了ゲート: Stop hook 群を実行し、block されたらフィードバックを
   * system message として注入して 1 回だけ継続ラウンドを回す。
   *
   * 設計原則:
   * - フェイルオープン: hook 実行の異常はすべて素通り（firstText をそのまま返す）
   * - 1 ターン 1 ナッジ: 継続ラウンドの結果は再チェックしない（block 無限ループ防止）。
   *   hook は「強制」ではなく「確認を 1 回挟む」装置
   * - 履歴整合: 呼び出し側が assistant(firstText) を履歴に積んだ後に呼ぶこと。
   *   gate は system(feedback) を積み、継続ラウンド後に pushRetryToHistory に応じて
   *   assistant(retryText) を積む（executeAgentLoop は内部で push するため false を渡す）
   *
   * @returns Discord 等へ返す最終テキスト（block 時は firstText + 継続ラウンドの連結）
   */
  private async applyStopHookGate(
    session: Session,
    firstText: string,
    meta: { channelId: string; appSid: string },
    opts: { pushRetryToHistory: boolean },
    rerun: () => Promise<string>
  ): Promise<string> {
    if (!this.stopHooks) return firstText;

    let verdict;
    try {
      verdict = await this.stopHooks.run({
        hook_event_name: 'Stop',
        session_id: meta.appSid,
        cwd: this.workdir,
        stop_hook_active: false,
        last_assistant_message: firstText,
        channel_id: meta.channelId,
        tools_called: [...(session.lastTurnToolNames ?? [])],
      });
    } catch (err) {
      console.warn(`[local-llm] Stop hook gate failed (fail-open): ${String(err)}`);
      return firstText;
    }
    if (!verdict.block || !verdict.reason) return firstText;

    console.log(`[local-llm] Stop hook blocked turn end: ${verdict.reason.slice(0, 200)}`);
    this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(meta.appSid, meta.channelId), {
      event: 'stop_hook_block',
      details: { reason: verdict.reason.slice(0, 500) },
    });

    session.messages.push({
      role: 'runtime',
      content: `[STOP HOOK FEEDBACK]\n${verdict.reason}\n[END STOP HOOK FEEDBACK]\n\nA turn-end verification hook blocked this response. Address the feedback now (call the required tool or revise your statement), then give a short follow-up reply to the user.`,
    });

    let retryText: string;
    try {
      retryText = await rerun();
    } catch (err) {
      // 継続ラウンドの失敗で元の応答まで失わない（注入済み system message は履歴に残るが実害なし）
      console.warn(`[local-llm] Stop hook continuation round failed: ${String(err)}`);
      return firstText;
    }
    if (opts.pushRetryToHistory) {
      session.messages.push({ role: 'assistant', content: retryText });
    }

    const trimmedRetry = retryText.trim();
    if (!trimmedRetry) return firstText;
    if (!firstText.trim()) return retryText;
    return `${firstText}\n\n${trimmedRetry}`;
  }

  /**
   * 非ストリーミング経路の最終応答を整形する。
   * executeStreamLoop の最終 fallback（drift strip + 空 fallback）と対称の責務。
   * 非ストリーミング経路には rescue/retry 機構が無いため strip + 空 fallback のみ。
   *
   * - 実応答 + drift が混在 → drift だけ strip して実応答を残す
   * - 出力が drift だけ（strip 後が空）→ 誤解を招く空応答（Discord の `✅` fallback）
   *   ではなく正直な fallback メッセージを返す
   * - 元から空（ツールだけ実行して本文無し等）→ 空のまま（既存挙動を保つ）
   */
  private finalizeNonStreamContent(text: string): string {
    const cleaned = stripToolCallArtifacts(text, { trim: true });
    if (!cleaned && text.trim()) {
      console.warn(
        `[local-llm] Output was drift-only in non-stream loop, replaced with fallback. Raw head: ${text.slice(0, 200)}`
      );
      return FRIENDLY_FALLBACK_MESSAGE;
    }
    return cleaned;
  }

  /**
   * ストリーミングループ: ツール呼び出し + 最終応答ストリーミング
   * ツールが無効な場合はツールループをスキップし、直接ストリーミングで応答する。
   */
  private async executeStreamLoop(
    session: Session,
    systemPrompt: string,
    finalSystemPrompt: string,
    llmTools: ReturnType<typeof toLLMTools>,
    toolsEnabled: boolean,
    channelId: string,
    sessionId: string,
    abortController: AbortController,
    callbacks: StreamCallbacks,
    options?: RunOptions,
    appSessionId?: string
  ): Promise<string> {
    abortController.signal.throwIfAborted();
    const logId = appSessionId || channelId;
    const pendingMediaPaths: string[] = [];

    // 最終応答 chatStream に渡すため、最後の iteration の active tools を保持
    let finalIterTools: ReturnType<typeof toLLMTools> = llmTools;
    // tool loop の chat() が既に返した最終本文。これを再利用できれば、同じ履歴を
    // tool-free chatStream() へ再送する余分な model call を避けられる。
    let terminalResponseContent: string | undefined;

    // ツール有効時のみツールループ実行
    if (toolsEnabled && llmTools.length > 0) {
      // ツールループ: non-streaming の chat() でツール呼び出しを処理
      let toolRounds = 0;
      let stepLimitReached = false;
      while (true) {
        abortController.signal.throwIfAborted();
        // 各 iteration の頭で active tools を再計算（tool_search で拡張された分を反映）
        const iterTools = this.toolSearchEnabled
          ? toLLMTools(getActiveTools(session.activeToolNames))
          : llmTools;
        finalIterTools = iterTools;

        let response;
        try {
          response = await this.chatWithOutputRecovery(
            session,
            {
              systemPrompt,
              tools: iterTools.length > 0 ? iterTools : undefined,
              signal: abortController.signal,
              onModel: (model) => this.pendingModels.get(channelId)?.add(model),
              reasoningEffort: options?.localLlmReasoningEffort,
            },
            channelId,
            logId
          );
        } catch (err) {
          abortController.signal.throwIfAborted();
          const errorMsg = formatErrorDiagnostic(err);
          console.error(`[local-llm] LLM chat call failed (stream tool loop): ${errorMsg}`);
          logError(this.workdir, logId, `LLM chat call failed (stream tool loop): ${errorMsg}`);
          throw err;
        }
        abortController.signal.throwIfAborted();
        this.addUsage(channelId, response);

        if (!response.toolCalls || response.toolCalls.length === 0) {
          terminalResponseContent = response.content;
          break;
        }

        // ツール呼び出し処理
        session.messages.push({
          role: 'assistant',
          content: response.content ?? '',
          toolCalls: response.toolCalls,
          reasoningDetails: response.reasoningDetails,
        });

        await this.executeToolCalls(
          session,
          response.toolCalls,
          toolsEnabled,
          channelId,
          logId,
          toolRounds,
          options,
          pendingMediaPaths,
          abortController.signal,
          callbacks
        );
        toolRounds++;
        if (this.agentStepLimit !== undefined && toolRounds >= this.agentStepLimit) {
          console.warn(`[local-llm] Agent step limit reached (${this.agentStepLimit})`);
          session.messages.push({ role: 'runtime', content: STEP_LIMIT_PROMPT });
          stepLimitReached = true;
          break;
        }
      }

      if (stepLimitReached) {
        finalSystemPrompt = `${finalSystemPrompt}\n\n${STEP_LIMIT_PROMPT}`;
      }
    }

    // 最終応答をストリーミングで取得
    // 最終回答では toolChoice='none' を指定する。LLMClient は OpenAI 互換実装の
    // 差を吸収するため、none 時は tools/tool_choice 自体を payload から外す。
    // tools が残ると、tool_choice を無視する chat template が tool call 指示を再注入し、
    // Step/Qwen 系の XML tool call が通常 text として漏れる。
    //
    // Step C: chatStream 完了後に drift 検出。検知時は LLM に feedback して 1 回だけ retry する。
    //   - assistant に raw drift を積む (LLM が「自分が何を吐いたか」を見られるように)
    //   - system に FEEDBACK_PROMPT を積む (どう修正すべきかを LLM に伝える)
    //   - chatStream を 1 回だけ再実行
    // Step D: retry でも drift しか出なければ親切な fallback メッセージに差し替える。
    // 直近の finalChatStreamOnce() が drift を drop したか。
    // hold buffer が strict drift を stream 途中で drop すると fullText からは drift が
    // 消えて containsPseudoToolCall が false になるため、別途このフラグで「drift があった」
    // ことを下流の rescue ループ / 最終 fallback に伝える（drift-only → 空 → 誤 ✅ を防ぐ）。
    let lastStreamDroppedDrift = false;

    const finalChatStreamOnce = async (): Promise<string> => {
      let acc = '';
      // hold buffer: streaming 中の擬似 tool_call drift を Discord に流す前に検出 + 抑止。
      // 最終 drift 検証 (Step C/D) は flush 後の fullText に対して既存通り走る。
      const driftBuffer = new StreamingDriftBuffer();
      let totalDroppedDuringStream = false;
      try {
        for await (const chunk of this.llm.chatStream(
          ...this.prepareToolRequest(session.messages, {
            systemPrompt: finalSystemPrompt,
            tools: finalIterTools.length > 0 ? finalIterTools : undefined,
            toolChoice: 'none',
            signal: abortController.signal,
            onUsage: (usage) => this.addUsage(channelId, { usage }),
            onModel: (model) => this.pendingModels.get(channelId)?.add(model),
            reasoningEffort: options?.localLlmReasoningEffort,
          })
        )) {
          abortController.signal.throwIfAborted();
          const { release, dropped } = driftBuffer.feed(chunk);
          if (dropped) totalDroppedDuringStream = true;
          if (release.length > 0) {
            acc += release;
            callbacks.onText?.(release, acc);
          }
          // release が空でも続行 (次の chunk で確定するまで hold)
        }
      } catch (err) {
        abortController.signal.throwIfAborted();
        const errorMsg = formatErrorDiagnostic(err);
        console.error(`[local-llm] LLM chatStream failed: ${errorMsg}`);
        logError(this.workdir, logId, `LLM chatStream failed: ${errorMsg}`);
        throw err;
      }
      abortController.signal.throwIfAborted();
      // stream 終了: 残った hold を最終応答にマージ (Step C/D の最終 drift 検証に通す)
      const { release: tail, droppedAny } = driftBuffer.flush();
      if (tail.length > 0) {
        acc += tail;
        callbacks.onText?.(tail, acc);
      }
      if (totalDroppedDuringStream || droppedAny) {
        console.warn(
          `[local-llm] StreamingDriftBuffer dropped partial drift patterns during streaming`
        );
        this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(logId, options?.channelId), {
          event: 'streaming_hold_buffer_drop',
          details: {
            dropped_during_stream: totalDroppedDuringStream,
            dropped_on_flush: droppedAny,
          },
        });
      }
      lastStreamDroppedDrift = totalDroppedDuringStream || droppedAny;
      return acc;
    };

    let fullText: string;
    if (terminalResponseContent?.trim()) {
      // chat() の最終本文もstream経路と同じbufferへ通し、擬似tool callをDiscordへ
      // 漏らさない。clean textならそのまま1回通知し、追加LLM callは行わない。
      const driftBuffer = new StreamingDriftBuffer();
      const { release, dropped } = driftBuffer.feed(terminalResponseContent);
      const { release: tail, droppedAny } = driftBuffer.flush();
      fullText = release + tail;
      lastStreamDroppedDrift = dropped || droppedAny;
      if (fullText) callbacks.onText?.(fullText, fullText);
      this.trajectoryLogger.logRunnerEvent(this.trajectoryCommon(logId, options?.channelId), {
        event: 'terminal_response_reused',
        details: { chars: terminalResponseContent.length },
      });
    } else {
      fullText = await finalChatStreamOnce();
    }

    // Step C: strict drift 検出 → parse-and-execute rescue または
    // structured feedback で bounded retry (Kmax=2)
    //
    // 旧実装は generic prompt で 1 回 retry → strip して短い fallback で出力意図を
    // 捨てていた。今回 parse 試行 → 安全なら rescue 実行、危険なら構造化エラーで
    // self-correct を促す方式に変更。
    const MAX_DRIFT_RESCUE_RETRIES = 2;
    const rescueToolContext = {
      signal: abortController.signal,
      workspace: this.workdir,
      skipPermissions: options?.skipPermissions ?? this.skipPermissions,
      channelId: options?.channelId,
      platform: this.platform,
      activateTools: (names: string[]) => {
        for (const n of names) session.activeToolNames.add(n);
      },
      attachFile: (resolvedPath: string) => {
        this.pendingAttachments.get(channelId)?.add(resolvedPath);
      },
    };
    let driftRetryCount = 0;

    while (
      toolsEnabled &&
      (containsPseudoToolCall(fullText) || (lastStreamDroppedDrift && !fullText.trim())) &&
      driftRetryCount < MAX_DRIFT_RESCUE_RETRIES
    ) {
      const trajCommonDrift = this.trajectoryCommon(logId, options?.channelId, driftRetryCount);

      // stream 中に strict drift が全部 drop されて本文が空になったケース。
      // fullText に解析対象が残っていないので、plain text 再生成を明示的に促す。
      // （例: ツールで情報収集後、最終応答が `<|channel>thought<channel|>` 等の擬似テキスト
      //   だけ → hold buffer が drop → 本文が空 → 空応答が誤った成功マークになる事象を防ぐ）
      if (!fullText.trim()) {
        console.warn(
          `[local-llm] Streamed response was drift-only (dropped to empty), requesting plain-text regeneration (retry ${driftRetryCount + 1}/${MAX_DRIFT_RESCUE_RETRIES}).`
        );
        this.trajectoryLogger.logDriftRescue(trajCommonDrift, {
          raw_text_head: '(dropped during streaming)',
          safety_verdict: 'dropped_empty',
          executed: false,
          failure_reason: 'stream drift dropped to empty',
        });
        session.messages.push({
          role: 'runtime',
          content: buildStructuredFeedback({
            kind: 'unparseable_pseudo_call',
            reason:
              'Your previous response was discarded because it consisted only of reasoning/channel markers (e.g. <|channel>thought<channel|>) with no user-facing text.',
            hint: 'Answer the user directly in plain Japanese text. Do NOT emit <|channel>, thought, or call: markers. Use the tool results already gathered in this conversation.',
            allowed_actions: [
              'Respond to the user in plain text using the information already gathered',
            ],
          }),
        });
        driftRetryCount++;
        fullText = await finalChatStreamOnce();
        continue;
      }

      console.warn(
        `[local-llm] Pseudo tool_call drift detected (retry ${driftRetryCount + 1}/${MAX_DRIFT_RESCUE_RETRIES}). Raw head: ${fullText.slice(0, 200)}`
      );

      const parsed = parsePseudoToolCall(fullText);

      // assistant に raw drift を必ず積む (LLM が「自分が何を吐いたか」を見られるように)
      session.messages.push({ role: 'assistant', content: fullText });

      if (parsed) {
        const safety = isSafeForRescue(parsed.name, parsed.args);
        const sig = toolCallSignature(parsed.name, parsed.args);

        // 同一 pseudo call が既に実行済み (冪等キャッシュ HIT) なら再実行禁止、
        // already_executed feedback で回答生成へ寄せる
        const cachedResult = getCachedIdempotentResult(session, sig);
        if (cachedResult !== undefined) {
          console.log(
            `[local-llm] Pseudo tool_call already_executed: ${parsed.name} (sig matches cache)`
          );
          this.trajectoryLogger.logDriftRescue(trajCommonDrift, {
            raw_text_head: fullText,
            parsed_name: parsed.name,
            parsed_args: parsed.args,
            safety_verdict: 'already_executed',
            executed: false,
            failure_reason: 'idempotent cache hit',
          });
          session.messages.push({
            role: 'runtime',
            content: buildStructuredFeedback({
              kind: 'already_executed',
              attempted_tool: parsed.name,
              attempted_args: parsed.args,
              reason:
                'This tool call was already executed earlier in this turn. Result is in the conversation history.',
              hint: 'Do not re-execute. Read the prior tool result and respond to the user based on it.',
              allowed_actions: [
                'Respond to the user using the prior tool result',
                'Call a different tool if you need new information',
              ],
            }),
          });
        } else if (safety.safe) {
          // read-only safe → 救済実行
          // loop counter にも積む (rescue が無限ループに化けるのを防ぐ)
          const loopResult = recordToolCallAndDetectLoop(
            session,
            sig,
            this.toolLoopConfig,
            this.workdir
          );
          if (loopResult.kind !== 'none') {
            console.warn(
              `[local-llm] Pseudo tool_call rescue blocked by loop detection (${loopResult.kind}): ${sig.slice(0, 200)}`
            );
            this.trajectoryLogger.logDriftRescue(trajCommonDrift, {
              raw_text_head: fullText,
              parsed_name: parsed.name,
              parsed_args: parsed.args,
              safety_verdict: 'loop_blocked',
              executed: false,
              failure_reason: `loop detected (${loopResult.kind})`,
            });
            this.trajectoryLogger.logLoopDetected(trajCommonDrift, {
              loop_kind: loopResult.kind,
              signature: sig,
              tool_name: parsed.name,
              action: 'blocked',
              repeats: loopResult.repeats ?? REPEATED_TOOL_CALL_THRESHOLD,
            });
            session.messages.push({
              role: 'runtime',
              content: buildStructuredFeedback({
                kind: 'already_executed',
                attempted_tool: parsed.name,
                attempted_args: parsed.args,
                reason: `Loop detected: this tool/args pattern has been called ${loopResult.repeats ?? REPEATED_TOOL_CALL_THRESHOLD} times.`,
                hint: 'Try a different approach. Either use different args, call a different tool, or respond to the user with what you have.',
                allowed_actions: [
                  'Call a different tool with proper function_calling structure',
                  'Respond in plain text describing what you tried',
                ],
              }),
            });
          } else {
            console.log(
              `[local-llm] Pseudo tool_call rescued: ${parsed.name}(${JSON.stringify(parsed.args).slice(0, 100)})`
            );
            const rescueStart = Date.now();
            (session.lastTurnToolNames ??= []).push(parsed.name);
            const result = await executeTurnTool(
              toolsEnabled,
              parsed.name,
              parsed.args,
              rescueToolContext
            );
            if (result.success) resetToolLoopHistoryAfterMutation(session, parsed.name);
            const rescueDuration = Date.now() - rescueStart;
            const rawOutput = result.success
              ? result.output
              : `Tool ${parsed.name} failed: ${result.error}`;
            if (result.success && isIdempotentToolCall(parsed.name, parsed.args)) {
              cacheIdempotentResult(session, sig, result.output);
            }
            this.trajectoryLogger.logDriftRescue(trajCommonDrift, {
              raw_text_head: fullText,
              parsed_name: parsed.name,
              parsed_args: parsed.args,
              safety_verdict: 'safe',
              executed: true,
            });
            this.trajectoryLogger.logToolCall(trajCommonDrift, {
              tool_name: parsed.name,
              args: parsed.args,
              result: result.success ? rawOutput : undefined,
              error: result.success ? undefined : rawOutput,
              duration_ms: rescueDuration,
              status: result.success ? 'success' : 'error',
            });
            // rescue 経路では tool_call_id が無いので、runtime message として tool 結果を注入
            // (function_calling 経路の tool role と混ぜると schema が崩れるため)
            session.messages.push({
              role: 'runtime',
              ...(result.success && result.images?.length ? { images: result.images } : {}),
              content: `[RESCUED TOOL RESULT]\nTool: ${parsed.name}\nArgs: ${JSON.stringify(parsed.args)}\nResult:\n${rawOutput}\n[END RESCUED TOOL RESULT]\n\nUse this result to compose your final reply to the user. Do NOT call the same tool again in pseudo format.`,
            });
          }
        } else {
          // 副作用ありの可能性 → 構造化 rejection
          console.warn(
            `[local-llm] Pseudo tool_call rejected (unsafe): ${parsed.name} — ${safety.reason}`
          );
          this.trajectoryLogger.logDriftRescue(trajCommonDrift, {
            raw_text_head: fullText,
            parsed_name: parsed.name,
            parsed_args: parsed.args,
            safety_verdict: 'unsafe',
            executed: false,
            failure_reason: safety.reason,
          });
          session.messages.push({
            role: 'runtime',
            content: buildStructuredFeedback({
              kind: 'unsafe_tool_in_pseudo_format',
              attempted_tool: parsed.name,
              attempted_args: parsed.args,
              reason: safety.reason ?? 'Tool is not in the safe rescue allowlist.',
              hint: 'If you really need this tool, use the proper function_calling structure (not pseudo text). For read-only context gathering, prefer tools like `discord_history`, `read`, `glob`, `grep`, or `tool_search`.',
              allowed_actions: [
                'Call the tool using proper function_calling structure',
                'Choose a different read-only tool to gather context',
                'Respond in plain text without tool use',
              ],
            }),
          });
        }
      } else {
        // parse 失敗 (anchored grammar にマッチしない形式 or args parse 失敗)
        console.warn(`[local-llm] Pseudo tool_call drift could not be parsed`);
        this.trajectoryLogger.logDriftRescue(trajCommonDrift, {
          raw_text_head: fullText,
          safety_verdict: 'unparseable',
          executed: false,
          failure_reason: 'parse failed',
        });
        session.messages.push({
          role: 'runtime',
          content: buildStructuredFeedback({
            kind: 'unparseable_pseudo_call',
            reason:
              'Pseudo tool_call text detected but could not be parsed (malformed args or unknown format).',
            hint: 'Use proper function_calling structure for tool invocation. Do not write `call:fn{args}` as text.',
            allowed_actions: [
              'Call a tool using proper function_calling structure',
              'Respond to the user in plain text without tool_call-like syntax',
            ],
          }),
        });
      }

      driftRetryCount++;
      fullText = await finalChatStreamOnce();
    }

    // 最終 fallback: bounded retry 上限を超えても drift が残る → strip + 親切な fallback
    if (containsPseudoToolCall(fullText)) {
      const cleaned = stripToolCallArtifacts(fullText, { trim: true });
      console.warn(
        `[local-llm] Drift persisted after ${driftRetryCount} rescue retries. Raw head: ${fullText.slice(0, 200)}, cleaned: "${cleaned.slice(0, 100)}"`
      );
      fullText = cleaned || FRIENDLY_FALLBACK_MESSAGE;
    } else {
      // strict drift は無いが cosmetic leak (先頭/末尾の bare `thought\n` 等) は除去する。
      // stripToolCallArtifacts は strict + cosmetic + Anthropic 形式を除去する idempotent な関数。
      const cleaned = stripToolCallArtifacts(fullText, { trim: true });
      // cosmetic leak だけで本文が無かった、または stream 中に strict drift が drop されて
      // 本文が空のまま残った場合、strip 結果も空になる。空のまま返すと Discord 層の
      // `|| '✅'` fallback で誤解を招く成功マークになるため、正直な fallback に差し替える。
      // （元から空 = ツールのみ実行で本文なし、drift も無し、のケースは空のまま維持して
      //   既存挙動を壊さない）
      fullText =
        cleaned || (fullText.trim() || lastStreamDroppedDrift ? FRIENDLY_FALLBACK_MESSAGE : '');
    }

    // ツール結果から検出したMEDIA:パスを最終応答に追記
    if (pendingMediaPaths.length > 0) {
      fullText += '\n' + pendingMediaPaths.map((p) => `MEDIA:${p}`).join('\n');
    }

    return fullText;
  }

  /**
   * プロンプトからユーザーメッセージを構築する。
   * 添付ファイルに画像が含まれている場合はマルチモーダルメッセージにする。
   */
  private buildUserMessage(prompt: string): LLMMessage {
    const { imagePaths, cleanPrompt } = extractAttachmentPaths(prompt, [
      this.workdir,
      resolve(process.env.WORKSPACE_PATH || process.cwd(), 'tmp', 'web-uploads'),
      getAttachmentDownloadDir(),
    ]);

    // 画像をbase64エンコード
    const images: LLMImageContent[] = [];
    const failedImagePaths: string[] = [];
    for (const imagePath of imagePaths) {
      const base64 = encodeImageToBase64(imagePath);
      if (base64) {
        const mimeType = getMimeType(imagePath);
        images.push({ base64, mimeType });
        console.log(`[local-llm] Image attached: ${imagePath} (${mimeType})`);
      } else {
        failedImagePaths.push(imagePath);
      }
    }

    const failedAttachments = failedImagePaths.map((path) => `[Attachment] ${path}`).join('\n');
    const content = failedAttachments
      ? cleanPrompt
        ? `${cleanPrompt}\n${failedAttachments}`
        : failedAttachments
      : cleanPrompt;
    const msg: LLMMessage = { role: 'user', content };
    if (images.length > 0) {
      msg.images = images;
    }
    return msg;
  }

  /**
   * システムプロンプトを構築する
   * @param flags per-call mode override 由来の機能フラグ。未指定時は起動時 flags
   */
  private buildSystemPrompt(flags?: ModeFlags): string {
    const f = flags ?? this.startupFlags;
    const parts: string[] = [];

    // XANGI_COMMANDS注入 (platform 別に Markdown 抑制等のルールが切り替わる)
    if (f.xangiCommands) {
      const commands = buildXangiCommands(this.platform);
      parts.push(CHAT_SYSTEM_PROMPT_PERSISTENT + '\n\n## XANGI_COMMANDS.md\n\n' + commands);
    }

    // ワークスペースコンテキスト（CLAUDE.md, AGENTS.md, MEMORY.md）— 常に注入
    const context = loadWorkspaceContext(this.workdir);
    if (context) parts.push(context);

    // スキル一覧
    if (f.skills) {
      const skills = loadSkills(this.workdir);
      if (skills.length > 0) {
        const skillLines = skills
          .map((s) => `  - **${s.name}**: ${s.description}\n    SKILL.md: ${s.path}`)
          .join('\n');
        parts.push(
          `## Available Skills\n\nUse the read tool to load SKILL.md before using a skill. NEVER guess commands — always read SKILL.md first.\n${skillLines}`
        );
      }
    }

    // ツール有効時にツール使い方プロンプトを注入
    if (f.tools) {
      parts.push(TOOLS_USAGE_PROMPT);

      // tool_search 有効時: deferred tool catalog を表示
      // (アクティブセットに含まれない tool は名前+説明だけ見せる、schema は持たせない)
      if (this.toolSearchEnabled) {
        const deferred = getDeferredToolCatalog(this.defaultActiveToolNames);
        if (deferred.length > 0) {
          const lines = deferred.map((t) => `- ${t.name}: ${t.description.slice(0, 200)}`);
          parts.push(
            [
              '## Deferred Tools (load on demand via tool_search)',
              '',
              `Schemas for the following ${deferred.length} tools are not loaded. To use them:`,
              '1. Call `tool_search({query: "..."})` to activate relevant tools',
              '2. The selected tools become callable on the next turn',
              '',
              'Active tools (callable immediately): ' +
                Array.from(this.defaultActiveToolNames).join(', '),
              '',
              '### Catalog',
              ...lines,
            ].join('\n')
          );
        }
      }
    } else {
      parts.push(
        'No tools are available for this request. Answer in plain text only. Do not generate tool calls or tool-call markup.'
      );
    }

    return parts.join('\n\n');
  }

  /**
   * ツールループ後の最終回答用 system prompt。
   * tools payload だけ外しても「function call で実行」という契約が残ると、
   * モデルは利用不可な tool call をテキストで生成しうる。
   */
  private buildFinalResponseSystemPrompt(flags: ModeFlags): string {
    const promptWithoutTools = this.buildSystemPrompt({ ...flags, tools: false });
    const finalResponseInstruction = `## Final answer

The tool execution phase is over. Use tool results in the conversation history to answer in normal user-facing text only. Do not generate tool calls, XML, function calls, or reasoning markers.`;
    return [promptWithoutTools, finalResponseInstruction].filter(Boolean).join('\n\n');
  }

  private getOrCreateSession(sessionId: string, appSessionId?: string): Session {
    let session = this.sessions.get(sessionId);
    if (!session) {
      session = {
        messages: [],
        updatedAt: Date.now(),
        // 起動時の常駐 tool 名で初期化（per-session 拡張可）
        activeToolNames: new Set(this.defaultActiveToolNames),
        recentToolCallSigs: [],
        recentToolLoopEntries: [],
        idempotentResultCache: new Map(),
      };
      this.sessions.set(sessionId, session);

      // jsonl から user/assistant の履歴を復元（プロセス再起動後の文脈喪失対策）
      // tool_call の中間状態は記録対象外なので復元できない（割り切り）
      if (appSessionId) {
        const restored = loadMessagesFromTranscript(this.workdir, appSessionId);
        if (restored.length > 0) {
          session.messages = restored;
          console.log(
            `[local-llm] Restored ${session.messages.length} message(s) from transcript ${appSessionId}`
          );
        }
      }
    }
    return session;
  }

  private cleanupSessions(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (now - session.updatedAt > this.sessionTtlMs) {
        this.sessions.delete(id);
      }
    }
    for (const [channelId, sessionId] of this.channelSessionIds) {
      if (!this.sessions.has(sessionId)) this.channelSessionIds.delete(channelId);
    }
  }
}
