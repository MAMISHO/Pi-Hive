import { ArchitectureBlueprint } from './wizard-blueprint.interface.js';

export interface WizardMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface ArchifyDiagramPayload {
  format: 'archify-ir';
  version: string;
  title: string;
  layers: {
    name: string;
    description: string;
    nodeIds: string[];
  }[];
  nodes: {
    id: string;
    label: string;
    type: 'chief' | 'tool-heavy' | 'pure-inference' | 'user';
    tier: string;
    toolsCount: number;
  }[];
  edges: {
    from: string;
    to: string;
    channel: string;
    label?: string;
  }[];
  htmlArtifact: string; // HTML/SVG autocontenido interactivo con pan/zoom, búsqueda y leyenda
}

export interface WizardChatResponse {
  message: string;
  blueprint: ArchitectureBlueprint | null;
  diagram: ArchifyDiagramPayload | null;
  completed: boolean;
}
