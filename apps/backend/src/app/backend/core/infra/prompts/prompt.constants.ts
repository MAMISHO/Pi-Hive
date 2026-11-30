export const PROMPTS_DIR = 'prompts';

export const PROMPT_FILES = {
  SYSTEM_DEFAULT: 'system-default.md',
  CHIEF_DEFAULT: 'chief-default.md',
  WORKER_COORDINATION: 'worker-coordination.md',
  MEMORY_EXPLORATION: 'memory-exploration.md',
  EPHEMERAL_DELEGATION_POLICY: 'coordination/ephemeral-delegation-policy.md',
  EPHEMERAL_EXECUTION_DISCIPLINE: 'coordination/ephemeral-execution-discipline.md',
  MEMORY_BACKED_DELEGATION: 'coordination/memory-backed-delegation.md',
  BRANCH_CALLBACK_CONTINUITY: 'coordination/branch-callback-continuity.md',
  CANNOT_DELEGATE_TO_EPHEMERAL: 'guards/cannot-delegate-to-ephemeral.md',
  EPHEMERAL_CANNOT_SPAWN_EPHEMERAL: 'guards/ephemeral-cannot-spawn-ephemeral.md',
  TOOL_BUDGET_EXHAUSTION_RECOVERY: 'guards/tool-budget-exhaustion-recovery.md',
  READONLY_INSPECTION_STEER: 'guards/readonly-inspection-steer.md',
} as const;

export const PROMPT_IDS = {
  SYSTEM_DEFAULT: 'system-default',
} as const;

export const DEFAULT_SYSTEM_PROMPT_ID = PROMPT_IDS.SYSTEM_DEFAULT;
export const DEFAULT_SYSTEM_PROMPT_NAME = 'Pi-Hive Default System Prompt';
