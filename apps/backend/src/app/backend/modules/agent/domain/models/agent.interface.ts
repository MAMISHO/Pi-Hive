import { AgentRole } from './agent-role.enum.js';
import { AgentStatus } from './agent-status.enum.js';

export interface IAgent {
  id: string;
  name: string;
  nickname: string;
  role: AgentRole;
  status: AgentStatus;
  current_session_id: string | null;
  task_state: Record<string, unknown> | null;
  workspace_id: string | null;
  additional_instruction: string | null;
  color: string | null;
  inject_context: boolean;
  coordination_profile?: 'CHIEF' | 'ORCHESTRATOR' | 'DOMAIN_SUPERVISOR' | 'SPECIALIST_P2P' | 'ATOMIC_WORKER' | 'SOLO' | null;
  context_mode?: 'full' | 'minimal' | 'isolated' | null;
  allowed_tools?: string[] | null;
  is_ephemeral?: boolean;
  parent_agent_id?: string | null;
  ephemeral_ttl_at?: Date | string | null;
  system_prompt_hash?: string | null;
  session_root_task_id?: number | null;
  session_turn_count?: number;
  session_policy?: 'reuse_in_chain' | 'persistent' | 'per_task';
  thinkingLevel?: 'off'|'minimal'|'low'|'medium'|'high'|'xhigh'|'max';
  memory_enabled?: boolean | null;
  allow_inline_code?: boolean;
  allow_acp_native_tools?: boolean;
  archived_at?: Date | string | null;
  usage_reset_at?: Date | string | null;
}
