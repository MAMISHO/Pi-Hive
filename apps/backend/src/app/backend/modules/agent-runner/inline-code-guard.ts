export interface InlineCodeCheckResult {
  allowed: boolean;
  reason?: string;
}

const INLINE_CODE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'python -c',
    regex: /(?:^|[;&|\s(])python(?:3|2)?(?:\s+[^\s;&|]+)*\s+-c(?:\s|$|['"])/i,
  },
  {
    label: 'node -e / --eval',
    regex: /(?:^|[;&|\s(])node(?:js)?(?:\s+[^\s;&|]+)*\s+(?:-e|--eval)(?:\s|=|$|['"])/i,
  },
  {
    label: 'ruby -e',
    regex: /(?:^|[;&|\s(])ruby(?:\s+[^\s;&|]+)*\s+-e(?:\s|$|['"])/i,
  },
  {
    label: 'perl -e',
    regex: /(?:^|[;&|\s(])perl(?:\s+[^\s;&|]+)*\s+-[eE](?:\s|$|['"])/i,
  },
  {
    label: 'interpreter heredoc',
    regex: /(?:^|[;&|\s(])(?:python(?:3|2)?|node(?:js)?|ruby|perl)\b[^\n]*<</i,
  },
];

export function validateInlineCodeExecution(
  toolName: string,
  input: unknown,
  allowInlineCode: boolean,
): InlineCodeCheckResult {
  if (allowInlineCode) {
    return { allowed: true };
  }

  const normalizedTool = String(toolName || '').trim().toLowerCase();
  if (normalizedTool !== 'bash') {
    return { allowed: true };
  }

  const command =
    typeof input === 'object' && input !== null
      ? String((input as Record<string, unknown>).command ?? (input as Record<string, unknown>).cmd ?? '')
      : '';

  if (!command.trim()) {
    return { allowed: true };
  }

  for (const pattern of INLINE_CODE_PATTERNS) {
    if (pattern.regex.test(command)) {
      return {
        allowed: false,
        reason: `Inline code execution (${pattern.label}) is disabled for this agent (allow_inline_code=false). Use the allowed scripts or tools instead.`,
      };
    }
  }

  return { allowed: true };
}
