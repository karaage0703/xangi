import { isPrivateExecution } from '../privacy-console.js';
/**
 * OpenAI互換 + Ollama ネイティブAPI 対応 LLMクライアント
 */
import type { LLMMessage, LLMToolCall, LLMChatOptions, LLMChatResponse } from './types.js';
import { Agent } from 'undici';
import { assertOpenRouterReady, openRouterProviderPolicy } from '../openrouter.js';
import { formatErrorDiagnostic, isTransientNetworkError, LlmTimeoutError } from '../errors.js';
import { parsePseudoToolCall } from './pseudo-toolcall.js';

/**
 * OpenAI 形式 (chat completions / streaming 共通) の tools / tool_choice を
 * リクエスト body に注入する。chatOpenAI / chatStream の両方で共通利用。
 *
 * - tools 未指定 or 空配列 → 何もしない
 * - tools 指定あり → body.tools にスキーマ展開
 * - toolChoice='none' → tools/tool_choice とも送らない（tool なしと同義）
 * - その他の toolChoice 明示 → body.tool_choice 反映
 *
 * OpenAI 互換サーバには tool_choice='none' を解釈せず、tools があるだけで
 * chat template へ tool call 指示を埋め込む実装がある。最終回答では tools 自体を
 * 外すことが、バックエンドに依存しない確実な無効化になる。
 */
function applyOpenAITools(body: Record<string, unknown>, options?: LLMChatOptions): void {
  if (!options?.tools || options.tools.length === 0) return;
  if (options.toolChoice === 'none') return;
  body.tools = options.tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
  if (options.toolChoice !== undefined) {
    body.tool_choice = options.toolChoice;
  }
}

/**
 * Ollama ネイティブ API (/api/chat、chat / streaming 共通) の tools を
 * リクエスト body に注入する。chatOllamaNative / chatStreamOllamaNative の両方で共通利用。
 *
 * 注意: Ollama ネイティブ API は OpenAI の `tool_choice` パラメータを公式サポート
 * していない（無視される）。そのため `toolChoice='none'` は **tools 自体を渡さない**
 * ことでエミュレートする（tools が無ければ LLM は tool 呼べないので text 応答強制と
 * 同等の効果）。`toolChoice='required'` 等は Ollama 側では効かないため、ベスト
 * エフォート（tools は渡すが強制はされない）。
 */
function applyOllamaTools(body: Record<string, unknown>, options?: LLMChatOptions): void {
  if (!options?.tools || options.tools.length === 0) return;
  // tool_choice='none' は tools を渡さないことで text 応答を強制
  if (options.toolChoice === 'none') return;
  body.tools = options.tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/**
 * LLMMessage[] を Ollama ネイティブ API (/api/chat) 形式に変換する。
 * chatOllamaNative / chatStreamOllamaNative の両方で共通利用。
 *
 * Ollama 固有の扱い:
 * - images は `images: string[]` (base64 のみ、data URI prefix 無し)
 * - assistant の tool_calls は OpenAI とほぼ同じ形式 (id 不要、tool_name は function.name に)
 * - tool ロールは `tool_name` フィールドで呼び出し元 assistant の tool_call と関連付ける
 *   (OpenAI の `tool_call_id` ではなく tool 名で紐付け)
 */
function toOllamaMessages(messages: LLMMessage[]): Array<Record<string, unknown>> {
  const toolCallNameById = new Map<string, string>();

  return messages.map((msg) => {
    const m: Record<string, unknown> = {
      role: msg.role === 'runtime' ? 'user' : msg.role,
      content: msg.content,
    };
    if (msg.images && msg.images.length > 0) {
      m.images = msg.images.map((img) => img.base64);
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      m.tool_calls = msg.toolCalls.map((tc) => {
        toolCallNameById.set(tc.id, tc.name);
        return {
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        };
      });
    }
    if (msg.role === 'tool' && msg.toolCallId) {
      const toolName = toolCallNameById.get(msg.toolCallId);
      if (toolName) {
        m.tool_name = toolName;
      }
    }
    return m;
  });
}

/** test 用 export (実プロダクションコードからは export しない) */
export const __testables = { applyOpenAITools, applyOllamaTools, toOllamaMessages };

type OpenAIContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

interface OpenAIMessage {
  role: string;
  content: string | OpenAIContentPart[] | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  reasoning_details?: unknown[];
}

interface OpenAIChatResponse {
  model?: string;
  choices: Array<{
    message: {
      role: string;
      content: string | null;
      reasoning?: string | null;
      reasoning_details?: unknown[];
      tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

async function* responseLines(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new Error('No response body for streaming');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      yield* lines;
    }
    buffer += decoder.decode();
    if (buffer) yield buffer;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function toOpenAIMessages(messages: LLMMessage[], isOllama: boolean): OpenAIMessage[] {
  return messages.map((msg) => {
    const m: OpenAIMessage = {
      role: msg.role === 'runtime' ? 'user' : msg.role,
      content: msg.content,
    };

    // マルチモーダル: 画像がある場合はcontent配列形式にする（OpenAI互換API向け）
    if (msg.images && msg.images.length > 0 && !isOllama) {
      const parts: OpenAIContentPart[] = [];
      if (msg.content) {
        parts.push({ type: 'text', text: msg.content });
      }
      for (const img of msg.images) {
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
        });
      }
      m.content = parts;
    }

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      m.tool_calls = msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function' as const,
        function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
      }));
      m.content = null;
    }
    if (msg.toolCallId) {
      m.tool_call_id = msg.toolCallId;
    }
    if (msg.reasoningDetails) m.reasoning_details = msg.reasoningDetails;
    return m;
  });
}

export class LLMClient {
  private readonly timeoutMs: number;
  private readonly dispatcher: Agent;
  private static readonly MAX_IMMEDIATE_TRANSPORT_RETRY_MS = 30_000;

  async close(): Promise<void> {
    await this.dispatcher.close();
  }

  constructor(
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly apiKey: string = '',
    private readonly thinking: boolean = false,
    private readonly defaultMaxTokens: number = 8192,
    private readonly numCtx?: number,
    private readonly defaultTemperature?: number,
    private readonly defaultReasoningEffort?: import('./reasoning-effort.js').LocalLlmReasoningEffort,
    private readonly provider?: 'openrouter'
  ) {
    const configured = Number(process.env.LOCAL_LLM_TIMEOUT_MS);
    this.timeoutMs = Number.isSafeInteger(configured) && configured > 0 ? configured : 1_800_000;
    this.dispatcher = new Agent({
      headersTimeout: this.timeoutMs,
      bodyTimeout: this.timeoutMs,
    });
  }

  /** options.temperature が明示なら優先、なければ defaultTemperature を返す */
  private resolveTemperature(optTemp?: number): number | undefined {
    return optTemp !== undefined ? optTemp : this.defaultTemperature;
  }

  /**
   * HTTP応答を受け取る前の一時的な通信失敗だけを1回再試行する。
   * HTTP 4xx/5xx、ユーザーキャンセル、応答取得後のstream失敗は対象外。
   */
  private async fetchWithTransientRetry(
    url: string,
    init: RequestInit,
    operation: string
  ): Promise<Response> {
    const requestInit = {
      ...init,
      ...(this.provider === 'openrouter' ? { redirect: 'error' } : {}),
      dispatcher: this.dispatcher,
    } as RequestInit;
    const startedAt = Date.now();
    try {
      return await fetch(url, requestInit);
    } catch (error) {
      const elapsedMs = Date.now() - startedAt;
      if (
        init.signal?.aborted ||
        !isTransientNetworkError(error) ||
        elapsedMs > LLMClient.MAX_IMMEDIATE_TRANSPORT_RETRY_MS
      ) {
        throw error;
      }

      console.warn(
        `[local-llm] Transient ${operation} transport error; retrying once: ${formatErrorDiagnostic(error)}`
      );
      return await fetch(url, requestInit);
    }
  }

  async chat(messages: LLMMessage[], options?: LLMChatOptions): Promise<LLMChatResponse> {
    if (!this.thinking && this.isOllamaUrl()) {
      return this.chatOllamaNative(messages, options);
    }
    return this.chatOpenAI(messages, options);
  }

  private isOllamaUrl(): boolean {
    return this.baseUrl.includes('11434') || this.baseUrl.includes('ollama');
  }

  private ollamaRequest(
    messages: LLMMessage[],
    options: LLMChatOptions | undefined,
    stream: boolean
  ): Record<string, unknown> {
    const requestMessages = toOllamaMessages(messages);
    if (options?.systemPrompt) {
      requestMessages.unshift({ role: 'system', content: options.systemPrompt });
    }
    const temperature = this.resolveTemperature(options?.temperature);
    const body: Record<string, unknown> = {
      model: this.model,
      messages: requestMessages,
      stream,
      think: false,
      options: {
        num_predict: options?.maxTokens ?? this.defaultMaxTokens,
        ...(this.numCtx && { num_ctx: this.numCtx }),
        ...(temperature !== undefined && { temperature }),
      },
    };
    applyOllamaTools(body, options);
    return body;
  }

  private openAIRequest(
    messages: LLMMessage[],
    options: LLMChatOptions | undefined,
    stream: boolean
  ): { body: Record<string, unknown>; headers: Record<string, string> } {
    if (this.provider === 'openrouter') assertOpenRouterReady(this.apiKey, this.model);
    const requestMessages = toOpenAIMessages(messages, this.isOllamaUrl());
    if (options?.systemPrompt) {
      requestMessages.unshift({ role: 'system', content: options.systemPrompt });
    }
    const body: Record<string, unknown> = {
      model: this.model,
      messages: requestMessages,
      stream,
      max_tokens: options?.maxTokens ?? this.defaultMaxTokens,
    };
    const reasoningEffort = options?.reasoningEffort ?? this.defaultReasoningEffort;
    if (this.provider === 'openrouter') {
      body.provider = isPrivateExecution()
        ? { data_collection: 'deny', zdr: true, require_parameters: true }
        : openRouterProviderPolicy();
      if (reasoningEffort) body.reasoning = { effort: reasoningEffort };
    } else if (reasoningEffort) body.reasoning_effort = reasoningEffort;
    // Hybrid Qwen3 templates default to thinking when this flag is omitted.
    // Keep this server extension away from OpenRouter, Ollama and other models.
    // Explicit effort (including per-call compaction 'none') overrides thinking.
    if (
      this.provider !== 'openrouter' &&
      !this.isOllamaUrl() &&
      /(?:^|\/)qwen3(?:[.-]|$)/i.test(this.model) &&
      !/thinking/i.test(this.model)
    ) {
      body.chat_template_kwargs = {
        enable_thinking: reasoningEffort ? reasoningEffort !== 'none' : this.thinking,
      };
    }
    applyOpenAITools(body, options);
    const temperature = this.resolveTemperature(options?.temperature);
    if (temperature !== undefined) body.temperature = temperature;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return { body, headers };
  }

  private async fetchChatResponse(
    path: string,
    body: Record<string, unknown>,
    headers: Record<string, string>,
    label: string,
    signal?: AbortSignal,
    streaming = false
  ): Promise<Response> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const armTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => controller.abort(new LlmTimeoutError(this.timeoutMs, streaming)),
        this.timeoutMs
      );
    };
    const onAbort = () => {
      const reason = signal?.reason;
      controller.abort(
        reason instanceof Error && reason.name !== 'AbortError'
          ? reason
          : new Error('Request cancelled by user')
      );
    };
    let onBodyAbort: (() => void) | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (onBodyAbort) controller.signal.removeEventListener('abort', onBodyAbort);
    };
    armTimer();
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    try {
      controller.signal.throwIfAborted();
      const response = await this.fetchWithTransientRetry(
        `${this.baseUrl}${path}`,
        { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal },
        label
      );
      controller.signal.throwIfAborted();
      if (!response.body) {
        cleanup();
        return response;
      }
      const reader = response.body.getReader();
      let settled = false;
      if (streaming) armTimer();
      const wrapped = new ReadableStream<Uint8Array>({
        start(streamController) {
          onBodyAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            streamController.error(controller.signal.reason);
            void reader.cancel(controller.signal.reason).catch(() => {});
          };
          controller.signal.addEventListener('abort', onBodyAbort, { once: true });
        },
        async pull(streamController) {
          try {
            const { done, value } = await reader.read();
            if (settled) return;
            controller.signal.throwIfAborted();
            if (done) {
              settled = true;
              cleanup();
              streamController.close();
            } else {
              if (streaming && value.byteLength > 0) armTimer();
              streamController.enqueue(value);
            }
          } catch (error) {
            if (settled) return;
            settled = true;
            cleanup();
            streamController.error(controller.signal.aborted ? controller.signal.reason : error);
          }
        },
        async cancel(reason) {
          settled = true;
          cleanup();
          await reader.cancel(reason).catch(() => {});
        },
      });
      return new Response(wrapped, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      cleanup();
      controller.signal.throwIfAborted();
      throw error;
    }
  }

  private async chatOllamaNative(
    messages: LLMMessage[],
    options?: LLMChatOptions
  ): Promise<LLMChatResponse> {
    const body = this.ollamaRequest(messages, options, false);

    const response = await this.fetchChatResponse(
      '/api/chat',
      body,
      { 'Content-Type': 'application/json' },
      'Ollama chat',
      options?.signal
    );

    if (!response.ok) {
      throw new Error(`Ollama API error ${response.status}: ${await response.text()}`);
    }

    const data = (await response.json()) as {
      model?: string;
      message: {
        role: string;
        content: string;
        tool_calls?: Array<{
          function: { name: string; arguments: Record<string, unknown> };
        }>;
      };
      done_reason?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };

    if (typeof data.model === 'string') options?.onModel?.(data.model);
    const toolCalls: LLMToolCall[] = [];
    if (data.message.tool_calls) {
      for (const tc of data.message.tool_calls) {
        toolCalls.push({
          id: crypto.randomUUID(),
          name: tc.function.name,
          arguments: tc.function.arguments ?? {},
        });
      }
    }

    let finishReason: LLMChatResponse['finishReason'] = 'stop';
    if (data.done_reason === 'length') finishReason = 'length';
    else if (toolCalls.length > 0) finishReason = 'tool_calls';

    return {
      content: data.message.content ?? '',
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      finishReason,
      usage: {
        inputTokens: data.prompt_eval_count,
        outputTokens: data.eval_count,
      },
    };
  }

  private async chatOpenAI(
    messages: LLMMessage[],
    options?: LLMChatOptions
  ): Promise<LLMChatResponse> {
    const { body, headers } = this.openAIRequest(messages, options, false);

    const response = await this.fetchChatResponse(
      '/v1/chat/completions',
      body,
      headers,
      'OpenAI-compatible chat',
      options?.signal
    );

    if (!response.ok) {
      throw new Error(`LLM API error ${response.status}: ${await response.text()}`);
    }

    const data = (await response.json()) as OpenAIChatResponse;
    const choice = data.choices[0];
    if (!choice) throw new Error('No choices in LLM response');

    if (typeof data.model === 'string') options?.onModel?.(data.model);
    const toolCalls: LLMToolCall[] = [];
    if (choice.message.tool_calls) {
      for (const tc of choice.message.tool_calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments) as Record<string, unknown>;
        } catch {
          args = { raw: tc.function.arguments };
        }
        toolCalls.push({
          id: tc.id || crypto.randomUUID(),
          name: tc.function.name,
          arguments: args,
        });
      }
    }

    // Thinking model: content が空で reasoning に推論が入ることがある
    let content = choice.message.content ?? '';
    if (this.provider !== 'openrouter' && !content && choice.message.reasoning) {
      content = choice.message.reasoning;
    }

    // llama.cpp 等の OpenAI 互換サーバは、chat template 指定の XML tool call を
    // まれに message.tool_calls へ構造化せず content で返す。tools が有効な通常ループ中に
    // 完全な XML 一個だけが返った場合は、同じスキーマの構造化 call へ復元する。
    // toolChoice='none' の最終回答には適用しない（その経路は表示サニタイザが扱う）。
    if (toolCalls.length === 0 && options?.tools?.length && options.toolChoice !== 'none') {
      const recovered = parsePseudoToolCall(content);
      if (recovered && options.tools.some((tool) => tool.name === recovered.name)) {
        toolCalls.push({
          id: crypto.randomUUID(),
          name: recovered.name,
          arguments: recovered.args,
        });
        content = '';
      }
    }

    let finishReason: LLMChatResponse['finishReason'] = 'stop';
    if (choice.finish_reason === 'length') finishReason = 'length';
    else if (toolCalls.length > 0 || choice.finish_reason === 'tool_calls')
      finishReason = 'tool_calls';

    return {
      content,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      reasoningDetails:
        this.provider === 'openrouter' ? choice.message.reasoning_details : undefined,
      finishReason,
      usage: data.usage
        ? {
            inputTokens: data.usage.prompt_tokens,
            cachedInputTokens: data.usage.prompt_tokens_details?.cached_tokens,
            outputTokens: data.usage.completion_tokens,
          }
        : undefined,
    };
  }

  async *chatStream(messages: LLMMessage[], options?: LLMChatOptions): AsyncGenerator<string> {
    // Thinking model + Ollama → ネイティブAPIでストリーミング（think:false対応）
    if (!this.thinking && this.isOllamaUrl()) {
      yield* this.chatStreamOllamaNative(messages, options);
      return;
    }

    const { body, headers } = this.openAIRequest(messages, options, true);

    const request = () =>
      this.fetchChatResponse(
        '/v1/chat/completions',
        body,
        headers,
        'OpenAI-compatible stream',
        options?.signal,
        true
      );
    body.stream_options = { include_usage: true };
    let response = await request();
    if (response.status === 400 || response.status === 422) {
      const detail = await response.text();
      if (!/stream_options|include_usage/i.test(detail)) {
        throw new Error(`LLM API error ${response.status}: ${detail}`);
      }
      // Older compatible servers may reject the optional usage request.
      delete body.stream_options;
      response = await request();
    }
    if (!response.ok) {
      throw new Error(`LLM API error ${response.status}: ${await response.text()}`);
    }

    let usage: OpenAIChatResponse['usage'];
    let hasContent = false;
    for await (const line of responseLines(response)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed === 'data: [DONE]') continue;
      if (trimmed.startsWith('data: ')) {
        let chunk: {
          model?: string;
          error?: { code?: number; message?: string };
          usage?: OpenAIChatResponse['usage'] | null;
          choices?: Array<{ delta: { content?: string; reasoning?: string } }>;
        };
        try {
          chunk = JSON.parse(trimmed.slice(6)) as typeof chunk;
        } catch {
          continue;
        }
        if (this.provider === 'openrouter' && chunk.error) {
          throw new Error(
            `OpenRouter stream error ${chunk.error.code ?? ''}: ${chunk.error.message ?? 'request failed'}`
          );
        }
        if (typeof chunk.model === 'string') options?.onModel?.(chunk.model);
        usage = chunk.usage ?? usage;
        const delta = chunk.choices?.[0]?.delta;
        if (delta?.content) {
          hasContent = true;
          yield delta.content;
        }
      }
    }

    options?.onUsage?.(
      usage
        ? {
            inputTokens: usage.prompt_tokens,
            cachedInputTokens: usage.prompt_tokens_details?.cached_tokens,
            outputTokens: usage.completion_tokens,
          }
        : undefined
    );

    // Thinking model でcontentが空だった場合、non-streamingにフォールバック
    if (!hasContent) {
      const result = await this.chat(messages, options);
      options?.onUsage?.(result.usage);
      if (result.content) yield result.content;
    }
  }

  /**
   * Ollama ネイティブ API (/api/chat) でストリーミング（think:false対応）
   *
   * tools / tool_choice / tool 履歴 (tool_calls / tool_name) の扱いは
   * chatOllamaNative と完全に同じ（共通ヘルパ経由）。streaming 経路で
   * tools が body から欠落していると、最終応答で擬似 tool_call 文字列を
   * テキストで吐く format drift が起きるため、全 4 経路で対称に扱う必要がある。
   */
  private async *chatStreamOllamaNative(
    messages: LLMMessage[],
    options?: LLMChatOptions
  ): AsyncGenerator<string> {
    const body = this.ollamaRequest(messages, options, true);

    const response = await this.fetchChatResponse(
      '/api/chat',
      body,
      { 'Content-Type': 'application/json' },
      'Ollama stream',
      options?.signal,
      true
    );
    if (!response.ok) {
      throw new Error(`Ollama API error ${response.status}: ${await response.text()}`);
    }

    let usage: LLMChatResponse['usage'];
    for await (const line of responseLines(response)) {
      if (!line.trim()) continue;
      try {
        const chunk = JSON.parse(line) as {
          model?: string;
          message?: { content?: string };
          done?: boolean;
          prompt_eval_count?: number;
          eval_count?: number;
        };
        if (typeof chunk.model === 'string') options?.onModel?.(chunk.model);
        if (chunk.done) {
          usage = { inputTokens: chunk.prompt_eval_count, outputTokens: chunk.eval_count };
        }
        if (chunk.message?.content) {
          yield chunk.message.content;
        }
      } catch {
        // skip malformed chunks
      }
    }
    options?.onUsage?.(usage);
  }
}
