export interface PhantomDelegationParams {
  role?: string;
  profile?: string;
  toolCallsTotal: number;
  delegatedThisRun?: boolean;
  finalText: string;
  alreadyNudged: boolean;
}

const DELEGATION_NARRATION_RE =
  /\b(delegad[oa]|delegaci[oó]n|delego|reintento|lanzad[oa]|lanzo|procedo a delegar)\b/i;

const ACTION_NARRATION_RE =
  /\b(voy a (?:iniciar|ejecutar|consultar|revisar|leer|verificar|buscar|editar|correr|lanzar)|primero (?:necesito (?:verificar|revisar|consultar)|consulto|reviso|ejecuto|leo|verifico)|procedo a (?:iniciar|ejecutar|consultar|revisar|delegar)|i will (?:start|run|check|execute|read|verify|inspect)|first i need to (?:check|verify|inspect)|let me (?:check|run|read|verify|inspect))\b/i;

const TERMINAL_EXCLUSION_RE =
  /\b(STOP 3|HUMAN_VISUAL_APPROVAL_GRANTED|ESCALACIÓN AL USUARIO)\b/i;

const VERDICT_EXCLUSION_RE =
  /\b(PASS|REJECTED|BLOCKED|APPROVED|HUMAN_VISUAL_APPROVAL_GRANTED)\b/;

/**
 * Detects when a CHIEF or ORCHESTRATOR agent ends a turn with 0 tool calls
 * while narrating a delegation or retry in plain text instead of calling
 * `delegate_task` or `spawn_ephemeral_worker`.
 */
export function isPhantomDelegationNarration(params: PhantomDelegationParams): boolean {
  if (params.alreadyNudged) return false;
  if (params.toolCallsTotal !== 0) return false;

  const isOrchestrator =
    params.role === 'CHIEF' ||
    params.profile === 'CHIEF' ||
    params.profile === 'ORCHESTRATOR';
  if (!isOrchestrator) return false;

  const text = params.finalText || '';
  if (TERMINAL_EXCLUSION_RE.test(text)) return false;

  return DELEGATION_NARRATION_RE.test(text);
}

/**
 * Detects when any agent (WORKER or CHIEF) ends a turn with 0 tool calls
 * while narrating future/pending tool execution or inspection instead of calling a tool.
 */
export function isPhantomActionNarration(params: PhantomDelegationParams): boolean {
  if (params.alreadyNudged) return false;
  if (params.delegatedThisRun) return false;

  const isOrchestrator =
    params.role === 'CHIEF' ||
    String(params.profile || '').toUpperCase() === 'CHIEF' ||
    String(params.profile || '').toUpperCase() === 'ORCHESTRATOR';
  if (!isOrchestrator && params.toolCallsTotal !== 0) return false;

  const text = (params.finalText || '').trim();
  if (!text) return false;
  if (TERMINAL_EXCLUSION_RE.test(text)) return false;
  if (VERDICT_EXCLUSION_RE.test(text)) return false;
  if (/\?\s*$/.test(text)) return false;

  return ACTION_NARRATION_RE.test(text);
}
