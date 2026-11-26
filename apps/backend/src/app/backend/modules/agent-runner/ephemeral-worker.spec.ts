import { AgentRole } from '../agent/domain/models/agent-role.enum.js';
import { AgentStatus } from '../agent/domain/models/agent-status.enum.js';
import type { IAgent } from '../agent/domain/models/agent.interface.js';
import type { ITaskQueue } from '../task-queue/domain/models/task-queue.interface.js';
import { allowedToolsForTaskFlow, buildActiveRootGoalBlock } from './delegation-runtime-policy.js';
import {
  buildEphemeralAdditionalInstruction,
  DEFAULT_EPHEMERAL_DISCIPLINE,
  EphemeralFanInCoordinator,
  resolveEphemeralModelConfig,
  spawnEphemeralWorker,
} from './ephemeral-worker.js';
import { normalizeToolList, normalizeToolName, shouldEnforceAcpIsolation } from './tool-normalization.js';

describe('spawn_ephemeral_worker', () => {
  const callerAgent: IAgent = {
    id: 'agent-orch-1',
    name: 'Orchestrator',
    nickname: 'Orch',
    role: AgentRole.WORKER,
    status: AgentStatus.WORKING,
    current_session_id: null,
    task_state: { model: 'anthropic/claude-sonnet-4-5', thinkingLevel: 'high' },
    workspace_id: 'ws-alpha',
    additional_instruction: null,
    color: '#00ff00',
    inject_context: true,
    coordination_profile: 'ORCHESTRATOR',
    thinkingLevel: 'high',
    archived_at: null,
  };

  const parentTask: ITaskQueue = {
    id: 42,
    sender_agent_id: 'user',
    receiver_agent_id: 'agent-orch-1',
    payload: 'Audit and refactor the module',
    status: 'PROCESSING' as any,
    parent_task_id: null,
    workspace_id: 'ws-alpha',
    depth: 1,
    sequence_no: 3,
    created_at: new Date('2026-01-01T00:00:00Z'),
  } as any;

  it('inherits caller provider, model and thinking_level by default and enqueues task properly', async () => {
    const addedAgents: IAgent[] = [];
    const addedTasks: any[] = [];
    const fixedNow = new Date('2026-01-01T10:00:00Z');

    const result = await spawnEphemeralWorker(
      {
        name: 'CodeReviewer',
        instruction: 'Review file X for edge cases.',
        system_prompt: 'You are a strict reviewer.',
      },
      {
        callerAgent,
        parentTask,
        workspaceId: 'ws-alpha',
        rootTaskId: 42,
        parentDepth: 1,
        parentDepthPath: '/root/Orch',
        planRef: 7,
        originRequestEventId: 99,
        agentRepository: {
          add: async (a: IAgent) => {
            addedAgents.push(a);
            return a;
          },
        },
        taskQueueRepository: {
          add: async (t: any) => {
            const saved = { ...t, id: 101 };
            addedTasks.push(saved);
            return saved;
          },
        },
        now: fixedNow,
      },
    );

    expect(addedAgents).toHaveLength(1);
    const created = addedAgents[0];
    expect(created.is_ephemeral).toBe(true);
    expect(created.parent_agent_id).toBe('agent-orch-1');
    expect(created.workspace_id).toBe('ws-alpha');
    expect(created.session_policy).toBe('per_task');
    expect(created.archived_at).toBeNull();
    expect(created.additional_instruction).toContain('DISCIPLINA DE WORKER EFÍMERO');
    expect(created.additional_instruction).toContain('You are a strict reviewer.');
    expect(created.ephemeral_ttl_at).toEqual(new Date(fixedNow.getTime() + 2 * 60 * 60 * 1000));
    expect((created.task_state as any)?.model).toBe('anthropic/claude-sonnet-4-5');
    expect(created.thinkingLevel).toBe('high');
    expect((created.task_state as any)?.thinkingLevel).toBe('high');
    expect(result.resolvedModel).toBe('anthropic/claude-sonnet-4-5');
    expect(result.resolvedThinkingLevel).toBe('high');

    expect(addedTasks).toHaveLength(1);
    const enqueued = addedTasks[0];
    expect(enqueued.workspace_id).toBe('ws-alpha');
    expect(enqueued.sender_agent_id).toBe('agent-orch-1');
    expect(enqueued.receiver_agent_id).toBe(created.id);
    expect(enqueued.parent_task_id).toBe(42);
    expect(enqueued.root_task_id).toBe(42);
    expect(enqueued.depth).toBe(2);
    expect(enqueued.task_flow).toBe('direct');
    expect(enqueued.plan_ref).toBe(7);
    expect(enqueued.payload).toContain('Review file X for edge cases.');
  });

  it('supports overriding provider, model and thinking_level (e.g. economical models)', async () => {
    const addedAgents: IAgent[] = [];

    const result = await spawnEphemeralWorker(
      {
        name: 'FastLinter',
        instruction: 'Check formatting.',
        provider: 'deepseek',
        model: 'deepseek-chat',
        thinking_level: 'low',
        allowed_tools: ['read', 'grep'],
      },
      {
        callerAgent,
        parentTask,
        workspaceId: 'ws-alpha',
        rootTaskId: 42,
        parentDepth: 1,
        parentDepthPath: '/root/Orch',
        planRef: null,
        agentRepository: {
          add: async (a: IAgent) => {
            addedAgents.push(a);
            return a;
          },
        },
        taskQueueRepository: {
          add: async (t: any) => ({ ...t, id: 102 }),
        },
      },
    );

    expect(result.resolvedModel).toBe('deepseek/deepseek-chat');
    expect(result.resolvedThinkingLevel).toBe('low');
    expect((addedAgents[0].task_state as any)?.model).toBe('deepseek/deepseek-chat');
    expect(addedAgents[0].thinkingLevel).toBe('low');
    expect(addedAgents[0].allowed_tools).toEqual(['read', 'grep']);

    // Also verify model-only override inherits caller provider, and combined provider/modelId works
    expect(resolveEphemeralModelConfig(callerAgent, { model: 'claude-haiku-4-5' })).toEqual({
      model: 'anthropic/claude-haiku-4-5',
      thinkingLevel: 'high',
    });
    expect(resolveEphemeralModelConfig(callerAgent, { model: 'google/gemini-2.5-flash-lite', thinking_level: 'minimal' })).toEqual({
      model: 'google/gemini-2.5-flash-lite',
      thinkingLevel: 'minimal',
    });
  });

  it('exposes spawn_ephemeral_worker to CHIEF, ORCHESTRATOR, DOMAIN_SUPERVISOR and agents with delegate_task in allowed_tools', () => {
    expect(allowedToolsForTaskFlow('direct', 'CHIEF', true, false, { coordination_profile: 'CHIEF' })).toContain('spawn_ephemeral_worker');
    expect(allowedToolsForTaskFlow('direct', 'WORKER', true, false, { coordination_profile: 'ORCHESTRATOR' })).toContain('spawn_ephemeral_worker');
    expect(allowedToolsForTaskFlow('direct', 'WORKER', true, false, { coordination_profile: 'DOMAIN_SUPERVISOR' })).toContain('spawn_ephemeral_worker');
    expect(allowedToolsForTaskFlow('direct', 'WORKER', true, false, { allowed_tools: ['delegate_task', 'plan_delegation'] })).toEqual([
      'delegate_task',
      'plan_delegation',
      'spawn_ephemeral_worker',
    ]);
    expect(allowedToolsForTaskFlow('direct', 'WORKER', true, false, { coordination_profile: 'ATOMIC_WORKER' })).not.toContain('spawn_ephemeral_worker');
  });

  it('keeps additional_instruction byte-for-byte identical across sibling ephemeral workers in the same batch', async () => {
    const addedAgents: IAgent[] = [];
    const sharedSystemPrompt = '  Focus strictly on type safety and unit coverage.  ';
    let nextTaskId = 200;

    const makeCtx = (nowIso: string) => ({
      callerAgent: { ...callerAgent, coordination_profile: 'DOMAIN_SUPERVISOR' as const },
      parentTask,
      workspaceId: 'ws-alpha',
      rootTaskId: 42,
      parentDepth: 1,
      parentDepthPath: '/root/Supervisor',
      planRef: null,
      agentRepository: {
        add: async (a: IAgent) => {
          addedAgents.push(a);
          return a;
        },
      },
      taskQueueRepository: {
        add: async (t: any) => ({ ...t, id: ++nextTaskId }),
      },
      now: new Date(nowIso),
    });

    await spawnEphemeralWorker(
      { name: 'WorkerAlpha', instruction: 'Inspect module A', system_prompt: sharedSystemPrompt },
      makeCtx('2026-01-01T10:00:00.000Z'),
    );
    await spawnEphemeralWorker(
      { name: 'WorkerBeta', instruction: 'Inspect module B', system_prompt: sharedSystemPrompt.trim() },
      makeCtx('2026-01-01T10:05:12.345Z'),
    );

    expect(addedAgents).toHaveLength(2);
    const [first, second] = addedAgents;
    expect(first.additional_instruction).toBe(second.additional_instruction);
    expect(first.additional_instruction).toBe(
      `${DEFAULT_EPHEMERAL_DISCIPLINE}\n\nFocus strictly on type safety and unit coverage.`,
    );
    expect(buildEphemeralAdditionalInstruction('   ')).toBe(DEFAULT_EPHEMERAL_DISCIPLINE);
  });

  it('builds a compact <=600 char [ACTIVE ROOT GOAL] block for coordinator callbacks', () => {
    const longGoal = `[DELEGATION | from=User | to=Chief]\n${'Implement feature X with full validation. '.repeat(25)}`;
    const block = buildActiveRootGoalBlock(42, longGoal);
    expect(block.length).toBeLessThanOrEqual(600);
    expect(block.startsWith('[ACTIVE ROOT GOAL (task=#42)]')).toBe(true);
    expect(block).toContain(
      'Verifica qué partes del objetivo raíz siguen pendientes. Si falta algún paso, delega el siguiente paso AHORA en este turno. Solo responde al usuario final cuando TODOS los pasos estén completos.',
    );
  });

  it('coalesces parallel ephemeral worker outcomes into a single consolidated callback via EphemeralFanInCoordinator', () => {
    const coord = new EphemeralFanInCoordinator();
    coord.register(100, 101);
    coord.register(100, 102);
    coord.register(100, 103);

    const r1 = coord.recordOutcome(100, { childTaskId: 101, agentNickname: 'Worker-A', status: 'COMPLETED', summary: 'Done A' });
    expect(r1.batched).toBe(true);
    expect(r1.ready).toBe(false);

    const r2 = coord.recordOutcome(100, { childTaskId: 102, agentNickname: 'Worker-B', status: 'FAILED', summary: 'Err B' });
    expect(r2.batched).toBe(true);
    expect(r2.ready).toBe(false);

    const r3 = coord.recordOutcome(100, { childTaskId: 103, agentNickname: 'Worker-C', status: 'COMPLETED', summary: 'Done C' });
    expect(r3.batched).toBe(true);
    expect(r3.ready).toBe(true);
    expect(r3.total).toBe(3);
    expect(r3.completedCount).toBe(2);
    expect(r3.failedCount).toBe(1);
    expect(r3.consolidatedPayload).toContain('EPHEMERAL BATCH');
    expect(r3.consolidatedPayload).toContain('Worker-A');
    expect(r3.consolidatedPayload).toContain('Worker-B');
    expect(r3.consolidatedPayload).toContain('Worker-C');
  });

  it('normalizes external/ACP tool aliases in spawn_ephemeral_worker and falls back to atomic execution defaults', async () => {
    const addedAgents: IAgent[] = [];
    const makeRepoCtx = () => ({
      callerAgent,
      parentTask,
      workspaceId: 'ws-alpha',
      rootTaskId: 42,
      parentDepth: 1,
      parentDepthPath: '/root/Orch',
      planRef: null,
      agentRepository: {
        add: async (a: IAgent) => {
          addedAgents.push(a);
          return a;
        },
      },
      taskQueueRepository: {
        add: async (t: any) => ({ ...t, id: 300 + addedAgents.length }),
      },
    });

    await spawnEphemeralWorker(
      {
        name: 'AliasWorker',
        instruction: 'Transform files.',
        allowed_tools: [
          'run_command',
          'shell',
          'exec',
          'execute',
          'view_file',
          'read_file',
          'write_to_file',
          'write_file',
          'replace_file_content',
          'multi_replace_file_content',
          'edit_file',
          'grep_search',
          'find_by_name',
          'list_dir',
        ],
      },
      makeRepoCtx(),
    );

    expect(addedAgents[0].allowed_tools).toEqual(['bash', 'read', 'write', 'edit', 'grep', 'find', 'ls']);

    await spawnEphemeralWorker(
      {
        name: 'DefaultWorker',
        instruction: 'Run default tools.',
        allowed_tools: ['   ', ''],
      },
      makeRepoCtx(),
    );

    expect(addedAgents[1].allowed_tools).toEqual(['bash', 'read', 'edit', 'write', 'grep', 'find', 'ls']);
    expect(normalizeToolName('replace_file_content')).toBe('edit');
    expect(normalizeToolList(['run_command', 'bash', 'view_file'])).toEqual(['bash', 'read']);
    expect(allowedToolsForTaskFlow('direct', 'WORKER', true, false, { allowed_tools: ['run_command', 'view_file'] })).toEqual(['bash', 'read']);
  });

  it('never triggers ACP isolation on ephemeral workers and enforces it only on pure orchestration agents', () => {
    expect(shouldEnforceAcpIsolation({ role: 'WORKER', is_ephemeral: true }, ['run_command', 'view_file'])).toBe(false);
    expect(shouldEnforceAcpIsolation({ role: 'WORKER', is_ephemeral: true }, ['read', 'grep'])).toBe(false);
    expect(shouldEnforceAcpIsolation({ role: 'CHIEF', is_ephemeral: false }, ['delegate_task', 'plan_delegation'])).toBe(true);
    expect(shouldEnforceAcpIsolation({ role: 'WORKER', is_ephemeral: false }, ['read', 'grep', 'delegate_task'])).toBe(true);
    expect(shouldEnforceAcpIsolation({ role: 'WORKER', is_ephemeral: false }, ['run_command', 'view_file', 'delegate_task'])).toBe(false);
  });
});
