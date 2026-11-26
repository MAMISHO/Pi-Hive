import { ArchitectureBlueprint } from '../models/wizard-blueprint.interface.js';
import { ArchifyDiagramPayload } from '../models/wizard-chat.interface.js';

export const DIAGRAM_RENDERER_PORT = 'DIAGRAM_RENDERER_PORT';

export interface IDiagramRendererPort {
  render(blueprint: ArchitectureBlueprint): ArchifyDiagramPayload;
}
