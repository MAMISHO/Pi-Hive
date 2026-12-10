import { ToolBudgetGuard } from './tool-budget-guard.js';

describe('ToolBudgetGuard', () => {
  it('blocks duplicate read-only calls in-turn and clears cache after a mutating tool call', () => {
    const guard = new ToolBudgetGuard();

    expect(guard.beforeCall('read', { path: 'src/a.ts', start: 1 })).toEqual({ allow: true });
    // Identical args with different key order should still be treated as duplicate
    expect(guard.beforeCall('read', { start: 1, path: 'src/a.ts' })).toEqual({
      allow: false,
      cachedMessage:
        '[CACHED_IN_TURN: identical read already executed in this turn; reuse previous output instead of re-reading.]',
    });

    // Different read-only call is allowed
    expect(guard.beforeCall('grep', { pattern: 'foo', path: 'src' })).toEqual({ allow: true });
    expect(guard.beforeCall('grep', { pattern: 'foo', path: 'src' }).allow).toBe(false);

    // Mutating tool call clears the read-only signature set
    expect(guard.beforeCall('edit', { path: 'src/a.ts' })).toEqual({ allow: true });

    // Previously cached reads are allowed again after mutation
    expect(guard.beforeCall('read', { path: 'src/a.ts', start: 1 })).toEqual({ allow: true });
    expect(guard.beforeCall('grep', { pattern: 'foo', path: 'src' })).toEqual({ allow: true });
  });

  it('emits null below 75%, SYSTEM BUDGET WARNING at 75% (18/25), and SYSTEM BUDGET CHECKPOINT at N-1 (24/25)', () => {
    const guard = new ToolBudgetGuard({ maxToolCalls: 25, warnThresholdRatio: 0.75 });

    // Calls 1..17: below 75% (warnAt = Math.floor(25 * 0.75) = 18)
    for (let i = 1; i <= 17; i++) {
      const res = guard.recordCall('read');
      expect(res.callsUsed).toBe(i);
      expect(res.maxToolCalls).toBe(25);
      expect(res.isCheckpointTurn).toBe(false);
      expect(res.isExhausted).toBe(false);
      expect(res.warningBanner).toBeNull();
    }

    // Call 18: 75% warning
    const warn18 = guard.recordCall('read');
    expect(warn18.callsUsed).toBe(18);
    expect(warn18.isCheckpointTurn).toBe(false);
    expect(warn18.isExhausted).toBe(false);
    expect(warn18.warningBanner).toBe(
      '[SYSTEM BUDGET WARNING: 18/25 tool calls used. Stop exploring: close with a partial result/checkpoint or delegate the remaining work in small batches to ephemeral workers within the next 7 calls.]',
    );

    // Calls 19..23: still warning
    for (let i = 19; i <= 23; i++) {
      const res = guard.recordCall('read');
      expect(res.isCheckpointTurn).toBe(false);
      expect(res.isExhausted).toBe(false);
      expect(res.warningBanner).toContain(`SYSTEM BUDGET WARNING: ${i}/25`);
    }

    // Call 24: N-1 checkpoint
    const checkpoint24 = guard.recordCall('read');
    expect(checkpoint24.callsUsed).toBe(24);
    expect(checkpoint24.isCheckpointTurn).toBe(true);
    expect(checkpoint24.isExhausted).toBe(false);
    expect(checkpoint24.warningBanner).toBe(
      '[SYSTEM BUDGET CHECKPOINT: 24/25 tool calls used. DO NOT call any more tools. Output a concise structured checkpoint now: (1) files read/modified, (2) verified facts, (3) exact remaining step.]',
    );
  });

  it('defaults warnThresholdRatio to 0.70 (17/25)', () => {
    const guard = new ToolBudgetGuard({ maxToolCalls: 25 });
    for (let i = 1; i <= 16; i++) {
      expect(guard.recordCall('read').warningBanner).toBeNull();
    }
    const warn17 = guard.recordCall('read');
    expect(warn17.callsUsed).toBe(17);
    expect(warn17.warningBanner).toContain('SYSTEM BUDGET WARNING: 17/25');
    expect(warn17.warningBanner).toContain('ephemeral workers');
  });

  it('triggers isExhausted at 25/25', () => {
    const guard = new ToolBudgetGuard({ maxToolCalls: 25 });

    for (let i = 1; i <= 24; i++) {
      expect(guard.recordCall('read').isExhausted).toBe(false);
    }

    const exhausted = guard.recordCall('read');
    expect(exhausted.callsUsed).toBe(25);
    expect(exhausted.maxToolCalls).toBe(25);
    expect(exhausted.isCheckpointTurn).toBe(true);
    expect(exhausted.isExhausted).toBe(true);
    expect(exhausted.warningBanner).toContain('SYSTEM BUDGET CHECKPOINT: 25/25');
  });
});
