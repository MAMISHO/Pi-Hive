import { ArchitectureBlueprint } from '../models/wizard-blueprint.interface.js';

export class BlueprintParserDomain {
  static extractAndValidate(rawText: string): ArchitectureBlueprint | null {
    if (!rawText) return null;
    
    // Buscar etiqueta <BLUEPRINT_JSON> ... </BLUEPRINT_JSON>
    const match = rawText.match(/<BLUEPRINT_JSON>([\s\S]*?)<\/BLUEPRINT_JSON>/);
    if (!match || !match[1]) return null;

    let jsonStr = match[1].trim();
    // Limpiar posibles bloques markdown ```json ... ```
    jsonStr = jsonStr.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/, '').trim();

    try {
      const parsed = JSON.parse(jsonStr);
      if (this.isValidBlueprint(parsed)) {
        return parsed as ArchitectureBlueprint;
      }
    } catch {
      // JSON inválido
    }
    return null;
  }

  private static isValidBlueprint(obj: any): boolean {
    if (!obj || typeof obj !== 'object') return false;
    if (typeof obj.title !== 'string' || !Array.isArray(obj.agents) || !Array.isArray(obj.workflow_steps)) {
      return false;
    }
    if (obj.agents.length === 0) return false;

    // Validar cada agente
    for (const agent of obj.agents) {
      if (!agent.id || !agent.name || !agent.role || !agent.nature) {
        return false;
      }
      if (agent.role !== 'CHIEF' && agent.role !== 'WORKER') return false;
      if (!Array.isArray(agent.allowed_tools)) return false;
      // Si es pure-inference, allowed_tools debe estar vacío
      if (agent.nature === 'pure-inference' && agent.allowed_tools.length > 0) {
        // Corregir automáticamente o invalidar
        agent.allowed_tools = [];
      }
    }

    if (!Array.isArray(obj.connections)) {
      obj.connections = [];
    }

    return true;
  }
}
