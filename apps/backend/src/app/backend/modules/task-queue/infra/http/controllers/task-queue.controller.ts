import { Body, Controller, Delete, Get, Optional, Param, Post, Put, Query } from '@nestjs/common';
import { Inject } from '@nestjs/common';

import { Op } from 'sequelize';
import { ITaskQueue } from '../../../domain/models/task-queue.interface.js';
import { ITaskQueueRepository, ITaskQueueRepositoryToken } from '../../../domain/repositories/task-queue-repository.interface.js';
import { taskEventEmitter } from '../../persistence/sequalize/entities/task-queue.schema.js';
import { TaskQueueEntity } from '../../persistence/sequalize/entities/task-queue.schema.js';
import { AgentEntity } from '../../../../agent/infra/persistence/sequalize/entities/agent.schema.js';
import { AgentRunnerService, getTaskLastActivity } from '../../../../agent-runner/agent-runner.service.js';
import { deleteSelfReferencedSafely } from '../../../../../core/infra/database/sequalize/fk-safe-delete.js';

@Controller('tasks')
export class TaskQueueController {
  constructor(
    @Inject(ITaskQueueRepositoryToken) private taskQueueRepository: ITaskQueueRepository,
    @Optional() @Inject(AgentRunnerService) private readonly agentRunner?: AgentRunnerService,
  ) {}

  private withRuntimeActivity(tasks: ITaskQueue[]): ITaskQueue[] {
    return (tasks || []).map((t: any) => ({
      ...t,
      last_activity_at: t?.status === 'PROCESSING' ? getTaskLastActivity(t.id) : null,
    }));
  }

  @Get()
  async getAll(@Query('workspaceId') workspaceId?: string): Promise<ITaskQueue[]> {
    if (workspaceId) {
      const wsAgents = await AgentEntity.findAll({ where: { workspace_id: workspaceId } as any, attributes: ['id'] });
      const agentIds = wsAgents.map(a => a.id).filter(Boolean);
      const orClauses: any[] = [{ workspace_id: workspaceId }];
      if (agentIds.length > 0) {
        orClauses.push({ workspace_id: null, sender_agent_id: { [Op.in]: agentIds } });
        orClauses.push({ workspace_id: null, receiver_agent_id: { [Op.in]: agentIds } });
      }
      const rows = await TaskQueueEntity.findAll({ where: { [Op.or]: orClauses } as any, order: [['id', 'ASC']] }).then(r => r.map(x => x.toJSON() as any));
      return this.withRuntimeActivity(rows);
    }
    return this.withRuntimeActivity(await this.taskQueueRepository.getAll());
  }

  @Get('receiver/:agentId')
  async getByReceiver(@Param('agentId') agentId: string): Promise<ITaskQueue[]> {
    return this.taskQueueRepository.findByReceiver(agentId);
  }

  @Get('status/:status')
  async getByStatus(@Param('status') status: string): Promise<ITaskQueue[]> {
    return this.taskQueueRepository.findByStatus(status);
  }

  @Post()
  async create(@Body() task: ITaskQueue): Promise<ITaskQueue> {
    if (!task.status) {
      task.status = 'PENDING' as any;
    }
    const created = await this.taskQueueRepository.add(task);
    // entity hooks emit task:pending/task:updated/task:changed (canonical, deduped)
    return created;
  }

  @Post(':id/stop')
  async stopTask(@Param('id') id: string): Promise<any> {
    const taskId = parseInt(id, 10);
    if (this.agentRunner) {
      return this.agentRunner.cancelTaskById(taskId, 'api_stop');
    }
    const task = await this.taskQueueRepository.get(taskId);
    if (!task) return { ok: false, status: 'not_found' };
    task.status = 'STOPPED' as any;
    (task as any).response = '⏹️ Tarea detenida por API.';
    await this.taskQueueRepository.update(task);
    return { ok: true, status: 'STOPPED' };
  }

  @Post('workspace/:workspaceId/stop-all')
  async stopWorkspace(@Param('workspaceId') workspaceId: string): Promise<any> {
    if (this.agentRunner) {
      return this.agentRunner.stopWorkspaceAgents(workspaceId);
    }
    return { ok: false, stopped: 0 };
  }

  @Put(':id/status')
  async updateStatus(@Param('id') id: string, @Body('status') status: string): Promise<void> {
    const task = await this.taskQueueRepository.get(parseInt(id, 10));
    if (task) {
      task.status = status as any;
      await this.taskQueueRepository.update(task);
      // entity hook emits canonical events
    }
  }

  @Put(':id/payload')
  async updatePayload(@Param('id') id: string, @Body('payload') payload: string): Promise<void> {
    const task = await this.taskQueueRepository.get(parseInt(id, 10));
    if (task) {
      task.payload = payload;
      await this.taskQueueRepository.update(task);
    }
  }

  @Delete('workspace/:workspaceId/clear')
  async clearByWorkspace(@Param('workspaceId') workspaceId: string): Promise<any> {
    const wsAgents = await AgentEntity.findAll({ where: { workspace_id: workspaceId } as any, attributes: ['id'] });
    const agentIds = wsAgents.map(a => a.id).filter(Boolean);
    const orClauses: any[] = [{ workspace_id: workspaceId }];
    if (agentIds.length > 0) {
      orClauses.push({ workspace_id: null, sender_agent_id: { [Op.in]: agentIds } });
      orClauses.push({ workspace_id: null, receiver_agent_id: { [Op.in]: agentIds } });
    }
    const n = await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', { [Op.or]: orClauses });
    try { const { agentEventEmitter } = await import('../../../../agent-runner/agent-runner.service.js'); agentEventEmitter.emit('tasks:cleared', { workspaceId }); } catch (e) { try { (require('../../../../agent-runner/agent-runner.service.js') as any).agentEventEmitter?.emit('tasks:cleared', { workspaceId }); } catch {} }
    return { ok: true, deleted: n };
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<void> {
    await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', { id: parseInt(id, 10) });
  }
}