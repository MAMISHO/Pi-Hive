import { Op } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AgentChatEventEntity } from '../../../../modules/chat-transcript/infra/persistence/sequalize/entities/agent-chat-event.schema.js';
import { TaskQueueEntity } from '../../../../modules/task-queue/infra/persistence/sequalize/entities/task-queue.schema.js';
import { deleteSelfReferencedSafely } from './fk-safe-delete.js';

describe('deleteSelfReferencedSafely (SQLite PRAGMA foreign_keys = ON)', () => {
  let sequelize: Sequelize;

  beforeEach(async () => {
    sequelize = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
    });
    sequelize.addModels([AgentChatEventEntity, TaskQueueEntity]);
    // Create tables matching production SQLite schema (self-referencing FKs with NO ON DELETE clause)
    await sequelize.query(`
      CREATE TABLE agent_chat_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id VARCHAR(255),
        agent_id VARCHAR(255),
        task_id INTEGER,
        parent_task_id INTEGER,
        request_id INTEGER REFERENCES agent_chat_events (id),
        direction VARCHAR(255),
        kind VARCHAR(255),
        content TEXT,
        collapsible_group_id VARCHAR(255),
        created_at DATETIME
      );
    `);
    await sequelize.query(`
      CREATE TABLE tasks_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_agent_id VARCHAR(255),
        receiver_agent_id VARCHAR(255),
        payload TEXT,
        status VARCHAR(255),
        parent_task_id INTEGER REFERENCES tasks_queue (id),
        response TEXT,
        workspace_id VARCHAR(255),
        created_at DATETIME,
        task_flow VARCHAR(255) DEFAULT 'direct',
        depth INTEGER DEFAULT 0,
        depth_path VARCHAR(255),
        parent_task_callback TINYINT(1) DEFAULT 0,
        callback_context TEXT,
        callback_final TINYINT(1),
        plan_ref INTEGER,
        origin_request_event_id INTEGER,
        root_task_id INTEGER,
        plan_node_id VARCHAR(255),
        sequence_no INTEGER DEFAULT 0,
        p2p_round INTEGER DEFAULT 0,
        evidence_json TEXT,
        output_gate_json TEXT,
        usage_json TEXT
      );
    `);
    await sequelize.query('PRAGMA foreign_keys = ON;');
  });

  afterEach(async () => {
    await sequelize.close();
  });

  it('deletes agent_chat_events with intra-agent and cross-agent request_id foreign keys', async () => {
    const reqChief = await AgentChatEventEntity.create({
      workspace_id: 'ws-1',
      agent_id: 'chief',
      task_id: 1,
      parent_task_id: null,
      request_id: null,
      direction: 'INBOUND',
      kind: 'request',
      content: 'root request',
      collapsible_group_id: 'g1',
      created_at: new Date(),
    } as any);

    const thinkingChief = await AgentChatEventEntity.create({
      workspace_id: 'ws-1',
      agent_id: 'chief',
      task_id: 1,
      parent_task_id: null,
      request_id: reqChief.id,
      direction: 'OUTBOUND',
      kind: 'thinking',
      content: 'thinking',
      collapsible_group_id: 'g1',
      created_at: new Date(),
    } as any);

    const reqWorker = await AgentChatEventEntity.create({
      workspace_id: 'ws-1',
      agent_id: 'worker',
      task_id: 2,
      parent_task_id: 1,
      request_id: reqChief.id, // cross-agent FK reference to chief's request
      direction: 'INBOUND',
      kind: 'request',
      content: 'delegated request',
      collapsible_group_id: 'g2',
      created_at: new Date(),
    } as any);

    await AgentChatEventEntity.create({
      workspace_id: 'ws-1',
      agent_id: 'worker',
      task_id: 2,
      parent_task_id: 1,
      request_id: reqWorker.id,
      direction: 'OUTBOUND',
      kind: 'response',
      content: 'worker done',
      collapsible_group_id: 'g2',
      created_at: new Date(),
    } as any);

    // Confirm naive destroy fails with SQLite FK constraint when PRAGMA foreign_keys = ON
    await expect(
      AgentChatEventEntity.destroy({ where: { workspace_id: 'ws-1', agent_id: 'chief' } as any }),
    ).rejects.toThrow();

    // Safe delete of chief removes chief's events and nullifies cross-agent request_id on worker
    const deletedChief = await deleteSelfReferencedSafely(AgentChatEventEntity, 'request_id', {
      agent_id: 'chief',
    });
    expect(deletedChief).toBe(2);
    expect(await AgentChatEventEntity.findByPk(thinkingChief.id)).toBeNull();

    const remainingWorkerReq = await AgentChatEventEntity.findByPk(reqWorker.id);
    expect(remainingWorkerReq).not.toBeNull();
    expect(remainingWorkerReq!.get('request_id')).toBeNull();

    const deletedWorker = await deleteSelfReferencedSafely(AgentChatEventEntity, 'request_id', {
      workspace_id: 'ws-1',
    });
    expect(deletedWorker).toBe(2);
    expect(await AgentChatEventEntity.count()).toBe(0);
  });

  it('handles >500 rows across chunks without hitting SQLite variable limit', async () => {
    const root = await AgentChatEventEntity.create({
      workspace_id: 'ws-bulk',
      agent_id: 'chief',
      task_id: 1,
      parent_task_id: null,
      request_id: null,
      direction: 'INBOUND',
      kind: 'request',
      content: 'root',
      collapsible_group_id: 'g',
      created_at: new Date(),
    } as any);

    const children = Array.from({ length: 620 }, (_, i) => ({
      workspace_id: 'ws-bulk',
      agent_id: 'chief',
      task_id: 1,
      parent_task_id: null,
      request_id: root.id,
      direction: 'OUTBOUND',
      kind: 'thinking',
      content: `step-${i}`,
      collapsible_group_id: 'g',
      created_at: new Date(),
    }));
    await AgentChatEventEntity.bulkCreate(children as any[]);

    const deleted = await deleteSelfReferencedSafely(
      AgentChatEventEntity,
      'request_id',
      { workspace_id: 'ws-bulk' },
      200,
    );
    expect(deleted).toBe(621);
    expect(await AgentChatEventEntity.count({ where: { workspace_id: 'ws-bulk' } as any })).toBe(0);
  });

  it('deletes tasks_queue chains with parent_task_id foreign keys cleanly', async () => {
    const t1 = await TaskQueueEntity.create({
      workspace_id: 'ws-1',
      sender_agent_id: 'user',
      receiver_agent_id: 'chief',
      payload: 'root',
      status: 'COMPLETED' as any,
      parent_task_id: null,
    } as any);
    const t2 = await TaskQueueEntity.create({
      workspace_id: 'ws-1',
      sender_agent_id: 'chief',
      receiver_agent_id: 'worker',
      payload: 'child',
      status: 'COMPLETED' as any,
      parent_task_id: t1.id,
    } as any);
    const t3 = await TaskQueueEntity.create({
      workspace_id: 'ws-1',
      sender_agent_id: 'worker',
      receiver_agent_id: 'ephemeral-1',
      payload: 'grandchild',
      status: 'COMPLETED' as any,
      parent_task_id: t2.id,
    } as any);

    // Deleting chief's tasks while worker->ephemeral task still references t2 fails under SQLite FK
    const chiefTaskWhere = {
      workspace_id: 'ws-1',
      [Op.or]: [{ receiver_agent_id: 'chief' }, { sender_agent_id: 'chief' }],
    };
    await expect(TaskQueueEntity.destroy({ where: chiefTaskWhere as any })).rejects.toThrow();

    const deletedChiefTasks = await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', chiefTaskWhere);
    expect(deletedChiefTasks).toBe(2);
    const remaining = await TaskQueueEntity.findByPk(t3.id);
    expect(remaining).not.toBeNull();
    expect(remaining!.get('parent_task_id')).toBeNull();

    const deletedAll = await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', {
      workspace_id: 'ws-1',
    });
    expect(deletedAll).toBe(1);
    expect(await TaskQueueEntity.count()).toBe(0);
  });
});
