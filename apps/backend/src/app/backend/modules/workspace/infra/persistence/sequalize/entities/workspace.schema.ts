import { Column, DataType, Model, PrimaryKey, Table } from 'sequelize-typescript';
import { IWorkspace } from '../../../../domain/models/workspace.interface.js';

@Table({ tableName: 'workspaces', timestamps: false })
export class WorkspaceEntity extends Model<IWorkspace> {
  @PrimaryKey
  @Column(DataType.STRING)
  declare id: string;

  @Column(DataType.STRING)
  declare name: string;

  @Column(DataType.STRING)
  declare path: string;

  @Column({ type: DataType.BOOLEAN, defaultValue: false })
  declare is_active: boolean;

  @Column({ type: DataType.STRING, allowNull: true })
  declare active_system_prompt_id: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare custom_chief_prompt: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare workspace_prompt: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare role_bindings: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare topology_policy: string | null;

  @Column({ type: DataType.BOOLEAN, defaultValue: false })
  declare hitl_enabled: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: true, defaultValue: null })
  declare token_limit_enabled: boolean | null;

  @Column({ type: DataType.INTEGER, allowNull: true, defaultValue: null })
  declare max_tokens_per_task: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true, defaultValue: 120 })
  declare turn_idle_seconds: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true, defaultValue: 600 })
  declare turn_max_seconds: number | null;

  @Column({ type: DataType.STRING, allowNull: true, defaultValue: 'off' })
  declare sandbox_mode: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare allowed_paths: string | null;

  @Column({ type: DataType.BOOLEAN, allowNull: true, defaultValue: null })
  declare memory_enabled: boolean | null;

  @Column(DataType.DATE)
  declare created_at: Date | null;
}
