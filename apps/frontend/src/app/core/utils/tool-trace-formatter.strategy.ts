export interface ToolTraceFormatterStrategy {
  supports(line: string): boolean;
  format(line: string): string;
}

export interface ThinkingSegment {
  kind: 'thought' | 'tool';
  text?: string;
  toolName?: string;
  target?: string;
  status?: string;
  detail?: string;
  isUpdate?: boolean;
}

export class CmdAcpToolTraceStrategy implements ToolTraceFormatterStrategy {
  supports(line: string): boolean {
    return /^\[Cmd tool(?:\s+update)?:\s*.+\]$/i.test(line.trim());
  }

  format(line: string): string {
    const t = line.trim();
    const m = t.match(/^\[Cmd tool(?:\s+update)?:\s*(.+)\s+—\s+([^\]]+)\]$/i);
    if (m) return `⚙ ${m[1]} (${m[2]})`;
    const mPlain = t.match(/^\[Cmd tool(?:\s+update)?:\s*(.+)\]$/i);
    return mPlain ? `⚙ ${mPlain[1]}` : line;
  }
}

export class AntigravityToolTraceStrategy implements ToolTraceFormatterStrategy {
  supports(line: string): boolean {
    return /^\[Antigravity tool(?:\s+update)?:\s*.+\]$/i.test(line.trim());
  }

  format(line: string): string {
    const t = line.trim();
    const m = t.match(/^\[Antigravity tool(?:\s+update)?:\s*(.+)\s+—\s+([^\]]+)\]$/i);
    if (m) return `⚙ ${m[1]} (${m[2]})`;
    return line;
  }
}

export class NativeToolTraceStrategy implements ToolTraceFormatterStrategy {
  supports(_line: string): boolean {
    return true;
  }

  format(line: string): string {
    return line;
  }
}

const DEFAULT_STRATEGIES: ToolTraceFormatterStrategy[] = [
  new CmdAcpToolTraceStrategy(),
  new AntigravityToolTraceStrategy(),
  new NativeToolTraceStrategy(),
];

export function formatThinkingWithToolTraces(
  raw: string,
  strategies: ToolTraceFormatterStrategy[] = DEFAULT_STRATEGIES,
): string {
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
  return lines
    .map((l) => {
      const trimmed = l.trim();
      if (!trimmed) return l;
      const strategy = strategies.find((s) => s.supports(trimmed));
      return strategy ? strategy.format(trimmed) : l;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseCodemodeTool(rawTool: string): { toolName: string; target?: string; detail?: string } | null {
  const m = rawTool.match(/^codemode:\s*(.+)$/is);
  if (!m) return null;
  const body = m[1].trim();
  let code = '';
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed.code === 'string') code = parsed.code;
  } catch {
    const cm = body.match(/"code"\s*:\s*"([\s\S]*?)(?:"\s*\}|$)/);
    if (cm) code = cm[1].replace(/\\n/g, '\n').replace(/\\t/g, '  ').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (!code) return { toolName: 'codemode', detail: body };
  const calls = Array.from(new Set(
    Array.from(code.matchAll(/tools\.(?:mcp__[a-z0-9_-]+__)?([a-z0-9_-]+)/gi)).map((x) => x[1])
  ));
  const target = calls.length ? `${calls.slice(0, 3).join(', ')}${calls.length > 3 ? ` +${calls.length - 3}` : ''}` : undefined;
  return { toolName: 'codemode', target, detail: code.trim() };
}

function parseStructuredTool(rawTool: string): { toolName: string; target?: string; detail?: string } {
  const cm = parseCodemodeTool(rawTool);
  if (cm) return cm;

  const colonIdx = rawTool.indexOf(':');
  if (colonIdx > 0 && colonIdx < 40) {
    const name = rawTool.slice(0, colonIdx).trim();
    const rest = rawTool.slice(colonIdx + 1).trim();
    if (rest.startsWith('{')) {
      try {
        const obj = JSON.parse(rest);
        const target = obj.file_path || obj.filePath || obj.path || obj.command || obj.query || obj.url || obj.target_agent_nickname;
        const shortTarget = typeof target === 'string' ? target : undefined;
        return { toolName: name, target: shortTarget, detail: shortTarget && rest.length > 140 ? JSON.stringify(obj, null, 2) : undefined };
      } catch {
        // partial JSON from streaming
      }
    }
    return { toolName: name, target: rest };
  }
  return { toolName: rawTool };
}

export function parseThinkingSegments(raw: string, opts?: { finalized?: boolean }): ThinkingSegment[] {
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
  const segments: ThinkingSegment[] = [];
  let thoughtBuf: string[] = [];
  const isActive = (s?: string) => /^(pending|in_progress|running)$/i.test(String(s || '').trim());

  const flushThought = () => {
    const text = thoughtBuf.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text) segments.push({ kind: 'thought', text });
    thoughtBuf = [];
  };

  for (const l of lines) {
    const t = l.trim();
    // Match "[Cmd tool: ... — status]" or "[Antigravity tool update: ... — status]"
    // Use greedy (.+) before the final " — status]" so hyphens inside paths/commands never split toolName!
    const m = t.match(/^\[(Cmd|Antigravity) tool(\s+update)?:\s*(.+?)(?:\s+—\s+([^\]]+))?\]$/i);
    if (m) {
      flushThought();
      const isUpdate = !!m[2];
      const parsed = parseStructuredTool(m[3].trim());
      const newStatus = m[4]?.trim();

      if (isUpdate && newStatus) {
        // Update the most recent active tool segment instead of leaving it stuck in pending
        for (let i = segments.length - 1; i >= 0; i--) {
          if (segments[i].kind === 'tool' && isActive(segments[i].status)) {
            segments[i].status = newStatus;
            if (parsed.detail && !segments[i].detail) segments[i].detail = parsed.detail;
            break;
          }
        }
        continue;
      }

      // If a new tool starts after an earlier active one, mark the earlier one completed
      if (!isUpdate) {
        for (let i = segments.length - 1; i >= 0; i--) {
          if (segments[i].kind === 'tool' && isActive(segments[i].status)) {
            segments[i].status = 'completed';
          }
        }
      }

      segments.push({
        kind: 'tool',
        isUpdate,
        toolName: parsed.toolName,
        target: parsed.target,
        detail: parsed.detail,
        status: newStatus,
      });
    } else {
      thoughtBuf.push(l);
    }
  }
  flushThought();

  if (opts?.finalized) {
    for (const seg of segments) {
      if (seg.kind === 'tool' && isActive(seg.status)) {
        seg.status = 'completed';
      }
    }
  }
  return segments;
}
