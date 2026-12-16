import { validateNativeSubagentToolCall } from './tool-normalization.js';

describe('validateNativeSubagentToolCall', () => {
  it('blocks native agent and task tools when delegate_task is in sessionTools', () => {
    const agentResult = validateNativeSubagentToolCall('agent', ['read', 'delegate_task']);
    expect(agentResult.allowed).toBe(false);
    if (!agentResult.allowed) {
      expect(agentResult.reason).toContain('delegate_task');
      expect(agentResult.reason).toContain('spawn_ephemeral_worker');
    }

    const taskResult = validateNativeSubagentToolCall('task', ['delegate_task']);
    expect(taskResult.allowed).toBe(false);
    if (!taskResult.allowed) {
      expect(taskResult.reason).toContain('delegate_task');
      expect(taskResult.reason).toContain('spawn_ephemeral_worker');
    }
  });

  it('blocks native agent/task tools (case-insensitive) when spawn_ephemeral_worker is in sessionTools', () => {
    expect(validateNativeSubagentToolCall('Agent', ['spawn_ephemeral_worker']).allowed).toBe(false);
    expect(validateNativeSubagentToolCall('TASK', ['spawn_ephemeral_worker']).allowed).toBe(false);
  });

  it('allows agent/task when neither delegate_task nor spawn_ephemeral_worker is in sessionTools', () => {
    expect(validateNativeSubagentToolCall('agent', ['read', 'bash'])).toEqual({ allowed: true });
    expect(validateNativeSubagentToolCall('task', undefined)).toEqual({ allowed: true });
  });

  it('allows non-subagent tools even when delegate_task is in sessionTools', () => {
    expect(validateNativeSubagentToolCall('read', ['read', 'delegate_task'])).toEqual({ allowed: true });
    expect(validateNativeSubagentToolCall('delegate_task', ['delegate_task'])).toEqual({ allowed: true });
  });
});
