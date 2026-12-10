/**
 * Generic agent-runtime resilience helpers (pure, unit-testable).
 *
 * Prompt-cache rule: nothing here is meant for the systemPrompt. Every string produced
 * by these helpers is dynamic (per turn / per task) and must only be injected into
 * promptText, tool results, steer banners or task payloads/responses.
 */
import * as path from 'node:path';

// ---------------------------------------------------------------------------
// 1. Progress tracking + checkpoint on tool-budget exhaustion
// ---------------------------------------------------------------------------

const WRITE_TOOLS = new Set(['write', 'edit', 'write_file', 'edit_file', 'multi_edit', 'apply_patch', 'create_file']);

export interface ToolProgressEntry {
  tool: string;
  target?: string;
  ok?: boolean;
  note?: string;
}

function pickTarget(args: any): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const v = args.path ?? args.file_path ?? args.filePath ?? args.file ?? args.target ?? args.command ?? args.pattern;
  if (v == null) return undefined;
  return String(v).replace(/\s+/g, ' ').trim().slice(0, 120) || undefined;
}

export class TurnProgressTracker {
  private readonly entries: ToolProgressEntry[] = [];
  private readonly pendingById = new Map<string, ToolProgressEntry>();
  readonly filesWritten = new Set<string>();
  lastError: string | null = null;
  okCount = 0;
  errCount = 0;

  constructor(private readonly maxEntries = 8) {}

  onStart(toolName: string, args: any, toolCallId?: string): void {
    const tool = String(toolName || '').trim() || 'tool';
    const entry: ToolProgressEntry = { tool, target: pickTarget(args) };
    this.entries.push(entry);
    if (this.entries.length > 50) this.entries.shift();
    if (toolCallId) this.pendingById.set(String(toolCallId), entry);
    if (WRITE_TOOLS.has(tool.toLowerCase())) {
      const p = args?.path ?? args?.file_path ?? args?.filePath;
      if (p) this.filesWritten.add(String(p));
    }
  }

  onEnd(toolName: string, isError: boolean, summary: string, toolCallId?: string): void {
    const tool = String(toolName || '').trim() || 'tool';
    let entry = toolCallId ? this.pendingById.get(String(toolCallId)) : undefined;
    if (!entry) entry = [...this.entries].reverse().find((e) => e.tool === tool && e.ok === undefined);
    if (!entry) { entry = { tool }; this.entries.push(entry); }
    entry.ok = !isError;
    if (isError) {
      this.errCount++;
      const msg = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 240);
      entry.note = msg.slice(0, 120);
      this.lastError = `${tool}: ${msg}`;
    } else {
      this.okCount++;
    }
  }

  /** Compact structured checkpoint (bounded size, safe to send to the parent). */
  buildCheckpoint(reason: string, callsUsed?: number, maxCalls?: number): string {
    const recent = this.entries.slice(-this.maxEntries).map((e) => {
      const st = e.ok === undefined ? 'pending' : e.ok ? 'ok' : 'err';
      return `- ${e.tool}${e.target ? ` ${e.target}` : ''} → ${st}${e.note ? ` (${e.note})` : ''}`;
    });
    const files = [...this.filesWritten].slice(0, 15);
    return [
      `[CHECKPOINT | status=PARTIAL | code=tool_budget_exhausted${callsUsed != null ? ` | calls=${callsUsed}/${maxCalls ?? '?'}` : ''} | ok=${this.okCount} | err=${this.errCount}]`,
      `reason: ${String(reason || '').slice(0, 300)}`,
      `files_written: ${files.length ? files.join(', ') : '(none)'}`,
      `last_error: ${this.lastError ? this.lastError : '(none)'}`,
      'recent_tool_calls:',
      ...(recent.length ? recent : ['- (none)']),
      'next_action: continuar desde este checkpoint (no relanzar inspectores); delegar el resto en lotes pequeños o cerrar con resultado parcial.',
    ].join('\n');
  }
}

export function isToolBudgetExhaustionReason(reason: string | null | undefined): boolean {
  return /presupuesto de herramientas agotado/i.test(String(reason || ''));
}

// ---------------------------------------------------------------------------
// 2. Structured, non-truncated delegation result block
// ---------------------------------------------------------------------------

export interface DelegationResultBlockInput {
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'RETRYABLE';
  errorCode?: string | null;
  errorMessage?: string | null;
  artifacts?: string[];
  evidencePath?: string | null;
  nextAction?: string | null;
}

/** Short block that is always delivered verbatim (never sliced) ahead of any summary. */
export function buildDelegationResultBlock(input: DelegationResultBlockInput): string {
  const artifacts = (input.artifacts || []).filter(Boolean).slice(0, 10).map((a) => String(a).slice(0, 200));
  const lines = [
    '[RESULT BLOCK]',
    `status: ${input.status}`,
    `error: ${input.errorCode ? `${input.errorCode} — ${String(input.errorMessage || '').replace(/\s+/g, ' ').trim().slice(0, 400)}` : '(none)'}`,
    `artifacts: ${artifacts.length ? artifacts.join(', ') : '(none)'}`,
    `evidence: ${input.evidencePath ? `${input.evidencePath} (léelo directamente con \`read\` si necesitas el detalle; no lances inspectores)` : '(inline)'}`,
    `next_action: ${String(input.nextAction || (input.status === 'COMPLETED' ? 'integrar resultado y continuar el plan' : 'decidir reintento/estrategia con el error literal')).slice(0, 300)}`,
    '[/RESULT BLOCK]',
  ];
  return lines.join('\n');
}

/** Extracts file paths mentioned in a response (best effort, bounded). */
export function extractArtifactPaths(text: string, max = 8): string[] {
  const out = new Set<string>();
  const re = /(?:^|[\s`'"(])((?:\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+\.[a-zA-Z0-9]{1,8})(?=[\s`'"),:;.]|$)/g;
  let m: RegExpExecArray | null;
  const s = String(text || '');
  while ((m = re.exec(s)) && out.size < max) out.add(m[1]);
  return [...out];
}

/** Composes final callback body: structured block (intact) + bounded summary. */
export function composeDelegationCallbackBody(
  responseText: string,
  opts: { evidencePath?: string | null; sha256?: string | null; summaryLimit?: number; extraArtifacts?: string[] },
): string {
  const limit = opts.summaryLimit ?? 2000;
  const text = String(responseText || '').trim();
  const block = buildDelegationResultBlock({
    status: 'COMPLETED',
    artifacts: [...(opts.extraArtifacts || []), ...extractArtifactPaths(text)],
    evidencePath: opts.evidencePath || null,
  });
  if (!opts.evidencePath || text.length <= limit) return `${block}\n${text}`;
  return `${block}\n${text.slice(0, limit).trim()}\n...\n[EVIDENCIA COMPLETA: ${opts.evidencePath}${opts.sha256 ? ` (sha256=${opts.sha256.slice(0, 12)}...)` : ''}]`;
}

/** Ensures the workspace evidence dir is readable by any agent (incl. ephemeral children). */
export function withEvidenceReadPath(allowedPaths: string[] | null | undefined, cwd: string): string[] {
  const list = (allowedPaths || []).map((p) => String(p || '').trim()).filter(Boolean);
  if (!list.length) return list; // empty list = unrestricted semantics preserved by callers
  const evidenceDir = path.join(cwd, '.pi-hive', 'evidence');
  const covered = list.some((root) => {
    const abs = path.isAbsolute(root) ? root : path.join(cwd, root);
    const rel = path.relative(abs, evidenceDir);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
  return covered ? list : [...list, evidenceDir];
}

// ---------------------------------------------------------------------------
// 3. Read-only ephemeral chain detection
// ---------------------------------------------------------------------------

const READ_ONLY_TOOL_SET = new Set(['read', 'read_file', 'grep', 'find', 'ls', 'list_dir']);
const READ_INTENT_RE = /\b(lee|leer|read|inspecciona|inspect|revisa|review|tail|cat|muestra|show|extrae|extract|averigua|find out|evidencia|evidence|log|diagn[oó]stic)/i;
const WRITE_INTENT_RE = /\b(escribe|write|edita|edit|crea|create|implementa|implement|corrige|fix|modifica|modify|aplica|apply|genera|generate|refactor)/i;

export interface ChainTaskLike {
  id: number;
  sender_agent_id: string;
  receiver_agent_id: string;
  payload?: string | null;
  root_task_id?: number | null;
  allowed_tools?: string[] | null;
}

export function isReadOnlyEphemeralTask(t: ChainTaskLike): boolean {
  if (!String(t.receiver_agent_id || '').startsWith('ephemeral-')) return false;
  if (Array.isArray(t.allowed_tools) && t.allowed_tools.length) {
    return t.allowed_tools.every((x) => READ_ONLY_TOOL_SET.has(String(x).toLowerCase()));
  }
  const body = String(t.payload || '').replace(/^\[DELEGATION[^\]]*\]\s*/i, '');
  return READ_INTENT_RE.test(body) && !WRITE_INTENT_RE.test(body);
}

/** Counts trailing consecutive read-only ephemeral spawns by `agentId` under `rootTaskId`. */
export function countConsecutiveReadOnlyEphemerals(tasks: ChainTaskLike[], agentId: string, rootTaskId: number): number {
  const mine = tasks
    .filter((t) => Number(t.root_task_id || t.id) === rootTaskId && String(t.sender_agent_id) === String(agentId))
    .filter((t) => !/^\[DELEGATION (RESULT|FAILED|PROGRESS)/i.test(String(t.payload || '')))
    .sort((a, b) => Number(b.id) - Number(a.id));
  let n = 0;
  for (const t of mine) {
    if (isReadOnlyEphemeralTask(t)) n++;
    else break;
  }
  return n;
}

export function buildReadOnlyChainWarning(count: number, threshold = 2): string | null {
  if (count <= threshold) return null;
  return `[AVISO CADENA DE LECTURA] Has lanzado ${count} efímeros consecutivos de solo lectura para esta tarea raíz sin progreso. NO lances otro inspector: lee tú mismo el fichero de evidencia indicado en el [RESULT BLOCK] (\`read\`) o actúa ya (delegar la acción concreta, cerrar con resultado parcial o escalar).`;
}

// ---------------------------------------------------------------------------
// 4. Quota / rate-limit detection and requeue scheduling
// ---------------------------------------------------------------------------

export interface QuotaErrorInfo {
  isQuota: boolean;
  resetAt: Date | null;
  retryAfterMs: number | null;
}

const QUOTA_RE = /(quota\s*(exceeded|exhausted)|rate[\s_-]?limit|too many requests|\b429\b|resource[_\s]exhausted|usage limit|insufficient_quota)/i;

export function parseQuotaError(message: string | null | undefined, now: Date = new Date()): QuotaErrorInfo {
  const msg = String(message || '');
  if (!QUOTA_RE.test(msg)) return { isQuota: false, resetAt: null, retryAfterMs: null };
  let resetAt: Date | null = null;
  const iso = msg.match(/reset[s]?\s*(?:at|on)?\s*:?\s*(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/i);
  if (iso) {
    const d = new Date(iso[1]);
    if (!Number.isNaN(d.getTime())) resetAt = d;
  }
  let retryAfterMs: number | null = null;
  const ra = msg.match(/(?:retry[\s-]?after|try again in|resets? in)\s*:?\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?|m|min|minutes?|h|hours?)?/i);
  if (ra) {
    const v = parseFloat(ra[1]);
    const u = (ra[2] || 's').toLowerCase();
    const mult = u === 'ms' ? 1 : u.startsWith('h') ? 3_600_000 : u.startsWith('m') && u !== 'ms' ? 60_000 : 1000;
    retryAfterMs = Math.round(v * mult);
  }
  if (resetAt && retryAfterMs == null) retryAfterMs = Math.max(0, resetAt.getTime() - now.getTime());
  return { isQuota: true, resetAt, retryAfterMs };
}

/** Delay before requeue: reset time (+jitter margin) or exponential backoff; capped. */
export function computeQuotaRequeueDelayMs(info: QuotaErrorInfo, attempt: number, opts?: { baseMs?: number; maxMs?: number; marginMs?: number }): number {
  const base = opts?.baseMs ?? 60_000;
  const max = opts?.maxMs ?? 6 * 3_600_000;
  const margin = opts?.marginMs ?? 15_000;
  if (info.retryAfterMs != null) return Math.min(max, info.retryAfterMs + margin);
  return Math.min(max, base * Math.pow(2, Math.max(0, attempt)));
}

export const MAX_QUOTA_REQUEUE_ATTEMPTS = 5;

export function buildQuotaRetryMessage(info: QuotaErrorInfo, delayMs: number, attempt: number): string {
  const when = new Date(Date.now() + delayMs).toISOString();
  return `⏳ [RETRYABLE | code=provider_quota | attempt=${attempt + 1}/${MAX_QUOTA_REQUEUE_ATTEMPTS}] Cuota/rate-limit del proveedor${info.resetAt ? ` (reset ${info.resetAt.toISOString()})` : ''}. Reencolado automático hacia ${when}. El delegador NO debe reintentar ni escalar.`;
}
