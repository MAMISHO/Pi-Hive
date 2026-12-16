export const CANONICAL_EXECUTION_TOOLS = ['bash', 'read', 'edit', 'write', 'grep', 'find', 'ls'] as const;

const CANONICAL_TOOL_SET = new Set<string>(CANONICAL_EXECUTION_TOOLS);

const EXTERNAL_TOOL_ALIASES: Record<string, string> = {
  run_command: 'bash',
  shell: 'bash',
  exec: 'bash',
  execute: 'bash',
  view_file: 'read',
  read_file: 'read',
  write_to_file: 'write',
  write_file: 'write',
  replace_file_content: 'edit',
  multi_replace_file_content: 'edit',
  edit_file: 'edit',
  grep_search: 'grep',
  find_by_name: 'find',
  list_dir: 'ls',
};

/** Normalize external/ACP tool aliases to canonical Pi-Hive tool names. */
export function normalizeToolName(rawName: string): string {
  const trimmed = String(rawName || '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (EXTERNAL_TOOL_ALIASES[lower]) return EXTERNAL_TOOL_ALIASES[lower];
  if (CANONICAL_TOOL_SET.has(lower)) return lower;
  return trimmed;
}

/** Normalize and deduplicate a list of tool names, falling back when empty or omitted. */
export function normalizeToolList(
  rawTools?: readonly string[] | null,
  fallback?: readonly string[],
): string[] {
  const normalized: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(rawTools)) {
    for (const raw of rawTools) {
      const canonical = normalizeToolName(String(raw ?? ''));
      if (!canonical || seen.has(canonical)) continue;
      seen.add(canonical);
      normalized.push(canonical);
    }
  }
  if (normalized.length === 0 && fallback) {
    return [...fallback];
  }
  return normalized;
}

/** Return true if any normalized tool grants shell execution or file editing/writing. */
export function hasShellOrWriteTool(tools?: readonly string[] | null): boolean {
  const normalized = normalizeToolList(tools);
  return normalized.some((t) => t === 'bash' || t === 'edit' || t === 'write');
}

/**
 * Enforce native ACP shell/file isolation only on pure orchestration agents
 * (non-ephemeral CHIEF or non-ephemeral agents without shell/write permissions).
 */
export function shouldEnforceAcpIsolation(
  agent: { role?: string | null; is_ephemeral?: boolean | null } | null | undefined,
  sessionTools?: readonly string[] | null,
): boolean {
  if (agent?.is_ephemeral) return false;
  return agent?.role === 'CHIEF' || !hasShellOrWriteTool(sessionTools);
}

/**
 * Blocks native ACP CLI subagent tools (`agent`, `task`) when the session
 * already exposes Pi-Hive's `delegate_task` or `spawn_ephemeral_worker` tools.
 */
export function validateNativeSubagentToolCall(
  toolName: string,
  sessionTools?: readonly string[] | null,
): { allowed: boolean; reason?: string } {
  const normalizedName = String(toolName || '').trim().toLowerCase();
  if (normalizedName !== 'agent' && normalizedName !== 'task') {
    return { allowed: true };
  }
  const hasPiHiveDelegation =
    Array.isArray(sessionTools) &&
    (sessionTools.includes('delegate_task') || sessionTools.includes('spawn_ephemeral_worker'));
  if (!hasPiHiveDelegation) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Native subagent tool "${toolName}" is blocked when Pi-Hive delegation is available. Use "delegate_task" (for roster agents) or "spawn_ephemeral_worker" (for ephemeral Pi-Hive workers) instead.`,
  };
}
