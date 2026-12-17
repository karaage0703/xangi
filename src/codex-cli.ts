import { codexDiagnosticReader } from './backend-status.js';
import { userInputEnabled } from './user-input.js';
import { privacyConsole as console } from './privacy-console.js';
import { IncompleteAgentTurnError, NonRetryableError, isNonRetryableError } from './errors.js';
import { codexFileChanges } from './file-changes.js';
import { CodexAppServerRunner } from './codex-app-server.js';
import { readCodexTurnModels } from './codex-model-evidence.js';
import { ProviderModels } from './provider-model.js';
import type { RunOptions, RunResult, StreamCallbacks } from './agent-runner.js';
import { buildSystemPrompt } from './base-runner.js';
import type { BaseRunnerOptions } from './base-runner.js';
import { logResponse } from './transcript-logger.js';
import type { ChatPlatform } from './prompts/index.js';
import { updateSessionContextUsage } from './sessions.js';
import { readCodexContextUsage } from './usage-monitor.js';
import { CliRunnerBase, type CliStreamParser } from './cli-runner-core.js';

export interface CodexOptions extends BaseRunnerOptions {
  platform?: ChatPlatform;
}

/**
 * Codex CLI 0.98.0 の JSONL イベント型定義
 */
interface CodexEvent {
  model?: string;
  type: string;
  thread_id?: string;
  session_id?: string;
  name?: string;
  command?: string;
  arguments?: string | Record<string, unknown>;
  input?: string | Record<string, unknown>;
  item?: {
    id?: string;
    type?: string;
    text?: string;
    name?: string;
    command?: string;
    arguments?: string | Record<string, unknown>;
    input?: string | Record<string, unknown>;
    aggregated_output?: string;
    exit_code?: number | null;
    status?: string;
  };
  payload?: {
    type?: string;
    name?: string;
    command?: string;
    arguments?: string | Record<string, unknown>;
    input?: string | Record<string, unknown>;
    item?: CodexEvent['item'];
  };
  usage?: {
    input_tokens?: number;
    cached_input_tokens?: number;
    output_tokens?: number;
  };
  // エラーイベント用（type: 'error' は message、type: 'turn.failed' は error.message）
  message?: string;
  error?: {
    message?: string;
  };
  // フォールバック用
  content?: string;
  result?: string;
}

/**
 * Codex CLI を実行するランナー（0.98.0 対応）
 */
/**
 * resume の失敗を分類する。
 *
 * **`already has an active writer` を stale と同じに扱ってはならない。**
 * これは「スレッドが消えた」ではなく「直前のターンがまだ書き込み中」で、意味が逆。
 * 待てば同じスレッドへ入れるのに、新しいセッションで再実行すると会話履歴が消える。
 * しかもユーザーからは会話が切れたことが見えない。
 *
 * 実測（codex-cli 0.154.0 / 実機の LINE）: resume で終了したターンの直後に
 * 150〜170ms の間隔で resume すると断続的に衝突する。500ms 待って同じ
 * sessionId で投げ直すと通った。失敗はモデルを呼ぶ前に約 1.2 秒で判明する。
 */
export type ResumeErrorKind = 'busy' | 'stale' | 'other';

export function classifyResumeError(error: unknown): ResumeErrorKind {
  if (isNonRetryableError(error)) return 'other';
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('already has an active writer')) return 'busy';
  if (message.includes('thread/resume failed') || message.includes('no rollout found')) {
    return 'stale';
  }
  return 'other';
}

/** Track the current turn, including a final JSONL event flushed at process exit. */
class CodexTurnCompletion {
  private state: 'pending' | 'completed' | 'failed' = 'pending';
  private errorMessage?: string;

  observe(event: CodexEvent, errorMessage?: string): void {
    if (event.type === 'turn.started') {
      this.state = 'pending';
      this.errorMessage = undefined;
    }
    if (errorMessage) this.errorMessage = errorMessage;
    if (event.type === 'turn.completed') this.state = 'completed';
    if (event.type === 'turn.failed') this.state = 'failed';
  }

  assertCompleted(sessionId: string): void {
    if (this.state === 'failed') {
      throw new NonRetryableError(this.errorMessage ?? 'Codex turn failed');
    }
    if (this.state !== 'completed') throw new IncompleteAgentTurnError('Codex', sessionId);
  }
}

export class CodexRunner extends CliRunnerBase {
  protected readonly command = 'codex';
  protected readonly displayName = 'Codex CLI';
  protected readonly logPrefix = 'codex';

  private systemPrompt: string;
  private appServers = new Map<string, CodexAppServerRunner>();
  private appOptions?: CodexOptions;
  private appServer(channelId: string): CodexAppServerRunner {
    let runner = this.appServers.get(channelId);
    if (!runner) {
      runner = new CodexAppServerRunner({ ...this.appOptions, channelId });
      for (const event of ['timeout-started', 'timeout-extended', 'timeout-cleared'] as const) {
        runner.on(event, (payload) => this.emit(event, payload));
      }
      this.appServers.set(channelId, runner);
    }
    return runner;
  }
  cancel(channelId?: string): boolean {
    const app = channelId ? this.appServers.get(channelId) : undefined;
    return app?.cancel() || super.cancel(channelId);
  }
  hasRunner(channelId: string): boolean {
    return this.appServers.get(channelId)?.hasRunner() || super.hasRunner(channelId);
  }
  getTimeoutState(channelId?: string) {
    const state = channelId
      ? this.appServers.get(channelId)?.getTimeoutState(channelId)
      : undefined;
    return state?.active ? state : super.getTimeoutState(channelId);
  }
  extendTimeout(channelId: string | undefined, ms?: number) {
    const app = channelId ? this.appServers.get(channelId) : undefined;
    return app?.getTimeoutState(channelId).active
      ? app.extendTimeout(channelId, ms)
      : super.extendTimeout(channelId, ms);
  }
  destroy(channelId: string) {
    const app = this.appServers.get(channelId);
    app?.shutdown();
    this.appServers.delete(channelId);
    super.cancel(channelId);
    return !!app;
  }
  shutdown() {
    for (const app of this.appServers.values()) app.shutdown();
    this.appServers.clear();
    for (const channelId of this.activeProcesses.keys()) super.cancel(channelId);
  }

  constructor(options?: CodexOptions) {
    super(options);
    this.appOptions = options;
    this.systemPrompt = buildSystemPrompt(options?.platform);
  }

  /**
   * コマンド引数を構築（run/runStream 共通）
   */
  private buildArgs(prompt: string, options?: RunOptions): string[] {
    const skip = options?.skipPermissions ?? this.skipPermissions;
    const args: string[] = [];
    // --ask-for-approval is a top-level Codex option in 0.153.x and must
    // precede the exec subcommand.
    if (!skip) args.push('--ask-for-approval', 'never');
    args.push('exec', '--json');
    if (options?.secret) args.push('--ephemeral');

    if (skip) {
      args.push('--dangerously-bypass-approvals-and-sandbox');
    } else {
      // xangi is non-interactive, so approval prompts cannot be answered. Keep
      // filesystem access sandboxed and fail closed for operations that would
      // require an approval instead of using the removed --full-auto alias.
      args.push('--sandbox', 'workspace-write');
    }

    // gitリポジトリ外でも動作するように
    args.push('--skip-git-repo-check');

    if (this.model) {
      args.push('--model', this.model);
    }

    if (options?.effort) {
      args.push('--config', `model_reasoning_effort="${options.effort}"`);
    }

    if (this.workdir) {
      args.push('--cd', this.workdir);
    }

    // セッション継続（--cd, --model等のオプションはresumeサブコマンドの前に置く必要がある）
    if (options?.sessionId && !options.secret) {
      args.push('resume', options.sessionId);
    }

    args.push(prompt);

    return args;
  }

  /**
   * stdout の JSONL を 1 行ずつパースしてコールバックに渡す
   */
  private forEachJsonlEvent(output: string, fn: (event: CodexEvent) => void): void {
    for (const line of output.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        fn(JSON.parse(trimmed) as CodexEvent);
      } catch {
        // JSONパースエラーは無視
      }
    }
  }

  /**
   * JSONL 行からセッション ID を抽出
   */
  private extractSessionId(json: CodexEvent): string | undefined {
    // Codex 0.98.0 は thread.started イベントで thread_id を返す
    if (json.type === 'thread.started' && json.thread_id) {
      return json.thread_id;
    }
    // フォールバック
    if (json.thread_id) return json.thread_id;
    if (json.session_id) return json.session_id;
    return undefined;
  }

  /**
   * JSONL 行からテキストを抽出
   */
  private extractText(json: CodexEvent): { text: string; isComplete: boolean } | null {
    // agent_message の完了 — 最終的な回答テキスト
    if (
      json.type === 'item.completed' &&
      json.item?.type === 'agent_message' &&
      typeof json.item.text === 'string'
    ) {
      return { text: json.item.text, isComplete: true };
    }
    // フォールバック: message イベント
    if (json.type === 'message' && json.content) {
      return { text: json.content, isComplete: true };
    }
    // フォールバック: result フィールド
    if (json.result) {
      return { text: json.result, isComplete: true };
    }
    return null;
  }

  /**
   * JSONL 行から Codex 側のエラーメッセージを抽出する。
   * Codex は失敗時に stdout へ `error` / `turn.failed` イベントを流すが、
   * exit code だけ見ていると「利用上限到達」等の本当の理由が握り潰される。
   */
  private extractErrorMessage(json: CodexEvent): string | undefined {
    if (json.type === 'error' && json.message) {
      return json.message;
    }
    if (json.type === 'turn.failed' && json.error?.message) {
      return json.error.message;
    }
    return undefined;
  }

  private parseToolInput(input: unknown): Record<string, unknown> {
    if (!input) return {};
    if (typeof input === 'object' && !Array.isArray(input)) {
      return input as Record<string, unknown>;
    }
    if (typeof input === 'string') {
      const trimmed = input.trim();
      if (!trimmed) return {};
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Fall through to a compact raw input summary.
      }
      return { input: trimmed };
    }
    return { input: String(input) };
  }

  private extractToolUse(
    json: CodexEvent
  ): { name: string; input: Record<string, unknown> } | null {
    const item = json.item ?? json.payload?.item;
    const payload = json.payload;
    const candidate = item ?? payload ?? json;
    const type = candidate.type;

    if (type === 'command_execution') {
      if (!candidate.command) return null;
      return {
        name: 'Bash',
        input: { command: candidate.command },
      };
    }

    if (type !== 'function_call' && type !== 'custom_tool_call' && type !== 'tool_call') {
      return null;
    }

    const name = candidate.name;
    if (!name) return null;
    return {
      name,
      input: this.parseToolInput(candidate.arguments ?? candidate.input),
    };
  }

  private isStaleResumeError(error: unknown): boolean {
    return classifyResumeError(error) === 'stale';
  }

  private isBusyResumeError(error: unknown): boolean {
    return classifyResumeError(error) === 'busy';
  }

  private extractUsage(event: CodexEvent): RunResult['usage'] | undefined {
    if (event.type !== 'turn.completed' || !event.usage) return undefined;
    return {
      inputTokens: event.usage.input_tokens,
      cachedInputTokens: event.usage.cached_input_tokens,
      outputTokens: event.usage.output_tokens,
    };
  }

  async run(rawPrompt: string, options?: RunOptions): Promise<RunResult> {
    if (options?.codexLineTransport === 'app-server' && !options.secret) {
      if (!options.channelId) throw new Error('LINE app-server requires channelId');
      return this.appServer(options.channelId).run(rawPrompt, options);
    }
    const prompt = this.buildTaggedPrompt(rawPrompt, this.systemPrompt, !options?.sessionId);
    const args = this.buildArgs(prompt, options);

    this.logExecution('Executing', options);

    this.logPromptTranscript(prompt, options);

    const collectOpts = {
      exitErrorDetail: (stdout: string) => {
        let detail: string | undefined;
        this.forEachJsonlEvent(stdout, (event) => {
          const errMsg = this.extractErrorMessage(event);
          if (errMsg) detail = errMsg;
        });
        return detail;
      },
    };

    let stdout: string;
    try {
      stdout = await this.collectOutput(args, options?.channelId, collectOpts);
    } catch (firstError) {
      let error = firstError;
      // busy は「まだ書き込み中」。待って同じセッションへ投げ直せば通る。
      let recovered: string | undefined;
      if (options?.sessionId && this.isBusyResumeError(error)) {
        const retried = await this.collectOutputWhileBusy(
          args,
          options.channelId,
          collectOpts,
          (e) => this.isBusyResumeError(e)
        );
        if (retried.kind === 'resolved') recovered = retried.output;
        else {
          error = retried.error;
        }
      }
      if (recovered !== undefined) {
        stdout = recovered;
      } else {
        // busy が続いた場合、または途中で stale になった場合だけ新規セッションへ落とす。
        if (
          !options?.sessionId ||
          !(this.isBusyResumeError(error) || this.isStaleResumeError(error))
        ) {
          throw error;
        }
        console.warn(
          `[codex] Resume failed for stale thread ${options.sessionId.slice(0, 8)}..., retrying with a new session`
        );
        const retryPrompt = this.buildTaggedPrompt(rawPrompt, this.systemPrompt);
        const retryArgs = this.buildArgs(retryPrompt, { ...options, sessionId: undefined });
        stdout = await this.collectOutput(retryArgs, options?.channelId, collectOpts);
      }
    }

    let sessionId = '';
    const models = new ProviderModels();
    const completion = new CodexTurnCompletion();
    let usage: RunResult['usage'];
    this.forEachJsonlEvent(stdout, (event) => {
      completion.observe(event, this.extractErrorMessage(event));
      if (['thread.started', 'turn.started', 'turn.completed'].includes(event.type))
        models.add(event.model);
      const sid = this.extractSessionId(event);
      if (sid) sessionId = sid;
      usage = this.extractUsage(event) ?? usage;
    });
    completion.assertCompleted(sessionId);
    const result = this.extractResult(stdout);

    const response = { result, sessionId, ...(usage ? { usage } : {}), ...models.result() };
    this.recordCompletion(response, options);
    return response;
  }

  private recordCompletion(result: RunResult, options?: RunOptions): void {
    const appSessionId = options?.appSessionId;
    if (!appSessionId) return;
    if (this.workdir) {
      logResponse(this.workdir, appSessionId, {
        result: result.result,
        sessionId: result.sessionId,
        usage: result.usage,
      });
    }
    if (!result.sessionId || options.secret) return;
    void readCodexContextUsage(result.sessionId)
      .then((usage) => {
        if (usage) {
          updateSessionContextUsage(appSessionId, { ...usage, source: 'codex-app-server' });
        }
      })
      .catch((error) => console.warn('[codex] Failed to refresh context usage:', error));
  }

  private extractResult(output: string): string {
    const messageParts: string[] = [];

    this.forEachJsonlEvent(output, (event) => {
      const extracted = this.extractText(event);
      if (extracted?.isComplete) {
        messageParts.push(extracted.text);
      }
    });

    // 最後の agent_message を使用（複数ターンの場合）
    return messageParts.length > 0 ? messageParts[messageParts.length - 1] : output;
  }

  /**
   * ストリーミング実行
   */
  async runStream(
    rawPrompt: string,
    callbacks: StreamCallbacks,
    options?: RunOptions
  ): Promise<RunResult> {
    if (
      (options?.codexLineTransport === 'app-server' ||
        (userInputEnabled() && callbacks.onUserInput && options?.channelId)) &&
      !options?.secret
    ) {
      if (!options.channelId) throw new Error('LINE app-server requires channelId');
      return this.appServer(options.channelId).runStream(rawPrompt, callbacks, options);
    }
    const prompt = this.buildTaggedPrompt(rawPrompt, this.systemPrompt, !options?.sessionId);
    const args = this.buildArgs(prompt, options);

    this.logExecution('Streaming', options);

    this.logPromptTranscript(prompt, options);

    let streaming = true;
    const scopedCallbacks = {
      ...callbacks,
      onModel: (model: string) => {
        if (streaming) callbacks.onModel?.(model);
      },
    };
    try {
      return await this.executeStreamWithResumeRetry(args, scopedCallbacks, options, {
        isStaleError: (error) => this.isStaleResumeError(error),
        isBusyError: (error) => this.isBusyResumeError(error),
        busyWarning: (id, waitMs) =>
          `[codex] Thread ${id} still has an active writer; retrying the same thread in ${waitMs}ms`,
        args: () =>
          this.buildArgs(this.buildTaggedPrompt(rawPrompt, this.systemPrompt), {
            ...options,
            sessionId: undefined,
          }),
        warning: (id) =>
          `[codex] Resume failed for stale thread ${id.slice(0, 8)}..., retrying with a new session`,
        onComplete: (result) => this.recordCompletion(result, options),
      });
    } finally {
      streaming = false;
    }
  }

  protected buildEnv(channelId?: string): NodeJS.ProcessEnv {
    const env = super.buildEnv(channelId);
    env.RUST_LOG = `${env.RUST_LOG ?? 'warn'},codex_core::responses_retry=warn`;
    return env;
  }

  protected createStreamParser(callbacks: StreamCallbacks): CliStreamParser {
    const models = new ProviderModels(callbacks.onModel);
    let fullText = '';
    let sessionId = '';
    const completion = new CodexTurnCompletion();
    let errorMessage: string | undefined;
    let usage: RunResult['usage'];
    const emittedToolIds = new Set<string>();
    let backendReady = false;
    const startedAt = new Date().toISOString();
    let finalized = false;
    let retrying = false;
    let evidencePending = false;
    let lastEvidenceRead = 0;
    const refreshModelEvidence = () => {
      if (
        finalized ||
        !sessionId ||
        !this.workdir ||
        evidencePending ||
        Date.now() - lastEvidenceRead < 5000
      )
        return;
      evidencePending = true;
      lastEvidenceRead = Date.now();
      void readCodexTurnModels({
        providerSessionId: sessionId,
        cwd: this.workdir,
        startedAt,
        finishedAt: new Date().toISOString(),
      })
        .then((observed) => {
          if (!finalized) for (const model of observed) models.add(model);
        })
        .catch(() => undefined)
        .finally(() => {
          evidencePending = false;
        });
    };

    return {
      handleStderr: codexDiagnosticReader(({ status }) => {
        if (!finalized) {
          retrying = true;
          callbacks.onStatus?.(status);
        }
      }),
      handleEvent: (json, phase) => {
        const event = json as CodexEvent;
        if (
          retrying &&
          ['item.started', 'item.completed', 'turn.completed', 'turn.failed'].includes(event.type)
        ) {
          retrying = false;
          callbacks.onStatus?.(null);
        }
        if (event.type === 'item.completed') {
          const item = event.item ?? event.payload?.item;
          if (item) {
            const changes = codexFileChanges(item);
            if (changes.length) callbacks.onFileChanges?.(changes);
          }
        }
        if (['thread.started', 'turn.started', 'turn.completed'].includes(event.type))
          models.add(event.model);

        if (!backendReady && event.type === 'thread.started') {
          backendReady = true;
          callbacks.onBackendReady?.();
        }

        if (event.type === 'turn.started') {
          callbacks.onTraceEvent?.({ type: 'turn_started' });
        }

        // セッションID抽出
        const sid = this.extractSessionId(event);
        if (sid) sessionId = sid;
        refreshModelEvidence();

        // エラーイベント抽出（利用上限到達などの本当の理由）
        const errMsg = this.extractErrorMessage(event);
        if (errMsg) errorMessage = errMsg;
        completion.observe(event, errMsg);

        const toolUse = this.extractToolUse(event);
        if (toolUse) {
          const itemId = event.item?.id ?? event.payload?.item?.id;
          const eventKey = itemId ?? `${toolUse.name}:${JSON.stringify(toolUse.input)}`;
          if (!emittedToolIds.has(eventKey)) {
            emittedToolIds.add(eventKey);
            callbacks.onToolUse?.(toolUse.name, toolUse.input);
          }

          const item = event.item ?? event.payload?.item;
          if (event.type === 'item.started') {
            callbacks.onTraceEvent?.({
              type: 'tool_started',
              toolId: itemId,
              toolName: toolUse.name,
            });
          } else if (event.type === 'item.completed') {
            callbacks.onTraceEvent?.({
              type: 'tool_completed',
              toolId: itemId,
              toolName: toolUse.name,
              status: item?.status,
              exitCode: item?.exit_code,
              outputBytes:
                typeof item?.aggregated_output === 'string'
                  ? Buffer.byteLength(item.aggregated_output, 'utf8')
                  : undefined,
            });
          }
        }

        // テキスト抽出
        const extracted = this.extractText(event);
        if (extracted) {
          fullText = extracted.text;
          if (phase === 'stream') {
            callbacks.onText?.(extracted.text, fullText);
          }
          if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
            callbacks.onTraceEvent?.({ type: 'message_completed' });
          }
        }

        // トークン使用量ログ
        if (phase === 'stream' && event.type === 'turn.completed' && event.usage) {
          console.log(
            `[codex] Usage: input=${event.usage.input_tokens} (cached=${event.usage.cached_input_tokens ?? 0}), output=${event.usage.output_tokens}`
          );
        }
        if (event.type === 'turn.completed') {
          usage = this.extractUsage(event) ?? usage;
          callbacks.onTraceEvent?.({
            type: 'turn_completed',
            usage,
          });
        }

        return undefined;
      },
      finalize: () => {
        finalized = true;
        completion.assertCompleted(sessionId);
        return { result: fullText, sessionId, ...(usage ? { usage } : {}), ...models.result() };
      },
      exitErrorDetail: () => {
        finalized = true;
        return errorMessage;
      },
    };
  }
}
