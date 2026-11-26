import { Module } from '@nestjs/common';
import { ChatWizardUseCase } from './use-cases/chat-wizard.use-case.js';
import { MaterializeBlueprintUseCase } from './use-cases/materialize-blueprint.use-case.js';
import { GetWizardPresetsUseCase } from './use-cases/get-wizard-presets.use-case.js';
import { WizardInfraModule } from '../infra/wizard-infra.module.js';
import { AgentModule } from '../../agent/agent.module.js';
import { WorkspaceModule } from '../../workspace/workspace.module.js';

@Module({
  imports: [WizardInfraModule, AgentModule, WorkspaceModule],
  providers: [
    ChatWizardUseCase,
    MaterializeBlueprintUseCase,
    GetWizardPresetsUseCase,
  ],
  exports: [
    ChatWizardUseCase,
    MaterializeBlueprintUseCase,
    GetWizardPresetsUseCase,
    WizardInfraModule,
  ],
})
export class WizardApplicationModule {}
