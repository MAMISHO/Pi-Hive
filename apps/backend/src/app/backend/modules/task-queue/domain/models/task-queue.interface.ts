import { TaskStatus } from './task-status.enum.js';

export interface ITaskQueue {
  id: number;
  workspace_id?: string | null;
  sender_agent_id: string;
  receiver_agent_id: string;
  payload: string;
  status: TaskStatus;
  parent_task_id: number | null;
  response?: string | null;
  created_at: Date;
  task_flow?: string | null; // 'direct' | 'delegation_result' | 'delegation_progress'
  depth?: number;                    // 0 = root (user input)
  depth_path?: string | null;        // '/root/bob/pam/result'
  parent_task_callback?: boolean;    // true = this is a delegation callback (progress/result)
  callback_context?: string | null;  // accumulated instructions to continue
  callback_final?: boolean | null;   // true = final result closing the branch; false = progress/intermediate
  plan_ref?: number | null;          // task id of the original request that owns the delegation tracking plan
  root_task_id?: number | null;
  plan_node_id?: string | null;
  sequence_no?: number;
  p2p_round?: number;
  evidence_json?: string | null;
  output_gate_json?: string | null;
  usage_json?: string | null;
  last_activity_at?: string | null;
  // tracing: id (agent_chat_events.id) of the request event that originated this task (for delegation/self-ref)
  origin_request_event_id?: number | null;
}
