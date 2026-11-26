import { BlueprintParserDomain } from './blueprint-parser.domain.js';

describe('BlueprintParserDomain', () => {
  it('should extract and parse valid blueprint JSON inside tags', () => {
    const raw = `
    Aquí tienes la propuesta de arquitectura:
    <BLUEPRINT_JSON>
    {
      "title": "Test Arch",
      "description": "Test Desc",
      "agents": [
        {
          "id": "test-agent",
          "name": "Test Agent",
          "role": "CHIEF",
          "nature": "pure-inference",
          "coordination_profile": "ORCHESTRATOR",
          "tier_recommendation": "fast-flash",
          "suggested_providers": ["openai"],
          "estimated_effort": "low",
          "allowed_tools": ["should-be-cleared-if-pure-inference"],
          "system_prompt_snippet": "test",
          "responsibilities": ["task 1"]
        }
      ],
      "connections": [],
      "workflow_steps": [
        { "step": 1, "title": "Step 1", "description": "Desc 1", "responsible_agent_id": "test-agent" }
      ]
    }
    </BLUEPRINT_JSON>
    `;

    const blueprint = BlueprintParserDomain.extractAndValidate(raw);
    expect(blueprint).not.toBeNull();
    expect(blueprint?.title).toBe('Test Arch');
    expect(blueprint?.agents.length).toBe(1);
    // Pure-inference allowed_tools should be sanitized to empty array
    expect(blueprint?.agents[0].allowed_tools).toEqual([]);
  });

  it('should return null for invalid or missing JSON tags', () => {
    const raw = 'No hay etiqueta aquí';
    expect(BlueprintParserDomain.extractAndValidate(raw)).toBeNull();
  });
});
