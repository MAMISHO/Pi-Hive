const CROSS_SESSION_PREFIX_CACHE_PROVIDERS = new Set([
  'deepseek',
  'openai',
  'anthropic',
  'openrouter',
]);

const SESSION_SCOPED_CACHE_PROVIDERS = new Set([
  'antigravity-acp',
  'google',
  'google-gemini-cli',
  'gemini',
  'vertex',
]);

export type EffectiveSessionPolicy = 'per_task' | 'reuse_in_chain' | 'persistent';

/**
 * Dynamically selects the optimal session/cache policy based on the LLM provider:
 * - Ephemeral workers always use 'per_task'.
 * - Providers with session-scoped implicit caching (antigravity-acp, google, gemini, vertex)
 *   promote persistent agents to 'reuse_in_chain' so consecutive turns within the same root task
 *   reuse the session and hit the provider cache.
 * - Providers with cross-session automatic prefix caching (deepseek, openai, anthropic, openrouter)
 *   respect 'per_task' isolation while still benefiting from shared system prompt prefix caching.
 */
export function resolveEffectiveSessionPolicy(
  configuredPolicy: string | null | undefined,
  providerOrModel: string | null | undefined,
  isEphemeral = false,
): EffectiveSessionPolicy {
  if (isEphemeral) return 'per_task';
  const rawPolicy = String(configuredPolicy || 'auto').trim().toLowerCase();
  if (rawPolicy === 'persistent') return 'persistent';
  const provider = String(providerOrModel || '').split('/')[0].trim().toLowerCase();
  if (SESSION_SCOPED_CACHE_PROVIDERS.has(provider)) {
    return 'reuse_in_chain';
  }
  if (CROSS_SESSION_PREFIX_CACHE_PROVIDERS.has(provider)) {
    return rawPolicy === 'per_task' ? 'per_task' : 'reuse_in_chain';
  }
  return rawPolicy === 'per_task' ? 'per_task' : 'reuse_in_chain';
}
