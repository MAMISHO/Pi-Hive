import { Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { Type } from '@sinclair/typebox';
import { createAgentSession, defineTool, SessionManager, DefaultResourceLoader, ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import { createHash, randomUUID } from 'crypto';

import { IAgent } from '../agent/domain/models/agent.interface.js';
import { IAgentRepository, IAgentRepositoryToken } from '../agent/domain/repositories/agent-repository.interface.js';
import { ITaskQueue } from '../task-queue/domain/models/task-queue.interface.js';
import { ITaskQueueRepository, ITaskQueueRepositoryToken } from '../task-queue/domain/repositories/task-queue-repository.interface.js';
import { IAgentMemoryRepository, IAgentMemoryRepositoryToken } from '../agent-memory/domain/repositories/agent-memory-repository.interface.js';
import { IWorkspaceRepository, IWorkspaceRepositoryToken } from '../workspace/domain/repositories/workspace-repository.interface.js';
import { IdentityResolverService } from './identity-resolver.service.js';
import { PromptBuilderService } from './prompt-builder.service.js';
import { resolveEffectiveSessionPolicy } from './session-policy.js';
import { ToolBudgetGuard } from './tool-budget-guard.js';
import { validateToolSandbox } from './sandbox-guard.js';
import { accumulateRunUsage, createEmptyRunUsageTotals } from './usage-aggregation.js';
import { PromptCatalogService } from '../../core/infra/prompts/prompt-catalog.service.js';
import { RunTraceService } from './run-trace.service.js';
import { DelegationPlannerService } from './delegation-planner.service.js';
import { DelegationPlanStore } from './delegation-plan.store.js';
import { AppSettingsService } from '../app-settings/app-settings.service.js';
import { NexoPalaceMemoryService } from '../memory-mcp/nexo-palace-memory.service.js';
import { buildReceiverScopedInstruction } from './delegation-instruction.js';
import { detectCopyPasteInstruction } from './delegation-instruction-guard.js';
import { evaluateDelegationLoopGuard } from './delegation-loop-guard.js';
import { explicitlyRequestsAgent } from './delegation-plan-validation.js';
import { allowedToolsForTaskFlow, buildActiveRootGoalBlock, buildPlannerRoster, canPlanDelegation, explicitRecipientFromRequest, formatDelegationProgressSummary, selectCallbackInstruction } from './delegation-runtime-policy.js';
import { spawnEphemeralWorker, ephemeralFanInCoordinator, type ThinkingLevel } from './ephemeral-worker.js';
import { normalizeToolList, shouldEnforceAcpIsolation, validateNativeSubagentToolCall } from './tool-normalization.js';
import { buildPassiveInspectionRecoveryNudge, buildPrematureClosureNudge, evaluatePrematureRootClosure } from './turn-recovery-guards.js';
import { isPhantomDelegationNarration, isPhantomActionNarration } from './phantom-delegation-guard.js';
import { buildSessionContinuityPrefix } from './session-continuity.js';
import { validateInlineCodeExecution } from './inline-code-guard.js';
import { shouldDisallowAcpNativeTools } from './acp-provider.util.js';
import {
  TurnProgressTracker,
  isToolBudgetExhaustionReason,
  buildDelegationResultBlock,
  composeDelegationCallbackBody,
  withEvidenceReadPath,
  countConsecutiveReadOnlyEphemerals,
  buildReadOnlyChainWarning,
  parseQuotaError,
  computeQuotaRequeueDelayMs,
  buildQuotaRetryMessage,
  MAX_QUOTA_REQUEUE_ATTEMPTS,
} from './runtime-resilience.js';
import { Op } from 'sequelize';
import { taskEventEmitter, TaskQueueEntity } from '../task-queue/infra/persistence/sequalize/entities/task-queue.schema.js';
import { AgentEntity } from '../agent/infra/persistence/sequalize/entities/agent.schema.js';
import { AgentStatus } from '../agent/domain/models/agent-status.enum.js';
import { AgentSessionHistoryEntity } from '../session-history/infra/persistence/sequalize/entities/agent-session-history.schema.js';
import { AgentChatEventEntity } from '../chat-transcript/infra/persistence/sequalize/entities/agent-chat-event.schema.js';
import { DelegationPlanEntity } from './infra/persistence/sequalize/entities/delegation-plan.schema.js';
import { deleteSelfReferencedSafely } from '../../core/infra/database/sequalize/fk-safe-delete.js';

export const agentEventEmitter = new EventEmitter();
export const taskLastActivityMap = new Map<number, string>();
export function getTaskLastActivity(taskId?: number | null): string | null {
  if (taskId == null) return null;
  return taskLastActivityMap.get(taskId) ?? null;
}

@Injectable()
export class AgentRunnerService implements OnModuleInit {
  private activeSessions = new Map<string, AgentSession>();
  private processingAgents = new Set<string>();
  private pendingByAgent = new Map<string, ITaskQueue[]>();
  private currentTaskByAgent = new Map<string, number>();
  private systemPromptInjected = new Set<string>();
  private systemPromptHashByAgent = new Map<string, string>(); // avoid reapplying unchanged system prompt on resumed sessions
  private cachedRuntime: any = null;
  private cachedRuntimeAgentDir: string | null = null;
  private runAborters = new Map<string, { promise: Promise<string>; resolve: (reason: string) => void }>();
  private quotaRequeueAttempts = new Map<number, number>();
  private quotaRequeueTimers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(
    @Inject(IAgentRepositoryToken) private agentRepository: IAgentRepository,
    @Inject(ITaskQueueRepositoryToken) private taskQueueRepository: ITaskQueueRepository,
    @Inject(IAgentMemoryRepositoryToken) private agentMemoryRepository: IAgentMemoryRepository,
    @Inject(IWorkspaceRepositoryToken) private workspaceRepository: IWorkspaceRepository,
    @Inject(IdentityResolverService) private identityResolverService: IdentityResolverService,
    @Inject(PromptBuilderService) private promptBuilder: PromptBuilderService,
    @Inject(PromptCatalogService) private promptCatalog: PromptCatalogService,
    @Inject(RunTraceService) private trace: RunTraceService,
    @Inject(DelegationPlannerService) private delegationPlanner: DelegationPlannerService,
    @Inject(DelegationPlanStore) private planStore: DelegationPlanStore,
    private readonly appSettings: AppSettingsService,
    @Optional() @Inject(NexoPalaceMemoryService) private readonly memoryService?: NexoPalaceMemoryService,
  ) {
    console.log('[AgentRunner] constructed');
  }

  private emitQueueState(agentId: string, workspaceId?: string | null) {
    const q = this.pendingByAgent.get(agentId) || [];
    const currentTaskId = this.currentTaskByAgent.get(agentId) ?? null;
    const items = q.map((t: any) => ({
      taskId: t.id,
      sender_agent_id: t.sender_agent_id,
      preview: String(t.payload || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      task_flow: t.task_flow || 'direct',
      callback_final: t.callback_final ?? null,
      created_at: t.created_at,
      parent_task_id: t.parent_task_id ?? null,
      plan_ref: t.plan_ref ?? null,
    }));
    agentEventEmitter.emit('agent:queue:updated', {
      agentId, workspaceId: workspaceId ?? null, currentTaskId,
      pendingCount: q.length, pendingTaskIds: q.map(t => t.id), items, emittedAt: Date.now(),
    });
  }

  private emitStatus(agentId: string, status: string, workspaceId?: string | null, taskId?: number | null, runId?: string | null, reason?: string) {
    agentEventEmitter.emit('agent:status-change', { agentId, workspaceId: workspaceId ?? null, status, taskId: taskId ?? null, runId: runId ?? null, reason, emittedAt: Date.now() });
  }

  private async resolveAgentModel(agent: IAgent): Promise<{ ok: true; provider: string; modelId: string; raw: string; model: any; runtime: any } | { ok: false; raw?: string; provider?: string; modelId?: string; reason: string }> {
    const raw = String((agent as any)?.task_state?.model || '').trim();
    if (!raw) return { ok: false, reason: 'agent.task_state.model is not set' };
    const idx = raw.indexOf('/');
    const provider = idx >= 0 ? raw.slice(0, idx) : '';
    const modelId = idx >= 0 ? raw.slice(idx + 1) : raw;
    if (!provider || !modelId) return { ok: false, raw, provider, modelId, reason: `invalid model '${raw}' (expected provider/modelId)` };
    try {
      let agentDir = '';
      try { agentDir = await this.appSettings.resolvePiAgentDir(); } catch { agentDir = path.join(process.cwd(), 'data', 'pi-agent'); }
      agentDir = path.resolve(agentDir);

      const loadRuntime = async () => {
        const pi = await import('@earendil-works/pi-coding-agent') as any;
        const cwd = process.cwd();
        if (typeof pi.createAgentSessionServices === 'function') {
          const settingsManager = pi.SettingsManager?.create ? pi.SettingsManager.create(cwd, agentDir) : undefined;
          const services = await pi.createAgentSessionServices({ cwd, agentDir, settingsManager });
          return services?.modelRuntime ?? null;
        }
        const opts: any = { refreshOnCreate: false, allowModelNetwork: false, agentDir };
        return await (ModelRuntime as any).create(opts);
      };

      if (!this.cachedRuntime || this.cachedRuntimeAgentDir !== agentDir) {
        this.cachedRuntime = await loadRuntime();
        this.cachedRuntimeAgentDir = agentDir;
      }

      let model = this.cachedRuntime?.getModel?.(provider, modelId) ?? this.cachedRuntime?.getPhysicalModel?.(provider, modelId);
      if (!model) { // retry once with a fresh runtime snapshot (loads packages/extensions/providers like ACP)
        this.cachedRuntime = await loadRuntime();
        this.cachedRuntimeAgentDir = agentDir;
        model = this.cachedRuntime?.getModel?.(provider, modelId) ?? this.cachedRuntime?.getPhysicalModel?.(provider, modelId);
      }
      if (!model) return { ok: false, raw, provider, modelId, reason: `model not found in Pi runtime: ${provider}/${modelId}` };
      return { ok: true, provider, modelId, raw, model, runtime: this.cachedRuntime };
    } catch (e: any) {
      this.cachedRuntime = null;
      this.cachedRuntimeAgentDir = null;
      return { ok: false, raw, provider, modelId, reason: `ModelRuntime error: ${e?.message || e}` };
    }
  }

  async stopAgent(agentId: string, opts?: { reason?: string; notifySender?: boolean }): Promise<boolean> {
    const reason = opts?.reason || 'user_stop';
    const notifySender = opts?.notifySender ?? false; // default: do NOT wake delegator on manual stop
    console.log(`[AgentRunner] stopAgent ${agentId} reason=${reason}`);
    const session = this.activeSessions.get(agentId);
    let stoppedSomething = !!session;
    const aborter = this.runAborters.get(agentId);
    if (aborter) { try { aborter.resolve(reason); } catch {} }
    if (session) {
      try { await session.abort(); } catch (e) { console.error(`[AgentRunner] Error aborting ${agentId}:`, e); }
      this.activeSessions.delete(agentId);
    }

    // Drain in-memory queue so handlePendingTask's finally won't auto-dispatch next
    const queued = this.pendingByAgent.get(agentId) || [];
    this.pendingByAgent.set(agentId, []);
    for (const t of queued) {
      try {
        const fresh = await this.taskQueueRepository.get(t.id);
        if (fresh && fresh.status === 'PENDING') {
          fresh.status = 'STOPPED' as any;
          (fresh as any).response = '⏹️ Detenida por intervención del usuario (cola cancelada).';
          await this.taskQueueRepository.update(fresh);
          stoppedSomething = true;
        }
      } catch {}
    }

    // Mark current in-flight task STOPPED (executeTask will also finalize idempotently; this covers races/no-session cases)
    const currentTaskId = this.currentTaskByAgent.get(agentId);
    if (currentTaskId) {
      try {
        const ct = await this.taskQueueRepository.get(currentTaskId);
        if (ct && (ct.status === 'PROCESSING' || ct.status === 'PENDING')) {
          ct.status = 'STOPPED' as any;
          (ct as any).response = '⏹️ Solicitud detenida por intervención del usuario (stop).';
          await this.taskQueueRepository.update(ct);
          stoppedSomething = true;
          if (notifySender && ct.sender_agent_id && ct.sender_agent_id !== 'user') {
            try { await this.taskQueueRepository.add({ sender_agent_id: agentId, receiver_agent_id: ct.sender_agent_id, payload: `[STOP] tarea #${ct.id} detenida (${reason}).`, status: 'PENDING' as any, parent_task_id: ct.id, workspace_id: (ct as any).workspace_id, created_at: new Date() } as any); } catch {}
          }
        }
      } catch {}
      this.currentTaskByAgent.delete(agentId);
    }

    const agent = await this.agentRepository.get(agentId);
    if (agent) {
      agent.status = AgentStatus.IDLE;
      await this.agentRepository.update(agent); // mapper preserves archived_at
      this.emitStatus(agent.id, AgentStatus.IDLE, (agent as any).workspace_id, currentTaskId ?? null, null, reason);
      this.emitQueueState(agent.id, (agent as any).workspace_id);
      agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId: (agent as any).workspace_id, taskId: currentTaskId ?? null, runId: null, outcome: 'stopped', stopReason: reason, aborted: true, willRetry: false, emittedAt: Date.now() });
    }
    return stoppedSomething || !!agent;
  }

  async onModuleInit() {
    console.log('[AgentRunner] init: listening for task:pending');
    taskEventEmitter.on('task:pending', (task: ITaskQueue) => {
      console.log(`[AgentRunner] event task:pending id=${(task as any).id} -> ${(task as any).receiver_agent_id}`);
      this.handlePendingTask(task).catch((err) => console.error('Error handling pending task:', err));
    });
    agentEventEmitter.on('agent:stop', (payload: any) => { const agentId = typeof payload === 'string' ? payload : payload?.agentId; if (agentId) this.stopAgent(agentId, { reason: payload?.reason || 'user_stop', notifySender: !!payload?.notifySender }).catch(console.error); });
    agentEventEmitter.on('agent:session:clear', (agentId: string) => { this.clearAgentSession(agentId).catch(console.error); });
    agentEventEmitter.on('agent:session:compact', (agentId: string) => { this.compactAgentSession(agentId).catch(console.error); });
    agentEventEmitter.on('agent:session:resume', (agentId: string) => { this.refreshSystemPrompt(agentId).catch(console.error); });
    agentEventEmitter.on('agent:thinking-level:changed', (payload: any) => {
      const agentId = payload?.agentId; const level = payload?.thinkingLevel;
      if (!agentId || !level) return;
      const session = this.activeSessions.get(agentId);
      if (session && typeof (session as any).setThinkingLevel === 'function') {
        try { (session as any).setThinkingLevel(level); } catch (e) { console.warn('[AgentRunner] setThinkingLevel failed', agentId, level, e); }
      }
    });
    try {
      try { const stuck = await this.taskQueueRepository.findByStatus('PROCESSING' as any); for (const t of stuck) { t.status = 'PENDING' as any; await this.taskQueueRepository.update(t); console.log(`[AgentRunner] recovered stuck PROCESSING task ${t.id}`); } } catch (e) { console.warn('[AgentRunner] recover stuck failed', e); }
      const pending = await this.taskQueueRepository.findByStatus('PENDING');
      console.log(`[AgentRunner] startup: ${pending.length} pending tasks`);
      for (const task of pending) this.handlePendingTask(task).catch(console.error);
    } catch (err) { console.error('Error loading pending tasks:', err); }

    // Hot reaper: recover orphaned PROCESSING tasks (no in-memory run/session) so UI/stop don't get stuck after crashes/hangs.
    setInterval(() => { this.reapOrphanedProcessingTasks().catch((e) => console.warn('[AgentRunner] reaper failed', e)); }, 60_000).unref?.();
  }

  private async reapOrphanedProcessingTasks(): Promise<void> {
    let processing: any[] = [];
    try { processing = await this.taskQueueRepository.findByStatus('PROCESSING' as any); } catch { return; }
    const now = Date.now();
    for (const t of processing || []) {
      const agentId = String((t as any).receiver_agent_id || '');
      if (!agentId || agentId === 'user') continue;
      const hasLiveRun = this.activeSessions.has(agentId) || this.processingAgents.has(agentId) || this.currentTaskByAgent.has(agentId);
      if (hasLiveRun) continue;
      const created = (t as any).created_at ? new Date((t as any).created_at).getTime() : 0;
      const ageMs = created ? (now - created) : 0;
      if (ageMs < 90_000) continue; // grace period (avoid racing fresh dispatch)
      try {
        const fresh = await this.taskQueueRepository.get(t.id);
        if (!fresh || fresh.status !== 'PROCESSING') continue;
        (fresh as any).status = 'PENDING';
        (fresh as any).response = ((fresh as any).response ? `${(fresh as any).response}\n` : '') + '⏳ Recuperada automáticamente: ejecución huérfana detectada tras reinicio/hang.';
        await this.taskQueueRepository.update(fresh);
        console.warn(`[AgentRunner] reaper recovered orphaned PROCESSING task=${fresh.id} agent=${agentId} ageMs=${ageMs}`);
      } catch (e) {
        console.warn(`[AgentRunner] reaper could not recover task=${t.id}`, e);
      }
    }
  }

  private isCallbackFlow(task: any): boolean {
    return task?.task_flow === 'delegation_result' || task?.task_flow === 'delegation_progress' || task?.task_flow === 'delegation_failed';
  }

  private async isCallbackAtUserRoot(task: ITaskQueue, agentId: string): Promise<boolean> {
    let current: any = task;
    const seen = new Set<number>();
    for (let i = 0; i < 16 && current?.parent_task_id; i++) {
      const parentId = Number(current.parent_task_id);
      if (!Number.isFinite(parentId) || seen.has(parentId)) break;
      seen.add(parentId);
      current = await this.taskQueueRepository.get(parentId).catch(() => null);
      if (!current) break;
      if ((current.task_flow || 'direct') === 'direct' && current.receiver_agent_id === agentId) {
        return current.sender_agent_id === 'user';
      }
    }
    return false;
  }

  private async handlePendingTask(task: ITaskQueue): Promise<void> {
    console.log(`[AgentRunner] handlePending id=${task.id} receiver=${task.receiver_agent_id} status=${task.status} flow=${(task as any).task_flow} depth=${(task as any).depth ?? 0}`);
    if (task.status !== 'PENDING') return;
    const agentId = task.receiver_agent_id;
    const workspaceId = (task as any).workspace_id;
    if (this.processingAgents.has(agentId)) {
      const q = this.pendingByAgent.get(agentId) || [];
      if (!q.find((t) => t.id === task.id)) {
        // callback-first priority: delegation callbacks (result/progress) go to the front, others FIFO
        if (this.isCallbackFlow(task as any)) q.unshift(task);
        else q.push(task);
        this.pendingByAgent.set(agentId, q);
      }
      this.emitQueueState(agentId, workspaceId);
      return;
    }
    this.processingAgents.add(agentId);
    try {
      await this.executeTask(task);
    } finally {
      if (task?.id != null) taskLastActivityMap.delete(task.id);
      this.processingAgents.delete(agentId);
      const q = this.pendingByAgent.get(agentId) || [];
      // dispatch callback-first
      q.sort((a: any, b: any) => (this.isCallbackFlow(a) ? 0 : 1) - (this.isCallbackFlow(b) ? 0 : 1));
      const next = q.shift();
      this.pendingByAgent.set(agentId, q);
      this.emitQueueState(agentId, workspaceId);
      // only dispatch next if agent wasn't manually stopped (stopAgent drains queue & marks STOPPED)
      const agentNow = await this.agentRepository.get(agentId).catch(() => null);
      if (next && agentNow && agentNow.status !== AgentStatus.PAUSED) {
        const fresh = await this.taskQueueRepository.get(next.id).catch(() => null);
        if (fresh && fresh.status === 'PENDING') this.handlePendingTask(fresh).catch(console.error);
      }
    }
  }

  private applySystemPrompt(session: any, systemPrompt: string): void {
    try {
      const ag = session?.agent;
      if (!ag) return;
      if (typeof ag.setSystemPrompt === 'function') ag.setSystemPrompt(systemPrompt);
      else ag.systemPrompt = systemPrompt;
    } catch (e) { console.warn('[AgentRunner] could not apply systemPrompt', e); }
  }

  async refreshSystemPrompt(agentId: string): Promise<void> {
    const session = this.activeSessions.get(agentId);
    if (!session) return;
    const agent = await this.agentRepository.get(agentId);
    if (!agent) return;
    const availableAgents = await this.identityResolverService.getAvailableAgents(agent.workspace_id || undefined);
    const sp = await this.promptBuilder.buildSystem({ agent, team: availableAgents });
    this.applySystemPrompt(session, sp);
  }

  private async executeTask(task: ITaskQueue): Promise<void> {
    console.log(`[AgentRunner] executeTask task=${task.id}`);
    const agent = await this.agentRepository.get(task.receiver_agent_id);
    if (!agent) return;
    const current = await this.taskQueueRepository.get(task.id);
    if (!current || current.status !== 'PENDING') return;
    task = current;

    if (!agent.workspace_id) {
      task.status = 'HOLD' as any;
      await this.taskQueueRepository.update(task);
      console.warn(`[AgentRunner] Agent ${agent.id} has no workspace; task ${task.id} held.`);
      return;
    }

    const workspaceId = agent.workspace_id;
    task.status = 'PROCESSING' as any;
    (task as any).workspace_id = workspaceId;
    await this.taskQueueRepository.update(task);
    agent.status = AgentStatus.WORKING;
    await this.agentRepository.update(agent);
    this.emitStatus(agent.id, agent.status, workspaceId, task.id, null, 'processing');
    this.currentTaskByAgent.set(agent.id, task.id);
    this.emitQueueState(agent.id, workspaceId);

    const groupId = `task-${task.id}`;
    let currentRequestEventId: number | null = await this.saveChatEvent(workspaceId, agent.id, task, 'INBOUND', 'request', task.payload, groupId).catch(() => null);

    let stopped = false;
    let runId = randomUUID();
    const startedAt = Date.now();
    let finalized = false;
    let sessionForToolLoopAbort: any = null;
    let extensionSessionStarted = false;
    let shouldArchiveEphemeral = false;
    const finalizeOnce = async (fn: () => Promise<void>) => { if (finalized) return; finalized = true; await fn(); };
    try {
      if ((task as any).task_flow === 'delegation_progress') {
        const response = `Progreso registrado para la request #${task.id}; espero el resultado final.`;
        (task as any).response = response;
        task.status = 'COMPLETED' as any;
        await this.taskQueueRepository.update(task);
        await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'response', response, groupId, { currentRequestEventId }).catch(() => {});
        agent.status = AgentStatus.IDLE;
        await this.agentRepository.update(agent);
        this.currentTaskByAgent.delete(agent.id);
        this.emitStatus(agent.id, AgentStatus.IDLE, workspaceId, task.id, runId, 'progress_recorded');
        this.emitQueueState(agent.id, workspaceId);
        this.trace.record({ runId, agentId: agent.id, eventType: 'callback_progress_recorded', taskId: task.id, workspaceId,
          eventData: { sender_agent_id: task.sender_agent_id, parent_task_id: task.parent_task_id, depth: (task as any).depth ?? 0 } }).catch(() => {});
        agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId, taskId: task.id, runId, outcome: 'progress_recorded', emittedAt: Date.now() });
        return;
      }
      const workspace = await this.workspaceRepository.get(workspaceId);
      const cwd = (workspace?.path && fs.existsSync(workspace.path)) ? workspace.path : process.cwd();
      const availableAgents = await this.identityResolverService.getAvailableAgents(workspaceId);
      let explicitChiefRecipient = agent.role === 'CHIEF' && task.sender_agent_id === 'user'
        ? explicitRecipientFromRequest(task.payload, availableAgents.filter((a: any) => a.id !== agent.id))
        : null;

      const resolved = await this.resolveAgentModel(agent);
      if (!resolved.ok) {
        const r = resolved as { reason: string; raw?: string };
        const reason = `model_not_found: ${r.reason}`;
        console.warn(`[AgentRunner] ${agent.id} task=${task.id} ${reason}`);
        agentEventEmitter.emit('agent:run:error', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'model_not_found', message: r.reason, emittedAt: Date.now() });
        task.status = 'HOLD' as any;
        (task as any).response = `⚠️ Modelo no resuelto: ${r.reason}. Configura task_state.model (provider/modelId), p.ej. ollama/ornith-1.5:9b-16k-pi.`;
        await this.taskQueueRepository.update(task);
        await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'response', (task as any).response, groupId, { currentRequestEventId }).catch(() => {});
        this.trace.modelNotFound(runId, agent.id, workspaceId, task.id, r.reason).catch(() => {});
        this.trace.close(runId, agent.id, workspaceId, task.id, 'model_not_found', r.reason, Date.now() - startedAt, false).catch(() => {});
        agent.status = AgentStatus.IDLE;
        await this.agentRepository.update(agent);
        this.emitStatus(agent.id, agent.status, workspaceId, task.id, runId, 'model_not_found');
        this.currentTaskByAgent.delete(agent.id);
        this.emitQueueState(agent.id, workspaceId);
        return;
      }

      const agentModel = resolved.model;
      const agentRuntime = resolved.runtime;
      const agentModelRaw = resolved.raw;
      const supportsVision = Array.isArray((resolved as any)?.model?.input)
        ? (resolved as any).model.input.includes('image')
        : true;
      let visionFallbackTools: string[] = [];

      const taskQueueRepository = this.taskQueueRepository;
      const workspaceRepository = this.workspaceRepository;
      const agentRepository = this.agentRepository;
      const identityResolverService = this.identityResolverService;
      const delegationPlannerService = this.delegationPlanner;
      const traceService = this.trace;
      const planStore = this.planStore;
      const runCtx = { runId, agentId: agent.id, workspaceId, taskId: task.id };
      const currentTaskId = task.id;
      const senderAgentId = agent.id;
      const parentDepth = Number((task as any).depth ?? 0);
      const parentDepthPath = String((task as any).depth_path || `/root/${agent.nickname}`);
      const flowForTools = (task as any).task_flow || 'direct';
      const isProgressFlowForTools = flowForTools === 'delegation_progress';
      // The planner validates both delegated targets and local step owners; include the caller
      // as an eligible owner while delegate_task itself continues to exclude self-targeting.
      const rosterForPlanner = buildPlannerRoster(agent, availableAgents);

      let delegatedThisRun = false;
      let delegatedProgressSummary = '';
      let delegationPlannedThisRun = false;
      let activePlanRef: number | null = (task as any).plan_ref ?? null;
      let forcedToolLoopStop: string | null = null;
      let lastBlockedDelegationSignature = '';
      let repeatedBlockedDelegationCount = 0;
      const blockPlanDelegation = (signature: string, message: string) => {
        if (signature === lastBlockedDelegationSignature) repeatedBlockedDelegationCount++;
        else { lastBlockedDelegationSignature = signature; repeatedBlockedDelegationCount = 1; }
        if (repeatedBlockedDelegationCount >= 3 && !forcedToolLoopStop) {
          forcedToolLoopStop = `La misma delegación fue bloqueada ${repeatedBlockedDelegationCount} veces. ${message}`;
          traceService.record({ ...runCtx, eventType: 'delegation_tool_loop_stopped', eventData: { target: signature.split('|')[0], repeats: repeatedBlockedDelegationCount, reason: message.slice(0, 240) } }).catch(() => {});
          setTimeout(() => { void sessionForToolLoopAbort?.abort?.().catch?.(() => {}); }, 0);
        }
        return { content: [{ type: 'text' as const, text: repeatedBlockedDelegationCount >= 3 ? `${forcedToolLoopStop} No repitas la llamada; el turno se cerrará en estado HOLD para reintento.` : message }], details: { taskId: 0, blocked: true, repeated: repeatedBlockedDelegationCount } } as any;
      };

      // Resolve delegation plan state for this branch (optional: absent => normal no-plan flow).
      const resolvePlanRefFromChain = async (): Promise<number | null> => {
        if ((task as any).plan_ref != null) return Number((task as any).plan_ref);
        try {
          let cur: any = task;
          const seen = new Set<number>();
          for (let i = 0; i < 12 && cur; i++) {
            if (cur.plan_ref != null) return Number(cur.plan_ref);
            const pid = cur.parent_task_id ?? null;
            if (!pid || seen.has(Number(pid))) break;
            seen.add(Number(pid));
            cur = await taskQueueRepository.get(Number(pid)).catch(() => null);
          }
        } catch {}
        return null;
      };
      if (activePlanRef == null) activePlanRef = await resolvePlanRefFromChain();
      const loadActivePlan = async () => (activePlanRef != null ? await planStore.get(activePlanRef) : null);
      let activePlan = await loadActivePlan();
      const markPlanProgressOnResult = async () => {
        if (!activePlan || activePlan.state !== 'active' || (task as any).task_flow !== 'delegation_result') return;
        const hasPending = (nodes: any[] | undefined): boolean => {
          if (!nodes) return false;
          for (const n of nodes) { const st = String(n.status || 'PENDING').toUpperCase(); if (st === 'PENDING' || st === 'IN_PROGRESS') return true; if (hasPending(n.children)) return true; }
          return false;
        };
        const hasFailure = (nodes: any[] | undefined): boolean => {
          if (!nodes) return false;
          for (const n of nodes) { const st = String(n.status || '').toUpperCase(); if (st === 'FAILED' || st === 'BLOCKED') return true; if (hasFailure(n.children)) return true; }
          return false;
        };
        const senderNick = String((task as any).sender_agent_id === 'user' ? 'user' : ((await identityResolverService.resolveById?.((task as any).sender_agent_id) as any)?.nickname || ''));
        const norm = (s: string) => String(s || '').trim().toLowerCase();
        // v2 (tree): advance only when the delegated node's target actually returned a FINAL result
        const ownedPending = planStore.collectOwnedPending(activePlan.nodes, agent.nickname, []).filter((n: any) => !['DONE','SKIPPED','FAILED','BLOCKED'].includes(String(n.status || '').toUpperCase()));
        let node = ownedPending.find((n: any) => n.delegate_to && senderNick && norm(n.delegate_to) === norm(senderNick));
        // fallback: single pending owned node (conservative)
        if (!node && ownedPending.length === 1) node = ownedPending[0];
        if (node) {
          if (node.delegate_to && senderNick && norm(node.delegate_to) !== norm(senderNick)) return;
          planStore.markDelegatedBranchDone(node, Number(task.id));
          if (!hasPending(activePlan.nodes)) activePlan.state = hasFailure(activePlan.nodes) ? 'failed' : 'done';
          await planStore.save(activePlan);
          traceService.record({ ...runCtx, eventType: (activePlan.state === 'done' || activePlan.state === 'failed') ? 'plan_closed' : 'plan_step_advanced', eventData: { plan_ref: activePlanRef, node_id: node.id, owner: agent.nickname, result_task: task.id, from: senderNick || null, state: activePlan.state } }).catch(() => {});
        }
      };
      await markPlanProgressOnResult();

      const delegateTaskTool = defineTool({
        name: 'delegate_task',
        label: 'Delegate Task',
        description: 'Delega una tarea a otro agente por nickname EXACTO (solo el alias, p.ej. "Bob"; NO uses "Bob (WORKER)"). Asíncrono: NO esperes/pollees; termina tu turno y el resultado llegará como [DELEGATION RESULT]. En "instruction" pasa SOLO el tramo del agente destino, reescrito en segunda persona: su acción concreta, el dato/entrada que necesita y la condición de entrega. NO copies el plan completo ni incluyas pasos de otros agentes; el tracking va aparte en [PLAN_SLICE]. NO le pidas al receptor reportar al usuario final: su respuesta se te entrega a ti automáticamente. NO uses delegate_task para reportar/informar resultados al solicitante o a quien te delegó: devuelve el resultado en tu respuesta y el runtime lo enruta.',
        parameters: Type.Object({
          target_agent_nickname: Type.String({ description: 'Nickname EXACTO del agente destino (solo alias, ej. "Pam"; sin sufijo de rol)' }),
          instruction: Type.String({ description: 'SOLO el tramo del agente destino (acción, entrada y entrega); NO el plan completo ni pasos de otros' }),
        }),
        async execute(_toolCallId, params) {
          const requestedTarget = String(params.target_agent_nickname || '').trim();
          let boundTarget: IAgent | null = null;
          try {
            const ws = await workspaceRepository.get(workspaceId);
            const bindings = JSON.parse(String((ws as any)?.role_bindings || '{}'));
            const boundId = bindings && typeof bindings === 'object' ? bindings[requestedTarget] : null;
            if (boundId) {
              const candidates = await agentRepository.getByWorkspace(workspaceId);
              boundTarget = candidates.find((candidate: any) => candidate.id === boundId && candidate.archived_at == null) || null;
            }
          } catch { /* malformed/missing bindings preserve nickname resolution */ }
          const target = boundTarget || await identityResolverService.resolveNickname(requestedTarget, workspaceId);
          if (!target) return { content: [{ type: 'text' as const, text: `Agent not found: "${params.target_agent_nickname}". Usa el nickname EXACTO (solo alias, ej. "Bob") de [EQUIPO].` }], details: { taskId: 0 } };
          if (explicitChiefRecipient && target.nickname.toLowerCase() !== explicitChiefRecipient.toLowerCase()) {
            const message = `Destinatario explícito: ${explicitChiefRecipient}. Como Chief, delega el objetivo completo a ese agente; no asumas su identidad ni delegues a otro miembro.`;
            traceService.record({ ...runCtx, eventType: 'chief_recipient_enforced', eventData: { expected: explicitChiefRecipient, attempted: target.nickname } }).catch(() => {});
            return { content: [{ type: 'text' as const, text: message }], details: { taskId: 0, blocked: true, reason: 'explicit_recipient_mismatch', expected: explicitChiefRecipient } } as any;
          }

          // Guards de delegación (state-aware, anti-eco, sin romper continuación):
          // - PROGRESS (intermedio): no delegar ni tocar la subcadena; esperar RESULT final de la request.
          // - RESULT/FINAL (request resuelta): se permite avanzar el plan con el siguiente paso (incluso hacia el emisor del callback si corresponde); nunca re-delegar/rebotar el resultado ya entregado.
          // - En tareas no-callback: no delegar al remitente para "reportar" (el runtime enruta el resultado).
          const flowNow = (task as any).task_flow || 'direct';
          const senderOfThisTask = (task as any).sender_agent_id;
          const isProgressCb = flowNow === 'delegation_progress';
          const isFinalResultCb = flowNow === 'delegation_result' || ((task as any).callback_final === true && !isProgressCb);
          if (isProgressCb) {
            return { content: [{ type: 'text' as const, text: `Callback [DELEGATION PROGRESS] (state=PROGRESS, request en curso): registra el avance y espera el [DELEGATION RESULT] final de esa request/branch; no delegues ni crees tareas en esta subcadena.` }], details: { taskId: 0 } };
          }
          if (target.is_ephemeral) {
            return { content: [{ type: 'text' as const, text: this.promptCatalog.renderCannotDelegateToEphemeral(target.nickname) }], details: { taskId: 0, blocked: true, reason: 'cannot_delegate_to_ephemeral' } } as any;
          }
          if (!isFinalResultCb && target.id === senderOfThisTask && senderOfThisTask !== 'user') {
            const senderNick = sender?.nickname || params.target_agent_nickname;
            const text = `Delegación bloqueada: ${senderNick} es el remitente de esta solicitud y ya te pidió lo que necesita. No delegues al remitente: crearías una orden nueva y un eco. Responde en ESTE turno, de forma directa y concisa, el dato/acción que ${senderNick} espera de ti; el runtime entregará tu respuesta a ${senderNick} como [DELEGATION RESULT]. Si para completar tu parte necesitas la acción de un TERCERO distinto de ${senderNick}, delega solo a ese tercero.`;
            return { content: [{ type: 'text' as const, text }], details: { taskId: 0, blocked: true, reason: 'reply_to_sender_echo', expected: 'answer_directly', deliver_as: 'delegation_result', sender: senderNick } } as any;
          }
          // F5: depth/cycle guard
          const nextDepth = parentDepth + 1;
          if (nextDepth > 8) {
            return { content: [{ type: 'text' as const, text: `Delegación bloqueada: profundidad máxima alcanzada (depth ${nextDepth}). Resuelve localmente y devuelve el resultado.` }], details: { taskId: 0 } };
          }

          // Plan-aware validation (only when an active structured plan exists for this branch)
          let planDeviation: string | null = null;
          let plannedNodeForDelegation: any | null = null;
          if (activePlanRef != null) {
            const p = await loadActivePlan();
            if (p && p.state === 'active' && p.nodes?.length) {
              const norm = (s: string) => String(s || '').trim().toLowerCase();
              const owned = planStore.collectOwnedPending(p.nodes, agent.nickname, []).filter((n: any) => !['DONE','SKIPPED','FAILED','BLOCKED'].includes(String(n.status || '').toUpperCase()));
              const node = owned[0];
              if (!node) {
                planDeviation = `El tracking (plan_ref=${p.plan_ref}) no tiene nodos pendientes para ${agent.nickname} en este tramo.`;
                return { content: [{ type: 'text' as const, text: `Delegación bloqueada por tracking: ${planDeviation}` }], details: { taskId: 0, blocked: true } } as any;
              }
              if (!node.delegate_to) {
                if (explicitlyRequestsAgent(node.action, target.nickname)) {
                  // Repair a persisted malformed plan only when its own action names this
                  // exact roster agent as the required participant and the worker has
                  // supplied a receiver-scoped instruction. Keep the failure auditable.
                  node.status = 'BLOCKED';
                  node.error = `Plan inválido: la acción requiere a ${target.nickname}, pero delegate_to era null.`;
                  p.state = 'aborted';
                  p.raw_text = planStore.formatCanonicalPlan(p.nodes, p.parada);
                  await planStore.save(p);
                  traceService.record({ ...runCtx, eventType: 'delegation_plan_invalidated', eventData: { plan_ref: p.plan_ref, node_id: node.id, expected: target.nickname, reason: 'explicit_agent_action_missing_delegate' } }).catch(() => {});
                  activePlanRef = null;
                  activePlan = null;
                  (task as any).plan_ref = null;
                  await taskQueueRepository.update(task as any).catch(() => {});
                } else {
                  planDeviation = `El tracking (plan_ref=${p.plan_ref}, nodo ${node.id}) es acción propia de ${agent.nickname} (sin delegación). Ejecuta la acción del nodo y entrega el resultado.`;
                  traceService.record({ ...runCtx, eventType: 'plan_deviation', eventData: { plan_ref: p.plan_ref, node_id: node.id, expected: 'local_action', attempted: target.nickname } }).catch(() => {});
                  return blockPlanDelegation(`${target.nickname}|local_action|${node.id}`, `Delegación bloqueada por tracking: ${planDeviation}`);
                }
              } else if (norm(node.delegate_to) !== norm(target.nickname)) {
                planDeviation = `El tracking (plan_ref=${p.plan_ref}, nodo ${node.id}) exige delegar a "${node.delegate_to}"; intentaste delegar a "${target.nickname}". Ejecuta el nodo indicado (respeta cadena/intermediarios).`;
                traceService.record({ ...runCtx, eventType: 'plan_deviation', eventData: { plan_ref: p.plan_ref, node_id: node.id, expected: node.delegate_to, attempted: target.nickname } }).catch(() => {});
                return blockPlanDelegation(`${target.nickname}|${node.delegate_to}|${node.id}`, `Delegación bloqueada por tracking: ${planDeviation}`);
              } else {
                plannedNodeForDelegation = node;
              }
            }
          }

          if (!plannedNodeForDelegation) {
            const guard = detectCopyPasteInstruction({
              instruction: params.instruction,
              delegatorNickname: agent.nickname,
              targetNickname: target.nickname,
            });
            if (guard.blocked) {
              traceService.record({ ...runCtx, eventType: 'delegation_instruction_blocked', eventData: { target: target.nickname, reasons: guard.reasons } }).catch(() => {});
              return { content: [{ type: 'text' as const, text: guard.message || 'Delegación bloqueada: reescribe solo el tramo del receptor.' }], details: { taskId: 0, blocked: true, reason: 'instruction_role_leak', target: target.nickname, patterns: guard.reasons } } as any;
            }
          }

          const effectivePlanRef = activePlanRef != null ? activePlanRef : ((task as any).plan_ref ?? null);
          const nextDepthCapped = Math.min(nextDepth, 8);
          const nextBranch = `${parentDepthPath}/${target.nickname}`;
          const originForHeader = originCtx?.origin;
          const originTag = originForHeader ? `${originForHeader.nickname}${originForHeader.role ? `(${originForHeader.role})` : ''}` : 'unknown';
          const rootTag = originCtx?.rootTaskId ? `origin=#${originCtx.rootTaskId}` : `origin=#${task.id}`;
          const reqTag = originCtx?.requestId ? `request=#${originCtx.requestId}` : `request=#${task.id}`;
          const deterministicInstruction = plannedNodeForDelegation
            ? buildReceiverScopedInstruction({
                delegatorNickname: agent.nickname,
                delegatorRole: agent.role,
                targetNickname: target.nickname,
                targetRole: target.role,
                node: plannedNodeForDelegation,
                requester: originCtx?.origin?.nickname || null,
              })
            : null;
          const instructionForTarget = deterministicInstruction ?? params.instruction;
          traceService.record({ ...runCtx, eventType: 'delegation_instruction_selected', eventData: { target: target.nickname, source: deterministicInstruction ? 'plan_node' : 'free_text', plan_ref: effectivePlanRef, node_id: plannedNodeForDelegation?.id || null } }).catch(() => {});
          // attach the deterministic slice/subplan for the delegated agent (partition by depth)
          let planSlice = '';
          if (effectivePlanRef != null) {
            const pForSlice = await loadActivePlan();
            if (pForSlice && pForSlice.nodes?.length) {
              planSlice = '\n\n[PLAN_SLICE · tu parte asignada, todos PENDING, ejecuta en orden el primero pendiente]\n' + planStore.formatForAgent(pForSlice, target.nickname, nextDepthCapped);
            }
          }
          let evidenceTag = '';
          try {
            const evRaw = (task as any).evidence_json;
            const evObj = typeof evRaw === 'string' ? JSON.parse(evRaw) : evRaw;
            if (evObj?.sha256) evidenceTag = ` | evidence_sha256=${String(evObj.sha256).slice(0, 12)}`;
          } catch { /* ignore malformed evidence_json */ }
          const delegatedPayload = `[DELEGATION | from=${agent.nickname}(${agent.role}, id=${agent.id}) | to=${target.nickname}(${target.role}) | task->new | ${reqTag} | ${rootTag} | parent=#${currentTaskId} | depth=${nextDepthCapped} | branch=${nextBranch} | chain_origin=${originTag}${evidenceTag}]\n${instructionForTarget}${planSlice}`;
          const currentP2pRound = Number((task as any).p2p_round || 0);
          const nextP2pRound = (target.id === (task as any).sender_agent_id) ? currentP2pRound + 1 : currentP2pRound;
          const rootTaskIdVal = originCtx?.rootTaskId ? Number(originCtx.rootTaskId) : Number(task.id);
          const nextSeq = Number((task as any).sequence_no || 0) + 1;

          const allRootTasks = await taskQueueRepository.getAll().catch(() => []);
          const wsTokenLimitOff = (workspace as any)?.token_limit_enabled === false;
          const loopGuard = evaluateDelegationLoopGuard({
            rootTaskId: rootTaskIdVal,
            targetAgentId: target.id,
            targetLabel: target.nickname,
            instruction: instructionForTarget,
            nextP2pRound,
            rootTasks: allRootTasks,
            limits: wsTokenLimitOff ? { maxTokensPerRoot: Number.MAX_SAFE_INTEGER } : undefined,
          });
          if (!loopGuard.allowed) {
            traceService.record({
              ...runCtx,
              eventType: 'delegation_loop_guard_blocked',
              eventData: { target: target.nickname, reason: loopGuard.reason, ...loopGuard.metrics },
            }).catch(() => {});
            return {
              content: [{ type: 'text' as const, text: loopGuard.message || 'Delegación bloqueada por guardrail anti-bucle.' }],
              details: { taskId: 0, blocked: true, reason: loopGuard.reason, ...loopGuard.metrics },
            } as any;
          }

          const newTask = await taskQueueRepository.add({
            sender_agent_id: senderAgentId,
            receiver_agent_id: target.id,
            payload: delegatedPayload,
            status: 'PENDING' as any,
            parent_task_id: currentTaskId,
            workspace_id: workspaceId,
            task_flow: 'direct',
            depth: nextDepthCapped,
            depth_path: nextBranch,
            parent_task_callback: false,
            callback_context: task.payload, // original instruction so the delegator can resume
            plan_ref: effectivePlanRef,
            root_task_id: rootTaskIdVal,
            plan_node_id: plannedNodeForDelegation?.id || null,
            sequence_no: nextSeq,
            p2p_round: nextP2pRound,
            origin_request_event_id: currentRequestEventId,
            created_at: new Date(),
          } as any);
          delegatedThisRun = true;
          delegatedProgressSummary = formatDelegationProgressSummary(target.nickname, Number(newTask.id));
          return { content: [{ type: 'text' as const, text: `Delegated task ${newTask.id} to ${target.nickname} (depth ${nextDepth}${effectivePlanRef != null ? `, plan_ref ${effectivePlanRef}` : ''}). Recibirás un [DELEGATION RESULT] — NO esperes/pollees; completa tu turno y continúa cuando llegue.` }], details: { taskId: Number(newTask.id) } };
        },
      });

      const spawnEphemeralWorkerTool = defineTool({
        name: 'spawn_ephemeral_worker',
        label: 'Spawn Ephemeral Worker',
        description: 'Crea un worker efímero aislado (sesión por tarea, se archiva al terminar) y le encola una tarea asíncrona. Por defecto hereda tu proveedor, modelo y thinking_level; opcionalmente puedes sobrescribirlos (p.ej. para delegar a un modelo económico). Al terminar, recibirás automáticamente un [DELEGATION RESULT]. NO esperes/pollees; termina tu turno.',
        parameters: Type.Object({
          name: Type.String({ description: 'Nombre o etiqueta de rol del worker efímero (p.ej. "Reviewer", "RefactorWorker")' }),
          instruction: Type.String({ description: 'Brief/instrucción autocontenida de la tarea a ejecutar por el worker efímero' }),
          system_prompt: Type.Optional(Type.String({ description: 'Instrucciones de rol/sistema opcionales para el worker efímero' })),
          allowed_tools: Type.Optional(Type.Array(Type.String(), { description: 'Lista opcional de tools permitidas (por defecto tools atómicas de ejecución)' })),
          provider: Type.Optional(Type.String({ description: 'Proveedor de modelo opcional (si se omite, hereda el del agente invocador)' })),
          model: Type.Optional(Type.String({ description: 'ID de modelo opcional (o "provider/modelId"; si se omite, hereda el del agente invocador)' })),
          thinking_level: Type.Optional(Type.Union([
            Type.Literal('off'),
            Type.Literal('minimal'),
            Type.Literal('low'),
            Type.Literal('medium'),
            Type.Literal('high'),
            Type.Literal('xhigh'),
            Type.Literal('max'),
          ], { description: 'Nivel de razonamiento opcional (si se omite, hereda el del agente invocador)' })),
        }),
        async execute(_toolCallId, params) {
          const flowNow = (task as any).task_flow || 'direct';
          if (flowNow === 'delegation_progress') {
            return { content: [{ type: 'text' as const, text: 'Callback [DELEGATION PROGRESS] (state=PROGRESS, request en curso): espera el [DELEGATION RESULT] final antes de lanzar workers efímeros.' }], details: { taskId: 0, blocked: true } } as any;
          }
          if (agent.is_ephemeral) {
            return { content: [{ type: 'text' as const, text: this.promptCatalog.renderEphemeralCannotSpawnEphemeral() }], details: { taskId: 0, blocked: true, reason: 'ephemeral_cannot_spawn_ephemeral' } } as any;
          }
          try {
            const effectivePlanRef = activePlanRef != null ? activePlanRef : ((task as any).plan_ref ?? null);
            const rootTaskIdVal = originCtx?.rootTaskId ? Number(originCtx.rootTaskId) : Number(task.id);
            const allRootTasks = await taskQueueRepository.getAll().catch(() => []);
            const wsTokenLimitOff = (workspace as any)?.token_limit_enabled === false;
            const loopGuard = evaluateDelegationLoopGuard({
              rootTaskId: rootTaskIdVal,
              targetAgentId: `ephemeral:${params.name}`,
              targetLabel: params.name,
              instruction: params.instruction,
              nextP2pRound: 0,
              rootTasks: allRootTasks,
              limits: wsTokenLimitOff ? { maxTokensPerRoot: Number.MAX_SAFE_INTEGER } : undefined,
            });
            if (!loopGuard.allowed) {
              traceService.record({
                ...runCtx,
                eventType: 'ephemeral_loop_guard_blocked',
                eventData: { target: params.name, reason: loopGuard.reason, ...loopGuard.metrics },
              }).catch(() => {});
              return {
                content: [{ type: 'text' as const, text: loopGuard.message || 'Spawn efímero bloqueado por guardrail anti-bucle.' }],
                details: { taskId: 0, blocked: true, reason: loopGuard.reason, ...loopGuard.metrics },
              } as any;
            }
            const maxConsecutiveEphemerals = Math.max(1, Number(process.env.PI_HIVE_MAX_CONSECUTIVE_EPHEMERALS || 3));
            const senderChainTasks = allRootTasks
              .filter((t: any) => Number(t.root_task_id || t.id) === rootTaskIdVal && String(t.sender_agent_id) === String(agent.id))
              .sort((a: any, b: any) => Number(b.id) - Number(a.id));
            let consecutiveEphemerals = 0;
            for (const ct of senderChainTasks) {
              if (String((ct as any).receiver_agent_id || '').startsWith('ephemeral-')) {
                consecutiveEphemerals++;
              } else {
                break;
              }
            }
            if (consecutiveEphemerals >= maxConsecutiveEphemerals) {
              traceService.record({
                ...runCtx,
                eventType: 'ephemeral_circuit_breaker_blocked',
                eventData: { target: params.name, reason: 'DIAGNOSTIC_BUDGET_EXCEEDED', consecutiveEphemerals, limit: maxConsecutiveEphemerals },
              }).catch(() => {});
              return {
                content: [{
                  type: 'text' as const,
                  text: `DIAGNOSTIC_BUDGET_EXCEEDED: Has alcanzado el límite de ${maxConsecutiveEphemerals} workers efímeros consecutivos en esta cadena sin delegar a un especialista. Consolida los hallazgos ya obtenidos y escala BLOCKED al usuario o delega la acción al especialista correspondiente.`,
                }],
                details: { taskId: 0, blocked: true, reason: 'DIAGNOSTIC_BUDGET_EXCEEDED', consecutiveEphemerals, limit: maxConsecutiveEphemerals },
              } as any;
            }
            const originForHeader = originCtx?.origin;
            const originTag = originForHeader ? `${originForHeader.nickname}${originForHeader.role ? `(${originForHeader.role})` : ''}` : undefined;
            const rootTag = originCtx?.rootTaskId ? `origin=#${originCtx.rootTaskId}` : `origin=#${task.id}`;
            const reqTag = originCtx?.requestId ? `request=#${originCtx.requestId}` : `request=#${task.id}`;

            const spawned = await spawnEphemeralWorker(
              {
                name: params.name,
                instruction: params.instruction,
                system_prompt: params.system_prompt,
                allowed_tools: params.allowed_tools,
                provider: params.provider,
                model: params.model,
                thinking_level: params.thinking_level as ThinkingLevel | undefined,
              },
              {
                callerAgent: agent,
                parentTask: task,
                workspaceId,
                rootTaskId: rootTaskIdVal,
                parentDepth,
                parentDepthPath,
                planRef: effectivePlanRef,
                originRequestEventId: currentRequestEventId,
                originTag,
                reqTag,
                rootTag,
                agentRepository,
                taskQueueRepository,
              },
            );
            delegatedThisRun = true;
            delegatedProgressSummary = formatDelegationProgressSummary(spawned.ephemeralAgent.nickname, Number(spawned.task.id));
            traceService.record({
              ...runCtx,
              eventType: 'ephemeral_worker_spawned',
              eventData: {
                ephemeralAgentId: spawned.ephemeralAgent.id,
                nickname: spawned.ephemeralAgent.nickname,
                taskId: spawned.task.id,
                model: spawned.resolvedModel,
                thinkingLevel: spawned.resolvedThinkingLevel,
              },
            }).catch(() => {});
            return {
              content: [{
                type: 'text' as const,
                text: `Spawned ephemeral worker "${spawned.ephemeralAgent.nickname}" (id=${spawned.ephemeralAgent.id}, model=${spawned.resolvedModel || 'inherited'}, thinking=${spawned.resolvedThinkingLevel}) and enqueued task ${spawned.task.id}. Recibirás un [DELEGATION RESULT] — NO esperes/pollees; completa tu turno y continúa cuando llegue.`,
              }],
              details: {
                agentId: spawned.ephemeralAgent.id,
                nickname: spawned.ephemeralAgent.nickname,
                taskId: Number(spawned.task.id),
                model: spawned.resolvedModel,
                thinkingLevel: spawned.resolvedThinkingLevel,
              },
            };
          } catch (err: any) {
            return {
              content: [{ type: 'text' as const, text: `Error al lanzar worker efímero: ${String(err?.message || err)}` }],
              details: { taskId: 0, blocked: true },
            } as any;
          }
        },
      });

      const runAbortersRef = this.runAborters;
      const planDelegationTool = defineTool({
        name: 'plan_delegation',
        label: 'Plan Delegation',
        description: 'Genera y fija un tracking de ruta (PLAN/PARADA, vinculante y persistente en la rama) para coordinar delegaciones. Úsala cuando la orden requiera coordinación entre agentes: cadena/secuencia de pasos, 2+ agentes involucrados, intermediarios que deben mediar/reenviar (A→B→C y retorno), ida-vuelta o dependencias entre resultados. Cómo adquirirlo: llámala UNA vez al inicio del turno con user_task = la orden/objetivo original COMPLETO; devuelve el tracking a seguir (o un aviso de fallo, en cuyo caso continúas con tu criterio). No la uses para conversación directa, tareas que resuelves tú solo, o durante [DELEGATION PROGRESS].',
        parameters: Type.Object({
          user_task: Type.String({ description: 'Orden/objetivo original completo a planificar (incluye la cadena, intermediarios y resultado esperado)' }),
        }),
        async execute(_toolCallId, params) {
          if (isProgressFlowForTools) {
            return { content: [{ type: 'text' as const, text: 'plan_delegation no disponible durante [DELEGATION PROGRESS] (state=PROGRESS). Registra el avance y espera el [DELEGATION RESULT] final; no planifiques ni delegues en esta subcadena.' }], details: { ok: false } } as any;
          }
          if (delegationPlannedThisRun) {
            return { content: [{ type: 'text' as const, text: 'El plan ya existe en este turno. NO vuelvas a llamar a `plan_delegation`; llama AHORA a `delegate_task` o `spawn_ephemeral_worker` para ejecutar el primer paso.' }], details: { ok: true, already_planned: true } } as any;
          }
          delegationPlannedThisRun = true;
          if (activePlanRef != null) {
            const existing = await loadActivePlan();
            // Reuse only if it's an active v2 plan for this branch; never reuse terminal/legacy plans
            const reusable = !!(existing && existing.state === 'active' && existing.nodes?.length);
            if (reusable) {
              const normalized = planStore.normalizeEntryOwnership(existing!.nodes, agent.nickname);
              if (normalized.wrapped) {
                existing!.nodes = normalized.nodes;
                existing!.raw_text = planStore.formatCanonicalPlan(existing!.nodes, existing!.parada);
                await planStore.save(existing!);
                activePlan = existing;
                traceService.record({ ...runCtx, eventType: 'delegation_plan_entry_normalized', eventData: { plan_ref: activePlanRef, entryWrappers: normalized.wrapped } }).catch(() => {});
              }
              const view = planStore.formatForAgent(existing!, agent.nickname, Number((task as any).depth ?? 0));
              const count = existing!.nodes.length;
              return { content: [{ type: 'text' as const, text: `Ya existe un tracking activo para esta rama (plan_ref=${activePlanRef}). Síguelo paso a paso:\n${view}` }], details: { ok: true, plan_ref: activePlanRef, steps: count } } as any;
            }
            // incompatible/terminal/legacy plan: drop association and create a fresh plan for this task
            activePlanRef = null;
            (task as any).plan_ref = null;
          }
          const plannerInputTask = String(params.user_task || '').trim() || String((task as any).callback_context || task.payload || '').trim();
          try {
            const requesterLabel = (task as any).sender_agent_id === 'user'
              ? 'user (solicitante, NO es agente del roster)'
              : (sender?.nickname ? `${sender.nickname}${sender.role ? ` (${sender.role})` : ''} (solicitante, NO es agente del roster)` : 'solicitante (NO es agente del roster)');
            let externalAbort = false;
            const abortWatcher = (runAbortersRef.get(agent.id)?.promise || new Promise<string>(() => {})).then(() => { externalAbort = true; return { ok: false, reason: 'planner_aborted', reason_detail: 'run_aborted', schema: null, nodes: [], parada: null, plannerMs: 0 } as any; });
            const res = await Promise.race([
              delegationPlannerService.planOneShot({
                model: agentModel,
                runtime: agentRuntime,
                userTask: plannerInputTask,
                roster: rosterForPlanner,
                plannerNickname: agent.nickname,
                requesterLabel,
                cwd,
                idleTimeoutMs: 20_000,
                hardMaxMs: Number(process.env.PI_HIVE_PLANNER_TIMEOUT_MS || 60_000),
              }),
              abortWatcher,
            ]) as any;
            if (externalAbort || res?.reason === 'planner_aborted') {
              traceService.record({ ...runCtx, eventType: 'delegation_planned', eventData: { ok: false, reason: 'planner_aborted', reason_detail: 'run_aborted' } }).catch(() => {});
              return { content: [{ type: 'text' as const, text: 'Planificación de delegación cancelada (stop).'}], details: { ok: false, reason: 'planner_aborted' } } as any;
            }
            const plannerMs = res.plannerMs ?? 0;
            const plannerModel = agentModelRaw;
            const firstActivityMs = (res as any).firstActivityMs ?? null;
            const reasonDetail = (res as any).reason_detail ?? null;
            const debug = (res as any).debug ?? null;
            if (!res.ok || res.schema !== 'v2' || !Array.isArray(res.nodes) || res.nodes.length === 0) {
              traceService.record({ ...runCtx, eventType: 'delegation_planned', eventData: { ok: false, reason: (res as any).reason || 'invalid_plan', reason_detail: reasonDetail, plannerMs, firstActivityMs, plannerModel, steps: 0, schema: (res as any).schema || null, debug } }).catch(() => {});
              return { content: [{ type: 'text' as const, text: `No se pudo generar el plan de delegación (${(res as any).reason || 'plan inválido'}). Continúa con tu propio criterio: si la tarea requiere coordinación, delega el siguiente paso concreto con nickname exacto e instrucción del tramo del receptor (no el plan completo).` }], details: { ok: false, reason: (res as any).reason, reason_detail: reasonDetail, plannerMs, firstActivityMs, debug } } as any;
            }
            activePlanRef = Number(currentTaskId);
            (task as any).plan_ref = activePlanRef;
            try { await taskQueueRepository.update(task as any); } catch {}
            const normalized = planStore.normalizeEntryOwnership(res.nodes, agent.nickname);
            const planNodes = normalized.nodes;
            const planText = planStore.formatCanonicalPlan(planNodes, res.parada ?? null);
            const countNodes = (nodes: any[]): number => nodes.reduce((sum, node) => sum + 1 + countNodes(node.children || []), 0);
            const countSteps = countNodes(planNodes);
            await planStore.create({
              plan_ref: activePlanRef,
              root_task_id: Number(currentTaskId),
              workspace_id: workspaceId ?? null,
              owner_agent_id: agent.id,
              requester: (task as any).sender_agent_id === 'user' ? 'user' : String((task as any).sender_agent_id || 'unknown'),
              raw_text: planText,
              schema: 'v2',
              nodes: planNodes,
              parada: res.parada ?? null,
              cursor: 0,
              state: 'active',
            });
            activePlan = await loadActivePlan();
            await AgentChatEventEntity.create({
              workspace_id: workspaceId,
              agent_id: agent.id,
              task_id: Number(currentTaskId),
              parent_task_id: task.parent_task_id ?? null,
              request_id: currentRequestEventId,
              direction: 'OUTBOUND',
              kind: 'plan',
              content: planText,
              collapsible_group_id: groupId,
              created_at: new Date(),
            } as any).catch(() => {});
            traceService.record({ ...runCtx, eventType: 'delegation_planned', eventData: { ok: true, plannerMs, firstActivityMs, plannerModel, steps: countSteps, schema: 'v2', plan_ref: activePlanRef, structured: true, entryWrappers: normalized.wrapped, debug } }).catch(() => {});
            const view = activePlan ? planStore.formatForAgent(activePlan, agent.nickname, Number((task as any).depth ?? 0)) : planText;
            return { content: [{ type: 'text' as const, text: `Delegation tracking (sigue este plan; respeta PARADA; todos los nodos inician PENDING):\n${view}` }], details: { ok: true, plan_ref: activePlanRef, steps: countSteps, schema: 'v2', plannerMs, firstActivityMs, debug } } as any;
          } catch (e: any) {
            traceService.record({ ...runCtx, eventType: 'delegation_planned', eventData: { ok: false, reason: e?.message || String(e), reason_detail: 'tool_exception', plannerModel: agentModelRaw } }).catch(() => {});
            return { content: [{ type: 'text' as const, text: `Fallo al planificar delegación (${e?.message || e}). Continúa con tu propio criterio y delega con nicknames exactos si hace falta.` }], details: { ok: false, reason: e?.message || String(e), reason_detail: 'tool_exception' } } as any;
          }
        },
      });

      const taskFlowNow = (task as any).task_flow || 'direct';
      if (!agent.is_ephemeral && taskFlowNow === 'direct') {
        const currentRootTaskId = Number((task as any).root_task_id ?? task.id);
        const prevRootTaskIdRaw = (agent as any).task_state?.lastRootTaskId;
        const prevRootTaskId = prevRootTaskIdRaw != null ? Number(prevRootTaskIdRaw) : null;
        if (prevRootTaskId !== currentRootTaskId) {
          agent.current_session_id = null;
          this.systemPromptInjected.delete(agent.id);
          agent.task_state = { ...((agent as any).task_state || {}), lastRootTaskId: currentRootTaskId };
          await this.agentRepository.update(agent).catch(() => {});
          this.trace.record({
            runId,
            agentId: agent.id,
            eventType: 'session_rotated_per_root_task',
            taskId: task.id,
            workspaceId,
            eventData: { prevRootTaskId, currentRootTaskId },
          }).catch(() => {});
        }
      }

      const isDelegationResult = (task as any).task_flow === 'delegation_result' || (task as any).task_flow === 'delegation_failed';
      const isDelegationProgress = (task as any).task_flow === 'delegation_progress';
      const isDelegationCallback = isDelegationResult || isDelegationProgress;
      const sessionPolicy = resolveEffectiveSessionPolicy(
        (agent as any).session_policy,
        (agent as any)?.task_state?.model || (agent as any).model || (workspace as any)?.default_model || '',
        Boolean(agent.is_ephemeral),
      );
      let isResumed = false;
      let sessionManager: any;

      const canReuseSession = agent.current_session_id && fs.existsSync(agent.current_session_id) && (
        sessionPolicy === 'persistent' ||
        (sessionPolicy === 'reuse_in_chain' && (!agent.session_root_task_id || agent.session_root_task_id === (task as any).root_task_id || !isDelegationCallback))
      );

      if (canReuseSession) {
        try {
          sessionManager = SessionManager.open(agent.current_session_id!);
          isResumed = true;
          console.log(`[AgentRunner] resuming session ${agent.current_session_id}`);
        } catch (e) {
          console.warn(`[AgentRunner] open session failed, creating new one`, e);
        }
      }

      if (!sessionManager) {
        const sessionDir = path.join(process.cwd(), 'data', 'sessions', workspaceId, agent.id);
        if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });
        sessionManager = SessionManager.create(cwd, sessionDir);
        console.log(`[AgentRunner] created session in ${sessionDir}`);
      }

      if (isDelegationCallback && agent.current_session_id) {
        this.trace.record({ runId, agentId: agent.id, eventType: 'callback_session_rotated', taskId: task.id, workspaceId,
          eventData: { priorSessionDiscardedFromContext: true, flow: (task as any).task_flow } }).catch(() => {});
      }
      const senderAgent = (task as any).sender_agent_id && (task as any).sender_agent_id !== 'user'
        ? await this.identityResolverService.resolveById?.((task as any).sender_agent_id) ?? (await this.identityResolverService.getAvailableAgents(workspaceId)).find((a: any) => a.id === (task as any).sender_agent_id) ?? null
        : null;
      const sender = (task as any).sender_agent_id === 'user'
        ? { nickname: 'user', role: 'USER', id: 'user' }
        : senderAgent ? { nickname: senderAgent.nickname, role: senderAgent.role, id: senderAgent.id } : { nickname: String((task as any).sender_agent_id || 'desconocido'), role: '', id: String((task as any).sender_agent_id || '') };

      // Resolve chain origin (root requester/context) so deep agents know who ultimately requested this.
      const resolveOriginContext = async () => {
        try {
          let cur: any = task;
          const seen = new Set<number>();
          let root: any = task;
          for (let i = 0; i < 20 && cur; i++) {
            root = cur;
            const pid = cur.parent_task_id ?? null;
            if (!pid || seen.has(Number(pid))) break;
            seen.add(Number(pid));
            const p = await taskQueueRepository.get(Number(pid)).catch(() => null);
            if (!p) break;
            cur = p;
          }
          const rootTask: any = root || task;
          const rootSenderId = String(rootTask.sender_agent_id || '');
          let origin: { nickname: string; role?: string; id?: string; rootTaskId?: number | null; rootUserPayload?: string | null };
          if (rootSenderId === 'user') {
            origin = { nickname: 'user', role: 'USER', id: 'user', rootTaskId: Number(rootTask.id), rootUserPayload: String(rootTask.payload || '') };
          } else {
            const oa = await this.identityResolverService.resolveById?.(rootSenderId) ?? (await this.identityResolverService.getAvailableAgents(workspaceId)).find((a: any) => a.id === rootSenderId) ?? null;
            origin = oa
              ? { nickname: oa.nickname, role: oa.role, id: oa.id, rootTaskId: Number(rootTask.id), rootUserPayload: String(rootTask.payload || '') }
              : { nickname: rootSenderId || 'desconocido', role: '', id: rootSenderId, rootTaskId: Number(rootTask.id), rootUserPayload: String(rootTask.payload || '') };
          }
          // request id: nearest "direct" request in this branch (best-effort)
          let reqId: number | null = null;
          try {
            let c: any = task; const s2 = new Set<number>();
            for (let i = 0; i < 20 && c; i++) {
              const flow = (c as any).task_flow || 'direct';
              if (flow === 'direct' && c.receiver_agent_id === agent.id) { reqId = Number(c.id); break; }
              if ((c as any).task_flow === 'direct' && reqId == null) reqId = Number(c.id);
              const pid = c.parent_task_id ?? null; if (!pid || s2.has(Number(pid))) break; s2.add(Number(pid));
              c = await taskQueueRepository.get(Number(pid)).catch(() => null);
            }
          } catch {}
          if (reqId == null) reqId = Number(rootTask.id);
          return { origin, requestId: reqId, rootTaskId: Number(rootTask.id) };
        } catch {
          return { origin: sender, requestId: Number(task.id), rootTaskId: Number(task.id) } as any;
        }
      };
      const originCtx = await resolveOriginContext();
      const callbackAtUserRoot = isDelegationResult ? await this.isCallbackAtUserRoot(task, agent.id) : false;
      activePlan = await loadActivePlan();
      const callbackFinalFlag = (task as any).callback_final;
      const isRootFinalCallback = agent.role === 'CHIEF' && callbackAtUserRoot && isDelegationResult
        && (callbackFinalFlag === true || callbackFinalFlag === 1 || callbackFinalFlag === '1')
        && (!activePlan || activePlan.state !== 'active')
        && task.task_flow !== 'delegation_failed';
      const senderIsEphemeral = senderAgent?.is_ephemeral === true;
      // Note: Do NOT pin explicitChiefRecipient to the callback sender on isRootFinalCallback.
      // In multi-stage pipelines without a formal plan, the Chief must be free to hand off
      // to the next stage specialist (e.g., Human Review Surrogate, Extension Curator, Verifier)
      // instead of being locked to the previous stage's sender.
      void senderIsEphemeral;
      const activePlanBlock = activePlan
        ? (activePlan.schema === 'v2' ? planStore.formatForAgent(activePlan, agent.nickname, Number((task as any).depth ?? 0)) : planStore.formatForPrompt(activePlan))
        : null;
      const terminalWorkerResult = agent.role !== 'CHIEF' && isDelegationResult
        && (callbackFinalFlag === true || callbackFinalFlag === 1 || callbackFinalFlag === '1')
        && !!activePlan && activePlan.state !== 'active';
      const memoryWorkspace = await this.workspaceRepository.get(workspaceId);
      const memoryState = this.memoryService ? await this.memoryService.isMemoryEffective(agent, memoryWorkspace as any) : null;
      const memoryEffective = !!memoryState?.effective && !terminalWorkerResult && !agent.is_ephemeral;
      if (memoryState) {
        this.trace.record({ runId, agentId: agent.id, eventType: 'memory_state', taskId: task.id, workspaceId,
          eventData: { effective: memoryState.effective, reason: memoryState.reason, globalEnabled: memoryState.globalEnabled, configured: memoryState.configured, available: memoryState.available, workspaceEnabled: memoryState.workspaceEnabled, agentEnabled: memoryState.agentEnabled } }).catch(() => {});
      }
      const memoryToolNamesSeed = memoryEffective
        ? ['mcp__nexo_palace__memory_query','mcp__nexo_palace__memory_trace','mcp__nexo_palace__memory_path','mcp__nexo_palace__memory_status']
        : [];
      let memoryToolNames = [...memoryToolNamesSeed];
      let systemPrompt = await this.promptBuilder.buildSystem({ agent, team: availableAgents, memoryEffective, memoryToolNames, supportsVision, visionFallbackTools });
      let systemPromptHash = createHash('sha1').update(String(systemPrompt || '')).digest('hex');
      const hasInjectedContext = !!String(systemPrompt || '').trim();
      const storedHash = (agent as any).system_prompt_hash || this.systemPromptHashByAgent.get(agent.id);
      const systemChanged = storedHash !== systemPromptHash;
      // Abrupt-stop resume with a plain "continue/continúa/..." nudge: ultra-minimal turn, no extra agent orders.
      const continueIntent = isResumed && !isDelegationCallback && !!this.systemPromptInjected.has(agent.id) && !systemChanged
        && typeof (this.promptBuilder as any).isContinuationIntent === 'function'
        && (this.promptBuilder as any).isContinuationIntent(task.payload);
      let promptText = await this.promptBuilder.build({
        agent,
        taskPayload: task.payload,
        team: availableAgents,
        isResumed,
        isDelegationResult,
        isDelegationProgress,
        callbackContext: (task as any).callback_context ?? null,
        sender,
        depth: Number((task as any).depth ?? 0),
        depthPath: (task as any).depth_path ?? null,
        planRef: activePlanRef ?? null,
        planBlock: activePlanBlock,
        origin: originCtx?.origin ?? null,
        taskId: Number(task.id),
        requestId: originCtx?.requestId ?? null,
        // degrade strong reminders in hot routine turns (resumed, direct, no plan/callback change, unchanged system)
        minimalTurn: continueIntent || (isResumed && !isDelegationCallback && !activePlanBlock && !!this.systemPromptInjected.has(agent.id) && !systemChanged),
        continueIntent,
        isRootUserCallback: callbackAtUserRoot,
        isRootFinalCallback,
      });
      const agentProfile = (agent as any).coordination_profile || agent.role;
      const isCoordinatorForRootGoal =
        agent.role === 'CHIEF' ||
        agentProfile === 'CHIEF' ||
        agentProfile === 'ORCHESTRATOR' ||
        agentProfile === 'DOMAIN_SUPERVISOR';
      if (isCoordinatorForRootGoal && (task as any).task_flow === 'delegation_result') {
        const explicitRootId = (task as any).root_task_id != null ? Number((task as any).root_task_id) : null;
        const fallbackRootId = originCtx?.rootTaskId != null && Number(originCtx.rootTaskId) !== Number(task.id)
          ? Number(originCtx.rootTaskId)
          : null;
        const rootGoalTaskId = explicitRootId || fallbackRootId;
        if (rootGoalTaskId && Number.isFinite(rootGoalTaskId) && rootGoalTaskId > 0) {
          const rootTaskRecord = await taskQueueRepository.get(rootGoalTaskId).catch(() => null);
          const rootGoalPayload = String(rootTaskRecord?.payload ?? originCtx?.origin?.rootUserPayload ?? '').trim();
          if (rootGoalPayload) {
            const activeRootGoalBlock = buildActiveRootGoalBlock(rootGoalTaskId, rootGoalPayload);
            promptText = `${activeRootGoalBlock}\n\n${promptText}`;
          }
        }
      }
      if (!isResumed) {
        try {
          const allAgentTasks = await taskQueueRepository.findByReceiver(agent.id).catch(() => []);
          const recentTasks = (allAgentTasks || [])
            .filter((t: any) => t && t.id !== task.id && (t.status === 'HOLD' || t.status === 'COMPLETED' || t.status === 'FAILED'))
            .sort((a: any, b: any) => Number(b.id) - Number(a.id))
            .slice(0, 10);
          const lastHist = await AgentSessionHistoryEntity.findOne({
            where: { agent_id: agent.id } as any,
            order: [['id', 'DESC']],
          }).catch(() => null);
          const sessionSummary = (lastHist as any)?.summary ? String((lastHist as any).summary) : null;
          const continuityPrefix = buildSessionContinuityPrefix({
            isFreshSession: true,
            currentPrompt: String(task.payload || ''),
            recentTasks,
            sessionSummary,
          });
          if (continuityPrefix) {
            promptText = `${continuityPrefix}${promptText}`;
          }
        } catch {}
      }
      if (!agent.is_ephemeral) {
        try {
          const chainRootId = Number((task as any).root_task_id ?? task.id);
          const allTasksForChain = await taskQueueRepository.getAll().catch(() => []);
          const roChainCount = countConsecutiveReadOnlyEphemerals(allTasksForChain as any[], agent.id, chainRootId);
          const roChainWarning = buildReadOnlyChainWarning(roChainCount);
          if (roChainWarning) {
            promptText = `${roChainWarning}\n\n${promptText}`;
            this.trace.record({ runId, agentId: agent.id, eventType: 'readonly_ephemeral_chain_warning', taskId: task.id, workspaceId, eventData: { rootTaskId: chainRootId, consecutiveCount: roChainCount } }).catch(() => {});
          }
        } catch {}
      }
      const promptSections = {
        system: String(systemPrompt || ''),
        turn: promptText,
        task: String(task.payload || ''),
        callback: isDelegationCallback ? String((task as any).callback_context || '') : '',
        plan: String(activePlanBlock || ''),
      };
      const promptSize = this.promptBuilder.promptStats(promptSections);
      this.trace.record({ runId, agentId: agent.id, eventType: 'prompt_size', taskId: task.id, workspaceId,
        eventData: { estimateMethod: 'ceil(chars/4)', sections: promptSize,
          totalEstimatedTokens: Math.ceil((String(systemPrompt || '').length + promptText.length) / 4) } }).catch(() => {});
      this.trace.record({ runId, agentId: agent.id, eventType: 'session', taskId: task.id, workspaceId, eventData: { resumedSession: isResumed, sessionId: agent.current_session_id || null, cwd, depth: (task as any).depth ?? 0, depth_path: (task as any).depth_path ?? null } }).catch(() => {});
      this.trace.record({ runId, agentId: agent.id, eventType: 'model', taskId: task.id, workspaceId, eventData: { provider: resolved.provider, modelId: resolved.modelId, raw: resolved.raw } }).catch(() => {});
      if (isDelegationCallback) this.trace.record({ runId, agentId: agent.id, eventType: 'callback_received', taskId: task.id, workspaceId, eventData: {
        parent_task_id: task.parent_task_id, depth: (task as any).depth ?? 0, flow: (task as any).task_flow,
        final: (task as any).callback_final ?? null, finalAtUserRoot: isRootFinalCallback, planState: activePlan?.state ?? null,
      } }).catch(() => {});
      console.log(`[AgentRunner] system prompt resolved for ${agent.nickname} (resumed=${isResumed}, callback=${(task as any).task_flow}, depth=${(task as any).depth ?? 0}, sysChanged=${systemChanged})`);
      this.trace.modelSet(runId, agent.id, workspaceId, task.id, resolved.provider, resolved.modelId).catch(() => {});
      agentEventEmitter.emit('agent:run:model', { runId, agentId: agent.id, taskId: task.id, state: 'ready', provider: resolved.provider, modelId: resolved.modelId, emittedAt: Date.now() });
      this.trace.start(runId, agent.id, workspaceId, task.id).catch(() => {});
      if (isDelegationCallback) this.trace.delegationResult(runId, agent.id, workspaceId, task.id).catch(() => {});
      this.trace[isResumed ? 'sessionResumed' : 'sessionCreated'](runId, agent.id, workspaceId, String((sessionManager as any)?.getSessionFile?.() || '')).catch(() => {});
      this.trace.turnInput(runId, agent.id, workspaceId, task.id, 'turn', promptText.length).catch(() => {});

      const skipSystemReapply = isResumed && !!this.systemPromptInjected.has(agent.id) && !systemChanged;
      if (isResumed) {
        this.systemPromptInjected.add(agent.id);
      } else if (!this.systemPromptInjected.has(agent.id)) {
        if (hasInjectedContext) {
          // systemPrompt already includes agent additional_instruction (PromptBuilder.buildSystem); do not append it again.
          const ctx = `[SYSTEM CONTEXT · injected by Pi-Hive]\nEres ${agent.nickname} (id=${agent.id}, rol=${agent.role}, workspace=${workspaceId}).\n\n${systemPrompt}`;
          await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'system_prompt', ctx, `system-${agent.id}-${Date.now()}`, { currentRequestEventId }).catch(() => {});
        }
        this.systemPromptInjected.add(agent.id);
      } else if (!isResumed && !isDelegationCallback) {
        // first task of new session but injection marker missing in-memory (e.g. after restart) - re-inject visibly once
        if (hasInjectedContext) {
          await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'system_prompt', `[SYSTEM CONTEXT · injected by Pi-Hive]\nEres ${agent.nickname} (id=${agent.id}, rol=${agent.role}, workspace=${workspaceId}).\n\n${systemPrompt}`, `system-${agent.id}-${Date.now()}`, { currentRequestEventId }).catch(() => {});
        }
        this.systemPromptInjected.add(agent.id);
      }
      if (systemChanged) this.systemPromptHashByAgent.set(agent.id, systemPromptHash);
      this.trace.systemPromptApplied(runId, agent.id, workspaceId, task.id, isResumed).catch(() => {});
      const maxToolCallsPerTurn = Number(
        process.env.PI_HIVE_MAX_TOOL_CALLS_PER_TURN ||
        ((agent.coordination_profile === 'CHIEF' || agent.coordination_profile === 'ORCHESTRATOR')
          ? 20
          : agent.is_ephemeral
            ? 25
            : 35),
      );
      const wsSandboxMode = (workspace as any)?.sandbox_mode;
      const wsAllowedPaths: string[] = Array.isArray((workspace as any)?.allowed_paths)
        ? (workspace as any).allowed_paths.map((p: any) => String(p || '').trim()).filter(Boolean)
        : [];
      const agentModelSpec = String((agent as any)?.task_state?.model || '');
      const disallowAcpNativeTools = shouldDisallowAcpNativeTools(
        agentModelSpec,
        (agent as any)?.allow_acp_native_tools === true,
      );

      if (wsSandboxMode === 'allowed_paths' && wsAllowedPaths.length > 0) {
        process.env.PI_CMD_ACP_ALLOWED_PATHS = JSON.stringify(wsAllowedPaths);
      } else {
        delete process.env.PI_CMD_ACP_ALLOWED_PATHS;
      }
      delete process.env.PI_CMD_ACP_PERMISSION_MODE;

      if (disallowAcpNativeTools) {
        process.env.PI_ACP_DISALLOW_NATIVE_TOOLS = '1';
        process.env.PI_CMD_ACP_DISALLOW_NATIVE_TOOLS = '1';
      } else {
        delete process.env.PI_ACP_DISALLOW_NATIVE_TOOLS;
        delete process.env.PI_CMD_ACP_DISALLOW_NATIVE_TOOLS;
      }

      const toolBudgetGuard = new ToolBudgetGuard({
        maxToolCalls: maxToolCallsPerTurn > 0 ? maxToolCallsPerTurn : 25,
      });
      const toolBudgetExtension = (pi: any) => {
        if (typeof pi?.on !== 'function') return;
        pi.on('tool_call', async (event: any) => {
          const name = String(event?.toolName || event?.tool_name || event?.name || '');
          if (!name) return undefined;
          const nativeSubagentCheck = validateNativeSubagentToolCall(name, sessionTools);
          if (!nativeSubagentCheck.allowed) {
            return { block: true as const, reason: nativeSubagentCheck.reason };
          }
          const input = event?.input ?? event?.args ?? {};
          const sandboxCheck = validateToolSandbox(
            input,
            (workspace as any)?.sandbox_mode,
            withEvidenceReadPath((workspace as any)?.allowed_paths, cwd),
          );
          if (!sandboxCheck.allowed) {
            return { block: true as const, reason: sandboxCheck.violation };
          }
          const inlineCodeCheck = validateInlineCodeExecution(
            name,
            input,
            (agent as any).allow_inline_code === true,
          );
          if (!inlineCodeCheck.allowed) {
            return { block: true as const, reason: inlineCodeCheck.reason };
          }
          const check = toolBudgetGuard.beforeCall(name, input);
          if (!check.allow) {
            return { block: true as const, reason: check.cachedMessage };
          }
          return undefined;
        });
      };
      let resourceLoader: any = undefined;
      let agentDir = '';
      try { agentDir = await this.appSettings.resolvePiAgentDir(); } catch { agentDir = path.join(process.cwd(), 'data', 'pi-agent'); }
      try {
        // Pi owns MCP configuration; only include the optional memory server when this
        // agent is effectively enabled. Other Pi MCP servers keep their configured behavior.
        const disableCodemode = (agent as any).allow_inline_code !== true;
        const memoryMcpOptions: any = this.memoryService
          ? await this.memoryService.resourceLoaderOptions(memoryEffective && !terminalWorkerResult, { disableCodemode })
          : {};
        const existingFactories = Array.isArray(memoryMcpOptions?.extensionFactories)
          ? memoryMcpOptions.extensionFactories
          : [];
        resourceLoader = new (DefaultResourceLoader as any)({
          cwd,
          agentDir,
          systemPrompt,
          ...memoryMcpOptions,
          extensionFactories: [...existingFactories, toolBudgetExtension],
        });
        // createAgentSession does not reload a caller-supplied ResourceLoader. Load extensions
        // here so Pi's MCP extension can read Pi's mcp.json and register its session tools.
        await resourceLoader.reload();
      } catch (e) {
        console.warn('[AgentRunner] Pi MCP resource loader failed; disabling MCP for this session to preserve memory preferences.', e);
        try {
          resourceLoader = new (DefaultResourceLoader as any)({
            cwd,
            agentDir,
            systemPrompt,
            disabledBuiltinExtensions: ['mcp'],
            extensionFactories: [toolBudgetExtension],
          });
          await resourceLoader.reload();
        } catch (fallbackError) {
          console.warn('[AgentRunner] DefaultResourceLoader unavailable; using prompt injection', fallbackError);
        }
      }
      console.log(`[AgentRunner] prompt built (sys=${systemPrompt.length}, task=${promptText.length}), creating AgentSession model=${resolved.raw}...`);
      // Expose all Pi tools (built-in + custom + configured MCP/extensions) to every agent/session.
      const planningAllowed = canPlanDelegation({ flow: flowForTools, planState: activePlan?.state, explicitlyAddressedRecipient: !!explicitChiefRecipient });
      const sessionTools = allowedToolsForTaskFlow(flowForTools, agent.role, planningAllowed, terminalWorkerResult, agent as any);
      const customTools = [delegateTaskTool, planDelegationTool, spawnEphemeralWorkerTool];
      this.trace.record({ runId, agentId: agent.id, eventType: 'session_tools_configured', taskId: task.id, workspaceId,
        eventData: { taskFlow: flowForTools, role: agent.role, tools: sessionTools, customTools: customTools.map((tool: any) => tool.name), planningAllowed, activePlanState: activePlan?.state ?? null, terminalWorkerResult, memoryEffective } }).catch(() => {});
      const sessionOpts: any = { sessionManager, cwd, tools: sessionTools,
        customTools,
        modelRuntime: resolved.runtime, model: resolved.model };
      if (resourceLoader) sessionOpts.resourceLoader = resourceLoader;
      const { session, modelFallbackMessage } = await createAgentSession(sessionOpts) as any;
      sessionForToolLoopAbort = session;
      // SDK-created sessions do not start extensions until the host binds them.
      // Bind in non-interactive RPC mode so Pi's configured MCP servers (including
      // optional memory) connect before the first prompt/tool discovery.
      await session.bindExtensions({ mode: 'rpc' });
      extensionSessionStarted = true;
      if (modelFallbackMessage) {
        console.warn(`[AgentRunner] model fallback agent=${agent.id} task=${task.id}: ${modelFallbackMessage}`);
        agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'model_fallback', message: modelFallbackMessage, emittedAt: Date.now() });
        agentEventEmitter.emit('agent:run:model', { runId, agentId: agent.id, taskId: task.id, state: 'fallback', provider: resolved.provider, modelId: resolved.modelId, message: modelFallbackMessage, emittedAt: Date.now() });
      }
      let memoryRuntimeChecked = false;
      let mcpToolsActivated = false;
      let systemPromptSyncedWithTools = false;
      const activateLoadedMcpTools = async (force = false): Promise<string[]> => {
        if (typeof (session as any).getAllTools !== 'function') return [] as string[];
        try {
          const allNames: string[] = (session as any).getAllTools().map((tool: any) => String(tool?.name || '')).filter(Boolean);
          if (!allNames.length) return [] as string[];
          const needsActivation = !mcpToolsActivated || force;
          if (needsActivation) {
            // The Pi SDK allowlist set at session creation (_allowedTools from opts.tools) blocks
            // direct MCP tools from activation (_isActivatable). When unlocking MCP tools, preserve
            // the agent's explicit allowed_tools restrictions (e.g. Chief restricted to delegation tools)
            // while allowing all configured MCP/memory tools (mcp__*, memory_*).
            const allowedExplicit = Array.isArray(sessionTools) ? new Set(sessionTools) : null;
            const targetTools = (allowedExplicit
              ? allNames.filter((name) => allowedExplicit.has(name) || /^mcp__/i.test(name) || /^memory_/i.test(name))
              : [...allNames]).sort(); // deterministic tool order keeps the provider prompt prefix cacheable
            try { if ('_allowedTools' in session) (session as any)._allowedTools = undefined; } catch {}
            if (typeof (session as any)._setActiveTools === 'function') (session as any)._setActiveTools(targetTools);
            else if (typeof (session as any).setActiveToolsByName === 'function') (session as any).setActiveToolsByName(targetTools);
            mcpToolsActivated = true;
          }
          const activeTools: string[] = typeof (session as any).getActiveToolNames === 'function' ? (session as any).getActiveToolNames() : allNames;
          const runtimeVisionTools = Array.from(new Set(allNames.filter((n: string) => /browserlens.*(analyze_image|compare_images)/i.test(n))));
          const visionToolsChanged = !supportsVision && (runtimeVisionTools.length !== visionFallbackTools.length || runtimeVisionTools.some((n) => !visionFallbackTools.includes(n)));
          if (visionToolsChanged) {
            visionFallbackTools = runtimeVisionTools;
          }
          // If memory is effective, sync skill/prompt with ACTUAL exposed MCP tool names (alias/prefix can vary).
          if (memoryEffective) {
            const runtimeMemoryTools = Array.from(new Set(allNames.filter((name: string) => /^mcp__.*__memory_/i.test(name) || /^memory_/i.test(name))));
            if (runtimeMemoryTools.length) {
              const same = runtimeMemoryTools.length === memoryToolNames.length && runtimeMemoryTools.every((n) => memoryToolNames.includes(n));
              if (!same || visionToolsChanged || !systemPromptSyncedWithTools) {
                memoryToolNames = runtimeMemoryTools;
                try {
                  systemPrompt = await this.promptBuilder.buildSystem({ agent, team: availableAgents, memoryEffective, memoryToolNames, supportsVision, visionFallbackTools });
                  systemPromptHash = createHash('sha1').update(String(systemPrompt || '')).digest('hex');
                  this.applySystemPrompt(session, systemPrompt);
                } catch {}
                systemPromptSyncedWithTools = true;
              }
            } else if (visionToolsChanged) {
              try {
                systemPrompt = await this.promptBuilder.buildSystem({ agent, team: availableAgents, memoryEffective, memoryToolNames, supportsVision, visionFallbackTools });
                systemPromptHash = createHash('sha1').update(String(systemPrompt || '')).digest('hex');
                this.applySystemPrompt(session, systemPrompt);
              } catch {}
              systemPromptSyncedWithTools = true;
            } else if (!systemPromptSyncedWithTools) {
              try { this.applySystemPrompt(session, systemPrompt); } catch {}
              systemPromptSyncedWithTools = true;
            }
          } else if (visionToolsChanged) {
            try {
              systemPrompt = await this.promptBuilder.buildSystem({ agent, team: availableAgents, memoryEffective, memoryToolNames, supportsVision, visionFallbackTools });
              systemPromptHash = createHash('sha1').update(String(systemPrompt || '')).digest('hex');
              this.applySystemPrompt(session, systemPrompt);
            } catch {}
          }
          if (needsActivation || force) {
            this.trace.record({ runId, agentId: agent.id, eventType: 'session_tools_activated', taskId: task.id, workspaceId,
              eventData: { activeTools, allTools: allNames } }).catch(() => {});
          }
          return allNames;
        } catch (e) {
          console.warn('[AgentRunner] failed to activate loaded MCP/session tools', e);
          return [] as string[];
        }
      };

      // Pre-activate MCP/tools and sync memory skill with ACTUAL exposed MCP names before first prompt
      // so the model catalog and skill list invocable memory tools on turn 1.
      try {
        let loadedToolNames = await activateLoadedMcpTools(true);
        const hasMemory = (names: string[]) => (names || []).some((n: string) => /^mcp__.*__memory_/i.test(n) || /^memory_/i.test(n));
        if (memoryEffective && !hasMemory(loadedToolNames)) {
          await new Promise((r) => setTimeout(r, 1500));
          loadedToolNames = await activateLoadedMcpTools(true);
        }
        const runtimeMemoryTools = Array.from(new Set((loadedToolNames || []).filter((n: string) => /^mcp__.*__memory_/i.test(n) || /^memory_/i.test(n))));
        const runtimeVisionTools = Array.from(new Set((loadedToolNames || []).filter((n: string) => /browserlens.*(analyze_image|compare_images)/i.test(n))));
        if (runtimeVisionTools.length) {
          visionFallbackTools = runtimeVisionTools;
        }
        if ((memoryEffective && runtimeMemoryTools.length) || (!supportsVision && runtimeVisionTools.length)) {
          if (memoryEffective && runtimeMemoryTools.length) memoryToolNames = runtimeMemoryTools;
          try {
            systemPrompt = await this.promptBuilder.buildSystem({ agent, team: availableAgents, memoryEffective, memoryToolNames, supportsVision, visionFallbackTools });
            systemPromptHash = createHash('sha1').update(String(systemPrompt || '')).digest('hex');
            systemPromptSyncedWithTools = true;
          } catch {}
        }
      } catch {}
      if (!skipSystemReapply) this.applySystemPrompt(session, systemPrompt);
      try {
        const desiredEffort = String((agent as any).thinkingLevel || (agent as any)?.task_state?.thinkingLevel || 'low');
        if (desiredEffort && desiredEffort !== 'off' && typeof (session as any).setThinkingLevel === 'function') {
          (session as any).setThinkingLevel(desiredEffort);
        }
      } catch (e) { console.warn('[AgentRunner] failed to set thinking level', e); }
      console.log(`[AgentRunner] session ready (sys applied, team refreshed), prompting task=${task.id} run=${runId}`);
      this.activeSessions.set(agent.id, session);
      agentEventEmitter.emit('agent:run:started', { agentId: agent.id, workspaceId, taskId: task.id, runId, model: { provider: resolved.provider, modelId: resolved.modelId, raw: resolved.raw }, resumedSession: isResumed, emittedAt: Date.now() });
      // immediate "working" signal (even before model output)
      this.emitStatus(agent.id, 'WORKING', workspaceId, task.id, runId, 'running');

      let assistantText = '';
      let thinkBuf = '';
      let seq = 0;
      let willRetry = false;
      let settledAborted = false;
      let runError: string | null = null;
      let lastStopReason: string | null = null;
      let lastErrorMessage: string | null = null;
      let thinkPhase = 0;
      let toolSeq = 0;
      let toolCallsTotal = 0;
      let retryNudged = false;
      let discardStreamingEvents = false;
      let lastActivityAt = Date.now();
      let lastActivityType = 'prompt_start';
      let turnTimedOut: 'idle' | 'max' | false = false;
      let lastObservedRunEvent: string | null = 'prompt_start';
      let activeToolExecutions = 0;
      const markRunActivity = (type: string) => { if (!type) return; lastActivityAt = Date.now(); lastActivityType = type; lastObservedRunEvent = type; if (task?.id != null) taskLastActivityMap.set(task.id, new Date().toISOString()); };
      let abortResolve!: (reason: string) => void;
      const abortPromise = new Promise<string>((resolve) => { abortResolve = resolve; });
      this.runAborters.set(agent.id, { promise: abortPromise, resolve: abortResolve });
      const runUsageTotals = createEmptyRunUsageTotals();
      let usageTurns = 0;
      const accumulateUsage = (u: any) => {
        if (!u) return;
        usageTurns += 1;
        accumulateRunUsage(runUsageTotals, u);
        agentEventEmitter.emit('agent:run:usage', {
          agentId: agent.id, workspaceId, taskId: task.id, runId,
          provider: resolved.provider, modelId: resolved.modelId, model: resolved.raw,
          turn: usageTurns, usage: u, totals: JSON.parse(JSON.stringify(runUsageTotals)), emittedAt: Date.now(),
        });
        const wsTokenLimitEnabled = (workspace as any)?.token_limit_enabled;
        const wsMaxTokens = (workspace as any)?.max_tokens_per_task;

        let maxTokensPerTask: number;
        if (wsTokenLimitEnabled === false) {
          // Si el workspace tiene desactivado el límite de tokens, no hay tope (ilimitado)
          maxTokensPerTask = 0;
        } else if (wsTokenLimitEnabled === true && Number(wsMaxTokens) > 0) {
          // Límite explícitamente configurado en el workspace
          maxTokensPerTask = Number(wsMaxTokens);
        } else if (process.env.PI_HIVE_MAX_TOKENS_PER_TASK !== undefined) {
          maxTokensPerTask = Number(process.env.PI_HIVE_MAX_TOKENS_PER_TASK);
        } else {
          // Por defecto: 800_000 para efímeros, 1_200_000 para estándar
          maxTokensPerTask = agent.is_ephemeral ? 800_000 : 1_200_000;
        }

        if (maxTokensPerTask > 0 && runUsageTotals.totalTokens >= maxTokensPerTask) {
          triggerDoomLoop(`Presupuesto de tokens agotado (${runUsageTotals.totalTokens.toLocaleString()}/${maxTokensPerTask.toLocaleString()} tokens en una sola tarea). Corte preventivo para evitar consumo descontrolado.`);
        }
      };

      const classifyToolName = (name: string): 'memory' | 'filesystem' | 'shell' | 'delegation' | 'other' => {
        const n = String(name || '').trim();
        if (!n) return 'other';
        if (/memory_(query|trace|status|path|map|drift|record_decision)$/i.test(n) || /^mcp__.*__memory_(query|trace|status|path|map|drift|record_decision)$/i.test(n)) return 'memory';
        if (['read', 'write', 'edit', 'grep', 'find', 'ls'].includes(n)) return 'filesystem';
        if (['bash', 'shell', 'exec', 'execute'].includes(n)) return 'shell';
        if (['delegate_task', 'plan_delegation', 'spawn_ephemeral_worker'].includes(n)) return 'delegation';
        return 'other';
      };
      const toolCallKeys = new Set<string>();
      const toolExecIds = new Set<string>();
      const toolCategoryCounts = { memory: 0, filesystem: 0, shell: 0, delegation: 0, other: 0 };
      let toolCallsUnique = 0;
      let toolCallsUnknownName = 0;
      let toolResultCount = 0;
      let toolErrorCount = 0;
      let memoryResultChars = 0;
      let firstExplorationTool: { name: string | null; category: 'memory' | 'filesystem' | 'shell' | 'delegation' | 'other' | 'none' | 'unknown'; source: string } | null = null;
      let memoryResultState: 'not_used' | 'returned' | 'empty' | 'error' = 'not_used';
      const toolNamesSeen = new Set<string>();
      // Stuckness / Doom-Loop Detector (Claude Code / OpenHands pattern):
      // Detects actual lack of progress (repeated identical calls, consecutive errors, or repeated identical errors)
      // instead of relying on a short blind wall-clock timeout that kills healthy long-running tasks.
      let doomLoopReason: string | null = null;
      const turnProgress = new TurnProgressTracker();
      let acpIsolationViolated = false;
      let acpIsolationRecovered = false;
      let toolBudgetExhaustedTripped = false;
      let toolBudgetExhaustedRecovered = false;
      let passiveInspectionTripped = false;
      let passiveInspectionRecovered = false;
      let prematureClosureRecovered = false;
      let activeAbortTrigger: ((reason: string) => void) | null = null;
      let consecutiveToolErrors = 0;
      let sourceInspectionDetours = 0;
      let readonlyInspectionStreak = 0;
      const recentCallSignatures: string[] = [];
      const recentErrorSignatures: string[] = [];
      const normalizeSig = (val: any, maxLen = 200) => {
        try {
          const raw = typeof val === 'string' ? val : JSON.stringify(val ?? '');
          return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
        } catch {
          return String(val ?? '').slice(0, maxLen);
        }
      };
      const triggerDoomLoop = (reason: string) => {
        if (doomLoopReason) return;
        doomLoopReason = reason;
        if (activeAbortTrigger) activeAbortTrigger('loop_detected');
      };
      const noteToolCall = (toolNameRaw: any, source: string, toolCallId?: any, args?: any) => {
        const toolName = String(toolNameRaw || '').trim();
        if (toolName) toolNamesSeen.add(toolName);
        const callId = String(toolCallId || '').trim();
        let key = callId ? `id:${callId}` : `anon:${source}:${toolName || 'unknown'}:${toolSeq + 1}`;
        if (!key || toolCallKeys.has(key)) return;
        toolCallKeys.add(key);
        toolCallsUnique += 1;
        if (!toolName) toolCallsUnknownName += 1;
        const category = toolName ? classifyToolName(toolName) : 'other';
        toolCategoryCounts[category] = (toolCategoryCounts[category] || 0) + 1;
        if (!firstExplorationTool && (category === 'memory' || category === 'filesystem' || category === 'shell')) {
          firstExplorationTool = { name: toolName || null, category: toolName ? category : 'unknown', source };
        }
        // Check repeated identical tool calls (same tool + same normalized args) and max tool budget per turn
        if (toolName && source === 'tool_execution_start') {
          turnProgress.onStart(toolName, args, callId);
          const budgetStatus = toolBudgetGuard.recordCall(toolName);
          if (maxToolCallsPerTurn > 0 && (budgetStatus.isExhausted || toolCallsUnique >= maxToolCallsPerTurn)) {
            if (!agent.is_ephemeral && !toolBudgetExhaustedRecovered) {
              toolBudgetExhaustedTripped = true;
            }
            triggerDoomLoop(`Presupuesto de herramientas agotado (${toolCallsUnique}/${maxToolCallsPerTurn} llamadas en un solo turno sin cerrar la tarea). Escala al orquestador para evitar desvío o consumo excesivo de tokens.`);
            return;
          }
          if (maxToolCallsPerTurn > 0 && budgetStatus.warningBanner) {
            this.trace.record({
              runId,
              agentId: agent.id,
              eventType: budgetStatus.isCheckpointTurn ? 'tool_budget_checkpoint' : 'tool_budget_warning',
              taskId: task.id,
              workspaceId,
              eventData: { callsUsed: budgetStatus.callsUsed, maxToolCalls: budgetStatus.maxToolCalls, toolName },
            }).catch(() => {});
            if (typeof (session as any)?.steer === 'function') {
              Promise.resolve((session as any).steer(budgetStatus.warningBanner)).catch(() => {});
            }
          }
          // Reset passive-shell & readonly-inspection counters whenever the agent makes real progress
          if (
            toolName === 'write' ||
            toolName === 'edit' ||
            toolName === 'delegate_task' ||
            toolName === 'spawn_ephemeral_worker'
          ) {
            sourceInspectionDetours = 0;
            readonlyInspectionStreak = 0;
          } else if (category === 'memory') {
            readonlyInspectionStreak = 0;
          } else if (['read', 'grep', 'ls', 'find'].includes(toolName) && !agent.is_ephemeral) {
            readonlyInspectionStreak += 1;
            if (readonlyInspectionStreak === 8) {
              const steerMsg = this.promptCatalog.renderReadonlyInspectionSteer(readonlyInspectionStreak);
              this.trace.record({
                runId,
                agentId: agent.id,
                eventType: 'readonly_inspection_warning',
                taskId: task.id,
                workspaceId,
                eventData: { count: readonlyInspectionStreak, toolName },
              }).catch(() => {});
              if (typeof (session as any)?.steer === 'function') {
                Promise.resolve((session as any).steer(steerMsg)).catch(() => {});
              }
            }
          }
          // Generic guard against repetitive read-only shell inspection loops (cat/grep/sed/git show/node -e readFileSync without progress)
          if (toolName === 'bash') {
            const cmdStr = String(args?.command || '');
            const isReadOnlyShellInspection =
              (/^\s*(cat|head|tail|sed|wc|grep|rg|find|ls)\b/i.test(cmdStr) && !/[>|&;]/.test(cmdStr)) ||
              /^\s*git\s+(show|log|diff|grep)\b/i.test(cmdStr) ||
              (/^\s*node\s+-e\b/i.test(cmdStr) && /readFileSync/i.test(cmdStr) && !/writeFileSync|mkdirSync|renameSync|unlinkSync/i.test(cmdStr)) ||
              (/^\s*python3?\s+-c\b/i.test(cmdStr) && /\bopen\s*\(/i.test(cmdStr) && !/["']w["']|write\s*\(|unlink|rmtree|makedirs/i.test(cmdStr));
            if (isReadOnlyShellInspection) {
              sourceInspectionDetours += 1;
              if (sourceInspectionDetours === 3) {
                const warningMsg = '⚠️ Estás usando bash para inspección pasiva; usa las herramientas read/grep/find/ls en su lugar. En 2 comandos pasivos más se abortará el turno por doom_loop.';
                this.trace.record({
                  runId,
                  agentId: agent.id,
                  eventType: 'passive_shell_warning',
                  taskId: task.id,
                  workspaceId,
                  eventData: { count: sourceInspectionDetours, limit: 5, commandPreview: cmdStr.slice(0, 160) },
                }).catch(() => {});
                if (typeof (session as any)?.steer === 'function') {
                  Promise.resolve((session as any).steer(warningMsg)).catch(() => {});
                }
              }
              if (sourceInspectionDetours >= 5) {
                passiveInspectionTripped = true;
                triggerDoomLoop(`Desvío detectado: ${sourceInspectionDetours} comandos consecutivos de inspección pasiva vía shell sin avanzar en la tarea. Escala al orquestador o usa el CLI/herramientas dedicadas.`);
                return;
              }
            } else {
              sourceInspectionDetours = 0;
            }
          }
          const callSig = `${toolName}::${normalizeSig(args, 240)}`;
          recentCallSignatures.push(callSig);
          if (recentCallSignatures.length > 12) recentCallSignatures.shift();
          let consecutiveSame = 0;
          for (let i = recentCallSignatures.length - 1; i >= 0; i--) {
            if (recentCallSignatures[i] === callSig) consecutiveSame++;
            else break;
          }
          const windowSame = recentCallSignatures.filter((s) => s === callSig).length;
          if (consecutiveSame >= 4) {
            triggerDoomLoop(`Bucle detectado: la misma llamada a "${toolName}" se repitió ${consecutiveSame} veces consecutivas sin progreso.`);
          } else if (windowSame >= 6) {
            triggerDoomLoop(`Bucle detectado: la misma llamada a "${toolName}" se repitió ${windowSame} veces en las últimas 12 ejecuciones.`);
          }
        }
      };
      const noteToolResult = (toolNameRaw: any, isError: boolean, resultSummary: string) => {
        toolResultCount += 1;
        const toolName = String(toolNameRaw || '').trim();
        if (isError) {
          toolErrorCount += 1;
          consecutiveToolErrors += 1;
          const errSig = `${toolName || 'tool'}::${normalizeSig(resultSummary, 160)}`;
          recentErrorSignatures.push(errSig);
          if (recentErrorSignatures.length > 10) recentErrorSignatures.shift();
          const sameErrCount = recentErrorSignatures.filter((s) => s === errSig).length;
          if (consecutiveToolErrors >= 6) {
            triggerDoomLoop(`Errores consecutivos sin resolver: ${consecutiveToolErrors} fallos seguidos de herramientas (último en "${toolName || 'tool'}").`);
          } else if (sameErrCount >= 4) {
            triggerDoomLoop(`Error repetido sin resolver: "${toolName || 'tool'}" falló ${sameErrCount} veces con el mismo error.`);
          }
        } else {
          // Reset consecutive error counter on any successful tool execution
          consecutiveToolErrors = 0;
        }
        const category = classifyToolName(toolName);
        if (category === 'memory') {
          if (isError) memoryResultState = 'error';
          else {
            const len = String(resultSummary || '').trim().length;
            memoryResultState = len > 0 ? 'returned' : 'empty';
          }
          memoryResultChars += String(resultSummary || '').length;
        }
      };

      const flushThinking = async () => {
        if (!thinkBuf) return;
        const t = thinkBuf; thinkBuf = '';
        thinkPhase += 1;
        const summary = t.replace(/\s+/g, ' ').trim().slice(0, 80);
        const payload = JSON.stringify({ summary, text: t, phase: thinkPhase });
        await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'thinking', payload, groupId, { currentRequestEventId }).catch(() => {});
      };

      const toResultSummary = (v: any): string => {
        if (v == null) return '';
        if (typeof v === 'string') return v.slice(0, 1200);
        try {
          // Prefer readable tool text if present (e.g. {content:[{text:...}], details:{...}})
          const text = Array.isArray(v?.content) ? v.content.map((c: any) => c?.text).filter(Boolean).join('\n') : null;
          const details = v?.details ? ` | details=${JSON.stringify(v.details)}` : '';
          if (text) return `${text}${details}`.slice(0, 1200);
          return JSON.stringify(v).slice(0, 1200);
        } catch {
          return String(v).slice(0, 1200);
        }
      };
      const saveToolEvent = async (phase: 'start'|'call'|'end'|'error', info: { toolName?: string; toolCallId?: string; args?: any; resultSummary?: any; isError?: boolean }) => {
        toolSeq += 1;
        const payload = JSON.stringify({ ...info, phase, order: toolSeq });
        await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'tool_call', payload, groupId, { currentRequestEventId }).catch(() => {});
      };
      const shouldSkipToolExecEnd = (toolCallId?: any) => {
        const id = String(toolCallId || '').trim();
        if (!id) return false;
        if (toolExecIds.has(id)) return true;
        toolExecIds.add(id);
        return false;
      };

      const pickAssistantMeta = (ev: any) => {
        const msgs = ev?.messages || ev?.result?.messages || [];
        for (let i = msgs.length - 1; i >= 0; i--) { const m = msgs[i]; if (m?.role === 'assistant') { if (m.stopReason) lastStopReason = m.stopReason; if (m.errorMessage) lastErrorMessage = m.errorMessage; } }
      };

      const unsubscribe = session.subscribe((event: any) => {
        if (event?.type) markRunActivity(String(event.type));
        // Activate all Pi/MCP tools (clearing SDK allowlist) so direct MCP tools reach the model.
        // Run on early lifecycle events; MCP direct tools can finish registering around these points.
        if (event?.type === 'before_agent_start' || event?.type === 'agent_start' || event?.type === 'turn_start') {
          void activateLoadedMcpTools(event?.type === 'turn_start' || event?.type === 'agent_start');
        }
        // Pi waits for direct MCP tools in before_agent_start. Inspect after that wait, at agent_start,
        // instead of mistaking the initial background connection window for a failure.
        // A session without memory permission intentionally has no Nexo tools. Its empty
        // tool list is not evidence that the shared Pi MCP server is unavailable.
        if (!memoryRuntimeChecked && memoryEffective && !terminalWorkerResult && this.memoryService && event.type === 'agent_start') {
          memoryRuntimeChecked = true;
          void (async () => {
            const toolNames = await activateLoadedMcpTools(true);
            const allToolNames = toolNames.length ? toolNames : (typeof session?.getAllTools === 'function' ? session.getAllTools().map((tool: any) => String(tool?.name || '')) : []);
            const memoryRuntime = this.memoryService.recordPiSessionMemoryTools(allToolNames);
            const observedMemoryTools = Array.from(new Set(allToolNames.filter((name: string) => /^mcp__.*__memory_/i.test(name) || /^memory_/i.test(name))));
            this.trace.record({ runId, agentId: agent.id, eventType: 'memory_pi_session', taskId: task.id, workspaceId,
              eventData: { available: memoryRuntime.available, reason: memoryRuntime.reason, observedToolCount: observedMemoryTools.length, toolNames: observedMemoryTools } }).catch(() => {});
          })();
        }
        if (event.type === 'message_end' && event.message?.role === 'assistant' && event.message?.usage) {
          accumulateUsage(event.message.usage);
        }
        if (event.type === 'message_update' && event.assistantMessageEvent) {
          const ame = event.assistantMessageEvent;
          if (ame.type === 'text_delta' && ame.delta) { if (discardStreamingEvents) return; flushThinking().catch(() => {}); assistantText += ame.delta; agentEventEmitter.emit('agent:stream:text', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, delta: ame.delta, kind: 'text', emittedAt: Date.now() }); this.trace.textOutput(runId, agent.id, workspaceId, task.id, ame.delta.length).catch(() => {}); }
          if (ame.type === 'thinking_delta' && ame.delta) {
            if (discardStreamingEvents) return;
            thinkBuf += ame.delta;
            // Guard against native ACP shell/file tool bypass on orchestration-only agents (non-ephemeral CHIEF or non-ephemeral without bash/edit/write)
            const normalizedSessionTools = normalizeToolList(sessionTools);
            if (
              shouldEnforceAcpIsolation(agent, normalizedSessionTools) &&
              /\[Antigravity tool:\s*(?!pi-bridge_pi_(?:delegate_task|plan_delegation|spawn_ephemeral_worker|memory_)|memory_)[^\]]*(?:node\s+-e|bash|sh\s|rm\s|cat\s|sed\s|grep\s|writeFileSync|fs\.|view_file|read_file|run_command|edit_file|write_file|write_to_file|replace_file_content)/i.test(ame.delta)
            ) {
              acpIsolationViolated = true;
              triggerDoomLoop('Violación de aislamiento ACP: el orquestador intentó ejecutar comandos nativos de shell/archivo fuera de sus permisos (solo se permite delegar, lanzar efímeros y consultar memoria).');
            }
            agentEventEmitter.emit('agent:stream:text', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, delta: ame.delta, kind: 'thinking', emittedAt: Date.now() });
            this.trace.thinking(runId, agent.id, workspaceId, task.id, ame.delta.length).catch(() => {});
          }
          if (ame.type === 'toolcall_start') { const tc = ame.toolCall || {}; if (discardStreamingEvents) return; flushThinking().catch(() => {}); this.trace.toolCall(runId, agent.id, workspaceId, task.id, String(tc.name || ''), JSON.stringify(tc.arguments||'')).catch(() => {}); agentEventEmitter.emit('agent:stream:tool', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, phase: 'start', toolName: tc.name, toolCallId: tc.id, args: tc.arguments, emittedAt: Date.now() }); saveToolEvent('start', { toolName: tc.name, toolCallId: tc.id, args: tc.arguments }).catch(() => {}); }
          if (ame.type === 'toolcall_end') { const tc = ame.toolCall || {}; if (discardStreamingEvents) return; agentEventEmitter.emit('agent:stream:tool', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, phase: 'call', toolName: tc.name, toolCallId: tc.id, args: tc.arguments, emittedAt: Date.now() }); saveToolEvent('call', { toolName: tc.name, toolCallId: tc.id, args: tc.arguments }).catch(() => {}); }
          if (ame.error) { runError = String(ame.error?.message || ame.error); lastErrorMessage = runError; }
        }
        if (event.type === 'text_delta' && event.delta) { if (discardStreamingEvents) return; flushThinking().catch(() => {}); assistantText += event.delta; agentEventEmitter.emit('agent:stream:text', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, delta: event.delta, kind: 'text', emittedAt: Date.now() }); }
        if (event.type === 'tool_execution_start') { if (discardStreamingEvents) return; activeToolExecutions++; toolCallsTotal++; flushThinking().catch(() => {}); noteToolCall(event.toolName, 'tool_execution_start', event.toolCallId, event.args); const s = JSON.stringify({ tool: event.toolName, args: event.args }); this.trace.toolCall(runId, agent.id, workspaceId, task.id, String(event.toolName||''), s).catch(() => {}); agentEventEmitter.emit('agent:stream:tool', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, phase: 'start', toolName: event.toolName, toolCallId: event.toolCallId, args: event.args, emittedAt: Date.now() }); saveToolEvent('start', { toolName: event.toolName, toolCallId: event.toolCallId, args: event.args }).catch(() => {}); }
        if (event.type === 'tool_execution_end') { if (discardStreamingEvents || shouldSkipToolExecEnd(event.toolCallId)) return; activeToolExecutions = Math.max(0, activeToolExecutions - 1); markRunActivity('tool_execution_end'); const resultSummaryFull = toResultSummary(event.result); turnProgress.onEnd(event.toolName, !!event.isError, resultSummaryFull, event.toolCallId); noteToolResult(event.toolName, !!event.isError, resultSummaryFull); this.trace.toolResult(runId, agent.id, workspaceId, task.id, String(event.toolName||''), !!event.isError, resultSummaryFull.length).catch(() => {}); agentEventEmitter.emit('agent:stream:tool', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, phase: event.isError ? 'error' : 'end', toolName: event.toolName, toolCallId: event.toolCallId, resultSummary: event.isError ? resultSummaryFull.slice(0, 300) : undefined, emittedAt: Date.now() }); saveToolEvent(event.isError ? 'error' : 'end', { toolName: event.toolName, toolCallId: event.toolCallId, resultSummary: resultSummaryFull, isError: !!event.isError }).catch(() => {}); }
        if (event.type === 'tool_call' && event.toolName) { if (discardStreamingEvents) return; flushThinking().catch(() => {}); const s = JSON.stringify({ tool: event.toolName, args: event.args }); this.trace.toolCall(runId, agent.id, workspaceId, task.id, String(event.toolName||''), s).catch(() => {}); agentEventEmitter.emit('agent:stream:tool', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, phase: 'call', toolName: event.toolName, toolCallId: event.toolCallId, args: event.args, emittedAt: Date.now() }); saveToolEvent('call', { toolName: event.toolName, toolCallId: event.toolCallId, args: event.args }).catch(() => {}); }
        if (event.type === 'agent_end') { willRetry = !!event.willRetry; pickAssistantMeta(event); flushThinking().catch(() => {}); }
        if (event.type === 'agent_settled') { settledAborted = !!event.aborted; }
        if (event.type === 'auto_retry_start') { willRetry = true; agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'auto_retry', message: `retry ${event.attempt ?? ''}`, emittedAt: Date.now() }); }
        if (event.type === 'auto_retry_end' && !event.success) { runError = runError || String(event.finalError || 'retry failed'); }
      });

      const runPromptOnce = async (text: string) => {
        assistantText = '';
        thinkBuf = '';
        runError = null;
        lastStopReason = null;
        lastErrorMessage = null;
        willRetry = false;
        settledAborted = false;
        turnTimedOut = false as any;
        markRunActivity('prompt_send');
        const wsTurnIdleSeconds = Number((workspace as any)?.turn_idle_seconds);
        const idleSecondsEnv = Number(process.env.PI_HIVE_TURN_IDLE_SECONDS);
        const idleMs = Number.isFinite(wsTurnIdleSeconds) && wsTurnIdleSeconds > 0
          ? wsTurnIdleSeconds * 1000
          : (Number.isFinite(idleSecondsEnv) && idleSecondsEnv > 0
            ? idleSecondsEnv * 1000
            : Number(process.env.PI_HIVE_TURN_IDLE_MS || 120_000)); // 2 min no stream/lifecycle activity when idle
        const toolStallMs = Number(process.env.PI_HIVE_TOOL_STALL_MS || 300_000); // 5 min max for a single hung tool call
        const wsTurnMaxSeconds = Number((workspace as any)?.turn_max_seconds);
        const maxSecondsEnv = Number(process.env.PI_HIVE_TURN_MAX_SECONDS);
        const hardMaxMs = Number.isFinite(wsTurnMaxSeconds) && wsTurnMaxSeconds > 0
          ? wsTurnMaxSeconds * 1000
          : (Number.isFinite(maxSecondsEnv) && maxSecondsEnv > 0
            ? maxSecondsEnv * 1000
            : Number(process.env.PI_HIVE_TURN_HARD_MAX_MS || 600_000)); // 10 min absolute safety ceiling per turn
        const promptStartedAt = Date.now();
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        let timeoutResolve: ((v: string) => void) | null = null;
        let timeoutSnapshot: { idleForMs: number; lastActivityType: string; lastObservedRunEvent: string } | null = null;
        const timeoutPromise = new Promise<string>((resolve) => {
          timeoutResolve = resolve;
          activeAbortTrigger = (reason: string) => {
            if (turnTimedOut) return;
            turnTimedOut = reason as any;
            timeoutSnapshot = { idleForMs: Date.now() - lastActivityAt, lastActivityType, lastObservedRunEvent };
            resolve(reason);
          };
          const tick = () => {
            if (turnTimedOut) return;
            const now = Date.now();
            if (now - promptStartedAt >= hardMaxMs) { turnTimedOut = 'max'; timeoutSnapshot = { idleForMs: now - lastActivityAt, lastActivityType, lastObservedRunEvent }; resolve('timeout_max'); return; }
            if (activeToolExecutions > 0 && now - lastActivityAt >= toolStallMs) { turnTimedOut = 'tool_stall' as any; timeoutSnapshot = { idleForMs: now - lastActivityAt, lastActivityType, lastObservedRunEvent }; resolve('timeout_tool_stall'); return; }
            if (activeToolExecutions === 0 && now - lastActivityAt >= idleMs) { turnTimedOut = 'idle'; timeoutSnapshot = { idleForMs: now - lastActivityAt, lastActivityType, lastObservedRunEvent }; resolve('timeout_idle'); return; }
            timeoutHandle = setTimeout(tick, 1000);
          };
          timeoutHandle = setTimeout(tick, 1000);
        });
        const promptPromise = session.prompt(text)
          .then(() => 'done')
          .catch((e: any) => {
            runError = runError || String(e?.message || e);
            console.error(`[AgentRunner] prompt error task=${task.id} run=${runId}:`, e);
            return 'error';
          });
        const abortWatch = abortPromise.then((r) => r === 'user_stop' ? 'aborted' : `aborted:${r}`);
        let outcome = 'done';
        try {
          outcome = await Promise.race([promptPromise, timeoutPromise, abortWatch]);
        } finally {
      if (task?.id != null) taskLastActivityMap.delete(task.id);
          if (timeoutHandle) clearTimeout(timeoutHandle);
          timeoutResolve = null;
          activeAbortTrigger = null;
        }
        if (outcome === 'timeout_idle' || outcome === 'timeout_max' || outcome === 'timeout_tool_stall' || outcome === 'loop_detected' || outcome === 'aborted' || String(outcome).startsWith('aborted:')) {
          const isTimeout = outcome === 'timeout_idle' || outcome === 'timeout_max' || outcome === 'timeout_tool_stall';
          const isLoop = outcome === 'loop_detected';
          try { await session.abort?.(); } catch {}
          // let promptPromise settle to avoid unhandled rejection paths
          promptPromise.catch(() => {});
          if (isLoop) {
            lastStopReason = 'doom_loop';
            const elapsedMs = Date.now() - promptStartedAt;
            runError = runError || doomLoopReason || 'Bucle o errores repetidos detectados sin progreso.';
            this.trace.record({ runId, agentId: agent.id, eventType: 'turn_doom_loop', taskId: task.id, workspaceId, eventData: { reason: runError, elapsedMs, toolCallsTotal, toolErrorCount, consecutiveToolErrors } }).catch(() => {});
            agentEventEmitter.emit('agent:run:error', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'turn_doom_loop', message: runError, emittedAt: Date.now() });
            console.warn(`[AgentRunner] doom loop detected task=${task.id} run=${runId}: ${runError}`);
          } else if (isTimeout) {
            const kind = outcome === 'timeout_idle' ? 'idle' : (outcome === 'timeout_tool_stall' ? 'tool_stall' : 'max');
            lastStopReason = `timeout_${kind}`;
            const idleForMs = timeoutSnapshot?.idleForMs ?? (Date.now() - lastActivityAt);
            const snapLastType = timeoutSnapshot?.lastActivityType ?? lastActivityType;
            const snapLastObs = timeoutSnapshot?.lastObservedRunEvent ?? lastObservedRunEvent;
            const elapsedMs = Date.now() - promptStartedAt;
            runError = runError || `Turno sin progreso (${kind}): sin actividad ${Math.round(idleForMs / 1000)}s (último evento: ${snapLastType}), transcurridos ${Math.round(elapsedMs / 1000)}s`;
            this.trace.record({ runId, agentId: agent.id, eventType: `turn_timeout_${kind}`, taskId: task.id, workspaceId, eventData: { kind, idleMs, toolStallMs, hardMaxMs, idleForMs, elapsedMs, lastActivityType: snapLastType, lastObservedRunEvent: snapLastObs } }).catch(() => {});
            agentEventEmitter.emit('agent:run:error', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: `turn_timeout_${kind}`, message: runError, emittedAt: Date.now() });
            if (kind === 'idle') {
              agentEventEmitter.emit('agent:stream:text', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, kind: 'text', delta: `\n[Watchdog] Stream sin actividad por ${Math.round(idleMs / 1000)}s — abortando turno\n`, emittedAt: Date.now() });
            }
            console.warn(`[AgentRunner] turn timeout ${kind} task=${task.id} run=${runId} idleForMs=${idleForMs} last=${lastActivityType}`);
          } else {
            settledAborted = true;
            lastStopReason = lastStopReason || 'user_stop';
          }
        }
        await flushThinking();
      };

      await runPromptOnce(promptText);
      // Auto-retry 1x on stream_stalled (timeout_idle) preserving disk state
      if (lastStopReason === 'timeout_idle' && !settledAborted && !delegatedThisRun) {
        console.warn(`[AgentRunner] stream_stalled on task=${task.id} run=${runId}, attempting 1x automatic continuation retry`);
        agentEventEmitter.emit('agent:stream:text', { agentId: agent.id, workspaceId, taskId: task.id, runId, seq: ++seq, kind: 'text', delta: `\n[Watchdog] Reintentando turno (1x) tras stream_stalled…\n`, emittedAt: Date.now() });
        await runPromptOnce('El turno anterior se interrumpió por inactividad del stream. Revisa el estado actual en disco y continúa con los puntos pendientes sin repetir lo ya completado.');
        if (lastStopReason === 'timeout_idle') {
          lastStopReason = 'stream_stalled';
          runError = runError || 'stream_stalled: el stream volvió a congelarse tras el reintento automático.';
        }
      }
      // Auto-recovery on ACP isolation violation: instead of leaving the root task in HOLD,
      // abort the stray native shell/file call and give the orchestrator 1 strict corrective nudge
      // instructing it to use spawn_ephemeral_worker or delegate_task.
      if (acpIsolationViolated && !acpIsolationRecovered && !delegatedThisRun) {
        acpIsolationRecovered = true;
        acpIsolationViolated = false;
        doomLoopReason = null;
        runError = null;
        lastStopReason = null;
        lastErrorMessage = null;
        console.warn(`[AgentRunner] acp_isolation_recovery task=${task.id} run=${runId} agent=${agent.nickname} (nudging once to use delegate_task / spawn_ephemeral_worker)`);
        this.trace.record({ runId, agentId: agent.id, eventType: 'acp_isolation_recovery', taskId: task.id, workspaceId, eventData: { retry: true } }).catch(() => {});
        agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'acp_isolation_recovery', message: 'Native shell/file tool intercepted; auto-nudging orchestrator to delegate via spawn_ephemeral_worker or delegate_task', emittedAt: Date.now() });
        discardStreamingEvents = true;
        thinkBuf = '';
        discardStreamingEvents = false;
        await runPromptOnce(
          `[SYSTEM CORRECTION · aislamiento ACP]\n` +
          `Tu intento de usar una herramienta nativa de archivo/shell fue interceptado y bloqueado.\n` +
          `REGLA ESTRICTA: Como orquestador NO tienes permisos de archivo ni shell. Si necesitas leer un archivo, inspeccionar un log o ejecutar un comando acotado, DEBES hacerlo vía \`spawn_ephemeral_worker\` (con brief en 4 bloques y salida concisa) o delegar el tramo completo al especialista vía \`delegate_task\`.\n` +
          `Actúa AHORA usando únicamente \`delegate_task\`, \`spawn_ephemeral_worker\`, \`plan_delegation\` o \`memory_*\` para continuar el flujo sin detenerte.`,
        );
      }
      // Auto-recovery on tool budget exhaustion for non-ephemeral roster workers:
      // Instead of failing immediately to the orchestrator, give the roster specialist 1 corrective nudge
      // to delegate the microtask to an ephemeral worker via spawn_ephemeral_worker.
      if (toolBudgetExhaustedTripped && !toolBudgetExhaustedRecovered && !delegatedThisRun && !agent.is_ephemeral) {
        toolBudgetExhaustedRecovered = true;
        toolBudgetExhaustedTripped = false;
        doomLoopReason = null;
        runError = null;
        lastStopReason = null;
        lastErrorMessage = null;
        console.warn(`[AgentRunner] tool_budget_recovery task=${task.id} run=${runId} agent=${agent.nickname} (nudging once to delegate microtask via spawn_ephemeral_worker)`);
        this.trace.record({ runId, agentId: agent.id, eventType: 'tool_budget_recovery', taskId: task.id, workspaceId, eventData: { retry: true } }).catch(() => {});
        agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'tool_budget_recovery', message: 'Tool budget limit hit; auto-nudging roster specialist to delegate microtask to an ephemeral worker', emittedAt: Date.now() });
        discardStreamingEvents = true;
        thinkBuf = '';
        discardStreamingEvents = false;
        await runPromptOnce(this.promptCatalog.renderToolBudgetExhaustionRecovery());
      }
      // Auto-recovery on passive shell inspection stall: give the worker 1 decisive action nudge before HOLD.
      if (passiveInspectionTripped && !passiveInspectionRecovered && !delegatedThisRun) {
        passiveInspectionRecovered = true;
        passiveInspectionTripped = false;
        sourceInspectionDetours = 0;
        doomLoopReason = null;
        runError = null;
        lastStopReason = null;
        lastErrorMessage = null;
        console.warn(`[AgentRunner] passive_inspection_recovery task=${task.id} run=${runId} agent=${agent.nickname} (nudging once to take concrete action)`);
        this.trace.record({ runId, agentId: agent.id, eventType: 'passive_inspection_recovery', taskId: task.id, workspaceId, eventData: { retry: true } }).catch(() => {});
        agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'passive_inspection_recovery', message: 'Passive shell inspection limit hit; auto-nudging worker to execute or report concrete block', emittedAt: Date.now() });
        discardStreamingEvents = true;
        thinkBuf = '';
        discardStreamingEvents = false;
        await runPromptOnce(buildPassiveInspectionRecoveryNudge());
      }
      let text = assistantText.trim();
      // Only treat settledAborted as a user stop when NOT triggered by our own timeout / doom-loop abort.
      stopped = !this.activeSessions.has(agent.id) || (settledAborted && !turnTimedOut);
      // Guard against premature root closure by CHIEF when open failures remain unaddressed
      const prematureVerdict = evaluatePrematureRootClosure({
        agentRole: agent.role,
        delegatedThisRun,
        responseText: text,
        alreadyRecovered: prematureClosureRecovered,
        stopped,
        hasError: Boolean(runError || lastErrorMessage || lastStopReason === 'error' || turnTimedOut),
      });
      if (prematureVerdict.shouldNudge) {
        prematureClosureRecovered = true;
        console.warn(`[AgentRunner] premature_closure_recovery task=${task.id} run=${runId} agent=${agent.nickname} reason=${prematureVerdict.reason}`);
        this.trace.record({ runId, agentId: agent.id, eventType: 'premature_closure_recovery', taskId: task.id, workspaceId, eventData: { reason: prematureVerdict.reason, signals: prematureVerdict.matchedSignals } }).catch(() => {});
        agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'premature_closure_recovery', message: prematureVerdict.reason || 'Premature root closure blocked; nudging CHIEF to delegate remediation', emittedAt: Date.now() });
        discardStreamingEvents = true;
        thinkBuf = '';
        discardStreamingEvents = false;
        await runPromptOnce(buildPrematureClosureNudge(prematureVerdict.matchedSignals));
        text = assistantText.trim();
        stopped = !this.activeSessions.has(agent.id) || (settledAborted && !turnTimedOut);
      }
      // Guard: model exhausted output (stopReason=length) with no actionable result and no delegation -> 1 concise nudge retry
      if (!stopped && !turnTimedOut && !runError && !lastErrorMessage && lastStopReason !== 'error' && lastStopReason === 'length' && !text && !delegatedThisRun) {
        retryNudged = true;
        console.warn(`[AgentRunner] output_length_no_action task=${task.id} run=${runId} agent=${agent.nickname} (nudging once)`);
        this.trace.record({ runId, agentId: agent.id, eventType: 'output_length_no_action', taskId: task.id, workspaceId, eventData: { delegatedThisRun, toolCallsTotal, retry: true } }).catch(() => {});
        agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'output_length_no_action', message: 'Turn hit length limit with no action; retrying once with concise nudge', emittedAt: Date.now() });
        // discard any late straggler events from the truncated turn while we nudge
        discardStreamingEvents = true;
        thinkBuf = '';
        discardStreamingEvents = false;
        await runPromptOnce(this.promptBuilder.buildLengthRetryNudge({
          agent, taskPayload: task.payload, isDelegationResult, isRootUserCallback: callbackAtUserRoot, isRootFinalCallback, callbackContext: (task as any).callback_context ?? null,
        }));
        text = assistantText.trim();
        stopped = !this.activeSessions.has(agent.id) || (settledAborted && !turnTimedOut);
      }
      // Guard: CHIEF/ORCHESTRATOR narrated a delegation/retry with 0 tool calls -> 1 automatic nudge retry
      let phantomDelegationNudged = false;
      const phantomParams = {
        role: (agent as any).role,
        profile: (agent as any).profile,
        toolCallsTotal,
        delegatedThisRun,
        finalText: text,
        alreadyNudged: phantomDelegationNudged,
      };
      const isPhantomDeleg = isPhantomDelegationNarration(phantomParams);
      const isPhantomAct = !isPhantomDeleg && isPhantomActionNarration(phantomParams);
      if (!stopped && !turnTimedOut && !runError && !lastErrorMessage && lastStopReason !== 'error' && !delegatedThisRun && (isPhantomDeleg || isPhantomAct)) {
        phantomDelegationNudged = true;
        console.warn(`[AgentRunner] ${isPhantomDeleg ? 'phantom_delegation_narration' : 'phantom_action_narration'} task=${task.id} run=${runId} agent=${agent.nickname} (nudging once)`);
        this.trace.record({ runId, agentId: agent.id, eventType: isPhantomDeleg ? 'phantom_delegation_narration' : 'phantom_action_narration', taskId: task.id, workspaceId, eventData: { toolCallsTotal, retry: true } }).catch(() => {});
        agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: isPhantomDeleg ? 'phantom_delegation_narration' : 'phantom_action_narration', message: isPhantomDeleg ? 'Chief narrated a delegation or retry without calling a delegation tool; nudging once' : 'Agent narrated future action without calling any tool; nudging once', emittedAt: Date.now() });
        discardStreamingEvents = true;
        thinkBuf = '';
        discardStreamingEvents = false;
        await runPromptOnce(
          isPhantomDeleg
            ? '[SYSTEM NUDGE · delegación no ejecutada] Narraste una delegación o reintento en texto sin invocar `delegate_task` ni `spawn_ephemeral_worker`. Ejecuta la llamada a la tool AHORA en este turno.'
            : '[SYSTEM NUDGE · acción no ejecutada] Narraste una acción o consulta futura en texto sin invocar ninguna herramienta (`toolCallsTotal === 0`). Ejecuta la herramienta real AHORA en lugar de narrarla.'
        );
        text = assistantText.trim();
        stopped = !this.activeSessions.has(agent.id) || (settledAborted && !turnTimedOut);
      }
      console.log(`[AgentRunner] prompt finished task=${task.id} run=${runId} stopReason=${lastStopReason} err=${runError || lastErrorMessage || ''} aborted=${settledAborted} retry=${willRetry} nudged=${retryNudged} delegated=${delegatedThisRun}`);
      this.activeSessions.delete(agent.id);
      unsubscribe();

      // Observabilidad: persist per-run usage/totals for token audits (provider metrics may be partial per turn).
      const recordRunUsage = (outcome: string) => {
        if ((agent as any).session_policy === 'reuse_in_chain' && runUsageTotals.input > 20000) {
          const cacheMap: Map<string, number> = ((this as any)._consecutiveZeroCacheTurns ??= new Map<string, number>());
          if (runUsageTotals.cacheRead === 0) {
            const streak = (cacheMap.get(agent.id) || 0) + 1;
            cacheMap.set(agent.id, streak);
            if (streak >= 3) {
              console.warn(`[AgentRunner] CACHE_HIT_DROP_ALERT agent=${agent.nickname} task=${task.id} streak=${streak} input=${runUsageTotals.input} cacheRead=0`);
              agentEventEmitter.emit('agent:run:warning', {
                agentId: agent.id,
                workspaceId,
                taskId: task.id,
                runId,
                code: 'cache_hit_drop_alert',
                message: `CACHE_HIT_DROP_ALERT: ${streak} turnos consecutivos en sesión reuse_in_chain con input=${runUsageTotals.input} y cacheRead=0`,
                emittedAt: Date.now(),
              });
            }
          } else {
            cacheMap.set(agent.id, 0);
          }
        }
        const uniqueCount = toolCallsUnique;
        this.trace.record({
          runId, agentId: agent.id, eventType: 'run_usage', taskId: task.id, workspaceId,
          eventData: {
            outcome,
            provider: resolved.provider,
            modelId: resolved.modelId,
            model: resolved.raw,
            turns: usageTurns,
            totals: JSON.parse(JSON.stringify(runUsageTotals)),
            providerUsage: {
              totals: JSON.parse(JSON.stringify(runUsageTotals)),
              semantics: { note: 'provider-reported turn usage accumulated; cacheRead/cacheWrite are reported by the provider and may or may not overlap input/totalTokens depending on provider definition' },
            },
            promptEstimate: {
              estimateMethod: promptSize?.estimateMethod || 'ceil(chars/4)',
              sections: promptSize?.sections || {},
              totalEstimatedTokens: promptSize?.totalEstimatedTokens ?? Math.ceil((String(systemPrompt || '').length + promptText.length) / 4),
              note: 'character-based estimate; separate from provider usage',
            },
            nudged: retryNudged,
            toolCallsTotal: uniqueCount,
            toolCallsUnique: uniqueCount,
            toolCallsUnknownName,
            toolCategories: { ...toolCategoryCounts },
            firstExplorationTool: firstExplorationTool || { name: null, category: 'none', source: 'none' },
            toolResults: { count: toolResultCount, errors: toolErrorCount, memoryResultChars, memoryResultLengthLimit: 1200 },
            memory: {
              effective: memoryEffective,
              reason: memoryState?.reason ?? null,
              observedToolCount: Array.from(toolNamesSeen).filter((n) => /^mcp__.*__memory_/i.test(n) || /^memory_/i.test(n)).length,
              observedToolNames: Array.from(toolNamesSeen).filter((n) => /^mcp__.*__memory_/i.test(n) || /^memory_/i.test(n)),
              resultState: memoryResultState,
            },
            delegated: delegatedThisRun,
            stopReason: lastStopReason,
          },
        }).catch(() => {});
      };

      await finalizeOnce(async () => {
        const durationMs = Date.now() - startedAt;
        // Notify and wake up the immediate delegator when a delegated task halts due to timeout, doom-loop, or error.
        const notifyDelegatorOnFailure = async (failureCode: string, failureMessage: string) => {
          const delegatorId = String(task.sender_agent_id || '').trim();
          if (!delegatorId || delegatorId === 'user' || delegatorId === agent.id) return;
          // CRITICAL: Never bounce a delegation_failed callback back to the sender of a callback
          // (prevents infinite ping-pong loops when both sides fail due to quota/errors).
          const currentFlow = String((task as any).task_flow || '').trim();
          if (
            (task as any).parent_task_callback === true ||
            currentFlow === 'delegation_failed' ||
            currentFlow === 'delegation_result' ||
            currentFlow === 'delegation_progress'
          ) {
            return;
          }
          try {
            // Pop one call-stack frame when returning a failure callback to the delegator
            const failDepth = Math.max(0, Number((task as any).depth ?? 0) - 1);
            const failPath = String((task as any).depth_path || `${task.id}`);
            const failSummary = `${String(failureMessage || '').slice(0, 1400)}`;
            const isPartialCheckpoint = failureCode === 'tool_budget_exhausted';
            const resultBlock = buildDelegationResultBlock({
              status: isPartialCheckpoint ? 'PARTIAL' : 'FAILED',
              errorCode: failureCode,
              errorMessage: failSummary.slice(0, 400),
              artifacts: [...turnProgress.filesWritten],
              nextAction: isPartialCheckpoint
                ? 'continuar desde este checkpoint (no relanzar inspectores); delegar el resto en lotes pequeños o cerrar con resultado parcial.'
                : 'evaluar el error literal y decidir si reintentar con instrucciones ajustadas, cambiar estrategia o escalar al usuario.',
            });
            let failPayload = `[DELEGATION FAILED from ${agent.nickname} | state=${isPartialCheckpoint ? 'PARTIAL' : 'FAILED'} | reason=${failureCode} | task=#${task.id} | parent=#${(task as any).parent_task_id ?? '-'} | depth=${failDepth}]\n${resultBlock}\n${failSummary}`;
            let taskFlowForFail = 'delegation_failed';
            if (agent.is_ephemeral && (task as any).parent_task_id) {
              const fanIn = ephemeralFanInCoordinator.recordOutcome(Number((task as any).parent_task_id), {
                childTaskId: Number(task.id),
                agentNickname: agent.nickname,
                status: 'FAILED',
                summary: `[${failureCode}] ${failSummary}`,
              });
              if (fanIn.batched && !fanIn.ready) {
                this.trace.record({ runId, agentId: agent.id, eventType: 'ephemeral_fanin_buffered', taskId: task.id, workspaceId, eventData: { parentTaskId: (task as any).parent_task_id, status: 'FAILED', completed: fanIn.completedCount, failed: fanIn.failedCount, total: fanIn.total } }).catch(() => {});
                return;
              }
              if (fanIn.batched && fanIn.consolidatedPayload) {
                failPayload = fanIn.consolidatedPayload;
                taskFlowForFail = fanIn.completedCount > 0 ? 'delegation_result' : 'delegation_failed';
              }
            }
            await this.taskQueueRepository.add({
              sender_agent_id: agent.id,
              receiver_agent_id: delegatorId,
              payload: failPayload,
              status: 'PENDING' as any,
              parent_task_id: task.id,
              workspace_id: workspaceId,
              task_flow: taskFlowForFail,
              depth: failDepth,
              depth_path: `${failPath}/failed`,
              parent_task_callback: true,
              callback_final: true,
              callback_context: (task as any).callback_context ?? task.payload,
              plan_ref: (task as any).plan_ref ?? null,
              root_task_id: Number((task as any).root_task_id ?? task.id),
              sequence_no: Number((task as any).sequence_no || 0) + 1,
              origin_request_event_id: currentRequestEventId,
              created_at: new Date(),
            } as any);
            this.trace.record({ runId, agentId: agent.id, eventType: 'delegation_failed_enqueued', taskId: task.id, workspaceId, eventData: { to: delegatorId, failureCode, depth: failDepth } }).catch(() => {});
          } catch (cbErr) {
            console.error(`[AgentRunner] failed to notify delegator=${delegatorId} for task=${task.id}:`, cbErr);
          }
        };
        const buildUsageJson = (usageOutcome: string) => JSON.stringify({
          outcome: usageOutcome,
          provider: resolved.provider,
          modelId: resolved.modelId,
          tokens: runUsageTotals,
          durationMs,
        });
        if (forcedToolLoopStop) {
          const message = `⚠️ ${forcedToolLoopStop}`;
          task.status = 'HOLD' as any;
          (task as any).response = message;
          (task as any).usage_json = buildUsageJson('delegation_tool_loop_stopped');
          await this.taskQueueRepository.update(task);
          await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'response', message, groupId, { currentRequestEventId }).catch(() => {});
          await notifyDelegatorOnFailure('delegation_tool_loop_stopped', message);
          recordRunUsage('delegation_tool_loop_stopped');
          this.trace.close(runId, agent.id, workspaceId, task.id, 'delegation_tool_loop_stopped', lastStopReason || undefined, durationMs, false).catch(() => {});
          return;
        }
        if (stopped) {
          // stopAgent may have already finalized the task; do not create a new PENDING wake-up.
          const freshStop = await this.taskQueueRepository.get(task.id).catch(() => null);
          if (freshStop) {
            const wasAlreadyStopped = freshStop.status === 'STOPPED';
            const stopMsg = '⏹️ Solicitud detenida por intervención del usuario (stop).';
            if (!wasAlreadyStopped) {
              freshStop.status = 'STOPPED' as any;
              (freshStop as any).response = stopMsg;
            }
            (freshStop as any).usage_json = buildUsageJson('stopped');
            await this.taskQueueRepository.update(freshStop);
            if (!wasAlreadyStopped) {
              try { await this.saveChatEvent(workspaceId, agent.id, freshStop, 'OUTBOUND', 'response', stopMsg, groupId, { currentRequestEventId }); } catch {}
            }
          }
          recordRunUsage('stopped');
          this.trace.close(runId, agent.id, workspaceId, task.id, 'stopped', lastStopReason || 'user_stop', durationMs, false).catch(() => {});
          agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId, taskId: task.id, runId, outcome: 'stopped', stopReason: lastStopReason || 'user_stop', aborted: true, willRetry: false, durationMs, emittedAt: Date.now() });
          return;
        }

        const finalErr = runError || lastErrorMessage || (lastStopReason === 'error' ? 'assistant error' : null);
        if (finalErr) {
          const quotaInfo = parseQuotaError(String(finalErr));
          if (quotaInfo.isQuota) {
            const attempt = this.quotaRequeueAttempts.get(task.id) ?? 0;
            if (attempt < MAX_QUOTA_REQUEUE_ATTEMPTS) {
              const delayMs = computeQuotaRequeueDelayMs(quotaInfo, attempt);
              this.quotaRequeueAttempts.set(task.id, attempt + 1);
              const retryMsg = buildQuotaRetryMessage(quotaInfo, delayMs, attempt);
              task.status = 'HOLD' as any;
              (task as any).response = retryMsg;
              (task as any).usage_json = buildUsageJson('provider_quota_retryable');
              await this.taskQueueRepository.update(task);
              await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'response', retryMsg, groupId, { currentRequestEventId }).catch(() => {});
              const prevTimer = this.quotaRequeueTimers.get(task.id);
              if (prevTimer) clearTimeout(prevTimer);
              const timer = setTimeout(async () => {
                this.quotaRequeueTimers.delete(task.id);
                try {
                  const fresh = await this.taskQueueRepository.get(task.id).catch(() => null);
                  if (fresh && fresh.status === 'HOLD') {
                    fresh.status = 'PENDING' as any;
                    await this.taskQueueRepository.update(fresh);
                    this.handlePendingTask(fresh).catch(console.error);
                  }
                } catch (requeueErr) {
                  console.error(`[AgentRunner] quota requeue failed for task=${task.id}:`, requeueErr);
                }
              }, delayMs);
              timer.unref?.();
              this.quotaRequeueTimers.set(task.id, timer);
              recordRunUsage('provider_quota_retryable');
              this.trace.record({ runId, agentId: agent.id, eventType: 'quota_requeue_scheduled', taskId: task.id, workspaceId, eventData: { attempt: attempt + 1, delayMs, resetAt: quotaInfo.resetAt?.toISOString() ?? null } }).catch(() => {});
              this.trace.close(runId, agent.id, workspaceId, task.id, 'provider_quota_retryable', 'provider_quota', durationMs, true).catch(() => {});
              agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId, taskId: task.id, runId, outcome: 'error', stopReason: 'provider_quota', errorMessage: retryMsg, willRetry: true, aborted: false, durationMs, emittedAt: Date.now() });
              return;
            }
          }
          if (lastStopReason === 'timeout_idle' || lastStopReason === 'doom_loop') {
            agent.current_session_id = null;
            this.systemPromptInjected.delete(agent.id);
            await this.agentRepository.update(agent).catch(() => {});
          }
          const isBudgetExhausted = isToolBudgetExhaustionReason(String(finalErr));
          const failureCodeForCallback = isBudgetExhausted ? 'tool_budget_exhausted' : (lastStopReason || 'prompt_failed');
          const persistedResponse = isBudgetExhausted
            ? turnProgress.buildCheckpoint(String(finalErr), toolCallsUnique, maxToolCallsPerTurn)
            : `⚠️ Error de ejecución: ${String(finalErr).slice(0, 600)}`;
          task.status = 'HOLD' as any;
          (task as any).response = persistedResponse;
          (task as any).usage_json = buildUsageJson(failureCodeForCallback);
          await this.taskQueueRepository.update(task);
          await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'response', persistedResponse, groupId, { currentRequestEventId }).catch(() => {});
          await notifyDelegatorOnFailure(failureCodeForCallback, persistedResponse);
          recordRunUsage(isBudgetExhausted ? 'tool_budget_exhausted' : 'error');
          this.trace.error(runId, agent.id, workspaceId, task.id, failureCodeForCallback, String(finalErr)).catch(() => {});
          this.trace.close(runId, agent.id, workspaceId, task.id, isBudgetExhausted ? 'tool_budget_exhausted' : 'error', lastStopReason || undefined, durationMs, false).catch(() => {});
          agentEventEmitter.emit('agent:run:error', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: failureCodeForCallback, message: finalErr, emittedAt: Date.now() });
          agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId, taskId: task.id, runId, outcome: 'error', stopReason: lastStopReason, errorMessage: finalErr, willRetry: false, aborted: false, durationMs, emittedAt: Date.now() });
          return;
        }
        this.quotaRequeueAttempts.delete(task.id);
        const pendingQuotaTimer = this.quotaRequeueTimers.get(task.id);
        if (pendingQuotaTimer) {
          clearTimeout(pendingQuotaTimer);
          this.quotaRequeueTimers.delete(task.id);
        }

        const sessionFile = (session as any).sessionManager?.getSessionFile?.() ?? agent.current_session_id;
        const lengthNoAction = lastStopReason === 'length' && !text && !delegatedThisRun;
        const phantomDelegationExhausted = !lengthNoAction && !delegatedThisRun && isPhantomDelegationNarration({
          role: (agent as any).role,
          profile: (agent as any).profile,
          toolCallsTotal,
          delegatedThisRun,
          finalText: text,
          alreadyNudged: false,
        });
        if (lengthNoAction || phantomDelegationExhausted) {
          const reasonCode = lengthNoAction ? 'output_length_no_action' : 'phantom_delegation_exhausted';
          // exhausted output or narrated delegation without calling any delegation tool even after nudge: don't pretend success, don't poison memory
          const msg = lengthNoAction
            ? '⚠️ El turno se cortó por límite de longitud sin completar acción ni respuesta (posible bucle de razonamiento). Tarea en espera para reintento; considera limpiar/reiniciar la sesión del agente si persiste.'
            : '⚠️ El orquestador narró una delegación en texto plano sin ejecutar ninguna tool de delegación tras el nudge automático. Tarea en espera (HOLD) para reintento.';
          task.status = 'HOLD' as any;
          (task as any).response = msg;
          (task as any).usage_json = buildUsageJson(reasonCode);
          await this.taskQueueRepository.update(task);
          await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'response', msg, groupId, { currentRequestEventId }).catch(() => {});
          await notifyDelegatorOnFailure(reasonCode, msg);
          recordRunUsage(reasonCode);
          this.trace.error(runId, agent.id, workspaceId, task.id, lengthNoAction ? 'output_length_exhausted_no_action' : 'phantom_delegation_exhausted', JSON.stringify({ stopReason: lastStopReason, delegatedThisRun, toolCallsTotal, nudged: retryNudged })).catch(() => {});
          this.trace.close(runId, agent.id, workspaceId, task.id, reasonCode, lastStopReason || undefined, durationMs, false).catch(() => {});
          agentEventEmitter.emit('agent:run:warning', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: reasonCode, message: lengthNoAction ? 'Exhausted length with no action/response after retry' : 'Orchestrator narrated delegation without tool calls after nudge', emittedAt: Date.now() });
          agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId, taskId: task.id, runId, outcome: 'error', stopReason: lastStopReason, errorMessage: reasonCode, willRetry: false, aborted: false, durationMs, emittedAt: Date.now() });
          agent.current_session_id = sessionFile ? String(sessionFile) : agent.current_session_id;
          return;
        }

        const responseText = text || (delegatedThisRun ? '(delegación en curso; sin texto adicional)' : `(no text output, stopReason=${lastStopReason || 'unknown'})`);
        const progressText = delegatedThisRun ? (delegatedProgressSummary || formatDelegationProgressSummary()) : responseText;
        const outcome = text ? 'completed' : (delegatedThisRun ? 'delegated' : 'completed_empty');
        if (!text && !delegatedThisRun) console.warn(`[AgentRunner] empty response task=${task.id} run=${runId} model=${resolved.raw} stopReason=${lastStopReason}`);
        const summaryText = responseText.slice(0, 500);
        await this.agentMemoryRepository.add({ agent_id: agent.id, session_id: String(sessionFile || ''), compacted_summary: summaryText, created_at: new Date() } as any);
        await this.saveChatEvent(workspaceId, agent.id, task, 'OUTBOUND', 'response', responseText, groupId, { currentRequestEventId }).catch(() => {});
        agent.current_session_id = sessionFile ? String(sessionFile) : agent.current_session_id;
        (agent as any).system_prompt_hash = systemPromptHash;
        (agent as any).session_root_task_id = originCtx?.rootTaskId ? Number(originCtx.rootTaskId) : Number(task.id);
        (agent as any).session_turn_count = Number((agent as any).session_turn_count || 0) + 1;
        await this.agentRepository.update(agent).catch(() => {});

        // Save execution usage directly in task
        (task as any).usage_json = JSON.stringify({
          outcome,
          provider: resolved.provider,
          modelId: resolved.modelId,
          tokens: runUsageTotals,
          durationMs,
        });

        task.status = 'COMPLETED' as any;
        (task as any).response = responseText;
        await this.taskQueueRepository.update(task);
        recordRunUsage(outcome);
        this.trace.close(runId, agent.id, workspaceId, task.id, outcome, lastStopReason || undefined, durationMs, false).catch(() => {});
        agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId, taskId: task.id, runId, outcome, stopReason: lastStopReason, willRetry: false, aborted: false, durationMs, emittedAt: Date.now() });
        // Delegation return (progress vs final):
        // - If this turn delegated: send a DELEGATION PROGRESS ack to the immediate sender (wakes them; not final), then wait for callback chain.
        // - If consuming a callback/progress and did NOT delegate further: this is the final synthesis for the branch -> send DELEGATION RESULT (final) to the origin delegator.
        // - If consuming and delegated further: send progress and wait for sub-chain (to origin delegator, never down to leaf sender).
        // - If direct task and did NOT delegate: send DELEGATION RESULT (final) to immediate sender.
        if (task.sender_agent_id && task.sender_agent_id !== 'user') {
          const incomingCallback = isDelegationCallback;
          const resolveOrigin = async (skipIds: Set<number> = new Set()) => {
            let origin: any = null;
            try {
              let cur: any = task;
              const seen = new Set<number>();
              while (cur && cur.parent_task_id && !seen.has(cur.id)) {
                seen.add(cur.id);
                const p = await this.taskQueueRepository.get(cur.parent_task_id);
                if (!p) break;
                const pFlow = (p as any).task_flow || 'direct';
                if (pFlow === 'direct' && p.receiver_agent_id === agent.id && !skipIds.has(p.id)) { origin = p; break; }
                cur = p;
              }
            } catch {}
            return origin;
          };

          // idempotency guard for callback enqueues (avoids duplicates/echo races)
          const recentCallbackKeys = (this as any)._recentCallbackKeys || ((this as any)._recentCallbackKeys = new Map<string, number>());
          const shouldEnqueueCallback = (key: string) => {
            const now = Date.now();
            for (const [k, ts] of recentCallbackKeys) { if (now - ts > 30000) recentCallbackKeys.delete(k); }
            if (recentCallbackKeys.has(key)) return false;
            recentCallbackKeys.set(key, now);
            return true;
          };

          const resolvePlanRefForCallback = async (originTask: any): Promise<number | null> => {
            const direct = (originTask as any)?.plan_ref ?? (task as any)?.plan_ref ?? activePlanRef ?? null;
            if (direct != null) return Number(direct);
            try {
              let cur: any = originTask || task;
              const seen = new Set<number>();
              for (let i = 0; i < 12 && cur; i++) {
                if (cur.plan_ref != null) return Number(cur.plan_ref);
                const pid = cur.parent_task_id ?? null;
                if (!pid || seen.has(Number(pid))) break;
                seen.add(Number(pid));
                cur = await this.taskQueueRepository.get(Number(pid)).catch(() => null);
              }
            } catch {}
            return null;
          };

          if (incomingCallback) {
            this.trace.record({ runId, agentId: agent.id, eventType: 'callback_processed', taskId: task.id, workspaceId, eventData: { depth: (task as any).depth ?? 0, delegatedThisRun, flow: (task as any).task_flow } }).catch(() => {});
            let origin = await resolveOrigin();
            let targetSender = origin?.sender_agent_id || task.sender_agent_id;

            // Anti-echo: a synthesized RESULT must not bounce back to the immediate callback sender (ping-pong). Climb to higher origin; if none, close (response already produced).
            if (!delegatedThisRun && targetSender && targetSender === (task as any).sender_agent_id && (task as any).sender_agent_id !== 'user') {
              const skip = new Set<number>();
              if (origin?.id) skip.add(origin.id);
              const higher = await resolveOrigin(skip);
              if (higher?.sender_agent_id && higher.sender_agent_id !== (task as any).sender_agent_id) {
                origin = higher; targetSender = higher.sender_agent_id;
              } else {
                console.log(`[AgentRunner][${agent.nickname}] Anti-echo: suppressed result bounce to ${task.sender_agent_id} for callback task #${task.id}`);
                targetSender = null;
              }
            }

            // Pop one call-stack frame when returning a result callback to the origin delegator
            const originDepth = Math.max(0, Number((origin as any)?.depth ?? (task as any).depth ?? 0) - 1);
            const originPath = String((origin as any)?.depth_path || (task as any).depth_path || `/root/${agent.nickname}`);

            if (!delegatedThisRun) {
              // final synthesis for this branch -> report to origin delegator
              if (targetSender && targetSender !== 'user') {
                const key = `${workspaceId}|${targetSender}|${origin?.id ?? task.id}|delegation_result|1`;
                if (shouldEnqueueCallback(key)) {
                  const cbPlanRef = await resolvePlanRefForCallback(origin || task);
                  let evidenceMeta: any = null;
                  if (responseText.length > 4000) {
                    try {
                      const evidenceDir = path.join(cwd, '.pi-hive', 'evidence');
                      if (!fs.existsSync(evidenceDir)) fs.mkdirSync(evidenceDir, { recursive: true });
                      const evPath = path.join(evidenceDir, `task-${task.id}.md`);
                      fs.writeFileSync(evPath, responseText, 'utf8');
                      const sha = createHash('sha256').update(responseText).digest('hex');
                      evidenceMeta = { path: evPath, sha256: sha, bytes: responseText.length };
                    } catch {}
                  }
                  const finalResponseText = composeDelegationCallbackBody(responseText, {
                    evidencePath: evidenceMeta?.path ?? null,
                    sha256: evidenceMeta?.sha256 ?? null,
                    extraArtifacts: [...turnProgress.filesWritten],
                  });

                  await this.taskQueueRepository.add({
                    sender_agent_id: agent.id,
                    receiver_agent_id: targetSender,
                    payload: `[DELEGATION RESULT from ${agent.nickname} | state=FINAL | task=#${task.id} | request=#${origin?.id ?? task.id} | origin=#${origin?.id ?? task.id} | parent=#${(task as any).parent_task_id ?? '-'} | depth=${originDepth} | branch=${originPath}/result]\n${finalResponseText}`,
                    status: 'PENDING' as any,
                    parent_task_id: task.id,
                    workspace_id: workspaceId,
                    task_flow: 'delegation_result',
                    depth: originDepth,
                    depth_path: `${originPath}/result`,
                    parent_task_callback: true,
                    callback_final: true,
                    callback_context: selectCallbackInstruction(origin, task),
                    plan_ref: cbPlanRef,
                    root_task_id: Number((origin as any)?.root_task_id ?? (task as any).root_task_id ?? origin?.id ?? task.id),
                    sequence_no: Number((task as any).sequence_no || 0) + 1,
                    evidence_json: evidenceMeta ? JSON.stringify(evidenceMeta) : null,
                    origin_request_event_id: currentRequestEventId,
                    created_at: new Date(),
                  } as any);
                  this.trace.record({ runId, agentId: agent.id, eventType: 'delegation_result_final_enqueued', taskId: task.id, workspaceId, eventData: { to: targetSender, depth: originDepth, originTaskId: origin?.id ?? null, plan_ref: cbPlanRef } }).catch(() => {});
                }
              } else {
                this.trace.record({ runId, agentId: agent.id, eventType: 'delegation_result_consumed', taskId: task.id, workspaceId, eventData: { returnedTo: targetSender || 'closed' } }).catch(() => {});
              }
            } else {
              // delegated further while consuming; record telemetry only (do not wake origin delegator with an LLM task)
              if (targetSender && targetSender !== 'user') {
                const key = `${workspaceId}|${targetSender}|${origin?.id ?? task.id}|delegation_progress|0`;
                if (shouldEnqueueCallback(key)) {
                  const cbPlanRef = await resolvePlanRefForCallback(origin || task);
                  this.trace.record({
                    runId,
                    agentId: agent.id,
                    eventType: 'delegation_progress_emitted',
                    taskId: task.id,
                    workspaceId,
                    eventData: { to: targetSender, depth: originDepth, plan_ref: cbPlanRef, summary: progressText.slice(0, 400) },
                  }).catch(() => {});
                }
              }
              this.trace.record({ runId, agentId: agent.id, eventType: 'delegation_waiting_subchain', taskId: task.id, workspaceId, eventData: { depth: (task as any).depth ?? 0 } }).catch(() => {});
            }
          } else {
            // Pop one call-stack frame when returning a direct result callback to the delegator
            const cbDepth = Math.max(0, parentDepth - 1);
            if (!delegatedThisRun) {
              const key = `${workspaceId}|${task.sender_agent_id}|${task.id}|delegation_result|1|direct`;
              if (shouldEnqueueCallback(key)) {
                const cbPlanRef = await resolvePlanRefForCallback(task);
                let directEvidenceMeta: any = null;
                if (responseText.length > 4000) {
                  try {
                    const evidenceDir = path.join(cwd, '.pi-hive', 'evidence');
                    if (!fs.existsSync(evidenceDir)) fs.mkdirSync(evidenceDir, { recursive: true });
                    const evPath = path.join(evidenceDir, `task-${task.id}.md`);
                    fs.writeFileSync(evPath, responseText, 'utf8');
                    const sha = createHash('sha256').update(responseText).digest('hex');
                    directEvidenceMeta = { path: evPath, sha256: sha, bytes: responseText.length };
                  } catch {}
                }
                const finalDirectResponse = composeDelegationCallbackBody(responseText, {
                  evidencePath: directEvidenceMeta?.path ?? null,
                  sha256: directEvidenceMeta?.sha256 ?? null,
                  extraArtifacts: [...turnProgress.filesWritten],
                });

                let directCallbackPayload = `[DELEGATION RESULT from ${agent.nickname} | state=FINAL | task=#${task.id} | request=#${task.id} | origin=#${task.id} | parent=#${(task as any).parent_task_id ?? '-'} | depth=${cbDepth} | branch=${parentDepthPath}/result]\n${finalDirectResponse}`;
                let skipDirectCallbackForFanIn = false;
                if (agent.is_ephemeral && (task as any).parent_task_id) {
                  const fanIn = ephemeralFanInCoordinator.recordOutcome(Number((task as any).parent_task_id), {
                    childTaskId: Number(task.id),
                    agentNickname: agent.nickname,
                    status: 'COMPLETED',
                    summary: finalDirectResponse,
                  });
                  if (fanIn.batched && !fanIn.ready) {
                    skipDirectCallbackForFanIn = true;
                    this.trace.record({ runId, agentId: agent.id, eventType: 'ephemeral_fanin_buffered', taskId: task.id, workspaceId, eventData: { parentTaskId: (task as any).parent_task_id, status: 'COMPLETED', completed: fanIn.completedCount, failed: fanIn.failedCount, total: fanIn.total } }).catch(() => {});
                  } else if (fanIn.batched && fanIn.consolidatedPayload) {
                    directCallbackPayload = fanIn.consolidatedPayload;
                  }
                }

                if (!skipDirectCallbackForFanIn) {
                  await this.taskQueueRepository.add({
                    sender_agent_id: agent.id,
                    receiver_agent_id: task.sender_agent_id,
                    payload: directCallbackPayload,
                    status: 'PENDING' as any,
                    parent_task_id: task.id,
                    workspace_id: workspaceId,
                    task_flow: 'delegation_result',
                    depth: cbDepth,
                    depth_path: `${parentDepthPath}/result`,
                    parent_task_callback: true,
                    callback_final: true,
                    callback_context: (task as any).callback_context ?? task.payload,
                    plan_ref: cbPlanRef,
                    root_task_id: Number((task as any).root_task_id ?? task.id),
                    sequence_no: Number((task as any).sequence_no || 0) + 1,
                    evidence_json: directEvidenceMeta ? JSON.stringify(directEvidenceMeta) : null,
                    origin_request_event_id: currentRequestEventId,
                    created_at: new Date(),
                  } as any);
                  this.trace.record({ runId, agentId: agent.id, eventType: 'delegation_result_final_enqueued', taskId: task.id, workspaceId, eventData: { to: task.sender_agent_id, depth: cbDepth, plan_ref: cbPlanRef } }).catch(() => {});
                }
                if (agent.is_ephemeral) shouldArchiveEphemeral = true;
              }
            } else {
              // delegated during this turn: record telemetry only (do not wake delegator with an LLM task)
              const key = `${workspaceId}|${task.sender_agent_id}|${task.id}|delegation_progress|0|direct`;
              if (shouldEnqueueCallback(key)) {
                const cbPlanRef = await resolvePlanRefForCallback(task);
                this.trace.record({
                  runId,
                  agentId: agent.id,
                  eventType: 'delegation_progress_emitted',
                  taskId: task.id,
                  workspaceId,
                  eventData: { to: task.sender_agent_id, depth: cbDepth, plan_ref: cbPlanRef, summary: progressText.slice(0, 400) },
                }).catch(() => {});
              }
            }
          }
        }
        // When CHIEF finishes a root request / final callback without delegating further,
        // cancel any stale/orphaned subtasks of that root and archive completed ephemeral workers (preserving traces for audit).
        if (agent.role === 'CHIEF' && !delegatedThisRun && workspaceId) {
          const closedRootId = Number((task as any).root_task_id ?? task.id);
          this.cascadeCancelRootSubtasks(workspaceId, closedRootId, task.id).catch(() => {});
          this.cleanupWorkspaceEphemerals(workspaceId).catch(() => {});
        }
      });
    } catch (error: any) {
      console.error(`Error running agent ${agent.id}:`, error);
      this.activeSessions.delete(agent.id);
      task.status = 'HOLD' as any;
      (task as any).response = `⚠️ Runner error: ${String(error?.message || error).slice(0, 400)}`;
      try { await this.taskQueueRepository.update(task); } catch {}
      this.trace.error(runId, agent.id, workspaceId, task.id, 'runner_error', String(error?.message || error)).catch(() => {});
      this.trace.close(runId, agent.id, workspaceId, task.id, 'error', undefined, undefined, false).catch(() => {});
      agentEventEmitter.emit('agent:run:error', { agentId: agent.id, workspaceId, taskId: task.id, runId, code: 'runner_error', message: String(error?.message || error), emittedAt: Date.now() });
      agentEventEmitter.emit('agent:run:finished', { agentId: agent.id, workspaceId, taskId: task.id, runId, outcome: 'error', errorMessage: String(error?.message || error), willRetry: false, aborted: false, emittedAt: Date.now() });
    } finally {
      if (task?.id != null) taskLastActivityMap.delete(task.id);
      this.runAborters.delete(agent.id);
      // AgentRunner owns a short-lived SDK session per task. Shut down extension
      // handlers even when prompt setup or execution fails, then release listeners.
      try {
        const session = sessionForToolLoopAbort;
        if (session) {
          const extensionRunner = (session as any).extensionRunner;
          if (extensionSessionStarted && extensionRunner?.hasHandlers?.('session_shutdown')) {
            await extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
          }
          session.dispose?.();
        }
      } catch (e) {
        console.warn('[AgentRunner] failed to close Pi session extensions', e);
      }
      this.currentTaskByAgent.delete(agent.id);
      const a = await this.agentRepository.get(agent.id).catch(() => null);
      if (a) {
        a.status = AgentStatus.IDLE;
        if (a.is_ephemeral && !a.archived_at && shouldArchiveEphemeral) {
          a.archived_at = new Date();
        }
        await this.agentRepository.update(a).catch(() => {});
      }
      this.emitStatus(agent.id, 'IDLE', workspaceId, task.id, runId, 'idle');
      this.emitQueueState(agent.id, workspaceId);
    }
  }

  private resolveSessionManager(agent: IAgent, cwd: string): { sessionManager: SessionManager; isResumed: boolean } {
    const sessionPath = agent.current_session_id;
    if (sessionPath && typeof sessionPath === 'string' && fs.existsSync(sessionPath)) {
      try { return { sessionManager: SessionManager.open(sessionPath), isResumed: true }; } catch (e) { console.warn(`[AgentRunner] open session failed for ${agent.id}`, e); }
    }
    const sessionDir = path.join(process.cwd(), 'data', 'sessions', agent.workspace_id || 'default', agent.id);
    try { fs.mkdirSync(sessionDir, { recursive: true }); } catch {}
    return { sessionManager: SessionManager.create(cwd, sessionDir), isResumed: false };
  }

  private removeAgentSessionFiles(workspaceId: string | null | undefined, agentId: string, currentSessionId?: string | null): void {
    const sessionsRoot = path.resolve(process.cwd(), 'data', 'sessions');
    const agentSessionDir = path.join(sessionsRoot, workspaceId || 'default', agentId);
    try { fs.rmSync(agentSessionDir, { recursive: true, force: true }); } catch (e) { console.warn('[AgentRunner] removeAgentSessionFiles dir failed', agentSessionDir, e); }
    if (currentSessionId && typeof currentSessionId === 'string') {
      try {
        const resolved = path.resolve(currentSessionId);
        if (resolved.startsWith(sessionsRoot + path.sep) && fs.existsSync(resolved)) {
          fs.rmSync(resolved, { force: true });
        }
      } catch {}
    }
  }

  private removeWorkspaceSessionFiles(workspaceId: string): void {
    const sessionsRoot = path.resolve(process.cwd(), 'data', 'sessions');
    const wsSessionDir = path.join(sessionsRoot, workspaceId);
    try { fs.rmSync(wsSessionDir, { recursive: true, force: true }); } catch (e) { console.warn('[AgentRunner] removeWorkspaceSessionFiles failed', wsSessionDir, e); }
  }

  private async dropAgentInMemoryState(agentId: string, reason = 'session_clear'): Promise<void> {
    const aborter = this.runAborters.get(agentId);
    if (aborter) { try { aborter.resolve(reason); } catch {} }
    const live = this.activeSessions.get(agentId);
    if (live) {
      try { if (typeof (live as any).abort === 'function') await (live as any).abort().catch(() => {}); } catch {}
      try { if (typeof (live as any).dispose === 'function') (live as any).dispose(); } catch {}
    }
    this.activeSessions.delete(agentId);
    this.systemPromptInjected.delete(agentId);
    this.systemPromptHashByAgent.delete(agentId);
    this.currentTaskByAgent.delete(agentId);
    this.pendingByAgent.delete(agentId);
    this.processingAgents.delete(agentId);
  }

  private async archiveAgentSessionHistory(agent: IAgent, eventType: 'SESSION_CLEARED' | 'WORKSPACE_RESET'): Promise<void> {
    if (!agent.workspace_id) return;
    const events = await AgentChatEventEntity.findAll({
      where: { workspace_id: agent.workspace_id, agent_id: agent.id } as any,
      order: [['id', 'ASC']],
    }).catch(() => [] as any[]);
    const taskWhere = {
      workspace_id: agent.workspace_id,
      [Op.or]: [{ receiver_agent_id: agent.id }, { sender_agent_id: agent.id }],
    } as any;
    const tasks = await TaskQueueEntity.findAll({
      where: taskWhere,
      order: [['id', 'ASC']],
    }).catch(() => [] as any[]);
    const details = {
      transcript: (events as any[]).map((e: any) => ({
        id: e.id, kind: e.kind, direction: e.direction, content: e.content, task_id: e.task_id, created_at: e.created_at,
      })),
      tasks: (tasks as any[]).map((t: any) => ({
        id: t.id, sender_agent_id: t.sender_agent_id, receiver_agent_id: t.receiver_agent_id, payload: t.payload, status: t.status, response: t.response, parent_task_id: t.parent_task_id, created_at: t.created_at,
      })),
    };
    await AgentSessionHistoryEntity.create({
      workspace_id: agent.workspace_id,
      agent_id: agent.id,
      session_id: agent.current_session_id,
      event_type: eventType,
      summary: `Chat/sesión archivada (${(events as any[]).length} eventos) — ${agent.nickname}`,
      details: JSON.stringify(details),
      created_at: new Date(),
    } as any).catch((e) => console.warn('[AgentRunner] archiveAgentSessionHistory failed', e));
  }

  private async reinjectPostClearSystemPrompt(agent: IAgent): Promise<void> {
    if (!agent.workspace_id || (agent as any).archived_at) return;
    try {
      const team = await this.identityResolverService.getAvailableAgents(agent.workspace_id);
      const sp = await this.promptBuilder.buildSystem({ agent, team } as any);
      if (String(sp || '').trim()) {
        // sp already includes agent additional_instruction (PromptBuilder.buildSystem); do not append it again.
        const ctx = `[SYSTEM CONTEXT · injected by Pi-Hive (post-clear)]\nEres ${agent.nickname} (id=${agent.id}, rol=${agent.role}, workspace=${agent.workspace_id}).\n\n${sp}`;
        await AgentChatEventEntity.create({
          workspace_id: agent.workspace_id,
          agent_id: agent.id,
          task_id: null,
          parent_task_id: null,
          request_id: null,
          request_parent_id: null,
          direction: 'OUTBOUND',
          kind: 'system_prompt',
          content: ctx,
          collapsible_group_id: `system-${agent.id}-${Date.now()}`,
          created_at: new Date(),
        } as any);
        this.systemPromptHashByAgent.set(agent.id, createHash('sha1').update(String(sp)).digest('hex'));
      }
    } catch (e) {
      console.warn('[AgentRunner] reinjectPostClearSystemPrompt failed', agent.id, e);
    }
  }

  private async resetAgentSessionRecord(agent: IAgent): Promise<void> {
    await this.agentRepository.update({
      ...agent,
      status: AgentStatus.IDLE,
      current_session_id: null,
      session_root_task_id: null,
      session_turn_count: 0,
      system_prompt_hash: null,
    } as any);
  }

  async clearAgentSession(agentId: string): Promise<void> {
    const agent = await this.agentRepository.get(agentId);
    if (!agent) return;

    // Drop live/in-memory session and runner state so cleared agents never reuse old context/tools/prompts
    await this.dropAgentInMemoryState(agentId, 'session_clear');

    if (agent.workspace_id) {
      await this.archiveAgentSessionHistory(agent, 'SESSION_CLEARED');
      const taskWhere = {
        workspace_id: agent.workspace_id,
        [Op.or]: [{ receiver_agent_id: agent.id }, { sender_agent_id: agent.id }],
      } as any;
      await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', taskWhere);
      await deleteSelfReferencedSafely(AgentChatEventEntity, 'request_id', { agent_id: agent.id });
    } else {
      await deleteSelfReferencedSafely(AgentChatEventEntity, 'request_id', { agent_id: agent.id });
    }

    this.removeAgentSessionFiles(agent.workspace_id, agent.id, agent.current_session_id);
    await this.reinjectPostClearSystemPrompt(agent);

    this.systemPromptInjected.add(agentId); // mark post-clear context as injected; next run starts fresh session (no current_session_id)
    await this.resetAgentSessionRecord(agent);
    this.emitStatus(agentId, 'IDLE', (agent as any).workspace_id, null, null, 'session_clear');
    this.emitQueueState(agentId, (agent as any).workspace_id);
    agentEventEmitter.emit('agent:transcript:cleared', { agentId, workspaceId: agent.workspace_id });
  }

  async compactAgentSession(agentId: string, eventType: 'COMPACTION_SUMMARY' | 'SESSION_CLEARED' | 'WORKSPACE_RESET' = 'COMPACTION_SUMMARY'): Promise<void> {
    const session = this.activeSessions.get(agentId);
    if (session && typeof (session as any).compact === 'function') {
      try { await (session as any).compact('Preserva: identidad (nickname/rol/workspace), contexto multiagente, decisiones clave, delegaciones y estado de tareas. Sé conciso.'); } catch (e) { console.warn('[AgentRunner] compact failed', e); }
      try { await this.refreshSystemPrompt(agentId); } catch {}
    }
    const agent = await this.agentRepository.get(agentId);
    if (agent?.workspace_id) {
      await AgentSessionHistoryEntity.create({ workspace_id: agent.workspace_id, agent_id: agent.id, session_id: agent.current_session_id, event_type: eventType, summary: `Compaction requested (${eventType}) for ${agent.nickname}`, details: null, created_at: new Date() } as any).catch(() => {});
    }
  }

  // Self-referencing request tracing:
  // - kind='request': creates the request node; request_id points to the originating request event (origin_request_event_id), null for roots.
  //   Returns the created event id so it becomes the parent for all events of this request.
  // - other kinds: children of this request; request_id points to the request event id (currentRequestEventId).
  private async saveChatEvent(
    workspaceId: string,
    agentId: string,
    task: ITaskQueue,
    direction: 'INBOUND' | 'OUTBOUND',
    kind: string,
    content: string,
    groupId: string,
    opts?: { currentRequestEventId?: number | null },
  ): Promise<number | null> {
    try {
      let parentRequestId: number | null = null;
      if (kind === 'request') {
        const origin = (task as any).origin_request_event_id;
        parentRequestId = origin != null && Number.isFinite(Number(origin)) ? Number(origin) : null;
      } else {
        const cur = opts?.currentRequestEventId;
        parentRequestId = cur != null && Number.isFinite(Number(cur)) ? Number(cur) : null;
      }
      const created = await AgentChatEventEntity.create({
        workspace_id: workspaceId,
        agent_id: agentId,
        task_id: task?.id ?? null,
        parent_task_id: task?.parent_task_id ?? null,
        request_id: parentRequestId,
        direction,
        kind,
        content,
        collapsible_group_id: groupId,
        created_at: new Date(),
      } as any);
      return created?.id != null ? Number(created.id) : null;
    } catch {
      return null;
    }
  }

  async refreshWorkspaceSystemPrompts(workspaceId: string): Promise<void> {
    if (!workspaceId) return;
    try {
      const all = await this.agentRepository.getAll();
      const wsAgents = all.filter((a: any) => a.workspace_id === workspaceId && !a.archived_at);
      for (const a of wsAgents) {
        try { await this.refreshSystemPrompt(a.id); } catch {}
      }
    } catch (e) { console.warn('[AgentRunner] refreshWorkspaceSystemPrompts failed', e); }
  }

  async cancelTaskById(taskId: number, reason = 'api_stop'): Promise<{ ok: boolean; status: string; stoppedAgentId?: string }> {
    const task = await this.taskQueueRepository.get(taskId);
    if (!task) return { ok: false, status: 'not_found' };
    const agentId = task.receiver_agent_id;
    let stoppedAgentId: string | undefined;
    if (agentId && this.currentTaskByAgent.get(agentId) === taskId) {
      await this.stopAgent(agentId, { reason, notifySender: false }).catch(() => {});
      stoppedAgentId = agentId;
    } else if (task.status === 'PENDING' || task.status === 'PROCESSING') {
      task.status = 'STOPPED' as any;
      (task as any).response = `⏹️ Tarea #${taskId} cancelada (${reason}).`;
      await this.taskQueueRepository.update(task);
      if (agentId) {
        const q = this.pendingByAgent.get(agentId) || [];
        this.pendingByAgent.set(agentId, q.filter((t) => Number(t.id) !== Number(taskId)));
      }
    }
    return { ok: true, status: 'STOPPED', stoppedAgentId };
  }

  async cascadeCancelRootSubtasks(workspaceId: string, rootTaskId: number, excludeTaskId?: number): Promise<{ cancelled: number }> {
    let cancelled = 0;
    try {
      const all = await this.taskQueueRepository.getAll();
      const activeSubtasks = all.filter((t: any) => {
        if (t.workspace_id !== workspaceId) return false;
        if (excludeTaskId && Number(t.id) === Number(excludeTaskId)) return false;
        if (t.status !== 'PENDING' && t.status !== 'PROCESSING') return false;
        const matchesRoot = Number(t.root_task_id) === Number(rootTaskId) || Number(t.parent_task_id) === Number(rootTaskId);
        const isOrphanDirectToWorker = t.sender_agent_id === 'user' && t.root_task_id == null && t.receiver_agent_id && !String(t.receiver_agent_id).startsWith('chief-');
        return matchesRoot || isOrphanDirectToWorker;
      });
      for (const st of activeSubtasks) {
        await this.cancelTaskById(Number(st.id), `root_closed:#${rootTaskId}`).catch(() => {});
        cancelled++;
      }
      if (cancelled > 0) {
        console.log(`[AgentRunner] cascadeCancelRootSubtasks workspace=${workspaceId} root=#${rootTaskId} cancelled=${cancelled}`);
      }
    } catch (e) {
      console.warn('[AgentRunner] cascadeCancelRootSubtasks failed', e);
    }
    return { cancelled };
  }

  async cleanupWorkspaceEphemerals(workspaceId: string): Promise<{ ok: boolean; archived: number; skippedBusy: number }> {
    let archived = 0;
    let skippedBusy = 0;
    try {
      const agents = await this.agentRepository.getAll();
      const ephemerals = agents.filter(
        (a: any) => a.workspace_id === workspaceId && a.is_ephemeral === true && !a.archived_at,
      );
      const now = new Date();
      for (const a of ephemerals) {
        const busy = this.processingAgents.has(a.id) || this.currentTaskByAgent.has(a.id) || a.status === AgentStatus.WORKING;
        if (busy) {
          skippedBusy++;
          continue;
        }
        (a as any).archived_at = now;
        a.status = AgentStatus.IDLE;
        await this.agentRepository.update(a);
        archived++;
      }
      if (archived > 0) {
        console.log(`[AgentRunner] cleanupWorkspaceEphemerals workspace=${workspaceId} archived=${archived} skippedBusy=${skippedBusy}`);
      }
    } catch (e) {
      console.warn('[AgentRunner] cleanupWorkspaceEphemerals failed', e);
    }
    return { ok: true, archived, skippedBusy };
  }

  async stopWorkspaceAgents(workspaceId: string): Promise<{ ok: boolean; stopped: number }> {
    const agents = await this.agentRepository.getAll();
    const wsAgents = agents.filter((a: any) => a.workspace_id === workspaceId && !(a as any).archived_at);
    let stopped = 0;
    for (const a of wsAgents) {
      const busy = this.processingAgents.has(a.id) || this.currentTaskByAgent.has(a.id) || a.status === 'WORKING';
      if (busy) { await this.stopAgent(a.id, { reason: 'workspace_stop_all', notifySender: false }).catch(() => {}); stopped++; }
    }
    return { ok: true, stopped };
  }

  async clearWorkspaceSessions(workspaceId: string): Promise<{ ok: boolean; cleared: number; ephemeralRemoved: number; busy?: string[] }> {
    const agents = await this.agentRepository.getAll();
    const wsAgents = agents.filter((a: any) => a.workspace_id === workspaceId);
    const busy = wsAgents
      .filter((a) => this.processingAgents.has(a.id) || this.currentTaskByAgent.has(a.id) || a.status === AgentStatus.WORKING)
      .map((a) => a.nickname || a.id);
    if (busy.length) return { ok: false, cleared: 0, ephemeralRemoved: 0, busy };

    const ephemeralAgents = wsAgents.filter((a: any) => Boolean(a.is_ephemeral));
    const persistentAgents = wsAgents.filter((a: any) => !a.is_ephemeral);
    const activePersistent = persistentAgents
      .filter((a: any) => !a.archived_at)
      .sort((a: any, b: any) => (a.role === 'CHIEF' ? 0 : 1) - (b.role === 'CHIEF' ? 0 : 1) || String(a.nickname || a.id).localeCompare(String(b.nickname || b.id)));
    const archivedPersistent = persistentAgents.filter((a: any) => Boolean(a.archived_at));

    for (const a of wsAgents) {
      await this.dropAgentInMemoryState(a.id, 'workspace_clear');
    }

    for (const a of activePersistent) {
      await this.archiveAgentSessionHistory(a, 'WORKSPACE_RESET');
    }

    const wsAgentIds = wsAgents.map((a) => a.id).filter(Boolean);
    const taskClauses: any[] = [{ workspace_id: workspaceId }];
    if (wsAgentIds.length > 0) {
      taskClauses.push({ workspace_id: null, sender_agent_id: { [Op.in]: wsAgentIds } });
      taskClauses.push({ workspace_id: null, receiver_agent_id: { [Op.in]: wsAgentIds } });
    }
    await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', { [Op.or]: taskClauses });

    const chatClauses: any[] = [{ workspace_id: workspaceId }];
    if (wsAgentIds.length > 0) {
      chatClauses.push({ agent_id: { [Op.in]: wsAgentIds } });
    }
    await deleteSelfReferencedSafely(AgentChatEventEntity, 'request_id', { [Op.or]: chatClauses });

    await DelegationPlanEntity.update(
      { state: 'aborted' } as any,
      { where: { workspace_id: workspaceId, state: 'active' } as any },
    ).catch((e) => console.warn('[AgentRunner] abort delegation plans failed', e));

    this.removeWorkspaceSessionFiles(workspaceId);

    if (ephemeralAgents.length > 0) {
      await AgentEntity.destroy({ where: { workspace_id: workspaceId, is_ephemeral: true } as any });
    }

    for (const a of archivedPersistent) {
      await this.resetAgentSessionRecord(a);
    }

    for (const a of activePersistent) {
      await this.reinjectPostClearSystemPrompt(a);
      this.systemPromptInjected.add(a.id);
      await this.resetAgentSessionRecord(a);
      this.emitStatus(a.id, AgentStatus.IDLE, workspaceId, null, null, 'session_clear');
      this.emitQueueState(a.id, workspaceId);
      agentEventEmitter.emit('agent:transcript:cleared', { agentId: a.id, workspaceId });
    }

    agentEventEmitter.emit('tasks:cleared', { workspaceId });
    return { ok: true, cleared: activePersistent.length, ephemeralRemoved: ephemeralAgents.length };
  }
}
