import { ArchitectureBlueprint } from '../models/wizard-blueprint.interface.js';

export class SetupGuideBuilderDomain {
  static generateMarkdown(blueprint: ArchitectureBlueprint): string {
    const lines: string[] = [];
    lines.push(`# Guía de Configuración y Despliegue: ${blueprint.title}`);
    lines.push(``);
    lines.push(`> ${blueprint.description}`);
    lines.push(``);
    lines.push(`## 1. Resumen de Agentes en la Arquitectura`);
    lines.push(``);
    lines.push(`| ID / Agente | Rol | Naturaleza | Tier Recomendado | Esfuerzo | Herramientas |`);
    lines.push(`|---|---|---|---|---|---|`);

    for (const agent of blueprint.agents) {
      const toolsStr = agent.allowed_tools.length > 0 ? agent.allowed_tools.join(', ') : '*(Ninguna - Pure Inference)*';
      lines.push(`| **${agent.id}**<br/>_${agent.name}_ | ${agent.role} | ${agent.nature} | \`${agent.tier_recommendation}\` | ${agent.estimated_effort} | ${toolsStr} |`);
    }

    lines.push(``);
    lines.push(`## 2. Conexiones y Canales de Comunicación`);
    lines.push(``);
    if (blueprint.connections && blueprint.connections.length > 0) {
      lines.push(`| Origen | Destino | Canal | Descripción |`);
      lines.push(`|---|---|---|---|`);
      for (const conn of blueprint.connections) {
        lines.push(`| \`${conn.fromAgentId}\` | \`${conn.toAgentId}\` | \`${conn.channel}\` | ${conn.description || 'N/D'} |`);
      }
    } else {
      lines.push(`*(No se especificaron conexiones explícitas)*`);
    }

    lines.push(``);
    lines.push(`## 3. Pasos para Conectar y Operar en Pi`);
    lines.push(``);
    lines.push(`1. **Verificar Modelos**: Asegúrate de tener configurados los proveedores sugeridos en las opciones globales de Pi-Hive / Pi Coding Agent.`);
    lines.push(`2. **Revisar Roles**: El agente con rol \`CHIEF\` actúa como orquestador principal del workspace. Los agentes con naturaleza \`pure-inference\` operan con \`allowed_tools: []\` para máxima velocidad y menor coste.`);
    lines.push(`3. **Ejecutar Pipeline**: Sigue los pasos secuenciales definidos en el blueprint:`);
    for (const step of blueprint.workflow_steps) {
      lines.push(`   - **Paso ${step.step}**: ${step.title} *(Asignado a: \`${step.responsible_agent_id}\`)* — ${step.description}`);
    }
    lines.push(``);
    lines.push(`---`);
    lines.push(`*Generado automáticamente por el Constructor de Arquitectura Agéntica (Wizard) de Pi-Hive.*`);

    return lines.join('\n');
  }
}
