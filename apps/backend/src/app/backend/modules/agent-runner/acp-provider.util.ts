/**
 * Agnostic helper to detect ACP providers (e.g. `acp`, `cmd-acp`, `gemini-acp`, `acp-local`, etc.)
 * from either a provider name (`cmd-acp`) or a full `provider/model` string (`cmd-acp/gemini-2.5-pro`).
 */
export function extractProviderFromModel(providerOrModel: string | null | undefined): string {
  const raw = String(providerOrModel || '').trim();
  if (!raw) return '';
  const slashIdx = raw.indexOf('/');
  return (slashIdx >= 0 ? raw.slice(0, slashIdx) : raw).trim().toLowerCase();
}

export function isAcpProvider(providerOrModel: string | null | undefined): boolean {
  const provider = extractProviderFromModel(providerOrModel);
  if (!provider) return false;
  return /(?:^|[-_])acp(?:$|[-_])/.test(provider);
}

export function shouldDisallowAcpNativeTools(
  providerOrModel: string | null | undefined,
  allowAcpNativeTools: boolean | null | undefined,
): boolean {
  return isAcpProvider(providerOrModel) && allowAcpNativeTools !== true;
}
