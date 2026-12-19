import { LLMClient } from './local-llm/llm-client.js';
import type { SharedAgent } from './project-catalog.js';

export function supportsTextOnly(agent: SharedAgent) {
  return (
    agent.id !== 'xangi:default' &&
    agent.backend === 'local-llm' &&
    agent.localLlmMode === 'chat' &&
    Boolean(agent.model?.trim())
  );
}

// Deliberately bypass the agent runner, session history, workspace, hooks and tool dispatch.
export async function textOnly(agent: SharedAgent, message: string, signal: AbortSignal) {
  if (!supportsTextOnly(agent) || !agent.model) throw new Error('Unsupported agent');
  const env = process.env;
  const client = new LLMClient(
    (env.LOCAL_LLM_BASE_URL || 'http://localhost:11434').replace(/\/$/, ''),
    agent.model,
    env.LOCAL_LLM_API_KEY,
    env.LOCAL_LLM_THINKING === 'true',
    Number(env.LOCAL_LLM_MAX_TOKENS) || 8192,
    Number(env.LOCAL_LLM_NUM_CTX) || undefined,
    env.LOCAL_LLM_TEMPERATURE ? Number(env.LOCAL_LLM_TEMPERATURE) : undefined,
    agent.localLlmReasoningEffort
  );
  try {
    const answer = await client.chat([{ role: 'user', content: message }], {
      systemPrompt: agent.prompt,
      toolChoice: 'none',
      signal,
    });
    if (answer.toolCalls?.length || answer.finishReason === 'length' || !answer.content?.trim()) {
      throw new Error('Expected a complete text response');
    }
    return answer.content;
  } finally {
    await client.close();
  }
}
