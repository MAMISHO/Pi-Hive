import { Module } from '@nestjs/common';
import { WizardApplicationModule } from './application/wizard-application.module.js';
import { WizardInfraModule } from './infra/wizard-infra.module.js';
import { WizardHttpInfraModule } from './infra/http/wizard-http-infra.module.js';

@Module({
  imports: [
    WizardApplicationModule,
    WizardInfraModule,
    WizardHttpInfraModule,
  ],
})
export class WizardModule {}
