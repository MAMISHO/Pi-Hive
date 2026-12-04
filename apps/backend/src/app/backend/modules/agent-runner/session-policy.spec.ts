import { resolveEffectiveSessionPolicy } from './session-policy.js';

describe('resolveEffectiveSessionPolicy', () => {
  it('always uses per_task for ephemeral workers regardless of provider', () => {
    expect(resolveEffectiveSessionPolicy('persistent', 'antigravity-acp/gemini-4-hydrogen-low', true)).toBe('per_task');
    expect(resolveEffectiveSessionPolicy('reuse_in_chain', 'deepseek/deepseek-chat', true)).toBe('per_task');
  });

  it('promotes session-scoped cache providers (antigravity-acp, google, gemini) to reuse_in_chain for persistent agents', () => {
    expect(resolveEffectiveSessionPolicy('per_task', 'antigravity-acp/gemini-4-hydrogen-low', false)).toBe('reuse_in_chain');
    expect(resolveEffectiveSessionPolicy('auto', 'google/gemini-2.5-flash', false)).toBe('reuse_in_chain');
    expect(resolveEffectiveSessionPolicy(undefined, 'gemini/gemini-2.5-pro', false)).toBe('reuse_in_chain');
  });

  it('preserves per_task isolation for cross-session prefix-caching providers (deepseek, openai, anthropic)', () => {
    expect(resolveEffectiveSessionPolicy('per_task', 'deepseek/deepseek-chat', false)).toBe('per_task');
    expect(resolveEffectiveSessionPolicy('per_task', 'openai/gpt-5', false)).toBe('per_task');
    expect(resolveEffectiveSessionPolicy('per_task', 'anthropic/claude-3-7-sonnet', false)).toBe('per_task');
    expect(resolveEffectiveSessionPolicy('auto', 'deepseek/deepseek-chat', false)).toBe('reuse_in_chain');
  });

  it('respects explicit persistent policy for non-ephemeral agents', () => {
    expect(resolveEffectiveSessionPolicy('persistent', 'deepseek/deepseek-chat', false)).toBe('persistent');
    expect(resolveEffectiveSessionPolicy('persistent', 'antigravity-acp/gemini-4-hydrogen-low', false)).toBe('persistent');
  });
});
