import { validateInlineCodeExecution } from './inline-code-guard.js';

describe('validateInlineCodeExecution', () => {
  it('allows any command when allowInlineCode is true', () => {
    expect(validateInlineCodeExecution('bash', { command: 'python3 -c "print(1)"' }, true)).toEqual({ allowed: true });
    expect(validateInlineCodeExecution('bash', { command: 'node -e "console.log(1)"' }, true)).toEqual({ allowed: true });
  });

  it('ignores non-bash tools when allowInlineCode is false', () => {
    expect(validateInlineCodeExecution('read', { path: 'foo.py' }, false)).toEqual({ allowed: true });
  });

  it.each([
    'python -c "print(1)"',
    'python3 -c "import sys; print(sys.version)"',
    'node -e "console.log(1)"',
    'node --eval="console.log(1)"',
    'ruby -e "puts 1"',
    'perl -e "print 1"',
    'python3 << EOF\nprint(1)\nEOF',
    'node <<\'EOF\'\nconsole.log(1)\nEOF',
    'cd /tmp && python3 -c "print(1)"',
  ])('blocks inline code execution when allowInlineCode is false: %s', (command) => {
    const result = validateInlineCodeExecution('bash', { command }, false);
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('Inline code execution');
    expect(result.reason).toContain('allow_inline_code=false');
  });

  it.each([
    'node ./bin/harness.mjs --help',
    'python3 scripts/analyze.py --input foo.json',
    'bash script.sh',
    'ls -la',
    'npx nx build backend',
  ])('allows normal script/command execution when allowInlineCode is false: %s', (command) => {
    expect(validateInlineCodeExecution('bash', { command }, false)).toEqual({ allowed: true });
  });
});
