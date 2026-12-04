import { accumulateRunUsage, createEmptyRunUsageTotals } from './usage-aggregation.js';

describe('usage-aggregation', () => {
  it('preserves explicit cacheRead from usage events', () => {
    const totals = createEmptyRunUsageTotals();
    accumulateRunUsage(totals, {
      input: 1000,
      output: 200,
      cacheRead: 5000,
      cacheWrite: 100,
      totalTokens: 6300,
      cost: { input: 0.01, output: 0.02, cacheRead: 0.005, cacheWrite: 0.001, total: 0.036, totalFromProvider: true },
    });

    expect(totals.cacheRead).toBe(5000);
    expect(totals.cost.cacheRead).toBe(0.005);
    expect(totals.costFromProvider).toBe(true);
  });

  it('derives cacheRead when u.cacheRead is 0, cost.cacheRead > 0, and totalTokens > input + output + cacheWrite', () => {
    const totals = createEmptyRunUsageTotals();
    accumulateRunUsage(totals, {
      input: 1200,
      output: 300,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 9500,
      cost: { input: 0.01, output: 0.02, cacheRead: 0.008, cacheWrite: 0, total: 0.038 },
    });

    expect(totals.cacheRead).toBe(8000);
    expect(totals.input).toBe(1200);
    expect(totals.output).toBe(300);
    expect(totals.totalTokens).toBe(9500);
    expect(totals.cost.cacheRead).toBe(0.008);
  });

  it('does not derive cacheRead when cost.cacheRead is 0', () => {
    const totals = createEmptyRunUsageTotals();
    accumulateRunUsage(totals, {
      input: 1000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2000,
      cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
    });

    expect(totals.cacheRead).toBe(0);
  });

  it('accumulates across multiple turns', () => {
    const totals = createEmptyRunUsageTotals();
    accumulateRunUsage(totals, {
      input: 1000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 5200,
      cost: { cacheRead: 0.004, total: 0.01 },
    });
    accumulateRunUsage(totals, {
      input: 500,
      output: 100,
      cacheRead: 3000,
      cacheWrite: 50,
      totalTokens: 3650,
      cost: { cacheRead: 0.003, total: 0.01 },
    });

    expect(totals.cacheRead).toBe(7000);
    expect(totals.input).toBe(1500);
    expect(totals.output).toBe(300);
    expect(totals.cacheWrite).toBe(50);
    expect(totals.totalTokens).toBe(8850);
  });
});
