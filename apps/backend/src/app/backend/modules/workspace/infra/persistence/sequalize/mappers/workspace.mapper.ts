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
      memory_enabled: workspace.memory_enabled != null ? (workspace.memory_enabled === true) : null,
      created_at: workspace.created_at ? new Date(workspace.created_at as any) : undefined,
    } as any;
  }
}
