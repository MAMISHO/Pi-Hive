import { Module } from '@nestjs/common';
import { WIZARD_LLM_PORT } from '../domain/ports/wizard-llm.port.js';
import { DIAGRAM_RENDERER_PORT } from '../domain/ports/diagram-renderer.port.js';
import { PiWizardLlmAdapter } from './llm/pi-wizard-llm.adapter.js';
import { ArchifyDiagramAdapter } from './diagram/archify-diagram.adapter.js';
import { AppSettingsModule } from '../../app-settings/app-settings.module.js';

@Module({
  imports: [AppSettingsModule],
  providers: [
    {
      provide: WIZARD_LLM_PORT,
      useClass: PiWizardLlmAdapter,
    },
    {
      provide: DIAGRAM_RENDERER_PORT,
      useClass: ArchifyDiagramAdapter,
    },
  ],
  exports: [WIZARD_LLM_PORT, DIAGRAM_RENDERER_PORT],
})
export class WizardInfraModule {}
