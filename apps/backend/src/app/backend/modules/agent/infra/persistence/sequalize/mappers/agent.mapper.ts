import { AgentEntity } from '../entities/agent.schema.js';
import { IAgent } from '../../../../domain/models/agent.interface.js';

export class AgentMapper {
  static toDomain(entity: AgentEntity): IAgent {
    const json = entity.toJSON() as IAgent;
    return {
      id: json.id,
      name: json.name,
      nickname: json.nickname,
      role: json.role,
      status: json.status,
      current_session_id: json.current_session_id,
      task_state: json.task_state,
      workspace_id: json.workspace_id,
      additional_instruction: json.additional_instruction ?? null,
      color: json.color ?? null,
      inject_context: json.inject_context !== false,
      coordination_profile: (json as any).coordination_profile ?? (json.role as any) ?? 'STANDARD',
      context_mode: (json as any).context_mode ?? (json.inject_context !== false ? 'full' : 'isolated'),
      allowed_tools: typeof (json as any).allowed_tools === 'string'
        ? (() => { try { return JSON.parse((json as any).allowed_tools); } catch { return null; } })()
        : ((json as any).allowed_tools ?? null),
      is_ephemeral: (json as any).is_ephemeral === true || (json as any).is_ephemeral === 1 || (json as any).is_ephemeral === '1',
      parent_agent_id: (json as any).parent_agent_id ?? null,
      ephemeral_ttl_at: (json as any).ephemeral_ttl_at ?? null,
      system_prompt_hash: (json as any).system_prompt_hash ?? null,
      session_root_task_id: (json as any).session_root_task_id != null ? Number((json as any).session_root_task_id) : null,
      session_turn_count: Number((json as any).session_turn_count ?? 0),
      session_policy: (json as any).session_policy ?? 'reuse_in_chain',
      thinkingLevel: (json as any).thinking_level ?? (json as any).thinkingLevel ?? 'low',
      memory_enabled: Object.prototype.hasOwnProperty.call(json as any, 'memory_enabled') ? ((json as any).memory_enabled ?? null) : null,
      allow_inline_code: (json as any).allow_inline_code === true || (json as any).allow_inline_code === 1 || (json as any).allow_inline_code === '1',
      allow_acp_native_tools: (json as any).allow_acp_native_tools === true || (json as any).allow_acp_native_tools === 1 || (json as any).allow_acp_native_tools === '1',
      archived_at: (json as any).archived_at ?? null,
      usage_reset_at: (json as any).usage_reset_at ?? null,
    };
  }

  static toPersistence(agent: IAgent): Partial<AgentEntity> {
    return {
      id: agent.id,
      name: agent.name,
      nickname: agent.nickname,
      role: agent.role as any,
      status: agent.status as any,
      current_session_id: agent.current_session_id,
      task_state: agent.task_state,
      workspace_id: agent.workspace_id,
      additional_instruction: agent.additional_instruction ?? null,
      color: agent.color ?? null,
      inject_context: agent.inject_context !== false,
      coordination_profile: agent.coordination_profile ?? (agent.role as any) ?? 'STANDARD',
      context_mode: agent.context_mode ?? (agent.inject_context !== false ? 'full' : 'isolated'),
      allowed_tools: agent.allowed_tools ? (typeof agent.allowed_tools === 'string' ? agent.allowed_tools : JSON.stringify(agent.allowed_tools)) : null,
      is_ephemeral: agent.is_ephemeral === true,
      parent_agent_id: agent.parent_agent_id ?? null,
      ephemeral_ttl_at: agent.ephemeral_ttl_at ? new Date(agent.ephemeral_ttl_at as any) : null,
      system_prompt_hash: agent.system_prompt_hash ?? null,
      session_root_task_id: agent.session_root_task_id != null ? Number(agent.session_root_task_id) : null,
      session_turn_count: Number(agent.session_turn_count ?? 0),
      session_policy: agent.session_policy ?? 'reuse_in_chain',
      thinking_level: (agent as any).thinkingLevel || 'low',
      memory_enabled: Object.prototype.hasOwnProperty.call(agent as any, 'memory_enabled') ? ((agent as any).memory_enabled ?? null) : undefined,
      allow_inline_code: (agent as any).allow_inline_code === true,
      allow_acp_native_tools: (agent as any).allow_acp_native_tools === true,
      archived_at: (agent as any).archived_at ?? null,
      usage_reset_at: (agent as any).usage_reset_at ?? null,
    } as any;
  }
}
