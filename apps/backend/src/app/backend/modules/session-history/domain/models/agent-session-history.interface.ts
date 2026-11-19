export type SessionHistoryEventType =
  | 'COMPACTION_SUMMARY'
  | 'SESSION_CLEARED'
  | 'WORKSPACE_RESET'
  | 'TASK_SUMMARY';

export interface IAgentSessionHistory {
  id: number;
  workspace_id: string;
  agent_id: string;
  session_id: string | null;
  event_type: SessionHistoryEventType;
  root_task_id?: number | null;
  sequence_no?: number;
  tokens_before?: number | null;
  tokens_after?: number | null;
  summary: string;
  details: Record<string, unknown> | null;
  created_at: Date | string | null;
}
