import { Body, Controller, Get, Inject, Post, Param } from '@nestjs/common';
import { ChatWizardUseCase } from '../../../application/use-cases/chat-wizard.use-case.js';
import { MaterializeBlueprintUseCase } from '../../../application/use-cases/materialize-blueprint.use-case.js';
import { GetWizardPresetsUseCase } from '../../../application/use-cases/get-wizard-presets.use-case.js';
import { DIAGRAM_RENDERER_PORT, IDiagramRendererPort } from '../../../domain/ports/diagram-renderer.port.js';
import { WizardMessage } from '../../../domain/models/wizard-chat.interface.js';
import { ArchitectureBlueprint } from '../../../domain/models/wizard-blueprint.interface.js';

@Controller('api/workspaces/:workspaceId/wizard')
export class WizardController {
  constructor(
    private readonly chatWizardUseCase: ChatWizardUseCase,
    private readonly materializeBlueprintUseCase: MaterializeBlueprintUseCase,
    private readonly getWizardPresetsUseCase: GetWizardPresetsUseCase,
    @Inject(DIAGRAM_RENDERER_PORT) private readonly diagramRenderer: IDiagramRendererPort,
  ) {}

  @Post('chat')
  async chat(
    @Param('workspaceId') workspaceId: string,
    @Body() body: { messages: WizardMessage[] },
  ) {
    const messages = body?.messages || [];
    return this.chatWizardUseCase.execute(messages);
  }

  @Post('materialize')
  async materialize(
    @Param('workspaceId') workspaceId: string,
    @Body() body: { blueprint: ArchitectureBlueprint; options?: { chiefAction?: 'replace_existing' | 'create_additional' | 'degrade_to_orchestrator' } },
  ) {
    const blueprint = body?.blueprint;
    if (!blueprint) {
      throw new Error('Blueprint es requerido para la materialización.');
    }
    return this.materializeBlueprintUseCase.execute(workspaceId, blueprint, body?.options);
  }

  @Get('presets/landing-pipeline')
  async getLandingPipelinePreset(@Param('workspaceId') workspaceId: string) {
    const blueprint = this.getWizardPresetsUseCase.getLandingPipelinePreset();
    const diagram = this.diagramRenderer.render(blueprint);
    return {
      blueprint,
      diagram,
    };
  }
}
