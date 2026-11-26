import { ArchitectureBlueprint } from './wizard-blueprint.interface.js';

export interface BitacoraEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'success';
  message: string;
  agentId?: string;
}

export type ChiefIntegrationStrategy = 'replace_existing' | 'create_additional' | 'degrade_to_orchestrator';

export interface MaterializeOptions {
  chiefAction?: ChiefIntegrationStrategy;
}

export interface MaterializeResult {
  workspaceId: string;
  createdAgentsCount: number;
  chiefDegraded: boolean;
  chiefDegradedNotice?: string;
  bitacora: BitacoraEntry[];
  setupGuideMarkdown: string;
  blueprint: ArchitectureBlueprint;
}
