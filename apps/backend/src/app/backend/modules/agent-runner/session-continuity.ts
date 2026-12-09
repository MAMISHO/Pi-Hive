export interface ContinuityTaskSummary {
  id: number;
  status: string;
  payload?: string | null;
  response?: string | null;
}

export interface SessionContinuityParams {
  isFreshSession: boolean;
  currentPrompt: string;
  recentTasks: ContinuityTaskSummary[];
  sessionSummary?: string | null;
  maxChars?: number;
}

function truncateText(text: string | null | undefined, maxLen: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '(vacío)';
  return clean.length > maxLen ? clean.slice(0, maxLen - 1) + '…' : clean;
}

const TRIVIAL_RESUME_RE = /^(?:contin[uú]a|continue|sigue|resume|ok|dale|adelante|go|retry|reintenta)[.!?]*$/i;
const NOISE_RESPONSE_RE = /(?:Model\s+['"][^'"]+['"]\s+not\s+found|Solicitud detenida por intervenci[oó]n del usuario)/i;

function isMeaningfulTask(t: ContinuityTaskSummary): boolean {
  if (!t || t.id == null) return false;
  if (String(t.status || '').toUpperCase() === 'STOPPED') return false;
  const payload = String(t.payload || '').trim();
  if (payload.length <= 25 && TRIVIAL_RESUME_RE.test(payload)) return false;
  const response = String(t.response || '').trim();
  if (NOISE_RESPONSE_RE.test(response)) return false;
  return true;
}

/**
 * Builds a compact, cache-safe continuity prefix for the user prompt
 * ONLY when a fresh in-memory session is created (e.g. after HOLD, abort, restart, or model switch).
 * Never modifies systemPrompt so provider prompt caching remains 100% intact.
 */
export function buildSessionContinuityPrefix(params: SessionContinuityParams): string {
  if (!params.isFreshSession) return '';
  const summary = String(params.sessionSummary || '').replace(/\s+/g, ' ').trim();
  const tasks = (params.recentTasks || []).filter(isMeaningfulTask);
  if (!summary && tasks.length === 0) return '';

  const maxChars = Math.max(200, params.maxChars ?? 2400);
  const recent = tasks.slice(0, 2);

  const lines: string[] = ['[CONTEXTO PREVIO DE SESIÓN]'];
  if (summary) {
    lines.push(`Resumen previo: ${truncateText(summary, Math.min(1200, Math.floor(maxChars * 0.6)))}`);
  }
  for (const t of recent) {
    const req = truncateText(t.payload, summary ? 200 : 350);
    const res = truncateText(t.response, summary ? 300 : 700);
    lines.push(`- Tarea #${t.id} (${t.status}): "${req}" -> Resultado/Estado: ${res}`);
  }
  lines.push('[/CONTEXTO PREVIO DE SESIÓN]');

  const block = lines.join('\n');
  if (block.length <= maxChars) return block + '\n\n';
  return block.slice(0, maxChars - 1).trimEnd() + '…\n\n';
}
