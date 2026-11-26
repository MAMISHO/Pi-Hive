import { TaskQueueEntity } from '../entities/task-queue.schema.js';
import { ITaskQueue } from '../../../../domain/models/task-queue.interface.js';

export class TaskQueueMapper {
  static toDomain(entity: TaskQueueEntity): ITaskQueue {
    const json = entity.toJSON() as any;
    return {
      id: json.id,
      workspace_id: json.workspace_id ?? null,
      sender_agent_id: json.sender_agent_id,
      receiver_agent_id: json.receiver_agent_id,
      payload: json.payload,
      status: json.status,
      parent_task_id: json.parent_task_id ?? null,
      response: json.response ?? null,
      created_at: json.created_at,
      task_flow: json.task_flow ?? 'direct',
      depth: json.depth ?? 0,
      depth_path: json.depth_path ?? null,
      parent_task_callback: json.parent_task_callback === true || json.parent_task_callback === 1,
      callback_context: json.callback_context ?? null,
      callback_final: json.callback_final ?? null,
      plan_ref: json.plan_ref ?? null,
      root_task_id: json.root_task_id ?? null,
      plan_node_id: json.plan_node_id ?? null,
      sequence_no: json.sequence_no ?? 0,
      p2p_round: json.p2p_round ?? 0,
      evidence_json: json.evidence_json ?? null,
      output_gate_json: json.output_gate_json ?? null,
      usage_json: json.usage_json ?? null,
      origin_request_event_id: json.origin_request_event_id ?? null,
    };
  }

  static toPersistence(task: ITaskQueue): Partial<TaskQueueEntity> {
    return {
      id: task.id,
      workspace_id: task.workspace_id ?? null,
      sender_agent_id: task.sender_agent_id,
      receiver_agent_id: task.receiver_agent_id,
      payload: task.payload,
      status: task.status,
      parent_task_id: task.parent_task_id ?? null,
      response: task.response ?? null,
      task_flow: task.task_flow ?? 'direct',
      depth: task.depth ?? 0,
      depth_path: task.depth_path ?? null,
      parent_task_callback: task.parent_task_callback ?? false,
      callback_context: task.callback_context ?? null,
      callback_final: task.callback_final ?? null,
      plan_ref: task.plan_ref ?? null,
      root_task_id: task.root_task_id ?? null,
      plan_node_id: task.plan_node_id ?? null,
      sequence_no: task.sequence_no ?? 0,
      p2p_round: task.p2p_round ?? 0,
      evidence_json: task.evidence_json ?? null,
      output_gate_json: task.output_gate_json ?? null,
      usage_json: task.usage_json ?? null,
      origin_request_event_id: task.origin_request_event_id ?? null,
    } as any;
  }
}
