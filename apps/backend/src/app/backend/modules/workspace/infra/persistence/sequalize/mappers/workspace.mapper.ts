import { WorkspaceEntity } from '../entities/workspace.schema.js';
import { IWorkspace } from '../../../../domain/models/workspace.interface.js';

export class WorkspaceMapper {
  static toDomain(entity: WorkspaceEntity): IWorkspace {
    const raw = entity.get ? entity.get({ plain: true }) : (entity as any);
    return {
      id: raw.id,
      name: raw.name,
      path: raw.path,
      is_active: raw.is_active === true || raw.is_active === 1,
      active_system_prompt_id: raw.active_system_prompt_id ?? null,
      custom_chief_prompt: raw.custom_chief_prompt ?? null,
      workspace_prompt: raw.workspace_prompt ?? null,
      role_bindings: raw.role_bindings ?? null,
      topology_policy: raw.topology_policy ?? null,
      hitl_enabled: raw.hitl_enabled === true || raw.hitl_enabled === 1,
      token_limit_enabled: raw.token_limit_enabled != null ? (raw.token_limit_enabled === true || raw.token_limit_enabled === 1) : null,
      max_tokens_per_task: raw.max_tokens_per_task != null ? Number(raw.max_tokens_per_task) : null,
      turn_idle_seconds: raw.turn_idle_seconds != null ? Number(raw.turn_idle_seconds) : null,
      turn_max_seconds: raw.turn_max_seconds != null ? Number(raw.turn_max_seconds) : null,
      sandbox_mode: raw.sandbox_mode === 'allowed_paths' ? 'allowed_paths' : 'off',
      allowed_paths: (() => {
        if (Array.isArray(raw.allowed_paths)) return raw.allowed_paths.map(String).filter(Boolean);
        if (typeof raw.allowed_paths === 'string' && raw.allowed_paths.trim()) {
          try { const p = JSON.parse(raw.allowed_paths); return Array.isArray(p) ? p.map(String).filter(Boolean) : []; } catch { return []; }
        }
        return [];
      })(),
      memory_enabled: raw.memory_enabled != null ? (raw.memory_enabled === true || raw.memory_enabled === 1) : null,
      created_at: raw.created_at ?? null,
    };
  }

  static toPersistence(workspace: IWorkspace): Partial<WorkspaceEntity> {
    return {
      id: workspace.id,
      name: workspace.name,
      path: workspace.path,
      is_active: workspace.is_active ?? false,
      active_system_prompt_id: workspace.active_system_prompt_id ?? null,
      custom_chief_prompt: workspace.custom_chief_prompt ?? null,
      workspace_prompt: workspace.workspace_prompt ?? null,
      role_bindings: workspace.role_bindings ?? null,
      topology_policy: workspace.topology_policy ?? null,
      hitl_enabled: workspace.hitl_enabled ?? false,
      token_limit_enabled: workspace.token_limit_enabled != null ? (workspace.token_limit_enabled === true) : null,
      max_tokens_per_task: workspace.max_tokens_per_task != null ? Number(workspace.max_tokens_per_task) : null,
      turn_idle_seconds: workspace.turn_idle_seconds != null ? Number(workspace.turn_idle_seconds) : null,
      turn_max_seconds: workspace.turn_max_seconds != null ? Number(workspace.turn_max_seconds) : null,
      sandbox_mode: workspace.sandbox_mode === 'allowed_paths' ? 'allowed_paths' : 'off',
      allowed_paths: Array.isArray(workspace.allowed_paths) ? JSON.stringify(workspace.allowed_paths.map(String).filter(Boolean)) : JSON.stringify([]),
      memory_enabled: workspace.memory_enabled != null ? (workspace.memory_enabled === true) : null,
      created_at: workspace.created_at ? new Date(workspace.created_at as any) : undefined,
    } as any;
  }
}
