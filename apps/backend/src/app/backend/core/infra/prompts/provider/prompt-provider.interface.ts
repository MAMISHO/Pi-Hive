export const IPromptProviderToken = 'IPromptProvider';

export interface IPromptProvider {
  get(name: string): string;
  getSystemDefault(): string;
  getChiefDefault(): string;
  getWorkerCoordination(): string;
  getMemoryExploration(): string;
  getEphemeralDelegationPolicy(): string;
  getEphemeralExecutionDiscipline(): string;
  getMemoryBackedDelegation(): string;
  getBranchCallbackContinuity(): string;
  getCannotDelegateToEphemeral(): string;
  getEphemeralCannotSpawnEphemeral(): string;
  getToolBudgetExhaustionRecovery(): string;
  getReadonlyInspectionSteer(): string;
}
