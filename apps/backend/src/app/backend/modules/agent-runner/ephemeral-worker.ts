import { randomUUID } from 'crypto';
import type { IAgent } from '../agent/domain/models/agent.interface.js';
import { AgentRole } from '../agent/domain/models/agent-role.enum.js';
import { AgentStatus } from '../agent/domain/models/agent-status.enum.js';
import type { IAgentRepository } from '../agent/domain/repositories/agent-repository.interface.js';
import type { ITaskQueue } from '../task-queue/domain/models/task-queue.interface.js';
import type { ITaskQueueRepository } from '../task-queue/domain/repositories/task-queue-repository.interface.js';
import { CANONICAL_EXECUTION_TOOLS, normalizeToolList } from './tool-normalization.js';

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface SpawnEphemeralWorkerParams {
  name: string;
  instruction: string;
  system_prompt?: string;
  allowed_tools?: string[];
  provider?: string;
  model?: string;
  thinking_level?: ThinkingLevel;
}

export interface SpawnEphemeralWorkerContext {
  callerAgent: IAgent;
  parentTask: ITaskQueue;
  workspaceId: string;
  rootTaskId: number;
  parentDepth: number;
  parentDepthPath: string;
  planRef: number | null;
  originRequestEventId?: number | null;
  originTag?: string;
  reqTag?: string;
  rootTag?: string;
  agentRepository: Pick<IAgentRepository, 'add'>;
  taskQueueRepository: Pick<ITaskQueueRepository, 'add'>;
  now?: Date;
}

export interface SpawnEphemeralWorkerResult {
  ephemeralAgent: IAgent;
  task: ITaskQueue;
  resolvedModel: string;
  resolvedThinkingLevel: ThinkingLevel;
}

const DEFAULT_EPHEMERAL_TOOLS = [...CANONICAL_EXECUTION_TOOLS];
const DEFAULT_EPHEMERAL_TTL_MS = 2 * 60 * 60 * 1000; // +2h
const VALID_THINKING_LEVELS = new Set<ThinkingLevel>(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export const DEFAULT_EPHEMERAL_DISCIPLINE = [
  'DISCIPLINA DE WORKER EFÍMERO (OBLIGATORIA):',
  '- PROHIBIDO usar `bash` para inspección pasiva de archivos (`cat`, `ls`, `head`, `tail`, `grep`, `find`, `sed`). Usa directamente las herramientas `read`, `grep`, `find` y `ls`.',
  '- CERO SCRIPTS AD-HOC: PROHIBIDO escribir scripts inline (`python3 -c`, `node -e`) para inspeccionar archivos o datos; usa `read` (en paralelo) o los comandos deterministas del proyecto.',
  '- LECTURA EFICIENTE: usa `grep` para ubicar líneas exactas y haz 1–2 lecturas amplias (`read` de 300–600 líneas) en lugar de múltiples lecturas fragmentadas de 50 líneas.',
  '- Escribe o edita los artefactos objetivo directamente con `write` o `edit`.',
  '- BATCHING CLI: encadena comandos CLI secuenciales con `&&` en 1 sola llamada `bash` (reserva `bash` solo para CLIs, validadores, tests o builds).',
  '- Sé conciso y completa la tarea en el mínimo número de turnos posible.',
].join('\n');

/**
 * Build the static cache-friendly instruction prefix for ephemeral workers.
 * Guaranteed byte-for-byte identical across siblings sharing the same system_prompt
 * (no timestamps or variable IDs) to maximize provider prompt caching.
 */
export function buildEphemeralAdditionalInstruction(systemPrompt?: string | null): string {
  const trimmed = String(systemPrompt || '').trim();
  return trimmed
    ? `${DEFAULT_EPHEMERAL_DISCIPLINE}\n\n${trimmed}`
    : DEFAULT_EPHEMERAL_DISCIPLINE;
}

export function resolveEphemeralModelConfig(
  callerAgent: IAgent,
  overrides: { provider?: string; model?: string; thinking_level?: ThinkingLevel },
): { model: string; thinkingLevel: ThinkingLevel } {
  const inheritedRaw = String((callerAgent as any)?.task_state?.model || '').trim();
  const slashIdx = inheritedRaw.indexOf('/');
  const inheritedProvider = slashIdx >= 0 ? inheritedRaw.slice(0, slashIdx) : '';
  const inheritedModelId = slashIdx >= 0 ? inheritedRaw.slice(slashIdx + 1) : inheritedRaw;

  const overrideProvider = String(overrides.provider || '').trim();
  const overrideModel = String(overrides.model || '').trim();

  let resolvedModel = inheritedRaw;
  if (overrideProvider && overrideModel) {
    resolvedModel = overrideModel.startsWith(`${overrideProvider}/`)
      ? overrideModel
      : `${overrideProvider}/${overrideModel}`;
  } else if (overrideModel) {
    if (overrideModel.includes('/')) {
      resolvedModel = overrideModel;
    } else if (inheritedProvider) {
      resolvedModel = `${inheritedProvider}/${overrideModel}`;
    } else {
      resolvedModel = overrideModel;
    }
  } else if (overrideProvider) {
    resolvedModel = inheritedModelId ? `${overrideProvider}/${inheritedModelId}` : overrideProvider;
  }

  const inheritedThinking = String(
    (callerAgent as any)?.thinkingLevel ||
      (callerAgent as any)?.task_state?.thinkingLevel ||
      'low',
  ).trim() as ThinkingLevel;

  const candidateThinking = String(overrides.thinking_level || '').trim() as ThinkingLevel;
  const resolvedThinkingLevel: ThinkingLevel = VALID_THINKING_LEVELS.has(candidateThinking)
    ? candidateThinking
    : VALID_THINKING_LEVELS.has(inheritedThinking)
      ? inheritedThinking
      : 'low';

  return { model: resolvedModel, thinkingLevel: resolvedThinkingLevel };
}

export interface EphemeralOutcomeEntry {
  childTaskId: number;
  agentNickname: string;
  status: 'COMPLETED' | 'FAILED';
  summary: string;
}

export interface EphemeralFanInFlushResult {
  batched: boolean;
  ready: boolean;
  total: number;
  completedCount: number;
  failedCount: number;
  consolidatedPayload?: string;
}

/**
 * Generic fan-in barrier for parallel ephemeral workers spawned under the same parentTaskId.
 * Buffers individual child completions and flushes ONE consolidated callback once all siblings finish.
 */
export class EphemeralFanInCoordinator {
  private readonly batches = new Map<
    number,
    {
      childIds: Set<number>;
      outcomes: Map<number, EphemeralOutcomeEntry>;
    }
  >();

  register(parentTaskId: number, childTaskId: number): void {
    if (!Number.isFinite(parentTaskId) || parentTaskId <= 0) return;
    if (!Number.isFinite(childTaskId) || childTaskId <= 0) return;
    let batch = this.batches.get(parentTaskId);
    if (!batch) {
      batch = { childIds: new Set<number>(), outcomes: new Map<number, EphemeralOutcomeEntry>() };
      this.batches.set(parentTaskId, batch);
    }
    batch.childIds.add(childTaskId);
  }

  recordOutcome(parentTaskId: number, entry: EphemeralOutcomeEntry): EphemeralFanInFlushResult {
    const batch = this.batches.get(parentTaskId);
    if (!batch || !batch.childIds.has(entry.childTaskId) || batch.childIds.size <= 1) {
      if (batch && batch.childIds.size <= 1) {
        this.batches.delete(parentTaskId);
      }
      return {
        batched: false,
        ready: true,
        total: 1,
        completedCount: entry.status === 'COMPLETED' ? 1 : 0,
        failedCount: entry.status === 'FAILED' ? 1 : 0,
      };
    }

    batch.outcomes.set(entry.childTaskId, entry);
    const total = batch.childIds.size;
    let completedCount = 0;
    let failedCount = 0;
    for (const o of batch.outcomes.values()) {
      if (o.status === 'COMPLETED') completedCount++;
      else failedCount++;
    }

    if (batch.outcomes.size < total) {
      return { batched: true, ready: false, total, completedCount, failedCount };
    }

    const lines: string[] = [
      `[DELEGATION RESULT (EPHEMERAL BATCH) | state=FINAL | parent=#${parentTaskId} | total=${total} | completed=${completedCount} | failed=${failedCount}]`,
    ];
    for (const childId of batch.childIds) {
      const o = batch.outcomes.get(childId);
      if (!o) continue;
      lines.push(`\n### ${o.agentNickname} (task=#${o.childTaskId}, status=${o.status})\n${o.summary}`);
    }

    this.batches.delete(parentTaskId);
    return {
      batched: true,
      ready: true,
      total,
      completedCount,
      failedCount,
      consolidatedPayload: lines.join('\n'),
    };
  }
}

export const ephemeralFanInCoordinator = new EphemeralFanInCoordinator();

export async function spawnEphemeralWorker(
  params: SpawnEphemeralWorkerParams,
  ctx: SpawnEphemeralWorkerContext,
): Promise<SpawnEphemeralWorkerResult> {
  const now = ctx.now ?? new Date();
  const roleLabel = String(params.name || '').trim() || 'EphemeralWorker';
  const instruction = String(params.instruction || '').trim();
  if (!instruction) {
    throw new Error('spawn_ephemeral_worker requires a non-empty instruction');
  }

  const nextDepth = ctx.parentDepth + 1;
  if (nextDepth > 8) {
    throw new Error(`Delegación bloqueada: profundidad máxima alcanzada (depth ${nextDepth}).`);
  }
  const nextDepthCapped = Math.min(nextDepth, 8);

  const { model: resolvedModel, thinkingLevel: resolvedThinkingLevel } = resolveEphemeralModelConfig(
    ctx.callerAgent,
    {
      provider: params.provider,
      model: params.model,
      thinking_level: params.thinking_level,
    },
  );

  const ephemeralId = `ephemeral-${randomUUID()}`;
  const shortSuffix = ephemeralId.slice(-6);
  const ephemeralNickname = `${roleLabel}-${shortSuffix}`;

  const allowedTools = normalizeToolList(params.allowed_tools, DEFAULT_EPHEMERAL_TOOLS);

  const ephemeralAgentData: IAgent = {
    id: ephemeralId,
    name: roleLabel,
    nickname: ephemeralNickname,
    role: AgentRole.WORKER,
    status: AgentStatus.IDLE,
    current_session_id: null,
    task_state: {
      ...(resolvedModel ? { model: resolvedModel } : {}),
      thinkingLevel: resolvedThinkingLevel,
    },
    workspace_id: ctx.workspaceId,
    additional_instruction: buildEphemeralAdditionalInstruction(params.system_prompt),
    color: null,
    inject_context: false,
    coordination_profile: 'ATOMIC_WORKER',
    context_mode: 'minimal',
    allowed_tools: allowedTools,
    is_ephemeral: true,
    parent_agent_id: ctx.callerAgent.id,
    ephemeral_ttl_at: new Date(now.getTime() + DEFAULT_EPHEMERAL_TTL_MS),
    session_policy: 'per_task',
    thinkingLevel: resolvedThinkingLevel,
    archived_at: null,
  };

  const createdAgent = await ctx.agentRepository.add(ephemeralAgentData);

  const nextBranch = `${ctx.parentDepthPath}/${ephemeralNickname}`;
  const reqTag = ctx.reqTag || `request=#${ctx.parentTask.id}`;
  const rootTag = ctx.rootTag || `origin=#${ctx.rootTaskId}`;
  const originTag = ctx.originTag || `${ctx.callerAgent.nickname}(${ctx.callerAgent.role})`;

  const delegatedPayload = `[DELEGATION | from=${ctx.callerAgent.nickname}(${ctx.callerAgent.role}, id=${ctx.callerAgent.id}) | to=${ephemeralNickname}(WORKER, ephemeral=true) | task->new | ${reqTag} | ${rootTag} | parent=#${ctx.parentTask.id} | depth=${nextDepthCapped} | branch=${nextBranch} | chain_origin=${originTag}]\n${instruction}`;

  const nextSeq = Number((ctx.parentTask as any).sequence_no || 0) + 1;

  const createdTask = await ctx.taskQueueRepository.add({
    sender_agent_id: ctx.callerAgent.id,
    receiver_agent_id: createdAgent.id,
    payload: delegatedPayload,
    status: 'PENDING' as any,
    parent_task_id: ctx.parentTask.id,
    workspace_id: ctx.workspaceId,
    task_flow: 'direct',
    depth: nextDepthCapped,
    depth_path: nextBranch,
    parent_task_callback: false,
    callback_context: ctx.parentTask.payload,
    plan_ref: ctx.planRef,
    root_task_id: ctx.rootTaskId,
    sequence_no: nextSeq,
    origin_request_event_id: ctx.originRequestEventId ?? null,
    created_at: now,
  } as any);

  ephemeralFanInCoordinator.register(Number(ctx.parentTask.id), Number(createdTask.id));

  return {
    ephemeralAgent: createdAgent,
    task: createdTask,
    resolvedModel,
    resolvedThinkingLevel,
  };
}
