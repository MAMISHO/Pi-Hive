import { Inject, Injectable } from '@nestjs/common';
import { IPromptProviderToken, type IPromptProvider } from './provider/prompt-provider.interface.js';
import { DEFAULT_SYSTEM_PROMPT_ID, DEFAULT_SYSTEM_PROMPT_NAME } from './prompt.constants.js';

@Injectable()
export class PromptCatalogService {
  constructor(@Inject(IPromptProviderToken) private readonly provider: IPromptProvider) {}

  get systemDefaultId(): string { return DEFAULT_SYSTEM_PROMPT_ID; }
  get systemDefaultName(): string { return DEFAULT_SYSTEM_PROMPT_NAME; }
  get systemDefaultContent(): string { return this.provider.getSystemDefault(); }
  get chiefDefaultContent(): string { return this.provider.getChiefDefault(); }
  get workerCoordinationContent(): string { return this.provider.getWorkerCoordination(); }
  get memoryExplorationContent(): string { return this.provider.getMemoryExploration(); }
  get ephemeralDelegationPolicyContent(): string { return this.provider.getEphemeralDelegationPolicy(); }
  get ephemeralExecutionDisciplineContent(): string { return this.provider.getEphemeralExecutionDiscipline(); }
  get memoryBackedDelegationContent(): string { return this.provider.getMemoryBackedDelegation(); }
  get branchCallbackContinuityContent(): string { return this.provider.getBranchCallbackContinuity(); }
  get cannotDelegateToEphemeralContent(): string { return this.provider.getCannotDelegateToEphemeral(); }
  get ephemeralCannotSpawnEphemeralContent(): string { return this.provider.getEphemeralCannotSpawnEphemeral(); }
  get toolBudgetExhaustionRecoveryContent(): string { return this.provider.getToolBudgetExhaustionRecovery(); }
  get readonlyInspectionSteerContent(): string { return this.provider.getReadonlyInspectionSteer(); }

  renderChief(template: string, teamRoster: string): string {
    return (template || this.chiefDefaultContent).replace('{{TEAM_ROSTER}}', teamRoster);
  }

  renderWorkerCoordination(teamRoster: string): string {
    return this.workerCoordinationContent.replace('{{TEAM_ROSTER}}', teamRoster);
  }

  renderCannotDelegateToEphemeral(targetNickname: string): string {
    return this.cannotDelegateToEphemeralContent.replace('{{TARGET_NICKNAME}}', targetNickname);
  }

  renderEphemeralCannotSpawnEphemeral(): string {
    return this.ephemeralCannotSpawnEphemeralContent;
  }

  renderToolBudgetExhaustionRecovery(): string {
    return this.toolBudgetExhaustionRecoveryContent;
  }

  renderReadonlyInspectionSteer(count: number): string {
    return this.readonlyInspectionSteerContent.replace('{{COUNT}}', String(count));
  }
}
