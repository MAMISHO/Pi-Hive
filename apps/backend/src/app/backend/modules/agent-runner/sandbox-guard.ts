import * as path from 'path';

export interface SandboxValidationResult {
  allowed: boolean;
  violation?: string;
}

const PATH_ARG_KEYS = [
  'path',
  'file_path',
  'filePath',
  'dir',
  'cwd',
  'image_path',
  'reference_image_path',
  'candidate_image_path',
];

function isPathInside(targetPath: string, allowedRoot: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(allowedRoot);
  if (resolvedTarget === resolvedRoot) return true;
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  return resolvedTarget.startsWith(prefix);
}

const SYSTEM_PATH_PREFIXES = ['/bin/', '/usr/bin/', '/usr/local/bin/', '/opt/homebrew/'];
const SYSTEM_DEVICES = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);

function extractCommandAbsolutePaths(command: string): string[] {
  const matches = command.match(/(?:^|[\s"'=])(\/[^\s"'`;|&><]+)/g) || [];
  return matches
    .map((m) => m.replace(/^[\s"'=]+/, '').trim())
    .filter((p) => {
      if (p.length <= 1) return false;
      if (SYSTEM_DEVICES.has(p)) return false;
      if (SYSTEM_PATH_PREFIXES.some((pref) => p.startsWith(pref))) return false;
      // Ignore regex literals like '/foo/' (starts and ends with '/', single segment)
      if (/^\/[^/]+\/$/.test(p)) return false;
      return true;
    });
}

export function validateToolSandbox(
  args: any,
  sandboxMode?: string | null,
  allowedPaths?: string[] | null,
): SandboxValidationResult {
  if (sandboxMode !== 'allowed_paths') return { allowed: true };
  const roots = (allowedPaths || []).map((p) => String(p || '').trim()).filter(Boolean);
  if (roots.length === 0) return { allowed: true };
  if (!args || typeof args !== 'object') return { allowed: true };

  const candidates: string[] = [];
  for (const key of PATH_ARG_KEYS) {
    const val = (args as any)[key];
    if (typeof val === 'string' && val.trim()) {
      candidates.push(val.trim());
    }
  }
  if (typeof (args as any).command === 'string' && (args as any).command.trim()) {
    candidates.push(...extractCommandAbsolutePaths((args as any).command));
  }

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    const ok = roots.some((root) => isPathInside(resolved, root));
    if (!ok) {
      return {
        allowed: false,
        violation: `Sandbox violation: path "${candidate}" is outside workspace allowed_paths`,
      };
    }
  }
  return { allowed: true };
}
