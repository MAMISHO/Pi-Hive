export interface ToolBudgetGuardOptions {
  maxToolCalls?: number;
  warnThresholdRatio?: number;
}

export interface BeforeCallResult {
  allow: boolean;
  cachedMessage?: string;
}

export interface RecordCallResult {
  callsUsed: number;
  maxToolCalls: number;
  isCheckpointTurn: boolean;
  isExhausted: boolean;
  warningBanner: string | null;
}

const READ_ONLY_TOOLS = new Set([
  'read',
  'read_file',
  'grep',
  'find',
  'ls',
  'list_dir',
]);

const CACHED_IN_TURN_MESSAGE =
  '[CACHED_IN_TURN: identical read already executed in this turn; reuse previous output instead of re-reading.]';

function stableStringify(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'number' || t === 'boolean' || t === 'bigint') return String(value);
  if (t !== 'object') return JSON.stringify(String(value));

  const obj = value as object;
  if (seen.has(obj)) return '"[Circular]"';
  seen.add(obj);

  try {
    if (Array.isArray(obj)) {
      return '[' + obj.map((item) => stableStringify(item, seen)).join(',') + ']';
    }
    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const k of keys) {
      if (record[k] === undefined) continue;
      entries.push(`${JSON.stringify(k)}:${stableStringify(record[k], seen)}`);
    }
    return '{' + entries.join(',') + '}';
  } finally {
    seen.delete(obj);
  }
}

export class ToolBudgetGuard {
  private readonly maxToolCalls: number;
  private readonly warnThresholdRatio: number;
  private readonly readOnlySignatures = new Set<string>();
  private callsUsed = 0;

  constructor(options?: ToolBudgetGuardOptions) {
    this.maxToolCalls =
      options?.maxToolCalls !== undefined ? options.maxToolCalls : 25;
    this.warnThresholdRatio =
      options?.warnThresholdRatio !== undefined
        ? options.warnThresholdRatio
        : 0.7;
  }

  beforeCall(toolName: string, args: unknown): BeforeCallResult {
    const normalizedName = String(toolName || '').trim().toLowerCase();
    if (!READ_ONLY_TOOLS.has(normalizedName)) {
      this.readOnlySignatures.clear();
      return { allow: true };
    }

    const signature = `${normalizedName}:${stableStringify(args)}`;
    if (this.readOnlySignatures.has(signature)) {
      return {
        allow: false,
        cachedMessage: CACHED_IN_TURN_MESSAGE,
      };
    }

    this.readOnlySignatures.add(signature);
    return { allow: true };
  }

  recordCall(_toolName: string): RecordCallResult {
    this.callsUsed += 1;
    const callsUsed = this.callsUsed;
    const maxToolCalls = this.maxToolCalls;
    const warnAt = Math.floor(maxToolCalls * this.warnThresholdRatio);
    const isCheckpointTurn = callsUsed >= maxToolCalls - 1;
    const isExhausted = callsUsed >= maxToolCalls;

    let warningBanner: string | null = null;
    if (isCheckpointTurn) {
      warningBanner =
        '[SYSTEM BUDGET CHECKPOINT: ' +
        callsUsed +
        '/' +
        maxToolCalls +
        ' tool calls used. DO NOT call any more tools. Output a concise structured checkpoint now: (1) files read/modified, (2) verified facts, (3) exact remaining step.]';
    } else if (callsUsed >= warnAt) {
      warningBanner =
        '[SYSTEM BUDGET WARNING: ' +
        callsUsed +
        '/' +
        maxToolCalls +
        ' tool calls used. Stop exploring: close with a partial result/checkpoint or delegate the remaining work in small batches to ephemeral workers within the next ' +
        (maxToolCalls - callsUsed) +
        ' calls.]';
    }

    return {
      callsUsed,
      maxToolCalls,
      isCheckpointTurn,
      isExhausted,
      warningBanner,
    };
  }
}
