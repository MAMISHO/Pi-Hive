import { validateToolSandbox } from './sandbox-guard.js';

describe('validateToolSandbox', () => {
  it('allows everything when sandbox_mode is off or unset', () => {
    expect(validateToolSandbox({ path: '/etc/passwd' }, 'off', ['/tmp/work'])).toEqual({ allowed: true });
    expect(validateToolSandbox({ path: '/etc/passwd' }, null, ['/tmp/work'])).toEqual({ allowed: true });
  });

  it('allows everything when allowed_paths is empty', () => {
    expect(validateToolSandbox({ path: '/etc/passwd' }, 'allowed_paths', [])).toEqual({ allowed: true });
  });

  it('allows paths inside allowed_paths', () => {
    expect(
      validateToolSandbox({ file_path: '/tmp/work/src/index.ts' }, 'allowed_paths', ['/tmp/work']),
    ).toEqual({ allowed: true });
    expect(
      validateToolSandbox({ cwd: '/tmp/work' }, 'allowed_paths', ['/tmp/work']),
    ).toEqual({ allowed: true });
  });

  it('blocks paths outside allowed_paths including traversal', () => {
    const res1 = validateToolSandbox({ path: '/etc/passwd' }, 'allowed_paths', ['/tmp/work']);
    expect(res1.allowed).toBe(false);
    expect(res1.violation).toContain('Sandbox violation: path "/etc/passwd" is outside workspace allowed_paths');

    const res2 = validateToolSandbox({ file_path: '/tmp/work/../secret/key.txt' }, 'allowed_paths', ['/tmp/work']);
    expect(res2.allowed).toBe(false);
    expect(res2.violation).toContain('Sandbox violation:');
  });

  it('validates absolute paths in shell commands', () => {
    expect(
      validateToolSandbox({ command: 'ls -la /tmp/work/out' }, 'allowed_paths', ['/tmp/work']),
    ).toEqual({ allowed: true });

    const bad = validateToolSandbox({ command: 'cat /etc/hosts' }, 'allowed_paths', ['/tmp/work']);
    expect(bad.allowed).toBe(false);
    expect(bad.violation).toContain('/etc/hosts');
  });

  it('allows system binaries and regex literals in shell commands, while blocking other directories', () => {
    expect(
      validateToolSandbox({ command: '/usr/bin/env node /tmp/work/index.js' }, 'allowed_paths', ['/tmp/work']),
    ).toEqual({ allowed: true });
    expect(
      validateToolSandbox({ command: '/opt/homebrew/bin/node -v' }, 'allowed_paths', ['/tmp/work']),
    ).toEqual({ allowed: true });
    expect(
      validateToolSandbox({ command: "grep '/foo/' file.txt" }, 'allowed_paths', ['/tmp/work']),
    ).toEqual({ allowed: true });

    const blocked = validateToolSandbox({ command: 'cat /tmp/other/secret.txt' }, 'allowed_paths', ['/tmp/work']);
    expect(blocked.allowed).toBe(false);
    expect(blocked.violation).toContain('/tmp/other/secret.txt');
  });
});
