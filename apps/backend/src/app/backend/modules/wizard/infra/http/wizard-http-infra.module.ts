import { Module } from '@nestjs/common';
import { WizardController } from './controllers/wizard.controller.js';
import { WizardApplicationModule } from '../../application/wizard-application.module.js';
import { WizardInfraModule } from '../wizard-infra.module.js';

@Module({
  imports: [WizardApplicationModule, WizardInfraModule],
  controllers: [WizardController],
})
export class WizardHttpInfraModule {}
