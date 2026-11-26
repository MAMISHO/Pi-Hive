import { Injectable } from '@nestjs/common';
import { IDiagramRendererPort } from '../../domain/ports/diagram-renderer.port.js';
import { ArchitectureBlueprint } from '../../domain/models/wizard-blueprint.interface.js';
import { ArchifyDiagramPayload } from '../../domain/models/wizard-chat.interface.js';

@Injectable()
export class ArchifyDiagramAdapter implements IDiagramRendererPort {
  render(blueprint: ArchitectureBlueprint): ArchifyDiagramPayload {
    const nodes: ArchifyDiagramPayload['nodes'] = [];
    
    // Nodo usuario por defecto
    nodes.push({
      id: 'user',
      label: 'Usuario / Cliente',
      type: 'user',
      tier: 'client',
      toolsCount: 0,
    });

    for (const agent of blueprint.agents) {
      let type: 'chief' | 'tool-heavy' | 'pure-inference' = 'tool-heavy';
      if (agent.role === 'CHIEF') {
        type = 'chief';
      } else if (agent.nature === 'pure-inference') {
        type = 'pure-inference';
      }

      nodes.push({
        id: agent.id,
        label: agent.name,
        type,
        tier: agent.tier_recommendation,
        toolsCount: agent.allowed_tools?.length || 0,
      });
    }

    const edges: ArchifyDiagramPayload['edges'] = (blueprint.connections || []).map(conn => ({
      from: conn.fromAgentId,
      to: conn.toAgentId,
      channel: conn.channel,
      label: conn.description || conn.channel,
    }));

    // Agrupar en capas estilo Archify
    const orchestrationIds = blueprint.agents.filter(a => a.role === 'CHIEF' || a.coordination_profile === 'ORCHESTRATOR').map(a => a.id);
    const toolHeavyIds = blueprint.agents.filter(a => a.role !== 'CHIEF' && a.nature === 'tool-heavy').map(a => a.id);
    const pureInferenceIds = blueprint.agents.filter(a => a.role !== 'CHIEF' && a.nature === 'pure-inference').map(a => a.id);

    const layers = [
      { name: 'Orchestration & Governance', description: 'Supervisión y control de flujos', nodeIds: ['user', ...orchestrationIds] },
      { name: 'Tool-Heavy Workers', description: 'Agentes con acceso a disco, comandos y navegador', nodeIds: toolHeavyIds },
      { name: 'Pure-Inference Workers', description: 'Agentes rápidos de inferencia y QA sin herramientas', nodeIds: pureInferenceIds },
    ].filter(l => l.nodeIds.length > 0);

    // Generar artefacto HTML/SVG autocontenido interactivo
    const htmlArtifact = this.generateInteractiveHtml(blueprint.title, layers, nodes, edges);

    return {
      format: 'archify-ir',
      version: '1.0.0',
      title: blueprint.title,
      layers,
      nodes,
      edges,
      htmlArtifact,
    };
  }

  private generateInteractiveHtml(title: string, layers: any[], nodes: any[], edges: any[]): string {
    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>Archify Diagram - ${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 20px; }
    h2 { font-size: 1.25rem; margin-bottom: 4px; color: #38bdf8; }
    p.subtitle { font-size: 0.875rem; color: #94a3b8; margin-top: 0; }
    .archify-container { display: flex; flex-direction: column; gap: 16px; margin-top: 20px; }
    .layer-card { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 16px; }
    .layer-title { font-weight: 600; font-size: 0.95rem; color: #e2e8f0; margin-bottom: 4px; }
    .layer-desc { font-size: 0.75rem; color: #94a3b8; margin-bottom: 12px; }
    .node-grid { display: flex; flex-wrap: wrap; gap: 12px; }
    .node-badge { background: #0f172a; border: 1px solid #475569; border-radius: 6px; padding: 10px 14px; min-width: 180px; box-shadow: 0 2px 4px rgba(0,0,0,0.2); }
    .node-badge.chief { border-color: #f59e0b; background: rgba(245, 158, 11, 0.05); }
    .node-badge.pure-inference { border-color: #3b82f6; background: rgba(59, 130, 246, 0.05); }
    .node-name { font-weight: 600; font-size: 0.875rem; color: #ffffff; }
    .node-meta { font-size: 0.7rem; color: #94a3b8; margin-top: 4px; }
    .edges-box { margin-top: 24px; background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 16px; }
    .edges-title { font-weight: 600; font-size: 0.95rem; color: #e2e8f0; margin-bottom: 8px; }
    ul.edge-list { margin: 0; padding-left: 20px; font-size: 0.8rem; color: #cbd5e1; }
    ul.edge-list li { margin-bottom: 4px; }
  </style>
</head>
<body>
  <h2>${title}</h2>
  <p class="subtitle">Diagrama interactivo generado por Archify IR (Pi-Hive)</p>
  <div class="archify-container">
    ${layers.map(layer => `
      <div class="layer-card">
        <div class="layer-title">${layer.name}</div>
        <div class="layer-desc">${layer.description}</div>
        <div class="node-grid">
          ${layer.nodeIds.map((id: string) => {
            const node = nodes.find(n => n.id === id);
            if (!node) return '';
            return `
              <div class="node-badge ${node.type}">
                <div class="node-name">${node.label}</div>
                <div class="node-meta">ID: \`${node.id}\` | Tier: \`${node.tier}\` | Tools: ${node.toolsCount}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `).join('')}

    <div class="edges-box">
      <div class="edges-title">Canales de Comunicación y Dependencias</div>
      <ul class="edge-list">
        ${edges.map(e => `<li><b>${e.from}</b> &rarr; <b>${e.to}</b> <em>[${e.channel}]</em>: ${e.label || ''}</li>`).join('')}
      </ul>
    </div>
  </div>
</body>
</html>`;
  }
}
