import { ArchifyDiagramAdapter } from '../../infra/diagram/archify-diagram.adapter.js';
import { ArchitectureBlueprint } from '../../domain/models/wizard-blueprint.interface.js';

describe('ArchifyDiagramAdapter', () => {
  it('should render Archify IR payload and html artifact from blueprint', () => {
    const adapter = new ArchifyDiagramAdapter();
    const blueprint: ArchitectureBlueprint = {
      title: 'Pipeline Test',
      description: 'Desc',
      agents: [
        {
          id: 'chief-agent',
          name: 'Chief',
          role: 'CHIEF',
          nature: 'tool-heavy',
          coordination_profile: 'ORCHESTRATOR',
          tier_recommendation: 'frontier-reasoning',
          suggested_providers: ['anthropic'],
          estimated_effort: 'medium',
          allowed_tools: ['read_file'],
          system_prompt_snippet: 'chief',
          responsibilities: ['supervise']
        }
      ],
      connections: [
        { fromAgentId: 'user', toAgentId: 'chief-agent', channel: 'delegation', description: 'start' }
      ],
      workflow_steps: [
        { step: 1, title: 'Start', description: 'Begin', responsible_agent_id: 'chief-agent' }
      ]
    };

    const payload = adapter.render(blueprint);
    expect(payload.format).toBe('archify-ir');
    expect(payload.title).toBe('Pipeline Test');
    expect(payload.nodes.length).toBe(2); // user + chief-agent
    expect(payload.edges.length).toBe(1);
    expect(payload.htmlArtifact).toContain('Pipeline Test');
    expect(payload.htmlArtifact).toContain('chief-agent');
  });
});
