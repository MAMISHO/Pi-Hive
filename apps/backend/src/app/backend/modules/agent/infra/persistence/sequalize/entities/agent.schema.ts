import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';

import { AgentRole } from '../../../../domain/models/agent-role.enum.js';
import { AgentStatus } from '../../../../domain/models/agent-status.enum.js';
import { IAgent } from '../../../../domain/models/agent.interface.js';

@Table({
  tableName: 'agents',
  timestamps: false,
})
export class AgentEntity extends Model<IAgent> {
  @PrimaryKey
  @Column(DataType.STRING)
  declare id: string;

  @Column(DataType.STRING)
  name: string;

  @Column({ type: DataType.STRING, allowNull: false })
  nickname: string;

  @Column(DataType.ENUM('CHIEF', 'WORKER'))
  role: AgentRole;

  @Column(DataType.ENUM('IDLE', 'WORKING', 'PAUSED'))
  status: AgentStatus;

  @Column(DataType.STRING)
  current_session_id: string | null;

  @Column(DataType.JSON)
  task_state: Record<string, unknown> | null;

  @Column({ type: DataType.STRING, allowNull: true })
  workspace_id: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  additional_instruction: string | null;

  @Column({ type: DataType.STRING, allowNull: true })
  color: string | null;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  inject_context: boolean;

  @Column({ type: DataType.STRING, allowNull: true, defaultValue: 'STANDARD' })
  coordination_profile: string | null;

  @Column({ type: DataType.STRING, allowNull: true, defaultValue: 'full' })
  context_mode: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  allowed_tools: string | null;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  is_ephemeral: boolean;

  @Column({ type: DataType.STRING, allowNull: true })
  parent_agent_id: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  ephemeral_ttl_at: Date | null;

  @Column({ type: DataType.STRING, allowNull: true })
  system_prompt_hash: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  session_root_task_id: number | null;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 0 })
  session_turn_count: number;

  @Column({ type: DataType.STRING, allowNull: false, defaultValue: 'reuse_in_chain' })
  session_policy: string;

  @Column({ type: DataType.STRING, allowNull: true, defaultValue: 'low' })
  thinking_level: string | null;

  @Column({ type: DataType.BOOLEAN, allowNull: true, defaultValue: null })
  memory_enabled: boolean | null;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  allow_inline_code: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  allow_acp_native_tools: boolean;

  @Column({ type: DataType.DATE, allowNull: true })
  archived_at: Date | null;

  @Column({ type: DataType.DATE, allowNull: true })
  usage_reset_at: Date | null;
}
