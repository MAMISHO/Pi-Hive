export type ModelTierRecommendation =
  | 'frontier-reasoning'
  | 'medium-balanced'
  | 'fast-flash'
  | 'pure-inference-cheap'
  | 'local-light';

export type AgentNature = 'tool-heavy' | 'pure-inference' | 'tool-and-vision';

export type CoordinationProfile = 'CHIEF' | 'ORCHESTRATOR' | 'DOMAIN_SUPERVISOR' | 'SPECIALIST_P2P' | 'ATOMIC_WORKER' | 'SOLO';

export interface AgentConnection {
  fromAgentId: string;
  toAgentId: string;
  channel: 'delegation' | 'file-pointer' | 'event' | 'review-feedback';
  description?: string;
}

export interface BlueprintAgentSpec {
  id: string;                          // slug único, ej: 'scout-agent', 'frontend-builder'
  name: string;                        // Nombre legible, ej: 'Scout de Código'
  role: 'CHIEF' | 'WORKER';            // CHIEF solo puede haber 1 activo por workspace
  nature: AgentNature;
  coordination_profile: CoordinationProfile;
  tier_recommendation: ModelTierRecommendation;
  suggested_providers: string[];       // ej: ['anthropic', 'openai', 'ollama']
  estimated_effort: 'low' | 'medium' | 'high';
  allowed_tools: string[];             // Vacío [] si nature === 'pure-inference'
  system_prompt_snippet: string;
  responsibilities: string[];
}

export interface ArchitectureBlueprint {
  title: string;
  description: string;
  agents: BlueprintAgentSpec[];
  connections: AgentConnection[];
  workflow_steps: {
    step: number;
    title: string;
    description: string;
    responsible_agent_id: string;
  }[];
}
