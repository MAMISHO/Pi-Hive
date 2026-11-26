import { EventEmitter } from 'events';

jest.mock('@earendil-works/pi-coding-agent', () => ({}), { virtual: true });
jest.mock('../../../../agent-runner/agent-runner.service.js', () => ({
  agentEventEmitter: new EventEmitter(),
  AgentRunnerService: class {},
}));

import { AgentRole } from '../../../domain/models/agent-role.enum.js';
import { AgentStatus } from '../../../domain/models/agent-status.enum.js';
import type { IAgent } from '../../../domain/models/agent.interface.js';
import { AgentController } from './agent.controller.js';

describe('AgentController PUT /agents/:id partial merge', () => {
  const baseAgent: IAgent = {
    id: 'agent-worker-1',
    name: 'SeniorDev',
    nickname: 'Dev',
    role: AgentRole.WORKER,
    status: AgentStatus.IDLE,
    current_session_id: '/tmp/sessions/ws-1/agent-worker-1/session.jsonl',
    task_state: {
      model: 'anthropic/claude-sonnet-4-5',
      thinkingLevel: 'high',
      blueprintId: 'bp-dev',
    },
    workspace_id: 'ws-1',
    additional_instruction: 'Always run tests before replying.',
    color: '#3b82f6',
    inject_context: false,
    coordination_profile: 'ORCHESTRATOR',
    context_mode: 'minimal',
    allowed_tools: ['read', 'edit', 'bash'],
    is_ephemeral: false,
    parent_agent_id: 'agent-chief-1',
    ephemeral_ttl_at: null,
    system_prompt_hash: 'hash-123',
    session_root_task_id: 77,
    session_turn_count: 4,
    session_policy: 'persistent',
    thinkingLevel: 'high',
    memory_enabled: true,
    archived_at: null,
    usage_reset_at: null,
  };

  function makeController(initialAgents: IAgent[]) {
    const store = new Map<string, IAgent>(
      initialAgents.map((a) => [a.id, JSON.parse(JSON.stringify(a))]),
    );
    const agentRepository = {
      getAll: jest.fn(async () => Array.from(store.values())),
      get: jest.fn(async (id: string) => store.get(id) ?? null),
      update: jest.fn(async (updated: IAgent) => {
        store.set(updated.id, JSON.parse(JSON.stringify(updated)));
      }),
    };
    const controller = new AgentController(
      agentRepository as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
    );
    return { controller, agentRepository, store };
  }

  it('merges { current_session_id: null } without wiping omitted fields', async () => {
    const { controller, agentRepository, store } = makeController([baseAgent]);

    const result = await controller.update(baseAgent.id, {
      current_session_id: null,
    });

    expect(agentRepository.update).toHaveBeenCalledTimes(1);
    const saved = store.get(baseAgent.id)!;
    expect(saved.current_session_id).toBeNull();
    expect(saved.additional_instruction).toBe('Always run tests before replying.');
    expect(saved.allowed_tools).toEqual(['read', 'edit', 'bash']);
    expect(saved.coordination_profile).toBe('ORCHESTRATOR');
    expect(saved.context_mode).toBe('minimal');
    expect(saved.inject_context).toBe(false);
    expect(saved.thinkingLevel).toBe('high');
    expect(saved.task_state).toEqual({
      model: 'anthropic/claude-sonnet-4-5',
      thinkingLevel: 'high',
      blueprintId: 'bp-dev',
    });
    expect(saved.color).toBe('#3b82f6');
    expect(saved.memory_enabled).toBe(true);
    expect(saved.session_policy).toBe('persistent');
    expect(saved.session_turn_count).toBe(4);
    expect(saved.session_root_task_id).toBe(77);
    expect(result.current_session_id).toBeNull();
    expect(result.additional_instruction).toBe('Always run tests before replying.');
  });

  it('merges { additional_instruction } while preserving session, tools, profile, and task_state', async () => {
    const { controller, store } = makeController([baseAgent]);

    await controller.update(baseAgent.id, {
      additional_instruction: 'Focus on security.',
    });

    const saved = store.get(baseAgent.id)!;
    expect(saved.additional_instruction).toBe('Focus on security.');
    expect(saved.current_session_id).toBe('/tmp/sessions/ws-1/agent-worker-1/session.jsonl');
    expect(saved.allowed_tools).toEqual(['read', 'edit', 'bash']);
    expect(saved.coordination_profile).toBe('ORCHESTRATOR');
    expect(saved.task_state).toEqual(baseAgent.task_state);
    expect(saved.thinkingLevel).toBe('high');
  });

  it('merges partial task_state and updates thinkingLevel consistently', async () => {
    const { controller, store } = makeController([baseAgent]);

    await controller.update(baseAgent.id, {
      task_state: { model: 'openai/gpt-5' },
    });

    let saved = store.get(baseAgent.id)!;
    expect(saved.task_state).toEqual({
      model: 'openai/gpt-5',
      thinkingLevel: 'high',
      blueprintId: 'bp-dev',
    });
    expect(saved.thinkingLevel).toBe('high');

    await controller.update(baseAgent.id, {
      thinkingLevel: 'medium',
    });

    saved = store.get(baseAgent.id)!;
    expect(saved.thinkingLevel).toBe('medium');
    expect(saved.task_state).toEqual({
      model: 'openai/gpt-5',
      thinkingLevel: 'medium',
      blueprintId: 'bp-dev',
    });
  });

  it('returns null without calling update when agent does not exist', async () => {
    const { controller, agentRepository } = makeController([baseAgent]);

    const result = await controller.update('missing-id', { current_session_id: null });

    expect(result).toBeNull();
    expect(agentRepository.update).not.toHaveBeenCalled();
  });
});
