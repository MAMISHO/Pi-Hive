import {
  computeInstructionSignature,
  evaluateDelegationLoopGuard,
  extractTaskTotalTokens,
} from './delegation-loop-guard.js';
import { ITaskQueue } from '../task-queue/domain/models/task-queue.interface.js';

function makeTask(overrides: Partial<ITaskQueue> = {}): ITaskQueue {
  return {
    id: 100,
    sender_agent_id: 'chief-1',
    receiver_agent_id: 'worker-a',
    payload: '[DELEGATION | from=Chief | to=WorkerA]\nFix gate X in file Y',
    status: 'COMPLETED' as any,
    root_task_id: 10,
    task_flow: 'direct',
    ...overrides,
  } as ITaskQueue;
}

describe('delegation-loop-guard', () => {
  it('computes identical signature ignoring delegation header, plan slice and whitespace', () => {
    const sig1 = computeInstructionSignature('[DELEGATION | from=Chief | to=WorkerA | task->new]\n  Fix   gate X\n\n[PLAN_SLICE]\n1. step');
    const sig2 = computeInstructionSignature('fix gate x');
    expect(sig1).toBe(sig2);
  });

  it('extracts totalTokens safely from usage_json', () => {
    expect(extractTaskTotalTokens(makeTask({ usage_json: JSON.stringify({ tokens: { totalTokens: 12345 } }) } as any))).toBe(12345);
    expect(extractTaskTotalTokens(makeTask({ usage_json: 'invalid-json' } as any))).toBe(0);
    expect(extractTaskTotalTokens(makeTask())).toBe(0);
  });

  it('allows delegation when under all budgets and instruction changes (monotonic progress)', () => {
    const rootTasks = [
      makeTask({ id: 10, root_task_id: 10, payload: 'Fix contract-fidelity' }),
      makeTask({ id: 11, root_task_id: 10, payload: 'Fix responsive-grid' }),
    ];
    const res = evaluateDelegationLoopGuard({
      rootTaskId: 10,
      targetAgentId: 'worker-a',
      instruction: 'Fix widget-assembly',
      nextP2pRound: 1,
      rootTasks,
    });
    expect(res.allowed).toBe(true);
    expect(res.metrics.rootTaskCount).toBe(2);
    expect(res.metrics.repeatedSignatureCount).toBe(0);
  });

  it('blocks stagnant loop when exact same instruction is sent to same target >= maxRepeatedDelegations', () => {
    const rootTasks = [
      makeTask({ id: 10, root_task_id: 10, receiver_agent_id: 'worker-a', payload: '[DELEGATION | a]\nRun gate X' }),
      makeTask({ id: 11, root_task_id: 10, receiver_agent_id: 'worker-a', payload: '[DELEGATION | b]\nRun gate X' }),
    ];
    const res = evaluateDelegationLoopGuard({
      rootTaskId: 10,
      targetAgentId: 'worker-a',
      targetLabel: 'WorkerA',
      instruction: 'Run gate X',
      rootTasks,
      limits: { maxRepeatedDelegations: 2 },
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('stagnant_delegation_loop');
    expect(res.metrics.repeatedSignatureCount).toBe(2);
  });

  it('blocks when root task budget is exceeded', () => {
    const rootTasks = [
      makeTask({ id: 10, root_task_id: 10 }),
      makeTask({ id: 11, root_task_id: 10 }),
      makeTask({ id: 12, root_task_id: 10 }),
    ];
    const res = evaluateDelegationLoopGuard({
      rootTaskId: 10,
      targetAgentId: 'worker-b',
      instruction: 'New step',
      rootTasks,
      limits: { maxTasksPerRoot: 3 },
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('root_task_budget_exceeded');
  });

  it('blocks when root token budget is exceeded', () => {
    const rootTasks = [
      makeTask({ id: 10, root_task_id: 10, usage_json: JSON.stringify({ tokens: { totalTokens: 600_000 } }) } as any),
      makeTask({ id: 11, root_task_id: 10, usage_json: JSON.stringify({ tokens: { totalTokens: 500_000 } }) } as any),
    ];
    const res = evaluateDelegationLoopGuard({
      rootTaskId: 10,
      targetAgentId: 'worker-b',
      instruction: 'New step',
      rootTasks,
      limits: { maxTokensPerRoot: 1_000_000 },
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('root_token_budget_exceeded');
    expect(res.metrics.rootTotalTokens).toBe(1_100_000);
  });

  it('blocks when p2p round limit is exceeded', () => {
    const res = evaluateDelegationLoopGuard({
      rootTaskId: 10,
      targetAgentId: 'worker-a',
      instruction: 'Ping pong',
      nextP2pRound: 5,
      rootTasks: [],
      limits: { maxP2pRounds: 4 },
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('p2p_round_limit_exceeded');
  });
});
