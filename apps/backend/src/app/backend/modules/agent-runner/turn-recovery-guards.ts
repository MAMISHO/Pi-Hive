export interface PrematureClosureInput {
  agentRole?: string | null;
  delegatedThisRun: boolean;
  responseText: string;
  alreadyRecovered: boolean;
  stopped: boolean;
  hasError: boolean;
}

export interface PrematureClosureVerdict {
  shouldNudge: boolean;
  reason?: string;
  matchedSignals?: string[];
}

const UNRESOLVED_FAILURE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'fail_marker', regex: /(?:❌|\bFAIL(?:ED)?\b|\bFALLO(?:S)?\b)/i },
  { label: 'hold_or_blocked_pending', regex: /\b(?:pendiente de remediaci[oó]n|requiere remediaci[oó]n|bucle cerrado de remediaci[oó]n|sin resolver)\b/i },
  { label: 'partial_pass_ratio', regex: /\b(\d+)\s*\/\s*(\d+)\s*PASS\b/i },
];

const EXPLICIT_IRRECOVERABLE_ESCALATION_RE =
  /\b(bloqueo irrecuperable|irrecuperable|requiere intervenci[oó]n humana|escalo al usuario|escalando al usuario|presupuesto agotado|guardrail activado|mismo error exacto tras 2|sin progreso tras 2)\b/i;

/**
 * Domain-agnostic guard that detects when a coordinator (CHIEF) is about to close
 * a root task without delegating further while its own output still reports open
 * failures or incomplete pass ratios — unless it explicitly escalates an irrecoverable block.
 */
export function evaluatePrematureRootClosure(input: PrematureClosureInput): PrematureClosureVerdict {
  if (input.agentRole !== 'CHIEF') return { shouldNudge: false };
  if (input.delegatedThisRun || input.alreadyRecovered || input.stopped || input.hasError) {
    return { shouldNudge: false };
  }

  const text = String(input.responseText || '').trim();
  if (!text) return { shouldNudge: false };

  if (EXPLICIT_IRRECOVERABLE_ESCALATION_RE.test(text)) {
    return { shouldNudge: false };
  }

  const matchedSignals: string[] = [];
  for (const { label, regex } of UNRESOLVED_FAILURE_PATTERNS) {
    const match = text.match(regex);
    if (!match) continue;
    if (label === 'partial_pass_ratio') {
      const passed = Number(match[1]);
      const total = Number(match[2]);
      if (Number.isFinite(passed) && Number.isFinite(total) && total > 0 && passed < total) {
        matchedSignals.push(`partial_pass_ratio(${passed}/${total})`);
      }
      continue;
    }
    matchedSignals.push(label);
  }

  if (matchedSignals.length === 0) {
    return { shouldNudge: false };
  }

  return {
    shouldNudge: true,
    reason: `Respuesta de cierre con incidencias abiertas sin delegar remediación (${matchedSignals.join(', ')})`,
    matchedSignals,
  };
}

export function buildPrematureClosureNudge(signals: readonly string[] = []): string {
  const detail = signals.length > 0 ? ` (${signals.join(', ')})` : '';
  return (
    `[SYSTEM CONTINUATION · cierre prematuro bloqueado]\n` +
    `Tu respuesta anterior cerraba la tarea raíz reportando fallos o verificaciones incompletas${detail} SIN delegar la remediación correspondiente.\n` +
    `REGLA DE BUCLE CERRADO: No cierres la tarea raíz mientras existan fallos accionables y presupuesto disponible.\n` +
    `- Delega AHORA la remediación exacta al especialista responsable vía \`delegate_task\` (o lanza un \`spawn_ephemeral_worker\` si necesitas un dato puntual antes de delegar).\n` +
    `- Únicamente si confirmas que existe un **bloqueo irrecuperable** o que el **mismo error exacto tras 2** remediaciones persiste sin progreso, explícalo explícitamente para escalar al usuario.`
  );
}

export function buildPassiveInspectionRecoveryNudge(): string {
  return (
    `[SYSTEM CORRECTION · límite de inspección pasiva]\n` +
    `Has encadenado 5 comandos consecutivos de inspección pasiva vía shell sin ejecutar ninguna acción de avance.\n` +
    `ACCIÓN REQUERIDA AHORA:\n` +
    `- Con la información que ya tienes, aplica el cambio directamente usando \`edit\`/\`write\` o ejecuta el comando CLI objetivo.\n` +
    `- Si te falta localizar un dato puntual, usa \`read\`/\`grep\` (nunca \`bash\` pasivo) o devuelve de inmediato un reporte de bloqueo concreto al remitente.`
  );
}
