import { Injectable } from '@nestjs/common';

import { GenericSequalizeDAO } from '../../../../../../core/infra/database/sequalize/dao/impl/generic-sequalize.dao.js';
import { TaskQueueEntity } from '../entities/task-queue.schema.js';
import { TaskQueueMapper } from '../mappers/task-queue.mapper.js';
import { ITaskQueue } from '../../../../domain/models/task-queue.interface.js';

@Injectable()
export class TaskQueueDAO extends GenericSequalizeDAO<TaskQueueEntity> {
  constructor() {
    super(TaskQueueEntity);
  }

  async create(task: ITaskQueue): Promise<ITaskQueue> {
    const entity = await super.create(TaskQueueMapper.toPersistence(task) as any);
    return TaskQueueMapper.toDomain(entity as any);
  }

  async read(id: number): Promise<ITaskQueue | null> {
    const entity = await super.read(id);
    return entity ? TaskQueueMapper.toDomain(entity as any) : null;
  }

  async readAll(): Promise<ITaskQueue[]> {
    const entities = await super.readAll();
    return entities.map((e) => TaskQueueMapper.toDomain(e as any));
  }

  async update(task: ITaskQueue): Promise<void> {
    await super.update(TaskQueueMapper.toPersistence(task) as any);
  }

  async readByCriteria<K>(filter: Partial<K>): Promise<ITaskQueue[]> {
    const entities = await super.readByCriteria(filter);
    return entities.map((e) => TaskQueueMapper.toDomain(e as any));
  }
}