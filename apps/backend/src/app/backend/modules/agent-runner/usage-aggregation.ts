export interface RunUsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  costFromProvider: boolean;
}

export function createEmptyRunUsageTotals(): RunUsageTotals {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    costFromProvider: false,
  };
}

export function accumulateRunUsage(totals: RunUsageTotals, u: any): void {
  if (!u) return;
  const input = Number(u.input || 0);
  const output = Number(u.output || 0);
  const cacheWrite = Number(u.cacheWrite || 0);
  const totalTokens = Number(u.totalTokens || 0);
  const c = u.cost || {};
  const costCacheRead = Number(c.cacheRead || 0);

  let cacheRead = Number(u.cacheRead || 0);
  if (cacheRead === 0 && costCacheRead > 0 && totalTokens > input + output + cacheWrite) {
    cacheRead = totalTokens - input - output - cacheWrite;
  }

  totals.input += input;
  totals.output += output;
  totals.cacheRead += cacheRead;
  totals.cacheWrite += cacheWrite;
  totals.totalTokens += totalTokens;
  totals.cost.input += Number(c.input || 0);
  totals.cost.output += Number(c.output || 0);
  totals.cost.cacheRead += costCacheRead;
  totals.cost.cacheWrite += Number(c.cacheWrite || 0);
  totals.cost.total += Number(c.total || 0);
  if (c.totalFromProvider) totals.costFromProvider = true;
}
