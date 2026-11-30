import { createHash } from 'node:crypto';
import { ITaskQueue } from '../task-queue/domain/models/task-queue.interface.js';

export type DelegationLoopBlockReason =
  | 'root_task_budget_exceeded'
  | 'root_token_budget_exceeded'
  | 'p2p_round_limit_exceeded'
  | 'stagnant_delegation_loop';

export interface DelegationLoopGuardLimits {
  maxTasksPerRoot: number;
  maxTokensPerRoot: number;
  maxP2pRounds: number;
  maxRepeatedDelegations: number;
}

export interface DelegationLoopGuardInput {
  rootTaskId: number;
  targetAgentId: string;
  targetLabel?: string;
  instruction: string;
  nextP2pRound?: number;
  rootTasks: ITaskQueue[];
  limits?: Partial<DelegationLoopGuardLimits>;
}

export interface DelegationLoopGuardResult {
  allowed: boolean;
  reason?: DelegationLoopBlockReason;
  message?: string;
  metrics: {
    rootTaskCount: number;
    rootTotalTokens: number;
    nextP2pRound: number;
    repeatedSignatureCount: number;
    instructionSignature: string;
  };
}

function readEnvPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function getDefaultDelegationLoopGuardLimits(): DelegationLoopGuardLimits {
  return {
    maxTasksPerRoot: readEnvPositiveInt('PI_HIVE_MAX_TASKS_PER_ROOT', 30),
    maxTokensPerRoot: readEnvPositiveInt('PI_HIVE_MAX_TOKENS_PER_ROOT', 2_500_000),
    maxP2pRounds: readEnvPositiveInt('PI_HIVE_MAX_P2P_ROUNDS', 4),
    maxRepeatedDelegations: readEnvPositiveInt('PI_HIVE_MAX_REPEATED_DELEGATIONS', 2),
  };
}

/**
 * Strips the standard Pi-Hive delegation header line (`[DELEGATION | ...]`)
 * and normalizes whitespace/case so identical instructions produce the same signature.
 */
export function extractNormalizedInstructionBody(rawPayload: string): string {
  const text = String(rawPayload || '').trim();
  const withoutHeader = text.startsWith('[DELEGATION ')
    ? text.replace(/^\[DELEGATION [^\]]*\]\s*/i, '')
    : text;
  const withoutPlanSlice = withoutHeader.replace(/\n\n\[PLAN_SLICE[\s\S]*$/i, '');
  return withoutPlanSlice.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function computeInstructionSignature(rawInstruction: string): string {
  const normalized = extractNormalizedInstructionBody(rawInstruction);
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export function extractTaskTotalTokens(task: ITaskQueue): number {
  const raw = (task as any)?.usage_json;
  if (!raw) return 0;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const total = Number(parsed?.tokens?.totalTokens ?? parsed?.totalTokens ?? 0);
    return Number.isFinite(total) && total > 0 ? total : 0;
  } catch {
    return 0;
  }
}

export function evaluateDelegationLoopGuard(input: DelegationLoopGuardInput): DelegationLoopGuardResult {
  const defaults = getDefaultDelegationLoopGuardLimits();
  const limits: DelegationLoopGuardLimits = {
    maxTasksPerRoot: input.limits?.maxTasksPerRoot ?? defaults.maxTasksPerRoot,
    maxTokensPerRoot: input.limits?.maxTokensPerRoot ?? defaults.maxTokensPerRoot,
    maxP2pRounds: input.limits?.maxP2pRounds ?? defaults.maxP2pRounds,
    maxRepeatedDelegations: input.limits?.maxRepeatedDelegations ?? defaults.maxRepeatedDelegations,
  };

  const chainTasks = (input.rootTasks || []).filter(
    (t) => Number((t as any).root_task_id) === Number(input.rootTaskId) || Number(t.id) === Number(input.rootTaskId),
  );

  const rootTaskCount = chainTasks.length;
  const rootTotalTokens = chainTasks.reduce((sum, t) => sum + extractTaskTotalTokens(t), 0);
  const nextP2pRound = Number(input.nextP2pRound ?? 0);
  const instructionSignature = computeInstructionSignature(input.instruction);

  const repeatedSignatureCount = chainTasks.filter((t) => {
    if ((t as any).task_flow === 'delegation_result' || (t as any).task_flow === 'delegation_progress') {
      return false;
    }
    if (String(t.receiver_agent_id || '') !== String(input.targetAgentId || '')) {
      return false;
    }
    return computeInstructionSignature(String(t.payload || '')) === instructionSignature;
  }).length;

  const metrics = {
    rootTaskCount,
    rootTotalTokens,
    nextP2pRound,
    repeatedSignatureCount,
    instructionSignature,
  };

  if (nextP2pRound > limits.maxP2pRounds) {
    return {
      allowed: false,
      reason: 'p2p_round_limit_exceeded',
      message: `Delegación bloqueada (guardrail anti-bucle): se alcanzó el límite de rondas P2P (${nextP2pRound}/${limits.maxP2pRounds}) en la raíz #${input.rootTaskId}. Cambia de estrategia o escala al usuario con el delta actual.`,
      metrics,
    };
  }

  if (rootTaskCount >= limits.maxTasksPerRoot) {
    return {
      allowed: false,
      reason: 'root_task_budget_exceeded',
      message: `Delegación bloqueada (guardrail de presupuesto): la raíz #${input.rootTaskId} alcanzó el límite de ${limits.maxTasksPerRoot} tareas (${rootTaskCount}). Consolida el progreso y escala al usuario.`,
      metrics,
    };
  }

  if (rootTotalTokens >= limits.maxTokensPerRoot) {
    return {
      allowed: false,
      reason: 'root_token_budget_exceeded',
      message: `Delegación bloqueada (guardrail de presupuesto): la raíz #${input.rootTaskId} consumió ${rootTotalTokens.toLocaleString()} tokens (límite: ${limits.maxTokensPerRoot.toLocaleString()}). Detén el bucle y reporta el estado actual al usuario.`,
      metrics,
    };
  }

  if (repeatedSignatureCount >= limits.maxRepeatedDelegations) {
    const targetName = input.targetLabel || input.targetAgentId;
    return {
      allowed: false,
      reason: 'stagnant_delegation_loop',
      message: `Delegación bloqueada (bucle sin progreso): ya se envió exactamente la misma instrucción a ${targetName} ${repeatedSignatureCount} veces en la raíz #${input.rootTaskId} (firma=${instructionSignature}). Ajusta el brief con un delta nuevo, cambia de especialista o escala al usuario.`,
      metrics,
    };
  }

  return { allowed: true, metrics };
}
