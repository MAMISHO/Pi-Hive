import { Inject, Injectable } from '@nestjs/common';
import { IWizardLlmPort, WIZARD_LLM_PORT } from '../../domain/ports/wizard-llm.port.js';
import { DIAGRAM_RENDERER_PORT, IDiagramRendererPort } from '../../domain/ports/diagram-renderer.port.js';
import { BlueprintParserDomain } from '../../domain/services/blueprint-parser.domain.js';
import { WizardMessage, WizardChatResponse } from '../../domain/models/wizard-chat.interface.js';
import { WIZARD_ARCHITECT_SYSTEM_PROMPT } from '../../infra/prompts/wizard-architect.prompt.js';

@Injectable()
export class ChatWizardUseCase {
  constructor(
    @Inject(WIZARD_LLM_PORT) private readonly llmPort: IWizardLlmPort,
    @Inject(DIAGRAM_RENDERER_PORT) private readonly diagramRenderer: IDiagramRendererPort,
  ) {}

  async execute(messages: WizardMessage[]): Promise<WizardChatResponse> {
    const rawReply = await this.llmPort.chat(messages, WIZARD_ARCHITECT_SYSTEM_PROMPT);
    const blueprint = BlueprintParserDomain.extractAndValidate(rawReply);
    const diagram = blueprint ? this.diagramRenderer.render(blueprint) : null;

    // Determinar si el arquitecto considera que la arquitectura está completa (por ej, si incluye un JSON válido)
    const completed = blueprint !== null;

    return {
      message: rawReply,
      blueprint,
      diagram,
      completed,
    };
  }
}
