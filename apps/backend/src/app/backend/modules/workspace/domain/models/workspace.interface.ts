export interface IWorkspace {
  id: string;
  name: string;
  path: string;
  is_active: boolean;
  active_system_prompt_id: string | null;
  custom_chief_prompt: string | null;
  workspace_prompt: string | null;
  role_bindings?: string | null;
  topology_policy?: string | null;
  hitl_enabled: boolean;
  token_limit_enabled?: boolean | null;
  max_tokens_per_task?: number | null;
  memory_enabled?: boolean | null;
  created_at: Date | string | null;
}
