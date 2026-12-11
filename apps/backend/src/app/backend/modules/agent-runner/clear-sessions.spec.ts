import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Sequelize } from 'sequelize-typescript';

jest.mock('@earendil-works/pi-coding-agent', () => ({}), { virtual: true });

import { AgentEntity } from '../agent/infra/persistence/sequalize/entities/agent.schema.js';
import { AgentDAO } from '../agent/infra/persistence/sequalize/repositories/agent.dao.js';
import { AgentRepositoryImpl } from '../agent/domain/repositories/impl/agent.repository.js';
import { AgentRole } from '../agent/domain/models/agent-role.enum.js';
import { AgentStatus } from '../agent/domain/models/agent-status.enum.js';
import { TaskQueueEntity } from '../task-queue/infra/persistence/sequalize/entities/task-queue.schema.js';
import { AgentChatEventEntity } from '../chat-transcript/infra/persistence/sequalize/entities/agent-chat-event.schema.js';
import { AgentSessionHistoryEntity } from '../session-history/infra/persistence/sequalize/entities/agent-session-history.schema.js';
import { DelegationPlanEntity } from './infra/persistence/sequalize/entities/delegation-plan.schema.js';
import { AgentRunnerService, agentEventEmitter } from './agent-runner.service.js';
import { WorkspaceController } from '../workspace/infra/http/controllers/workspace.controller.js';

describe('Session clearing (AgentRunnerService + WorkspaceController)', () => {
  let sequelize: Sequelize;
  let tmpRoot: string;
  let cwdSpy: jest.SpyInstance;
  let agentRepo: AgentRepositoryImpl;
  let runner: AgentRunnerService;
  let controller: WorkspaceController;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pihive-clear-test-'));
    cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(tmpRoot);

    sequelize = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
    });
    sequelize.addModels([
      AgentEntity,
      TaskQueueEntity,
      AgentChatEventEntity,
      AgentSessionHistoryEntity,
      DelegationPlanEntity,
    ]);
    await sequelize.sync({ force: true });
    await sequelize.query('PRAGMA foreign_keys = ON;');

    const agentDao = new AgentDAO();
    agentRepo = new AgentRepositoryImpl(agentDao);

    const identityResolverMock = {
      getAvailableAgents: jest.fn(async (wsId: string) =>
        (await agentRepo.getByWorkspace(wsId)).filter((a: any) => !a.archived_at),
      ),
    };
    const promptBuilderMock = {
      buildSystem: jest.fn(async ({ agent }: any) => `Prompt for ${agent.nickname}`),
    };

    runner = new AgentRunnerService(
      agentRepo as any,
      {} as any,
      {} as any,
      {} as any,
      identityResolverMock as any,
      promptBuilderMock as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
    );

    controller = new WorkspaceController(
      { delete: jest.fn(async () => {}) } as any,
      agentRepo as any,
      undefined,
      runner,
    );
  });

  afterEach(async () => {
    cwdSpy.mockRestore();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    await sequelize.close();
  });

  it('clears workspace chat events (with cross-agent FK), tasks, session files, ephemerals, plans, and resets session fields', async () => {
    const wsId = 'ws-clean';
    const chiefSessionFile = path.join(tmpRoot, 'data', 'sessions', wsId, 'chief-1', 's1.jsonl');
    const workerSessionFile = path.join(tmpRoot, 'data', 'sessions', wsId, 'worker-1', 's2.jsonl');
    const ephSessionFile = path.join(tmpRoot, 'data', 'sessions', wsId, 'ephemeral-1', 's3.jsonl');
    const orphanEphFile = path.join(tmpRoot, 'data', 'sessions', wsId, 'ephemeral-gone', 's4.jsonl');
    for (const f of [chiefSessionFile, workerSessionFile, ephSessionFile, orphanEphFile]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, '{"type":"session"}\n');
    }

    await agentRepo.add({
      id: 'chief-1',
      name: 'Chief',
      nickname: 'Chief',
      role: AgentRole.CHIEF,
      status: AgentStatus.IDLE,
      current_session_id: chiefSessionFile,
      task_state: { model: 'openai/gpt-5', thinkingLevel: 'medium' },
      workspace_id: wsId,
      session_root_task_id: 280,
      session_turn_count: 14,
      system_prompt_hash: 'old-hash',
      is_ephemeral: false,
    } as any);

    await agentRepo.add({
      id: 'worker-1',
      name: 'Worker',
      nickname: 'Worker',
      role: AgentRole.WORKER,
      status: AgentStatus.IDLE,
      current_session_id: workerSessionFile,
      task_state: { model: 'openai/gpt-5', thinkingLevel: 'low' },
      workspace_id: wsId,
      session_root_task_id: 280,
      session_turn_count: 5,
      system_prompt_hash: 'worker-hash',
      is_ephemeral: false,
    } as any);

    await agentRepo.add({
      id: 'ephemeral-1',
      name: 'Eph',
      nickname: 'Eph',
      role: AgentRole.WORKER,
      status: AgentStatus.IDLE,
      current_session_id: ephSessionFile,
      task_state: { model: 'openai/gpt-5' },
      workspace_id: wsId,
      is_ephemeral: true,
    } as any);

    // Task chain with parent_task_id FK + legacy task with workspace_id=null
    const rootTask = await TaskQueueEntity.create({
      workspace_id: wsId,
      sender_agent_id: 'user',
      receiver_agent_id: 'chief-1',
      payload: 'build feature',
      status: 'COMPLETED' as any,
      parent_task_id: null,
    } as any);
    await TaskQueueEntity.create({
      workspace_id: wsId,
      sender_agent_id: 'chief-1',
      receiver_agent_id: 'worker-1',
      payload: 'subtask',
      status: 'COMPLETED' as any,
      parent_task_id: rootTask.id,
    } as any);
    await TaskQueueEntity.create({
      workspace_id: null,
      sender_agent_id: 'user',
      receiver_agent_id: 'chief-1',
      payload: 'legacy task',
      status: 'COMPLETED' as any,
      parent_task_id: null,
    } as any);

    // Cross-agent chat events + orphaned deleted ephemeral events
    const eChiefReq = await AgentChatEventEntity.create({
      workspace_id: wsId,
      agent_id: 'chief-1',
      task_id: rootTask.id,
      parent_task_id: null,
      request_id: null,
      direction: 'INBOUND',
      kind: 'request',
      content: 'user prompt',
      collapsible_group_id: 'g1',
      created_at: new Date(),
    } as any);
    await AgentChatEventEntity.create({
      workspace_id: wsId,
      agent_id: 'worker-1',
      task_id: 2,
      parent_task_id: rootTask.id,
      request_id: eChiefReq.id,
      direction: 'INBOUND',
      kind: 'request',
      content: 'worker prompt',
      collapsible_group_id: 'g2',
      created_at: new Date(),
    } as any);
    await AgentChatEventEntity.create({
      workspace_id: wsId,
      agent_id: 'ephemeral-gone',
      task_id: 99,
      parent_task_id: null,
      request_id: eChiefReq.id,
      direction: 'OUTBOUND',
      kind: 'response',
      content: 'stale ephemeral output',
      collapsible_group_id: 'g3',
      created_at: new Date(),
    } as any);

    await DelegationPlanEntity.create({
      plan_ref: 280,
      root_task_id: rootTask.id,
      workspace_id: wsId,
      owner_agent_id: 'chief-1',
      requester: 'user',
      raw_text: 'plan',
      steps_json: JSON.stringify({ schema: 'v2', nodes: [] }),
      state: 'active',
      created_at: new Date(),
      updated_at: new Date(),
    } as any);

    const clearedAgentIds: string[] = [];
    let tasksClearedCount = 0;
    const onTranscript = (p: any) => clearedAgentIds.push(p.agentId);
    const onTasks = (p: any) => {
      if (p.workspaceId === wsId) tasksClearedCount += 1;
    };
    agentEventEmitter.on('agent:transcript:cleared', onTranscript);
    agentEventEmitter.on('tasks:cleared', onTasks);

    try {
      const res = await controller.clearAll(wsId);
      expect(res).toEqual({ ok: true, cleared: 2, ephemeralRemoved: 1 });
    } finally {
      agentEventEmitter.off('agent:transcript:cleared', onTranscript);
      agentEventEmitter.off('tasks:cleared', onTasks);
    }

    // Events fired in order (CHIEF before WORKER) after completion
    expect(clearedAgentIds).toEqual(['chief-1', 'worker-1']);
    expect(tasksClearedCount).toBe(1);

    // Ephemeral agent deleted; persistent agents reset while preserving task_state
    expect(await agentRepo.get('ephemeral-1')).toBeNull();
    const chiefAfter = await agentRepo.get('chief-1');
    expect(chiefAfter!.current_session_id).toBeNull();
    expect(chiefAfter!.session_root_task_id).toBeNull();
    expect(chiefAfter!.session_turn_count).toBe(0);
    expect(chiefAfter!.system_prompt_hash).toBeNull();
    expect(chiefAfter!.status).toBe(AgentStatus.IDLE);
    expect(chiefAfter!.task_state).toEqual({ model: 'openai/gpt-5', thinkingLevel: 'medium' });

    const workerAfter = await agentRepo.get('worker-1');
    expect(workerAfter!.current_session_id).toBeNull();
    expect(workerAfter!.session_root_task_id).toBeNull();
    expect(workerAfter!.session_turn_count).toBe(0);

    // Tasks cleared completely
    expect(await TaskQueueEntity.count()).toBe(0);

    // Only fresh post-clear system_prompt events remain (1 per active persistent agent)
    const remainingEvents = await AgentChatEventEntity.findAll({ order: [['id', 'ASC']] });
    expect(remainingEvents.map((e) => ({ agent: e.get('agent_id'), kind: e.get('kind') }))).toEqual([
      { agent: 'chief-1', kind: 'system_prompt' },
      { agent: 'worker-1', kind: 'system_prompt' },
    ]);

    // Session history archived once per active persistent agent
    const history = await AgentSessionHistoryEntity.findAll({ order: [['id', 'ASC']] });
    expect(history).toHaveLength(2);
    expect(history[0].get('event_type')).toBe('WORKSPACE_RESET');

    // Active delegation plan aborted
    const plan = await DelegationPlanEntity.findByPk(280);
    expect(plan!.state).toBe('aborted');

    // Session files on disk removed (including orphaned ephemeral directories)
    expect(fs.existsSync(path.join(tmpRoot, 'data', 'sessions', wsId))).toBe(false);
  });

  it('refuses clearAll when any workspace agent is WORKING or busy in memory', async () => {
    const wsId = 'ws-busy';
    await agentRepo.add({
      id: 'chief-busy',
      name: 'ChiefBusy',
      nickname: 'ChiefBusy',
      role: AgentRole.CHIEF,
      status: AgentStatus.WORKING,
      task_state: {},
      workspace_id: wsId,
    } as any);

    const res = await controller.clearAll(wsId);
    expect(res.ok).toBe(false);
    expect(res.cleared).toBe(0);
    expect(res.busy).toEqual(['ChiefBusy']);
  });

  it('clearAgentSession cleans a single agent with cross-agent request_id FKs and session files', async () => {
    const wsId = 'ws-single';
    const chiefSessionFile = path.join(tmpRoot, 'data', 'sessions', wsId, 'chief-s', 's1.jsonl');
    fs.mkdirSync(path.dirname(chiefSessionFile), { recursive: true });
    fs.writeFileSync(chiefSessionFile, '{"type":"session"}\n');

    await agentRepo.add({
      id: 'chief-s',
      name: 'ChiefS',
      nickname: 'ChiefS',
      role: AgentRole.CHIEF,
      status: AgentStatus.IDLE,
      current_session_id: chiefSessionFile,
      task_state: { model: 'openai/gpt-5' },
      workspace_id: wsId,
      session_root_task_id: 55,
      session_turn_count: 7,
      system_prompt_hash: 'abc',
    } as any);

    await agentRepo.add({
      id: 'worker-s',
      name: 'WorkerS',
      nickname: 'WorkerS',
      role: AgentRole.WORKER,
      status: AgentStatus.IDLE,
      task_state: { model: 'openai/gpt-5' },
      workspace_id: wsId,
    } as any);

    const eChief = await AgentChatEventEntity.create({
      workspace_id: wsId,
      agent_id: 'chief-s',
      task_id: 1,
      parent_task_id: null,
      request_id: null,
      direction: 'INBOUND',
      kind: 'request',
      content: 'hi',
      collapsible_group_id: 'g1',
      created_at: new Date(),
    } as any);

    const eWorker = await AgentChatEventEntity.create({
      workspace_id: wsId,
      agent_id: 'worker-s',
      task_id: 2,
      parent_task_id: 1,
      request_id: eChief.id,
      direction: 'INBOUND',
      kind: 'request',
      content: 'sub',
      collapsible_group_id: 'g2',
      created_at: new Date(),
    } as any);

    await runner.clearAgentSession('chief-s');

    const chiefAfter = await agentRepo.get('chief-s');
    expect(chiefAfter!.current_session_id).toBeNull();
    expect(chiefAfter!.session_root_task_id).toBeNull();
    expect(chiefAfter!.session_turn_count).toBe(0);
    expect(chiefAfter!.system_prompt_hash).toBeNull();
    expect(fs.existsSync(path.join(tmpRoot, 'data', 'sessions', wsId, 'chief-s'))).toBe(false);

    const workerEventAfter = await AgentChatEventEntity.findByPk(eWorker.id);
    expect(workerEventAfter).not.toBeNull();
    expect(workerEventAfter!.get('request_id')).toBeNull();

    const chiefEvents = await AgentChatEventEntity.findAll({ where: { agent_id: 'chief-s' } as any });
    expect(chiefEvents.map((e) => e.get('kind'))).toEqual(['system_prompt']);
  });
});
