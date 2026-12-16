export type AgentRole = 'CHIEF' | 'WORKER';
export type CoordinationProfile = 'CHIEF' | 'ORCHESTRATOR' | 'SPECIALIST_P2P' | 'ATOMIC_WORKER' | 'SOLO';
export type ContextMode = 'full' | 'minimal' | 'isolated';
export type AgentStatus = 'IDLE' | 'WORKING' | 'PAUSED' | 'HOLD' | 'ERROR';
export type ThinkingLevel = 'off'|'minimal'|'low'|'medium'|'high'|'xhigh'|'max';
export interface IAgent {
  id: string; name: string; nickname: string; role: AgentRole; status: AgentStatus;
  workspace_id?: string | null; color?: string | null; additional_instruction?: string | null; inject_context?: boolean;
  coordination_profile?: CoordinationProfile | null;
  context_mode?: ContextMode | null;
  allowed_tools?: string[] | null;
  is_ephemeral?: boolean;
  parent_agent_id?: string | null;
  ephemeral_ttl_at?: Date | null;
  system_prompt_hash?: string | null;
  session_root_task_id?: number | null;
  session_turn_count?: number;
  session_policy?: 'reuse_in_chain' | 'persistent' | 'per_task';
  thinkingLevel?: ThinkingLevel;
  allow_inline_code?: boolean;
  allow_acp_native_tools?: boolean;
  memory_enabled?: boolean | null; memoryPreference?: boolean; memoryEffective?: boolean; memoryAvailable?: boolean; memoryGlobalEnabled?: boolean; memoryConfigured?: boolean; memoryWorkspaceEnabled?: boolean;
  current_session_id?: string | null; task_state?: Record<string, unknown> | null;
  archived_at?: Date | null; created_at?: Date | null; updated_at?: Date | null;
}
