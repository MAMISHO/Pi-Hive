import { extractProviderFromModel, isAcpProvider, shouldDisallowAcpNativeTools } from './acp-provider.util.js';

describe('acp-provider.util', () => {
  it('extracts provider from provider/model or bare provider', () => {
    expect(extractProviderFromModel('cmd-acp/gemini-2.5-pro')).toBe('cmd-acp');
    expect(extractProviderFromModel('ACP/custom-model')).toBe('acp');
    expect(extractProviderFromModel('gemini-acp')).toBe('gemini-acp');
    expect(extractProviderFromModel('')).toBe('');
    expect(extractProviderFromModel(null)).toBe('');
  });

  it.each([
    'acp',
    'acp/model-1',
    'cmd-acp',
    'cmd-acp/gemini-2.5-pro',
    'gemini-acp/flash',
    'custom_acp/v1',
    'acp-local/test',
    'my-acp-provider/model',
  ])('detects ACP provider agnostically: %s', (value) => {
    expect(isAcpProvider(value)).toBe(true);
  });

  it.each([
    '',
    'openai/gpt-4o',
    'anthropic/claude-sonnet-4',
    'google/gemini-2.5-pro',
    'nacp/model',
    'acpx/model',
  ])('does not misclassify non-ACP provider: %s', (value) => {
    expect(isAcpProvider(value)).toBe(false);
  });

  it('disallows native tools when provider is ACP and allowAcpNativeTools is false or undefined', () => {
    expect(shouldDisallowAcpNativeTools('cmd-acp/gemini-2.5-pro', false)).toBe(true);
    expect(shouldDisallowAcpNativeTools('gemini-acp/pro', undefined)).toBe(true);
    expect(shouldDisallowAcpNativeTools('cmd-acp/gemini-2.5-pro', true)).toBe(false);
    expect(shouldDisallowAcpNativeTools('openai/gpt-4o', false)).toBe(false);
  });
});
