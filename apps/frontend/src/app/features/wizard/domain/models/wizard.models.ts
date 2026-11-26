export type ModelTierRecommendation =
  | 'frontier-reasoning'
  | 'medium-balanced'
  | 'fast-flash'
  | 'pure-inference-cheap'
  | 'local-light';

export type AgentNature = 'tool-heavy' | 'pure-inference' | 'tool-and-vision';

export type CoordinationProfile = 'ORCHESTRATOR' | 'SPECIALIST' | 'WORKER';

export interface AgentConnection {
  fromAgentId: string;
  toAgentId: string;
  channel: 'delegation' | 'file-pointer' | 'event' | 'review-feedback';
  description?: string;
}

export interface BlueprintAgentSpec {
  id: string;
  name: string;
  role: 'CHIEF' | 'WORKER';
  nature: AgentNature;
  coordination_profile: CoordinationProfile;
  tier_recommendation: ModelTierRecommendation;
  suggested_providers: string[];
  estimated_effort: 'low' | 'medium' | 'high';
  allowed_tools: string[];
  system_prompt_snippet: string;
  responsibilities: string[];
}

export interface BlueprintWorkflowStep {
  step: number;
  title: string;
  description: string;
  responsible_agent_id: string;
}

export interface ArchitectureBlueprint {
  title: string;
  description: string;
  agents: BlueprintAgentSpec[];
  connections: AgentConnection[];
  workflow_steps: BlueprintWorkflowStep[];
}

export interface WizardMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface ArchifyDiagramLayer {
  name: string;
  description: string;
  nodeIds: string[];
}

export interface ArchifyDiagramNode {
  id: string;
  label: string;
  type: 'chief' | 'tool-heavy' | 'pure-inference' | 'user';
  tier: string;
  toolsCount: number;
}

export interface ArchifyDiagramEdge {
  from: string;
  to: string;
  channel: string;
  label?: string;
}

export interface ArchifyDiagramPayload {
  format: 'archify-ir';
  version: string;
  title: string;
  layers: ArchifyDiagramLayer[];
  nodes: ArchifyDiagramNode[];
  edges: ArchifyDiagramEdge[];
  htmlArtifact: string;
}

export interface WizardChatResponse {
  message: string;
  blueprint: ArchitectureBlueprint | null;
  diagram: ArchifyDiagramPayload | null;
  completed: boolean;
}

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

export interface WizardPresetResponse {
  blueprint: ArchitectureBlueprint;
  diagram: ArchifyDiagramPayload | null;
}
