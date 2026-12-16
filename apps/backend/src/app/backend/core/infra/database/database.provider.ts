import { Sequelize } from 'sequelize-typescript';

import { AgentEntity } from '../../../modules/agent/infra/persistence/sequalize/entities/agent.schema.js';
import { TaskQueueEntity } from '../../../modules/task-queue/infra/persistence/sequalize/entities/task-queue.schema.js';
import { AgentMemoryEntity } from '../../../modules/agent-memory/infra/persistence/sequalize/entities/agent-memory.schema.js';
import { WorkspaceEntity } from '../../../modules/workspace/infra/persistence/sequalize/entities/workspace.schema.js';
import { WorkspaceSystemPromptEntity } from '../../../modules/system-prompts/infra/persistence/sequalize/entities/workspace-system-prompt.schema.js';
import { AgentSessionHistoryEntity } from '../../../modules/session-history/infra/persistence/sequalize/entities/agent-session-history.schema.js';
import { AgentChatEventEntity } from '../../../modules/chat-transcript/infra/persistence/sequalize/entities/agent-chat-event.schema.js';
import { AgentRunLogEntity } from '../../../modules/agent-runner/infra/persistence/sequalize/entities/agent-run-log.schema.js';
import { DelegationPlanEntity } from '../../../modules/agent-runner/infra/persistence/sequalize/entities/delegation-plan.schema.js';
import { AppSettingEntity } from '../../../modules/app-settings/infra/persistence/sequalize/entities/app-setting.schema.js';
import { DEFAULT_SYSTEM_PROMPT_ID, DEFAULT_SYSTEM_PROMPT_NAME } from '../prompts/prompt.constants.js';
import { FilePromptProvider } from '../prompts/provider/file-prompt.provider.js';

const dbPath = process.env.DB_PATH ?? './data/pi-hive.db';

export const sequelize = new Sequelize({
  dialect: 'sqlite',
  storage: dbPath,
  logging: false,
});

export const databaseProviders = [
  {
    provide: 'DATABASE_CONNECTION',
    useFactory: async (): Promise<void> => {
      try {
        await sequelize.authenticate();
        console.log('SQLite connection established successfully.');
        sequelize.addModels([
          AgentEntity,
          TaskQueueEntity,
          AgentMemoryEntity,
          WorkspaceEntity,
          WorkspaceSystemPromptEntity,
          AgentSessionHistoryEntity,
          AgentChatEventEntity,
          AgentRunLogEntity,
          DelegationPlanEntity,
          AppSettingEntity,
        ]);
        await sequelize.query('PRAGMA foreign_keys = OFF;');
        try {
          await sequelize.sync({ alter: true });
        } finally {
          await sequelize.query('PRAGMA foreign_keys = ON;');
        }
        console.log('Database synchronized.');

        // Seed/refresh immutable default system prompt (global) from catalog files
        try {
          const catalog = new FilePromptProvider();
          const content = catalog.getSystemDefault();
          const defaultPrompt = await WorkspaceSystemPromptEntity.findByPk(DEFAULT_SYSTEM_PROMPT_ID);
          if (!defaultPrompt) {
            await WorkspaceSystemPromptEntity.create({
              id: DEFAULT_SYSTEM_PROMPT_ID,
              workspace_id: null,
              name: DEFAULT_SYSTEM_PROMPT_NAME,
              content,
              is_default: true,
              created_at: new Date(),
              updated_at: new Date(),
            } as any);
            console.log('Default system prompt seeded.');
          } else if ((defaultPrompt as any).content !== content || (defaultPrompt as any).name !== DEFAULT_SYSTEM_PROMPT_NAME) {
            await defaultPrompt.update({ content, name: DEFAULT_SYSTEM_PROMPT_NAME, updated_at: new Date() } as any);
            console.log('Default system prompt refreshed from catalog.');
          }
        } catch (e) { console.warn('[DB] default prompt seed/refresh:', (e as any)?.message || e); }

        // Backfill / migration: ensure workspaces have new columns in SQLite (alter handles partially in SQLite)
        try {
          await sequelize.query('ALTER TABLE workspaces ADD COLUMN token_limit_enabled BOOLEAN DEFAULT NULL;');
        } catch {}
        try {
          await sequelize.query('ALTER TABLE workspaces ADD COLUMN max_tokens_per_task INTEGER DEFAULT NULL;');
        } catch {}
        try {
          await sequelize.query('ALTER TABLE workspaces ADD COLUMN turn_idle_seconds INTEGER DEFAULT 120;');
        } catch {}
        try {
          await sequelize.query('ALTER TABLE workspaces ADD COLUMN turn_max_seconds INTEGER DEFAULT 600;');
        } catch {}
        try {
          await sequelize.query('ALTER TABLE agents ADD COLUMN allow_acp_native_tools BOOLEAN NOT NULL DEFAULT 0;');
        } catch {}
      } catch (error) {
        console.error('Unable to connect to the database:', error);
      }
    },
  },
];
