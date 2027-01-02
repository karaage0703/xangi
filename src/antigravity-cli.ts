import { privacyConsole as console } from './privacy-console.js';
import {
  antigravityApiKey,
  antigravityApiKeyArgs,
  antigravityApiModel,
  ANTIGRAVITY_API_KEY_UPGRADE,
  redactGeminiApiKey,
  reportsUnsupportedAntigravitySettings,
} from './antigravity-auth.js';
import { ProviderModels } from './provider-model.js';
import type { RunOptions, RunResult, StreamCallbacks } from './agent-runner.js';
import {
  extractAntigravityErrorMessage,
  isAntigravityWorkspaceArtifactPathError,
  parseAntigravityStderrError,
  reportsUnsupportedOutputFormat,
  type AntigravityStderrError,
} from './antigravity-output.js';
import { buildSystemPrompt } from './base-runner.js';
import type { BaseRunnerOptions } from './base-runner.js';
import { inferEffortFromModelName } from './backend-effort.js';
import { CliRunnerBase, extractNestedText, type CliStreamParser } from './cli-runner-core.js';
import { clearManagedCliProcess, registerManagedCliProcess } from './cli-process.js';
import {
  AntigravityTimeoutError,
  AntigravityTurnError,
  AntigravityWorkspaceWriteError,
  formatErrorDiagnostic,
  isNonRetryableError,
  isTransientNetworkError,
  preventScheduledReplay,
  NonRetryableError,
} from './errors.js';
import type { ChatPlatform } from './prompts/index.js';
import { configuredBackendCommand } from './setup/backend-executable.js';
import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, relative, resolve, isAbsolute, sep } from 'node:path';

export interface AntigravityOptions extends BaseRunnerOptions {
  platform?: ChatPlatform;
}

interface AntigravityJsonResponse {
  finished_reason?: unknown;
  model?: string;
  denied_actions?: unknown;
  status?: string;
  duration_seconds?: number;
  num_turns?: number;
  usage?: AntigravityUsage;
  result?: string;
  text?: string;
  content?: string;
  output_text?: string;
  response?: string;
  session_id?: string;
  sessionId?: string;
  conversation_id?: string;
  conversationId?: string;
  is_error?: boolean;
  error?: string | { message?: string };
  message?: string | { content?: unknown };
}

interface AntigravityUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

interface AntigravityToolInfo {
  name?: string;
  parameters?: unknown;
  output?: unknown;
  error?: string | { message?: string; type?: string };
}

interface AntigravitySubagentInfo {
  conversation_id?: string;
  log_uri?: string;
}

interface AntigravityStreamEvent {
  event?: string;
  conversation_id?: string;
  init?: {
    model?: string;
    conversation_id?: string;
    cwd?: string;
    tools?: string[];
    permission_mode?: string;
  };
  step_update?: {
    conversation_id?: string;
    step_index?: number;
    state?: string;
    step_type?: string;
    text_delta?: string;
    tool_name?: string;
    tool_info?: AntigravityToolInfo;
    subagent_info?: AntigravitySubagentInfo;
    usage?: AntigravityUsage;
  };
  result?: AntigravityJsonResponse;
}

type ConversationSnapshot = Map<string, number>;
type OutputCapability = 'unknown' | 'json' | 'legacy';
type StreamOutputCapability = 'unknown' | 'stream-json' | 'legacy';
type SlashCommandCapabilityProbeResult = 'supported' | 'unsupported' | 'unknown';

const CAPABILITY_PROBE_TIMEOUT_MS = 5_000;
const PRINT_TIMEOUT_NOTICE =
  '時間上限に達したため、この回答は未完了です。続きが必要な場合は同じ会話で依頼してください。';
const CONVERSATION_RESTART_NOTICE = '以前の会話が見つからないため、新しい会話で続けました。\n\n';

class AntigravityMissingConversationError extends AntigravityTurnError {}

function markWriteRecoveryFailure(error: unknown): void {
  preventScheduledReplay(error);
  if (error instanceof AntigravityWorkspaceWriteError) error.recoveryFailed = true;
}

const AUTH_FAILURE = 'authentication failed or timed out';
const INVALID_API_KEY = /\b(?:API_KEY_INVALID|API key not valid)\b/i;

function preTurnMissingConversation(
  response: AntigravityJsonResponse | null | undefined,
  cause: unknown
): AntigravityMissingConversationError | undefined {
  // Agy 1.5.20+ rejects an unknown conversation before starting the turn.
  if (
    response?.status !== 'ERROR' ||
    response.finished_reason !== 'error' ||
    response.num_turns !== 0 ||
    response.response !== '' ||
    !response.usage ||
    response.usage.input_tokens !== 0 ||
    response.usage.output_tokens !== 0 ||
    response.usage.total_tokens !== 0 ||
    !Object.values(response.usage).every((count) => count === 0)
  )
    return;

  const id = response.conversation_id;
  const detail = typeof response.error === 'string' ? response.error : response.error?.message;
  if (typeof id !== 'string' || !id || typeof detail !== 'string') return;
  if (detail.trim().replace(/^error:\s*/i, '') === `conversation "${id}" not found`) {
    return new AntigravityMissingConversationError('error', detail, id, { cause });
  }
}

function hasFinishedReason(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

function hasPartialOutputTimeout(stderr: string, finishedReason?: unknown): boolean {
  if (hasFinishedReason(finishedReason)) return finishedReason === 'print_timeout';
  return /^\[agy\] print timeout after \S+ with turn in progress; returning partial output\s*$/m.test(
    stderr
  );
}

function withPrintTimeoutNotice(text: string, stderr: string, finishedReason?: unknown): string {
  // Preserve zero-exit partial replies as results for compatibility. Scheduler completion policy
  // is separate; the notice explicitly distinguishes these replies from a completed answer.
  return hasPartialOutputTimeout(stderr, finishedReason)
    ? [text, PRINT_TIMEOUT_NOTICE].filter(Boolean).join('\n\n')
    : text;
}
const WORKSPACE_WRITE_SYSTEM_GUIDANCE = `## Antigravity workspace file writes
When writing a normal file in the current workspace, omit ArtifactMetadata entirely. ArtifactMetadata is reserved for Antigravity's internal artifact directory, not workspace files.`;
const WORKSPACE_WRITE_RECOVERY_PROMPT = `The preceding file write failed because ArtifactMetadata was attached to a normal workspace path. Continue the same task from that failed write only. Retry that write without the ArtifactMetadata field and preserve the requested workspace path. Do not repeat completed tool calls or external side effects. Then finish the task normally.`;

interface AntigravityOutputError extends Error {
  antigravityStdout?: string;
  antigravityStderr?: string;
  providerDiagnostic?: {
    antigravity: AntigravityStderrError;
  };
}

interface AntigravityAttemptOptions {
  recordPrompt?: boolean;
  conversationRestarted?: boolean;
}

class AntigravityConversationError extends Error {
  constructor(
    message: string,
    readonly conversationId?: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'AntigravityConversationError';
  }
}

export class AntigravityRunner extends CliRunnerBase {
  protected readonly command = 'agy';
  protected readonly displayName = 'Antigravity CLI';
  protected readonly logPrefix = 'antigravity';

  private systemPrompt: string;
  private readonly printTimeout: string;
  private readonly disableSlashCommands: boolean;
  private readonly executionMode?: BaseRunnerOptions['antigravityMode'];
  private readonly apiKey = antigravityApiKey();
  private readonly apiModel = this.apiKey ? antigravityApiModel() : undefined;
  private modeCapability?: boolean;
  private offersToolEvents = false;
  private readonly reportedDiagnostics = new WeakSet<AntigravityStderrError>();
  private slashCommandCapability?: boolean;
  private readonly slashCommandCapabilityProbes = new Map<
    string | undefined,
    Promise<SlashCommandCapabilityProbeResult>
  >();
  /** Capability is intentionally per runner: different agy binaries may be used by different runners. */
  private outputCapability: OutputCapability = 'unknown';
  private streamOutputCapability: StreamOutputCapability = 'unknown';

  constructor(options?: AntigravityOptions) {
    super(options);
    this.systemPrompt = [buildSystemPrompt(options?.platform), WORKSPACE_WRITE_SYSTEM_GUIDANCE]
      .filter(Boolean)
      .join('\n\n');
    // Reserve startup/shutdown time without consuming most of a short request's budget.
    const marginMs = Math.min(30_000, this.timeoutMs * 0.1);
    const printTimeoutMs = Math.max(1, Math.floor(this.timeoutMs - marginMs));
    this.printTimeout = process.env.ANTIGRAVITY_PRINT_TIMEOUT || `${printTimeoutMs / 1000}s`;
    this.disableSlashCommands = process.env.ANTIGRAVITY_DISABLE_SLASH_COMMANDS !== 'false';
    this.executionMode = options?.antigravityMode;
  }

  private async buildArgs(
    prompt: string,
    options?: RunOptions,
    outputFormat?: 'json' | 'stream-json',
    disableSlashCommands?: boolean
  ): Promise<string[]> {
    const args: string[] = this.apiKey ? antigravityApiKeyArgs() : [];
    if (options?.secret)
      args.push('--log-file', process.platform === 'win32' ? 'NUL' : '/dev/null');

    if (disableSlashCommands ?? (await this.supportsDisableSlashCommands(options?.channelId))) {
      args.push('--disable-slash-commands');
    }

    if (this.executionMode) {
      if (this.modeCapability === undefined) {
        throw new Error(
          'Could not verify agy --mode support after two help attempts. Check agy --help and retry.'
        );
      }
      if (!this.modeCapability) {
        throw new Error(
          'This agy version does not support --mode. Upgrade agy or unset ANTIGRAVITY_MODE.'
        );
      }
      args.push('--mode', this.executionMode);
    }

    const skip = options?.skipPermissions ?? this.skipPermissions;
    if (skip) {
      args.push('--dangerously-skip-permissions');
    }

    const model = this.model || this.apiModel;
    if (model) {
      args.push('--model', model);
    }

    if (options?.effort && inferEffortFromModelName(model ?? '') !== options.effort) {
      args.push('--effort', options.effort);
    }

    if (options?.sessionId) {
      args.push('--conversation', options.sessionId);
    }

    // CliRunnerBase already sets cwd. agy resolves this relative directory as the same workspace.
    if (this.workdir) {
      args.push('--add-dir', '.');
    }

    args.push('--print-timeout', this.printTimeout);
    if (outputFormat) {
      args.push('--output-format', outputFormat);
    }
    args.push('-p', prompt);
    return args;
  }

  private async supportsDisableSlashCommands(channelId?: string): Promise<boolean> {
    if (!this.disableSlashCommands && !this.executionMode) return false;
    if (this.slashCommandCapability !== undefined) {
      return this.disableSlashCommands && this.slashCommandCapability;
    }

    // Share only within the same channel. This preserves per-channel cancellation while ensuring
    // concurrent requests cannot overwrite each other's managed probe process.
    let probe = this.slashCommandCapabilityProbes.get(channelId);
    if (!probe) {
      probe = this.probeDisableSlashCommands(channelId);
      this.slashCommandCapabilityProbes.set(channelId, probe);
    }

    let result: SlashCommandCapabilityProbeResult;
    try {
      result = await probe;
    } finally {
      if (this.slashCommandCapabilityProbes.get(channelId) === probe) {
        this.slashCommandCapabilityProbes.delete(channelId);
      }
    }

    if (result === 'supported') this.slashCommandCapability = true;
    if (result === 'unsupported') this.slashCommandCapability = false;
    // A timeout, spawn failure, or non-zero exit is transient: omit the flag now and retry the
    // capability probe on the next request instead of poisoning this long-lived runner's cache.
    return this.disableSlashCommands && result === 'supported';
  }

  /**
   * Probe help for slash expansion and optional execution mode support instead of retrying
   * a real prompt, so old binaries stay compatible without risking duplicate turns.
   */
  private async probeDisableSlashCommands(
    channelId?: string
  ): Promise<SlashCommandCapabilityProbeResult> {
    const result = await this.probeCliOptionsOnce(channelId);
    if (result !== 'unknown' || !this.executionMode) return result;
    console.warn('[antigravity] Retrying agy --help once to verify execution mode support');
    return this.probeCliOptionsOnce(channelId);
  }

  private probeCliOptionsOnce(channelId?: string): Promise<SlashCommandCapabilityProbeResult> {
    return new Promise((resolve, reject) => {
      const env = this.buildEnv(channelId);
      delete env.GEMINI_API_KEY;
      let settled = false;
      let output = '';
      let proc: ReturnType<typeof spawn> | undefined;
      let probeTimedOut = false;
      let probeExited = false;
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
      let finalDeadlineTimer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (status: 'completed' | 'error') => {
        if (!proc) return;
        if (this.currentProcess === proc) this.currentProcess = null;
        if (channelId && this.activeProcesses.get(channelId) === proc) {
          clearManagedCliProcess(channelId, this.activeProcesses, this.timeoutController, status);
        }
      };

      const finish = (
        result: SlashCommandCapabilityProbeResult,
        status: 'completed' | 'error',
        error?: Error
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        if (finalDeadlineTimer) clearTimeout(finalDeadlineTimer);
        if (probeTimedOut || error) {
          proc?.stdout?.destroy();
          proc?.stderr?.destroy();
        }
        cleanup(status);
        if (error) reject(error);
        else resolve(result);
      };

      try {
        proc = spawn(configuredBackendCommand(this.command, env), ['--help'], {
          stdio: ['ignore', 'pipe', 'pipe'],
          cwd: this.workdir,
          env,
        });
      } catch (error) {
        settled = true;
        console.warn(
          `[antigravity] Could not probe CLI options: ${error instanceof Error ? error.message : String(error)}`
        );
        resolve('unknown');
        return;
      }

      const spawned = proc;
      const timer = setTimeout(() => {
        console.warn('[antigravity] agy --help capability probe timed out');
        probeTimedOut = true;
        // exit can precede close indefinitely when descendants retain the pipes.
        // The parent is already gone: discard incomplete help and allow a retry.
        if (probeExited) {
          finish('unknown', 'error');
          return;
        }
        // Bound shutdown even when a wrapper's descendants keep its pipes open.
        forceKillTimer = setTimeout(() => {
          finalDeadlineTimer = setTimeout(
            () =>
              finish(
                'unknown',
                'error',
                new Error('Antigravity CLI capability probe did not exit after SIGKILL')
              ),
            1_000
          );
          finalDeadlineTimer.unref?.();
          spawned.kill('SIGKILL');
        }, 1_000);
        forceKillTimer.unref?.();
        spawned.kill();
      }, CAPABILITY_PROBE_TIMEOUT_MS);
      timer.unref?.();

      this.currentProcess = spawned;
      registerManagedCliProcess(channelId, spawned, this.activeProcesses, this.timeoutController);

      spawned.stdout?.on('data', (data) => {
        output += data.toString();
      });
      spawned.stderr?.on('data', (data) => {
        output += data.toString();
      });
      const handleCompletion = (code: number | null) => {
        // ChildProcess close is asynchronous in production. Deferring also preserves that order
        // in tests whose mock kill emits close synchronously before cancel() clears ownership.
        queueMicrotask(() => {
          if (settled) return;
          const stillOwned = channelId
            ? this.activeProcesses.get(channelId) === spawned
            : this.currentProcess === spawned;
          if (!stillOwned || (spawned.killed && !probeTimedOut)) {
            finish('unknown', 'error', new Error('Antigravity CLI capability probe was cancelled'));
            return;
          }
          if (probeTimedOut) {
            finish('unknown', 'error');
            return;
          }
          if (code === 0) {
            this.offersToolEvents = /^\s*--output-format\b.*\bstream-json\b/m.test(output);
            this.modeCapability = /^[ \t]*(?:-\w,[ \t]*)?--mode(?:[ \t=]|$)/m.test(output);
            finish(
              output.includes('--disable-slash-commands') ? 'supported' : 'unsupported',
              'completed'
            );
            return;
          }
          console.warn(`[antigravity] agy --help exited with code ${code}`);
          finish('unknown', 'error');
        });
      };
      spawned.on('close', handleCompletion);
      spawned.on('exit', (code) => {
        probeExited = true;
        // Successful help needs fully drained output; interrupted help only needs exit.
        if (probeTimedOut || spawned.killed) handleCompletion(code);
      });
      spawned.on('error', (error) => {
        console.warn(`[antigravity] Could not probe CLI options: ${error.message}`);
        finish('unknown', 'error');
      });
    });
  }

  private async collectAntigravityOutput(
    args: string[],
    channelId: string | undefined
  ): Promise<{ stdout: string; stderr: string }> {
    let stderr = '';
    let stdoutOnError = '';
    let stderrDiagnostic: AntigravityStderrError | undefined;
    try {
      const stdout = await this.collectOutput(args, channelId, {
        encoding: 'utf8',
        exitErrorDetail: (output) => {
          stdoutOnError = redactGeminiApiKey(output, this.apiKey);
          stderrDiagnostic = parseAntigravityStderrError(stderr);
          return this.extractExitErrorDetail(stdoutOnError, stderrDiagnostic);
        },
        onStderr: (output) => {
          stderr = redactGeminiApiKey(output, this.apiKey);
        },
      });
      this.logCompletedApiKeyStderr(stderr);
      return { stdout, stderr };
    } catch (error) {
      stderrDiagnostic ??= parseAntigravityStderrError(stderr);
      const response = this.parseResponse(stdoutOnError);
      const terminated =
        preTurnMissingConversation(response, error) ??
        this.finishedReasonError(response ?? {}, stderrDiagnostic, { cause: error, stderr });
      const outputError = (terminated ?? error) as AntigravityOutputError;
      outputError.antigravityStderr = stderr;
      if (outputError instanceof AntigravityTimeoutError) {
        // The native JSON contains the full partial answer; preserve it without logging it.
        Object.defineProperty(outputError, 'antigravityStdout', { value: stdoutOnError });
      } else {
        outputError.antigravityStdout = stdoutOnError;
      }
      if (stderrDiagnostic) this.attachDiagnostic(outputError, stderrDiagnostic);
      throw outputError;
    }
  }

  private logCompletedApiKeyStderr(stderr: string): void {
    if (!this.apiKey || !stderr) return;
    const diagnostic = redactGeminiApiKey(stderr, this.apiKey)
      .replace(/[\p{Cc}\s]+/gu, ' ')
      .trim();
    if (!diagnostic) return;
    const limit = 1000;
    const preview = diagnostic.length > limit ? diagnostic.slice(0, limit) + '...' : diagnostic;
    console.warn('[antigravity] stderr:', preview);
  }

  protected buildEnv(channelId?: string): NodeJS.ProcessEnv {
    return {
      ...super.buildEnv(channelId),
      ...(this.apiKey ? { GEMINI_API_KEY: this.apiKey } : {}),
      // Discord/Web などへのログ流出を避ける。ユーザーが明示設定していればそれを尊重する。
      AGY_CLI_HIDE_ACCOUNT_INFO: process.env.AGY_CLI_HIDE_ACCOUNT_INFO ?? 'true',
    };
  }

  protected override buildExitError(code: number | null, detail?: string, stderr?: string): Error {
    const error = super.buildExitError(
      code,
      detail === undefined ? undefined : redactGeminiApiKey(detail, this.apiKey),
      stderr === undefined ? undefined : redactGeminiApiKey(stderr, this.apiKey)
    );
    if (
      this.apiKey &&
      (reportsUnsupportedAntigravitySettings(error) || this.isUnsupportedOutputFormat(error))
    ) {
      return new NonRetryableError(ANTIGRAVITY_API_KEY_UPGRADE);
    }
    return error;
  }

  async run(prompt: string, options?: RunOptions): Promise<RunResult> {
    try {
      return await this.runOnce(prompt, options);
    } catch (error) {
      const freshOptions = this.freshConversationOptions(error, options);
      if (freshOptions) {
        return this.runOnce(prompt, freshOptions, {
          recordPrompt: false,
          conversationRestarted: true,
        });
      }
      const conversationId = this.getWorkspaceWriteRecoveryConversationId(error, options);
      if (!conversationId) throw error;

      console.warn(
        `[antigravity] Retrying failed workspace write without ArtifactMetadata in conversation ${conversationId.slice(0, 8)}...`
      );
      try {
        return await this.runOnce(
          WORKSPACE_WRITE_RECOVERY_PROMPT,
          {
            ...options,
            sessionId: conversationId,
          },
          { recordPrompt: false }
        );
      } catch (recoveryError) {
        markWriteRecoveryFailure(recoveryError);
        throw recoveryError;
      }
    }
  }

  private async runOnce(
    prompt: string,
    options?: RunOptions,
    attemptOptions: AntigravityAttemptOptions = {}
  ): Promise<RunResult> {
    // Plain JSON omits tool failures when the final answer is successful.
    // Use the existing help probe and keep the public run() result non-streaming.
    const disableSlashCommands = await this.supportsDisableSlashCommands(options?.channelId);
    if (
      this.offersToolEvents &&
      this.streamOutputCapability !== 'legacy' &&
      this.outputCapability !== 'legacy'
    ) {
      return this.runStreamOnce(prompt, {}, options, attemptOptions);
    }
    const fullPrompt = this.buildTaggedPrompt(prompt, this.systemPrompt, !options?.sessionId);

    this.logExecution('Executing', options);

    if (attemptOptions.recordPrompt !== false) this.logPromptTranscript(fullPrompt, options);

    const wantsJson = this.outputCapability !== 'legacy';
    // Unknown runners need a pre-run snapshot in case they return legacy plain text.
    // Confirmed JSON runners never consult the conversation database.
    const conversationsBefore =
      this.outputCapability === 'json' ? new Map<string, number>() : this.snapshotConversations();
    let usedJson = wantsJson;
    let execution: { stdout: string; stderr: string };

    try {
      execution = await this.collectAntigravityOutput(
        await this.buildArgs(
          fullPrompt,
          options,
          wantsJson ? 'json' : undefined,
          disableSlashCommands
        ),
        options?.channelId
      );
    } catch (error) {
      const outputError = error as AntigravityOutputError;
      if (isNonRetryableError(error)) throw error;
      const errorJson = this.parseResponse(outputError.antigravityStdout ?? '');
      if (errorJson?.status === 'ERROR') {
        this.outputCapability = 'json';
        const detail =
          this.extractErrorMessage(errorJson) ??
          (error instanceof Error ? error.message : String(error));
        if (isAntigravityWorkspaceArtifactPathError(detail)) {
          const conversationError = new AntigravityConversationError(
            detail,
            errorJson?.conversation_id ?? options?.sessionId,
            { cause: error }
          );
          const diagnostic = outputError.providerDiagnostic?.antigravity;
          throw diagnostic
            ? this.attachDiagnostic(conversationError, diagnostic)
            : conversationError;
        }
        throw error;
      }

      if (!wantsJson || !this.isUnsupportedOutputFormat(error)) {
        throw error;
      }

      // An old agy has rejected --output-format before running the prompt. Retry exactly once.
      this.outputCapability = 'legacy';
      usedJson = false;
      execution = await this.collectAntigravityOutput(
        await this.buildArgs(fullPrompt, options),
        options?.channelId
      );
    }

    const result = this.interpretOutput(
      execution.stdout,
      execution.stderr,
      usedJson,
      conversationsBefore,
      options?.sessionId
    );

    if (attemptOptions.conversationRestarted) {
      result.result = CONVERSATION_RESTART_NOTICE + result.result;
    }
    this.logResponseTranscript(result, options);

    return result;
  }

  async runStream(
    prompt: string,
    callbacks: StreamCallbacks,
    options?: RunOptions
  ): Promise<RunResult> {
    const notifyFailure = (error: unknown): never => {
      callbacks.onError?.(error instanceof Error ? error : new Error(String(error)));
      throw error;
    };
    try {
      return await this.runStreamOnce(prompt, callbacks, options);
    } catch (error) {
      const freshOptions = this.freshConversationOptions(error, options);
      if (freshOptions) {
        try {
          return await this.runStreamOnce(prompt, callbacks, freshOptions, {
            recordPrompt: false,
            conversationRestarted: true,
          });
        } catch (retryError) {
          return notifyFailure(retryError);
        }
      }
      const conversationId = this.getWorkspaceWriteRecoveryConversationId(error, options);
      if (conversationId) {
        console.warn(
          `[antigravity] Continuing failed workspace write without ArtifactMetadata in conversation ${conversationId.slice(0, 8)}...`
        );
        const recoveryCallbacks: StreamCallbacks = {
          ...callbacks,
          // The first stream already announced readiness before returning its result error.
          onBackendReady: undefined,
        };
        try {
          return await this.runStreamOnce(
            WORKSPACE_WRITE_RECOVERY_PROMPT,
            recoveryCallbacks,
            {
              ...options,
              sessionId: conversationId,
            },
            { recordPrompt: false }
          );
        } catch (recoveryError) {
          markWriteRecoveryFailure(recoveryError);
          return notifyFailure(recoveryError);
        }
      }

      return notifyFailure(error);
    }
  }

  private async runStreamOnce(
    prompt: string,
    callbacks: StreamCallbacks,
    options?: RunOptions,
    attemptOptions: AntigravityAttemptOptions = {}
  ): Promise<RunResult> {
    if (this.streamOutputCapability === 'legacy') {
      return this.runPseudoStream(prompt, callbacks, options, attemptOptions);
    }

    const fullPrompt = this.buildTaggedPrompt(prompt, this.systemPrompt, !options?.sessionId);
    this.logExecution('Streaming', options);

    if (attemptOptions.recordPrompt !== false) this.logPromptTranscript(fullPrompt, options);

    // Unknown stream capability may be Agy 1.1.2 returning plain output while ignoring
    // --output-format. Snapshot before execution so its conversation ID can be recovered.
    const conversationsBefore =
      this.streamOutputCapability === 'stream-json'
        ? new Map<string, number>()
        : this.snapshotConversations();

    const onComplete = (result: RunResult) => {
      if (!result.sessionId && this.streamOutputCapability === 'legacy') {
        result.sessionId =
          this.findChangedConversationId(conversationsBefore) || options?.sessionId || '';
      }
      this.logResponseTranscript(result, options);
    };

    let firstText = true;
    const streamCallbacks: StreamCallbacks = attemptOptions.conversationRestarted
      ? {
          ...callbacks,
          onText: (chunk, fullText) => {
            const text = firstText ? CONVERSATION_RESTART_NOTICE + chunk : chunk;
            firstText = false;
            callbacks.onText?.(text, CONVERSATION_RESTART_NOTICE + fullText);
          },
        }
      : callbacks;

    try {
      return await this.executeStreamCore(
        await this.buildArgs(fullPrompt, options, 'stream-json'),
        streamCallbacks,
        {
          channelId: options?.channelId,
          notifyOnError: false,
          onComplete: (result) => {
            if (attemptOptions.conversationRestarted) {
              result.result = CONVERSATION_RESTART_NOTICE + result.result;
            }
            onComplete(result);
          },
        }
      );
    } catch (error) {
      if (isNonRetryableError(error)) throw error;
      if (this.isUnsupportedOutputFormat(error)) {
        // This failure happens during flag parsing, before agy executes the prompt.
        this.streamOutputCapability = 'legacy';
        this.outputCapability = 'legacy';
        const fallbackOptions = options?.appSessionId
          ? { ...options, appSessionId: undefined }
          : options;
        const result = await this.runPseudoStream(
          prompt,
          callbacks,
          fallbackOptions,
          attemptOptions
        );
        onComplete(result);
        return result;
      }

      throw error;
    }
  }

  private isWorkspaceWriteFailure(
    tool: string,
    input: Record<string, unknown>,
    error: string
  ): boolean {
    if (
      !/^(write_file|write_to_file)$/.test(tool) ||
      !isAntigravityWorkspaceArtifactPathError(tool + ': ' + error)
    )
      return false;
    const path = input.Path ?? input.TargetFile;
    if (
      typeof path !== 'string' ||
      !path ||
      !error.includes(path + ' is not a valid artifact path')
    )
      return false;
    const root = this.workdir || process.cwd();
    const target = relative(root, resolve(root, path));
    return !!target && target !== '..' && !target.startsWith('..' + sep) && !isAbsolute(target);
  }

  protected createStreamParser(callbacks: StreamCallbacks): CliStreamParser {
    const models = new ProviderModels(callbacks.onModel);
    let fullText = '';
    let sessionId = '';
    let rawOutput = '';
    let errorDetail: string | undefined;
    let sawErrorResult = false;
    let lastToolError: string | undefined;
    let initialConversationId: string | undefined;
    let pendingWrite: { id: string; detail: string; textOffset: number } | undefined;
    // Hold back the rejection message until we know whether recovery will replace it.
    const flushPendingWrite = () => {
      if (!pendingWrite) return;
      const text = fullText.slice(pendingWrite.textOffset);
      pendingWrite = undefined;
      if (text) callbacks.onText?.(text, fullText);
    };
    let sawResult = false;
    let finalResponse: AntigravityJsonResponse | undefined;
    let emptySuccess = false;
    let deniedActions: unknown;
    let sawNativeEvent = false;
    let backendReady = false;
    let sawStepUpdate = false;
    let sawTool = false;
    const emittedToolSteps = new Set<string>();
    let cachedStderr = '';
    let cachedStderrError: AntigravityStderrError | undefined;
    const streamFailure = (error: Error, diagnostic?: AntigravityStderrError) => {
      if (diagnostic) this.attachDiagnostic(error, diagnostic);
      // Agy may include partial output only in the final ERROR result.
      const response = finalResponse?.response;
      if (sawTool || fullText || (typeof response === 'string' && response.trim())) {
        preventScheduledReplay(error);
      }
      return error;
    };
    const getStderrError = (stderr: string): AntigravityStderrError | undefined => {
      if (stderr !== cachedStderr) {
        cachedStderr = stderr;
        cachedStderrError = parseAntigravityStderrError(redactGeminiApiKey(stderr, this.apiKey));
      }
      return cachedStderrError;
    };

    return {
      // In API key mode, process diagnostics only after the complete stderr has been collected.
      ...(this.apiKey ? { handleStderr: () => {} } : {}),
      handleRawLine: (line, phase) => {
        rawOutput += phase === 'stream' ? `${line}\n` : line;
      },
      handleEvent: (json, phase) => {
        const event = json as AntigravityStreamEvent;
        const isNativeEvent =
          (event.event === 'init' && Boolean(event.init)) ||
          (event.event === 'step_update' && Boolean(event.step_update)) ||
          (event.event === 'result' && Boolean(event.result?.status));
        if (!isNativeEvent) {
          return false;
        }

        sawNativeEvent = true;
        if (event.event === 'init') models.add(event.init?.model);
        if (event.event === 'result') models.add(event.result?.model);
        this.streamOutputCapability = 'stream-json';
        this.outputCapability = 'json';
        sessionId = event.conversation_id ?? sessionId;

        if (event.event === 'init') {
          sessionId = event.init?.conversation_id ?? sessionId;
          initialConversationId ??= sessionId || undefined;
          if (!backendReady) {
            backendReady = true;
            callbacks.onBackendReady?.();
          }
          return undefined;
        }

        if (event.event === 'step_update' && event.step_update) {
          sawStepUpdate = true;
          const step = event.step_update;
          sessionId = step.conversation_id ?? sessionId;

          if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
            fullText += step.text_delta;
            if (step.text_delta && !pendingWrite) {
              callbacks.onText?.(step.text_delta, fullText);
            }
          }

          if (step.step_type === 'tool') {
            // A later tool may have fixed the write or produced other side effects.
            flushPendingWrite();
            sawTool = true;
            const toolName = step.tool_name ?? step.tool_info?.name ?? 'tool';
            const input = this.toRecord(step.tool_info?.parameters);
            const toolId =
              step.step_index !== undefined
                ? `${sessionId}:${step.step_index}`
                : `${toolName}:${JSON.stringify(input)}`;

            if (step.state === 'ACTIVE' && !emittedToolSteps.has(toolId)) {
              emittedToolSteps.add(toolId);
              callbacks.onToolUse?.(toolName, input);
            }

            if (step.state === 'ERROR') {
              lastToolError = this.extractToolError(step.tool_info?.error, toolName);
              if (sessionId && this.isWorkspaceWriteFailure(toolName, input, lastToolError)) {
                pendingWrite = {
                  id: sessionId,
                  detail: redactGeminiApiKey(lastToolError, this.apiKey),
                  textOffset: fullText.length,
                };
              }
            }
          }
          return undefined;
        }

        if (event.event === 'result' && event.result) {
          sawResult = true;
          const result = event.result;
          sessionId = result.conversation_id ?? sessionId;
          finalResponse = { ...result, conversation_id: sessionId };

          // Wait for close so stderr diagnostics and process ownership are finalized before rejection.
          if (
            (result.finished_reason === 'print_timeout' && result.status === 'ERROR') ||
            this.finishedReasonError(result)
          )
            return undefined;

          if (result.status === 'ERROR') {
            sawErrorResult = true;
            errorDetail = this.extractErrorMessage(result);
            // Authentication diagnostics can arrive on stderr after the result.
            if (
              !errorDetail ||
              errorDetail === AUTH_FAILURE ||
              isTransientNetworkError(errorDetail) ||
              isAntigravityWorkspaceArtifactPathError(errorDetail)
            )
              return undefined;
            return phase === 'stream'
              ? new AntigravityConversationError(errorDetail, sessionId)
              : undefined;
          }
          if (result.status !== 'SUCCESS') {
            errorDetail = `Antigravity CLI returned unknown stream status${
              result.status ? `: ${result.status}` : ''
            }`;
            return phase === 'stream' ? new Error(errorDetail) : undefined;
          }

          deniedActions = result.denied_actions;
          const response = typeof result.response === 'string' ? result.response : '';
          emptySuccess = !response;
          if (!response) {
            // stderr can arrive after this result. Decide at close whether this is a timeout.
            return undefined;
          }

          if (response.startsWith(fullText)) {
            const remaining = response.slice(fullText.length);
            fullText = response;
            if (remaining && !pendingWrite) callbacks.onText?.(remaining, fullText);
          } else if (response !== fullText) {
            // The final response is canonical. Do not emit it again after already emitted deltas.
            fullText = response;
          }
        }

        return undefined;
      },
      finalize: (stderr = '') => {
        this.logCompletedApiKeyStderr(stderr);
        const stderrError = getStderrError(stderr);
        if (!sawNativeEvent) {
          const result = rawOutput.trim();
          if (stderrError) {
            throw this.attachDiagnostic(new Error(stderrError.short_error), stderrError);
          }
          this.streamOutputCapability = 'legacy';
          if (!result) {
            throw new Error('Antigravity CLI returned no output');
          }
          callbacks.onText?.(result, result);
          return { result, sessionId };
        }
        if (!sawResult) {
          if (stderrError) {
            throw streamFailure(new Error(stderrError.short_error), stderrError);
          }
          throw new Error('Antigravity CLI stream ended without a result event');
        }
        const terminated = finalResponse
          ? this.finishedReasonError(finalResponse, stderrError, { stderr })
          : undefined;
        if (terminated) {
          throw stderrError ? this.attachDiagnostic(terminated, stderrError) : terminated;
        }
        if (errorDetail || sawErrorResult) {
          const conversationError = new AntigravityConversationError(
            errorDetail ?? stderrError?.short_error ?? 'Antigravity CLI returned ERROR',
            sessionId
          );
          throw streamFailure(conversationError, stderrError);
        }
        const denialNotice = this.withDeniedActions({ denied_actions: deniedActions });
        if (
          pendingWrite &&
          finalResponse?.status === 'SUCCESS' &&
          pendingWrite.id === sessionId &&
          (!initialConversationId || initialConversationId === sessionId) &&
          !denialNotice &&
          !hasPartialOutputTimeout(stderr, finalResponse.finished_reason) &&
          stderrError?.reason !== 'print_timeout' &&
          !/AGY_HOOK_BLOCKED/i.test(stderr) &&
          !/AGY_HOOK_BLOCKED/i.test(pendingWrite.detail)
        ) {
          throw new AntigravityWorkspaceWriteError('error', pendingWrite.detail, sessionId);
        }
        flushPendingWrite();
        if (
          !hasPartialOutputTimeout(stderr, finalResponse?.finished_reason) &&
          !denialNotice &&
          (emptySuccess || !fullText)
        ) {
          const conversationError = new AntigravityConversationError(
            lastToolError ??
              stderrError?.short_error ??
              'Antigravity CLI returned SUCCESS JSON without a response',
            sessionId
          );
          throw streamFailure(conversationError, stderrError);
        }
        const result = withPrintTimeoutNotice(
          this.withDeniedActions({ response: fullText, denied_actions: deniedActions }),
          stderr,
          finalResponse?.finished_reason
        );
        if (result !== fullText) callbacks.onText?.(result.slice(fullText.length), result);
        const modelEvidence = models.result();
        const effort = inferEffortFromModelName(modelEvidence.model ?? '');
        return {
          result,
          sessionId,
          ...modelEvidence,
          ...(effort ? { effort } : {}),
        };
      },
      exitErrorDetail: (stderr = '') => {
        const stderrError = getStderrError(stderr);
        return (
          (finalResponse
            ? this.finishedReasonError(finalResponse, stderrError)?.message
            : undefined) ??
          errorDetail ??
          (emptySuccess ? lastToolError : undefined) ??
          stderrError?.short_error ??
          (sawErrorResult ? 'Antigravity CLI returned ERROR' : undefined)
        );
      },
      wrapExitError: (error, stderr = '') => {
        const stderrError = getStderrError(stderr);
        const terminated =
          (!backendReady && !sawStepUpdate
            ? preTurnMissingConversation(finalResponse, error)
            : undefined) ??
          this.finishedReasonError(finalResponse ?? { conversation_id: sessionId }, stderrError, {
            cause: error,
            streamedText: fullText,
            stderr,
          });
        if (terminated) {
          return stderrError ? this.attachDiagnostic(terminated, stderrError) : terminated;
        }
        const wrapped =
          sessionId && isAntigravityWorkspaceArtifactPathError(error)
            ? new AntigravityConversationError(error.message, sessionId, { cause: error })
            : error;
        return streamFailure(wrapped, stderrError);
      },
    };
  }

  private async runPseudoStream(
    prompt: string,
    callbacks: StreamCallbacks,
    options?: RunOptions,
    attemptOptions: AntigravityAttemptOptions = {}
  ): Promise<RunResult> {
    const result = await this.runOnce(prompt, options, attemptOptions);
    const models = new ProviderModels(callbacks.onModel);
    for (const model of result.models ?? []) models.add(model);
    models.add(result.model);
    callbacks.onText?.(result.result, result.result);
    callbacks.onComplete?.(result);
    return result;
  }

  private interpretOutput(
    stdout: string,
    stderr: string,
    requestedJson: boolean,
    conversationsBefore: ConversationSnapshot,
    priorSessionId?: string
  ): RunResult {
    const response = this.parseResponse(stdout);
    const stderrError = parseAntigravityStderrError(stderr);
    const wasConfirmedJson = this.outputCapability === 'json';

    if (requestedJson) {
      if (!response) {
        if (stderrError) {
          throw this.attachDiagnostic(new Error(stderrError.short_error), stderrError);
        }
        if (wasConfirmedJson || this.looksLikeNativeJsonEnvelope(stdout)) {
          throw new Error('Antigravity CLI returned malformed JSON output');
        }
        this.outputCapability = 'legacy';
        return this.buildLegacyResult(stdout, stderr, null, conversationsBefore, priorSessionId);
      }

      // Older agy versions may ignore --output-format and return an ordinary JSON answer.
      // Native Agy envelopes always have status, so user JSON must not confirm capability.
      if (response.status === undefined && !wasConfirmedJson) {
        this.outputCapability = 'legacy';
        return this.buildLegacyResult(stdout, stderr, null, conversationsBefore, priorSessionId);
      }

      this.outputCapability = 'json';
      const terminated = this.finishedReasonError(response, stderrError, { stderr });
      if (terminated) {
        throw stderrError ? this.attachDiagnostic(terminated, stderrError) : terminated;
      }
      if (response.status === 'SUCCESS') {
        const result = withPrintTimeoutNotice(
          this.withDeniedActions(response),
          stderr,
          response.finished_reason
        );
        if (!result) {
          const emptySuccessError = new Error(
            stderrError?.short_error ?? 'Antigravity CLI returned SUCCESS JSON without a response'
          );
          throw stderrError
            ? this.attachDiagnostic(emptySuccessError, stderrError)
            : emptySuccessError;
        }
        const models = new ProviderModels();
        models.add(response.model);
        const modelEvidence = models.result();
        const effort = inferEffortFromModelName(modelEvidence.model ?? '');
        return {
          result,
          sessionId: response.conversation_id ?? priorSessionId ?? '',
          ...modelEvidence,
          ...(effort ? { effort } : {}),
        };
      }
      if (response.status === 'ERROR') {
        const conversationError = new AntigravityConversationError(
          this.extractErrorMessage(response) ??
            stderrError?.short_error ??
            'Antigravity CLI returned ERROR',
          response.conversation_id ?? priorSessionId
        );
        throw stderrError
          ? this.attachDiagnostic(conversationError, stderrError)
          : conversationError;
      }
      throw new Error(
        `Antigravity CLI returned unknown JSON status${response.status ? `: ${response.status}` : ''}`
      );
    }

    return this.buildLegacyResult(stdout, stderr, response, conversationsBefore, priorSessionId);
  }

  private withDeniedActions(response: AntigravityJsonResponse, streamedText = ''): string {
    const responseText = typeof response.response === 'string' ? response.response : '';
    if (!Array.isArray(response.denied_actions) || !response.denied_actions.length)
      return responseText;
    const text = responseText || streamedText;
    const names = [
      ...new Set(
        response.denied_actions.flatMap((item: unknown) => {
          const action = this.toRecord(item);
          const name = action?.display_name ?? action?.action;
          return typeof name === 'string' && name.trim()
            ? [name.replace(/\s/g, ' ').slice(0, 120)]
            : [];
        })
      ),
    ].slice(0, 10);
    const notice = `権限がないため実行されなかった操作があります${names.length ? `: ${names.join(', ')}` : '。'}`;
    return text.includes(notice) ? text : [text, notice].filter(Boolean).join('\n\n');
  }

  private buildLegacyResult(
    stdout: string,
    stderr: string,
    response: AntigravityJsonResponse | null,
    conversationsBefore: ConversationSnapshot,
    priorSessionId?: string
  ): RunResult {
    const stderrError = parseAntigravityStderrError(stderr);
    if (response && (response.is_error || response.error)) {
      const legacyError = new Error(
        this.extractErrorMessage(response) ??
          stderrError?.short_error ??
          'Antigravity CLI returned error'
      );
      throw stderrError ? this.attachDiagnostic(legacyError, stderrError) : legacyError;
    }

    const result = this.extractText(response) || stdout.trim();
    if (!result) {
      if (stderrError) {
        throw this.attachDiagnostic(new Error(stderrError.short_error), stderrError);
      }
      const detail = stderr.trim();
      throw new Error(
        detail
          ? `Antigravity CLI returned no output: ${detail}`
          : 'Antigravity CLI returned no output. Check ~/.gemini/antigravity-cli/log/ for quota, auth, or model errors.'
      );
    }

    return {
      result,
      sessionId:
        this.extractSessionId(response) ||
        this.findChangedConversationId(conversationsBefore) ||
        priorSessionId ||
        '',
    };
  }

  private parseResponse(output: string): AntigravityJsonResponse | null {
    const trimmed = output.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as AntigravityJsonResponse)
        : null;
    } catch {
      return null;
    }
  }

  private extractExitErrorDetail(
    output: string,
    stderrError?: AntigravityStderrError
  ): string | undefined {
    const response = this.parseResponse(output);
    if (response?.finished_reason === 'print_timeout') {
      return (
        stderrError?.short_error ??
        this.extractErrorMessage({ ...response, response: undefined }) ??
        'Antigravity CLI print timeout'
      );
    }
    if (response?.status === 'ERROR') {
      return (
        this.extractErrorMessage(response) ??
        stderrError?.short_error ??
        'Antigravity CLI returned ERROR'
      );
    }
    return stderrError?.short_error;
  }

  private attachDiagnostic<T extends Error>(error: T, diagnostic: AntigravityStderrError): T {
    const outputError = error as AntigravityOutputError;
    // Agy may veto a retry, but cannot authorize replay of a whole scheduled job.
    if (diagnostic.retryable === false) preventScheduledReplay(error);
    outputError.providerDiagnostic = { antigravity: diagnostic };
    if (!this.reportedDiagnostics.has(diagnostic)) {
      this.reportedDiagnostics.add(diagnostic);
      console.error(`[antigravity] AGY_ERROR: ${formatErrorDiagnostic(outputError)}`);
    }
    return error;
  }

  private isUnsupportedOutputFormat(error: unknown): boolean {
    const outputError = error as AntigravityOutputError;
    const detail = [
      error instanceof Error ? error.message : String(error),
      outputError.antigravityStdout,
      outputError.antigravityStderr,
    ]
      .filter(Boolean)
      .join('\n');
    return reportsUnsupportedOutputFormat(detail);
  }

  private getWorkspaceWriteRecoveryConversationId(
    error: unknown,
    options?: RunOptions
  ): string | undefined {
    // Continue only the failed write, never replay the whole terminated turn.
    if (error instanceof AntigravityWorkspaceWriteError) {
      if (options?.sessionId && error.sessionId && options.sessionId !== error.sessionId) return;
      return error.sessionId || options?.sessionId;
    }
    if (isNonRetryableError(error)) return undefined;
    if (!isAntigravityWorkspaceArtifactPathError(error)) return undefined;
    if (error instanceof AntigravityConversationError && error.conversationId) {
      return error.conversationId;
    }
    return options?.sessionId;
  }

  private freshConversationOptions(error: unknown, options?: RunOptions): RunOptions | undefined {
    if (
      options?.sessionId &&
      error instanceof AntigravityMissingConversationError &&
      error.sessionId === options.sessionId
    ) {
      console.warn(
        `[antigravity] Conversation ${options.sessionId.slice(0, 8)}... not found before turn; retrying in a new conversation`
      );
      return { ...options, sessionId: undefined };
    }
  }

  private finishedReasonError(
    response: AntigravityJsonResponse,
    stderrError?: AntigravityStderrError,
    {
      cause,
      streamedText = '',
      stderr = '',
    }: { cause?: unknown; streamedText?: string; stderr?: string } = {}
  ): AntigravityTurnError | undefined {
    const reason = hasFinishedReason(response.finished_reason)
      ? response.finished_reason
      : stderrError?.reason === 'print_timeout'
        ? 'print_timeout'
        : undefined;
    if (response.status === 'ERROR' && (reason === 'error' || reason === undefined)) {
      const detail = this.extractErrorMessage(response);
      // Only trust explicit error fields, not model text or arbitrary tool stderr.
      const providerError =
        typeof response.error === 'string' ? response.error : response.error?.message;
      if (
        typeof providerError === 'string' &&
        isAntigravityWorkspaceArtifactPathError(providerError) &&
        stderrError?.reason !== 'print_timeout'
      ) {
        // Older results can omit finished_reason. Keep blocked writes out of legacy recovery.
        const WriteError =
          /AGY_HOOK_BLOCKED/i.test(providerError) ||
          /AGY_HOOK_BLOCKED/i.test(stderr) ||
          reportsUnsupportedOutputFormat(providerError)
            ? AntigravityTurnError
            : AntigravityWorkspaceWriteError;
        return new WriteError(
          'error',
          redactGeminiApiKey(providerError, this.apiKey),
          response.conversation_id,
          {
            cause,
          }
        );
      }
      // Agy's JSON alone cannot distinguish missing credentials from an auth timeout.
      const invalidKey =
        this.apiKey &&
        ((typeof providerError === 'string' && INVALID_API_KEY.test(providerError)) ||
          INVALID_API_KEY.test(stderrError?.short_error ?? ''));
      if (
        invalidKey ||
        (providerError === AUTH_FAILURE && /^Error: authentication required\./im.test(stderr))
      ) {
        return new AntigravityTurnError(
          'error',
          this.apiKey
            ? 'Gemini APIキーの認証に失敗しました。GEMINI_API_KEY の設定を確認してください。'
            : 'Agyの認証が必要です。実行環境で agy login を実行するか、Gemini APIキーの設定を確認してください。',
          response.conversation_id,
          { cause }
        );
      }
      if (detail === 'The response was blocked by content safety filters.') {
        return new AntigravityTurnError(
          'error',
          '安全フィルターにより回答がブロックされました。依頼内容を見直してください。',
          response.conversation_id,
          { cause }
        );
      }
    }
    if (!hasFinishedReason(reason) || (reason === 'print_timeout' && cause === undefined)) return;
    if (reason === 'print_timeout') {
      return new AntigravityTimeoutError(
        stderrError?.short_error ??
          this.extractErrorMessage({ ...response, response: undefined }) ??
          'Antigravity CLI print timeout',
        response.conversation_id,
        this.withDeniedActions({
          response:
            typeof response.response === 'string' && response.response
              ? response.response
              : streamedText,
          denied_actions: response.denied_actions,
        }),
        { cause }
      );
    }
    const kind =
      reason === 'interrupted' ? 'interrupted' : reason === 'error' ? 'error' : 'unknown';
    const fallback =
      kind === 'interrupted'
        ? 'Antigravity CLI was interrupted'
        : kind === 'unknown'
          ? 'Antigravity CLI returned an unrecognized finished_reason'
          : 'Antigravity CLI ended with finished_reason=error';
    const detail =
      this.extractErrorMessage(response) ??
      stderrError?.short_error ??
      (cause instanceof Error ? cause.message : undefined) ??
      fallback;
    // Expose useful enum-like values, never arbitrary provider text or control sequences.
    const reasonSuffix =
      kind === 'unknown' && typeof reason === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(reason)
        ? ` (finished_reason=${reason})`
        : '';
    return new AntigravityTurnError(
      kind,
      reasonSuffix && !detail.includes(reasonSuffix) ? detail + reasonSuffix : detail,
      response.conversation_id,
      cause === undefined ? undefined : { cause }
    );
  }

  private looksLikeNativeJsonEnvelope(output: string): boolean {
    return /^\s*\{[\s\S]{0,200}"status"\s*:/.test(output);
  }

  private extractText(event: AntigravityJsonResponse | null): string {
    if (!event) return '';
    for (const value of [
      event.result,
      event.output_text,
      event.text,
      event.content,
      event.response,
      extractNestedText(event.message),
    ]) {
      if (typeof value === 'string' && value) return value;
    }
    return '';
  }

  private extractSessionId(event: AntigravityJsonResponse | null): string {
    return (
      event?.session_id ?? event?.sessionId ?? event?.conversation_id ?? event?.conversationId ?? ''
    );
  }

  private snapshotConversations(): ConversationSnapshot {
    const conversationsDir = this.getConversationsDir();
    const snapshot: ConversationSnapshot = new Map();

    try {
      for (const filename of readdirSync(conversationsDir)) {
        const conversationId = this.extractConversationIdFromFilename(filename);
        if (!conversationId) continue;
        const filePath = join(conversationsDir, filename);
        snapshot.set(conversationId, statSync(filePath).mtimeMs);
      }
    } catch {
      // Antigravity creates this directory lazily after the first CLI run.
    }

    return snapshot;
  }

  private findChangedConversationId(before: ConversationSnapshot): string {
    const conversationsDir = this.getConversationsDir();
    let changedConversation = '';
    let latestMtime = -1;

    try {
      for (const filename of readdirSync(conversationsDir)) {
        const conversationId = this.extractConversationIdFromFilename(filename);
        if (!conversationId) continue;

        const filePath = join(conversationsDir, filename);
        const mtimeMs = statSync(filePath).mtimeMs;
        const previousMtime = before.get(conversationId);
        if (previousMtime !== undefined && mtimeMs <= previousMtime) continue;

        if (mtimeMs > latestMtime) {
          latestMtime = mtimeMs;
          changedConversation = conversationId;
        }
      }
    } catch {
      return '';
    }

    return changedConversation;
  }

  private getConversationsDir(): string {
    return join(process.env.HOME || homedir(), '.gemini', 'antigravity-cli', 'conversations');
  }

  private extractConversationIdFromFilename(filename: string): string {
    const id = basename(filename, '.db');
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : '';
  }

  private toRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  private extractToolError(
    error: string | { message?: string; type?: string } | undefined,
    toolName: string
  ): string {
    if (typeof error === 'string') return error || `Antigravity tool failed: ${toolName}`;
    if (error?.message) return error.message;
    return `Antigravity tool failed: ${toolName}`;
  }

  private extractErrorMessage(event: AntigravityJsonResponse): string | undefined {
    const message = extractAntigravityErrorMessage(event);
    return message === undefined ? undefined : redactGeminiApiKey(message, this.apiKey);
  }
}
