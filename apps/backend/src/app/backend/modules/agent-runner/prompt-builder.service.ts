import { Injectable, Inject } from '@nestjs/common';
import { IAgent } from '../agent/domain/models/agent.interface.js';
import { IWorkspace } from '../workspace/domain/models/workspace.interface.js';
import { DEFAULT_SYSTEM_PROMPT_ID } from '../../core/infra/prompts/prompt.constants.js';
import { WorkspaceSystemPromptEntity } from '../system-prompts/infra/persistence/sequalize/entities/workspace-system-prompt.schema.js';
import { IWorkspaceRepository, IWorkspaceRepositoryToken } from '../workspace/domain/repositories/workspace-repository.interface.js';
import { PromptCatalogService } from '../../core/infra/prompts/prompt-catalog.service.js';
import { stripDelegationEnvelope } from './delegation-runtime-policy.js';
import { normalizeToolList } from './tool-normalization.js';

@Injectable()
export class PromptBuilderService {
  constructor(
    @Inject(IWorkspaceRepositoryToken) private workspaceRepo: IWorkspaceRepository,
    private readonly prompts: PromptCatalogService,
  ) {}

  private resolveRoleBindings(workspace: IWorkspace | null, team: IAgent[], workspaceId?: string | null): string {
    const active = (team || []).filter((a: any) => a?.id && a.archived_at == null && !!workspaceId && a.workspace_id === workspaceId);
    const byId = new Map(active.map((a: any) => [String(a.id), a]));
    let config: Record<string, string> = {};
    try {
      const parsed = JSON.parse(String(workspace?.role_bindings || '{}'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed;
    } catch { /* invalid legacy/optional config falls back to the roster */ }
    const lines = Object.entries(config).flatMap(([roleKey, rawId]) => {
      const agent = byId.get(String(rawId));
      return agent ? [`- ${roleKey} → ${agent.nickname}`] : [];
    });
    return lines.join('\n') || '- (sin bindings válidos; usar roster y roles actuales)';
  }

  private sectionStats(sections: Record<string, string>): Record<string, { chars: number; estimatedTokens: number }> {
    return Object.fromEntries(Object.entries(sections).map(([key, value]) => [key, {
      chars: value.length, estimatedTokens: Math.ceil(value.length / 4),
    }]));
  }

  promptStats(sections: Record<string, string>) { return this.sectionStats(sections); }

  buildLengthRetryNudge(params: { agent: IAgent; taskPayload: string; isDelegationResult?: boolean; isRootUserCallback?: boolean; isRootFinalCallback?: boolean; callbackContext?: string | null }): string {
    if (params.isDelegationResult) {
      const activeInstruction = String(params.callbackContext || '').replace(/\s+/g, ' ').trim();
      const result = String(params.taskPayload || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      if (params.isRootFinalCallback) {
        const instruction = stripDelegationEnvelope(activeInstruction).slice(0, 400);
        return `[REINTENTO BREVE] La rama delegada cerró, no necesariamente la solicitud raíz. Encargo: ${instruction || '(consulta el encargo activo)'}. Audita el resultado recibido: ${result}. Si cumple el encargo, responde; si falta un requisito o hay un defecto concreto, continúa solo con ese paso y delega la corrección al responsable de la rama. No repitas pasos que el resultado acredita como completos.`;
      }
      return `[REINTENTO BREVE] Eres ${params.agent.nickname}. Instrucción activa: ${activeInstruction || '(no disponible)'}. Resultado recibido: ${result}. No reinterpretes el objetivo raíz. ${params.isRootUserCallback ? 'Completa el encargo raíz: si no quedan pasos, responde ahora al usuario; delega solo si la instrucción conserva un paso explícito pendiente.' : 'Ejecuta el siguiente paso concreto o responde al remitente si ya está completo.'} Sin planificar ni repetir el análisis.`;
    }
    return `[SYSTEM NUDGE · reintento automático]\nTu turno anterior se cortó por límite de longitud SIN completar ninguna acción ni respuesta. Responde AHORA de forma concisa y directa, en 1-2 líneas: ejecuta tu primer acto (plan_delegation si la tarea requiere cadena, o delegate_task al responsable directo, o entrega el resultado solicitado). NO repitas razonamiento ni expliques lo que vas a hacer, actúa.`;
  }

  renderTemplateVars(text: string, vars: Record<string, string>): string {
    if (!text) return text;
    return text.replace(/\{\{\s*(STAGE_DIR|SANDBOX_DIR|WORKSPACE_PATH)\s*\}\}/g, (match, key: string) => {
      const value = vars[key];
      return value !== undefined && value !== '' ? value : match;
    });
  }

  async buildSystem(params: { agent: IAgent; team: IAgent[]; memoryEffective?: boolean; memoryToolNames?: string[]; stageDir?: string | null; supportsVision?: boolean; visionFallbackTools?: string[] }): Promise<string> {
    const { agent, team } = params;
    const contextMode = (agent as any).context_mode || ((agent as any).inject_context === false ? 'isolated' : 'full');
    const profile = (agent as any).coordination_profile || agent.role || 'STANDARD';
    const workspace = agent.workspace_id ? await this.workspaceRepo.get(agent.workspace_id) : null;
    const wsPath = (workspace as any)?.path ? String((workspace as any).path) : '';
    const stageDir = String(params.stageDir || (workspace as any)?.stage_dir || process.env.PI_HIVE_STAGE_DIR || wsPath || '').trim();
    const templateVars: Record<string, string> = {
      WORKSPACE_PATH: wsPath,
      STAGE_DIR: stageDir,
      SANDBOX_DIR: stageDir,
    };

    const additional = agent.additional_instruction?.trim()
      ? `\n[INSTRUCCIÓN DEL AGENTE]\n${agent.additional_instruction.trim()}`
      : '';

    let visionFallbackBlock = '';
    if (params.supportsVision === false) {
      const visionToolsList = (params.visionFallbackTools || []).length > 0
        ? (params.visionFallbackTools || []).join(', ')
        : 'browserlens_analyze_image, browserlens_compare_images';
      visionFallbackBlock = `\n[FALLBACK DE VISIÓN]\n- Tu modelo no soporta visión nativa. NO uses \`read\` sobre imágenes (.png/.jpg/.webp); usa ${visionToolsList} para inspeccionar o comparar capturas.`;
    }

    if (contextMode === 'isolated') {
      const miniIdentity = [
        `[PI-HIVE SYSTEM · agente independiente]`,
        `- Eres: ${agent.nickname} (id=${agent.id}).`,
        wsPath ? `- Directorio de trabajo (cwd): ${wsPath}. Opera dentro de este path.` : '',
        stageDir && stageDir !== wsPath ? `- Directorio sandbox compartido (STAGE_DIR): ${stageDir}.` : '',
      ].filter(Boolean).join('\n');
      return this.renderTemplateVars([miniIdentity, additional, visionFallbackBlock].filter(Boolean).join('\n\n').trim(), templateVars);
    }

    const systemPrompt = (await this.resolveSystemPrompt(workspace)) || '';
    // Cache-stable roster: same text for every agent of the workspace (self included, sorted by id),
    // so the shared prompt prefix is byte-identical across agents and turns (provider prefix caching).
    const teamRoster = (team || [])
      .filter((a: any) => a && a.id)
      .filter((a: any) => a.archived_at == null && !a.is_ephemeral)
      .filter((a: any) => !!agent.workspace_id && a.workspace_id === agent.workspace_id)
      .filter((a: any, i: number, arr: any[]) => arr.findIndex((x: any) => x.id === a.id) === i)
      .sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)))
      .map((a: any) => `- alias/nickname: ${a.nickname} | rol: ${a.role}${a.coordination_profile ? ` (${a.coordination_profile})` : ''} | id: ${a.id}`)
      .join('\n') || '- (sin otros agentes activos en este workspace)';
    const bindings = this.resolveRoleBindings(workspace, team, agent.workspace_id);
    const identity = [
      `[PI-HIVE SYSTEM · identidad inmutable]`,
      `- Eres: ${agent.nickname} (id=${agent.id}, rol=${agent.role}, perfil=${profile}, workspace=${agent.workspace_id ?? 'none'}).`,
      wsPath ? `- Directorio de trabajo del workspace (cwd): ${wsPath}. Opera SIEMPRE dentro de este path; no busques en rutas ajenas.` : `- Directorio de trabajo del workspace: (no definido).`,
      stageDir && stageDir !== wsPath ? `- Directorio sandbox compartido (STAGE_DIR): ${stageDir}. Todas las etapas y agentes operan en este mismo directorio canónico.` : '',
      `- Actúa siempre como "${agent.nickname}" con concisión máxima y deltas de evidencia.`,
      contextMode !== 'minimal' ? `- Coordina vía \`delegate_task\` usando nickname EXACTO de [EQUIPO].` : `- Ejecuta tu encargo con auto-validación y entrega tu resultado/bloqueo al remitente.`,
      contextMode !== 'minimal' ? `- PROHIBIDO usar tools nativas de subagente del harness (\`agent\`, \`task\`); usa siempre \`delegate_task\` o \`spawn_ephemeral_worker\`.` : '',
    ].filter(Boolean).join('\n');

    let roleBlock = '';
    if (agent.role === 'CHIEF' || profile === 'CHIEF') {
      roleBlock = this.prompts.renderChief(workspace?.custom_chief_prompt?.trim() || this.prompts.chiefDefaultContent, teamRoster);
    } else if (profile === 'ORCHESTRATOR') {
      roleBlock = `## Rol ORCHESTRATOR\n- Orquesta la ejecución del pipeline y despacha workers efímeros con \`delegate_task\` o \`spawn_ephemeral_worker\`.\n- Mantén bucle directo P2P con el especialista de harness para resolver bloqueos sin escalar al Chief salvo fallo crítico.`;
    } else if (profile === 'DOMAIN_SUPERVISOR') {
      roleBlock = `## Rol DOMAIN SUPERVISOR\n- Supervisa y coordina la ejecución en tu dominio despachando workers efímeros con \`spawn_ephemeral_worker\` o delegando vía \`delegate_task\`.\n- Verifica los entregables del lote respecto al objetivo raíz antes de reportar al solicitante.`;
    } else if (profile === 'SPECIALIST_P2P') {
      roleBlock = `## Rol SPECIALIST P2P\n- Especialista técnico en bucle directo con el orquestador.\n- Provee soluciones generalistas y auto-validadas; entrega evidencia con rutas y hashes.`;
    } else if (profile === 'ATOMIC_WORKER') {
      roleBlock = `## Rol ATOMIC WORKER\n- Ejecuta tareas atómicas puntuales con auto-validación obligatoria de salida.\n- Devuelve resumen breve (<=300 chars) y referencias de artefactos; no delega a terceros.`;
    } else {
      roleBlock = this.prompts.renderWorkerCoordination(teamRoster);
    }

    const isEphemeral = !!(agent as any).is_ephemeral;
    const hasDefinedTools = this.hasDefinedAllowedTools(agent);
    const allowedTools = this.parseAgentAllowedTools(agent);
    const allowsShellTool = !hasDefinedTools || allowedTools.some((t) => t === 'bash' || t === 'shell' || t === 'shell_command');
    const hasReadFsTools = !hasDefinedTools || allowedTools.some((t) => t === 'read' || t === 'grep' || t === 'find' || t === 'ls');
    const shouldInjectEphemeralPolicy =
      !isEphemeral &&
      (agent.role === 'WORKER' || allowedTools.includes('spawn_ephemeral_worker'));
    let ephemeralPolicyBlock = '';
    if (shouldInjectEphemeralPolicy) {
      try {
        const policy = String(this.prompts.ephemeralDelegationPolicyContent || '').trim();
        if (policy) ephemeralPolicyBlock = `\n${policy}`;
      } catch {
        ephemeralPolicyBlock = '';
      }
    } else if (isEphemeral) {
      try {
        const discipline = String(this.prompts.ephemeralExecutionDisciplineContent || '').trim();
        if (discipline) ephemeralPolicyBlock = `\n${discipline}`;
      } catch {
        ephemeralPolicyBlock = '';
      }
    }

    const rawWsPrompt = (workspace as any)?.workspace_prompt?.trim()
      ? `\n[INSTRUCCIONES DEL WORKSPACE]\n${String((workspace as any).workspace_prompt).trim()}`
      : '';
    const effectiveSystemPrompt = allowsShellTool ? systemPrompt : this.stripShellBatchingGuidance(systemPrompt);
    const wsPrompt = allowsShellTool ? rawWsPrompt : this.stripShellBatchingGuidance(rawWsPrompt);
    if (!allowsShellTool && ephemeralPolicyBlock) {
      ephemeralPolicyBlock = this.stripShellBatchingGuidance(ephemeralPolicyBlock);
    }

    // Single canonical team section (avoid duplicating roster inside role templates/custom prompts)
    const equipoBlock = contextMode !== 'minimal'
      ? `[EQUIPO · agentes activos del workspace; nicknames exactos para delegar; no te delegues a ti mismo]\n${teamRoster}`
      : '';
    const memoryToolNames: string[] = Array.isArray((params as any).memoryToolNames)
      ? (Array.from(new Set((params as any).memoryToolNames.map((name: any) => String(name || '').trim()).filter(Boolean))) as string[]).sort()
      : [];
    const pickTool = (...patterns: RegExp[]): string => {
      for (const re of patterns) {
        const found = memoryToolNames.find((name) => re.test(name));
        if (found) return found;
      }
      return '';
    };
    const queryTool = pickTool(/(^|__)memory_query$/i);
    const statusTool = pickTool(/(^|__)memory_status$/i);
    const pathTool = pickTool(/(^|__)memory_path$/i);
    const traceTool = pickTool(/(^|__)memory_trace$/i);
    const memoryMapTool = pickTool(/(^|__)memory_map$/i);
    const driftTool = pickTool(/(^|__)memory_drift$/i);
    const queryName = queryTool || 'la herramienta de búsqueda de memoria expuesta (memory_query)';
    const focusedTools = [pathTool, traceTool].filter(Boolean).join(' / ') || 'las herramientas de trazabilidad expuestas (memory_path / memory_trace)';
    const statusHint = statusTool
      ? `usa \`${statusTool}\` solo para conocer estado/cobertura del índice; no sustituye una búsqueda de contenido.`
      : 'usa la herramienta de estado del índice expuesta solo para conocer cobertura; no sustituye una búsqueda de contenido.';
    const maintenanceTools = [memoryMapTool, driftTool].filter(Boolean);
    const mapHint = maintenanceTools.length
      ? `no uses ${maintenanceTools.map((t) => `\`${t}\``).join(' ni ')} para recuperar contexto: son de mantenimiento/reindexado de la memoria.`
      : 'no uses herramientas de mantenimiento/reindexado (p.ej. memory_map/memory_drift) para recuperar contexto.';
    const writeTools = memoryToolNames.filter((name: string) => /(^|__)memory_record_decision$|record_decision|memory_write|_write$|_update$|_save$|_create$|_delete$|_put$/i.test(name));
    const recordDecisionTool = pickTool(/(^|__)memory_record_decision$/i, /record_decision/i);
    const writeNote = writeTools.length
      ? `- ${writeTools.join(', ')} puede modificar memoria: úsala para registrar decisiones/handoffs compactos de etapa (rutas, hallazgos clave, causa raíz) para que otros agentes del enjambre no re-exploren el mismo contexto; no es herramienta de lectura.`
      : '- No uses herramientas de escritura de memoria salvo para registrar decisiones/handoffs compactos si la política existente lo permite.';
    const exposedTools = memoryToolNames.length
      ? memoryToolNames.join(', ')
      : '(aún no identificadas; usa únicamente las herramientas de memoria efectivamente expuestas por esta sesión)';
    let memoryBlock = '';
    const effectiveMemory = !isEphemeral && !!(params as any).memoryEffective;
    if (effectiveMemory) {
      let skill = '';
      try { skill = String(this.prompts.memoryExplorationContent || '').trim(); } catch { skill = ''; }
      if (skill) {
        memoryBlock = `\n${skill
          .replace(/\{\{QUERY_TOOL\}\}/g, `\`${queryName}\``)
          .replace(/\{\{FOCUSED_TOOLS\}\}/g, focusedTools)
          .replace(/\{\{STATUS_HINT\}\}/g, statusHint)
          .replace(/\{\{MAP_HINT\}\}/g, mapHint)
          .replace(/\{\{WRITE_NOTE\}\}/g, writeNote)
          .replace(/\{\{EXPOSED_TOOLS\}\}/g, exposedTools)}`;
      }
      const memoryFirstRule = allowsShellTool
        ? `- MEMORY-FIRST OBLIGATORIO: antes de ejecutar múltiples \`read\`, \`grep\`, \`find\` o \`bash\` exploratorios, haz 1 consulta con \`${queryName}\` (o ${focusedTools}) para recuperar rutas, contratos o decisiones ya conocidas del proyecto/tarea.`
        : hasReadFsTools
          ? `- MEMORY-FIRST OBLIGATORIO: antes de ejecutar múltiples \`read\`, \`grep\` o \`find\` exploratorios, haz 1 consulta con \`${queryName}\` (o ${focusedTools}) para recuperar rutas, contratos o decisiones ya conocidas del proyecto/tarea.`
          : `- MEMORY-FIRST OBLIGATORIO: antes de delegar o resolver dudas de arquitectura/contratos, haz 1 consulta con \`${queryName}\` (o ${focusedTools}) para recuperar rutas, contratos o decisiones ya conocidas del proyecto/tarea.`;
      const swarmMemoryProtocol = [
        '\n[PROTOCOLO DE MEMORIA INTELIGENTE DEL ENJAMBRE (NEXO-PALACE)]',
        memoryFirstRule,
        hasReadFsTools
          ? '- BATCHING OBLIGATORIO: agrupa múltiples lecturas (`read`) en paralelo en un mismo turno o usa 1 comando compuesto; NUNCA leas archivos en llamadas secuenciales de 100-150 líneas una por turno.'
          : '',
        allowsShellTool
          ? '- CERO SCRIPTS AD-HOC: PROHIBIDO escribir scripts inline (`python3 -c`, `node -e`) para inspeccionar JSON/HTML o calcular hashes; usa `read` (en paralelo) o los comandos deterministas del proyecto/harness.'
          : '',
        recordDecisionTool
          ? `- HANDOFF COMPACTO ENTRE AGENTES: al completar una etapa o resolver un bloqueo importante, guarda 1 decisión breve con \`${recordDecisionTool}\` (incluyendo rutas clave, artefactos y estado PASS/FAIL) para que el siguiente agente arranque con contexto sin re-explorar.`
          : '- HANDOFF COMPACTO ENTRE AGENTES: si dispones de `memory_record_decision`, registra 1 decisión breve al cerrar tu etapa (rutas clave, artefactos y estado) para evitar re-exploraciones del siguiente agente.',
      ].filter(Boolean).join('\n');
      memoryBlock = `${memoryBlock}${swarmMemoryProtocol}`;
    }

    const agentMemoryFlag = (agent as any).memory_enabled;
    const hasMemoryEffectiveParam = (params as any).memoryEffective !== undefined;
    const shouldInjectMemoryBackedDelegation =
      !isEphemeral && (hasMemoryEffectiveParam ? effectiveMemory : agentMemoryFlag === true);
    let memoryBackedDelegationBlock = '';
    if (shouldInjectMemoryBackedDelegation) {
      try {
        const content = String(this.prompts.memoryBackedDelegationContent || '').trim();
        if (content && !memoryBlock.includes(content) && !additional.includes(content) && !systemPrompt.includes(content)) {
          memoryBackedDelegationBlock = `\n${content}`;
        }
      } catch {
        memoryBackedDelegationBlock = '';
      }
    }

    // PREFIX-CACHE ORDER (DeepSeek/OpenAI/Anthropic-style prefix caching):
    // blocks shared by the most agents go first and must stay byte-identical;
    // agent-specific content (identity, additional instruction) goes LAST.
    return this.renderTemplateVars([
      effectiveSystemPrompt.trim(),                          // all agents
      wsPrompt,                                              // all agents of the workspace
      `\n[RESPONSABILIDADES DEL WORKSPACE]\n${bindings}`,    // all agents of the workspace
      '',
      equipoBlock,                                           // all agents (stable roster)
      memoryBlock,                                           // all memory-enabled persistent agents
      memoryBackedDelegationBlock,
      ephemeralPolicyBlock,                                  // workers vs ephemerals
      '',
      roleBlock.trim(),                                      // per coordination profile
      '',
      identity,                                              // per agent
      additional,                                            // per agent
      ...(visionFallbackBlock ? [visionFallbackBlock] : []), // per model (non-vision fallback)
    ].filter((v, i, arr) => !(v === '' && arr[i - 1] === '')).join('\n'), templateVars);
  }

  // User "continue/resume" after an abrupt stop: payload is a short continuation nudge, session already has context.
  isContinuationIntent(payload: string): boolean {
    const t = String(payload || '').trim().toLowerCase().replace(/[¡!¿?.…,;:]+$/g, '').trim();
    if (!t || t.length > 80) return false;
    if (/^(continua(r)?|continue|sigue|seguir|resume|reanuda(r)?|retoma(r)?|procede(r)?|prosigue|go on|keep going)(\b.*)?$/i.test(t)) {
      // allow short qualifiers like "continúa desde donde te quedaste" / "continue from where you left off"
      return /^(continua(r)?|continue|sigue|seguir|resume|reanuda(r)?|retoma(r)?|procede(r)?|prosigue|go on|keep going)(\s+(por favor|please|ya|ahora|desde.*|donde.*|from.*|where.*))?$/.test(t) || /continua|continue|sigue|resume|reanuda|retoma/.test(t);
    }
    return false;
  }

  async build(params: { agent: IAgent; taskPayload: string; team: IAgent[]; isResumed: boolean; isDelegationResult?: boolean; isDelegationProgress?: boolean; isRootUserCallback?: boolean; isRootFinalCallback?: boolean; callbackContext?: string | null; sender?: { nickname: string; role?: string; id?: string } | null; depth?: number; depthPath?: string | null; planRef?: number | null; planBlock?: string | null; origin?: { nickname: string; role?: string; id?: string; rootTaskId?: number | null; rootUserPayload?: string | null } | null; taskId?: number | null; requestId?: number | null; minimalTurn?: boolean; continueIntent?: boolean }): Promise<string> {
    const { agent, taskPayload, isResumed, isDelegationResult, isDelegationProgress, sender, depth, depthPath, planRef, planBlock, origin, taskId, requestId } = params;
    const contextMode = (agent as any).context_mode || ((agent as any).inject_context === false ? 'isolated' : 'full');
    if (contextMode === 'isolated') return String(taskPayload || '');
    const flow = isDelegationProgress ? 'progress' : (isDelegationResult ? 'result' : 'direct');
    const hasPlan = planRef != null && !!planBlock;
    // Abrupt-stop resume with a plain "continue" nudge: no system/agent-order reinjection; send an ultra-minimal turn.
    const continueIntent = !!params.continueIntent && isResumed && flow === 'direct';
    // Routine turn (delta only): in resumed sessions or callbacks where system prompt is already loaded, avoid reinjecting heavy prose.
    const routine = continueIntent ? true : (params.minimalTurn ?? (isResumed && !hasPlan));
    let delegationNote = '';
    if (flow === 'progress') {
      delegationNote = `\n[PROGRESS state=PROGRESS] Registra avance y espera RESULT final; no concluyas ni delegues en esta subcadena.`;
    } else if (flow === 'result') {
      const activeInstruction = stripDelegationEnvelope(String(params.callbackContext || '')).replace(/\s+/g, ' ').trim().slice(0, 300);
      const rootGoal = params.isRootFinalCallback && origin?.rootUserPayload
        ? stripDelegationEnvelope(String(origin.rootUserPayload)).replace(/\s+/g, ' ').trim().slice(0, 300)
        : '';
      const rootGoalSuffix = rootGoal && rootGoal !== activeInstruction
        ? `\n[SOLICITUD RAÍZ] ${rootGoal}`
        : '';
      delegationNote = hasPlan
        ? `\n[RESULT state=FINAL] Integra el dato en el tracking y avanza al siguiente paso. Si completó o PARADA, entrega resultado final al solicitante.`
        : params.isRootUserCallback
          ? params.isRootFinalCallback
          ? `\n[RESULT FINAL DE RAMA, no de la solicitud raíz] Encargo: ${activeInstruction || '(activo)'}. ${this.prompts.branchCallbackContinuityContent.trim().replace(/^##\s*[^\n]+\n?/, '').replace(/\n-/g, ' -')}${rootGoalSuffix}`
          : `\n[RESULT CALLBACK en raíz] Encargo: ${activeInstruction || '(activo)'}. Si falta algún paso de la solicitud raíz, NO cierres respondiendo texto: avanza delegando el siguiente paso ahora. Solo si completó todo, responde al usuario y verifica la evidencia.`
          : `\n[RESULT FINAL] Encargo: ${activeInstruction || '(activo)'}. Devuelve el resultado al remitente o ejecuta el siguiente paso permitido.`;
    }
    const senderLine = sender ? ` Remitente: ${sender.nickname}${sender.role ? ` (${sender.role})` : ''}.` : '';
    const originLine = origin && !routine ? ` Origen: ${origin.nickname}${origin.rootTaskId ? ` (#${origin.rootTaskId})` : ''}.` : '';
    const ids = [taskId ? `task=#${taskId}` : null, requestId ? `request=#${requestId}` : null].filter(Boolean).join(' ');
    const meta = ` depth=${depth ?? 0}${depthPath ? ` branch=${depthPath}` : ''}${ids ? ` ${ids}` : ''}.`;
    const planningNote = (!hasPlan && flow === 'direct' && !routine && (agent as any).coordination_profile !== 'ATOMIC_WORKER')
      ? ' Si requiere cadena (2+ agentes), usa plan_delegation(user_task=<orden>); si es directo, actúa/responde.'
      : '';
    const planNote = hasPlan
      ? `\n[PLAN ACTIVO plan_ref=${planRef}]\n${planBlock}`
      : '';
    const callbackPlanningNote = flow === 'result' && !hasPlan
      ? ' Si queda trabajo pendiente que requiere una cadena, llama a plan_delegation describiendo solo ese tramo pendiente; si es directo, actúa o entrega.'
      : '';
    const turnNote = flow === 'progress'
      ? ' Espera el resultado.'
      : (!hasPlan && flow === 'direct' && !routine)
        ? ' ACCIÓN DIRECTA: responde o delega sin rodeos.'
        : '';
    const asyncNote = (routine || (flow === 'direct' && !sender)) ? '' : ' Si delegas, termina el turno.';
    const deliveryNote = (flow === 'direct' && sender && sender.id !== 'user')
      ? `\n[ENTREGA] Solicitante: ${sender.nickname}. Responde en este turno para entregarle [DELEGATION RESULT]. No delegues a ${sender.nickname}.`
      : '';
    const originHint = flow === 'direct' && origin?.rootUserPayload && !routine ? `\n[OBJETIVO RAÍZ] ${String(origin.rootUserPayload).replace(/\s+/g,' ').trim().slice(0, 300)}` : '';
    if (continueIntent) {
      const planHint = hasPlan ? planNote : '';
      return `[PI-HIVE] ${agent.nickname}. Continúa.${planHint}\n---\n${taskPayload}`;
    }
    const callbackDelta = flow !== 'direct' ? `${delegationNote}${hasPlan ? planNote : callbackPlanningNote}` : '';
    const directDelta = flow === 'direct' ? `${deliveryNote}${!routine ? `${planningNote}${asyncNote}${turnNote}${hasPlan ? planNote : ''}` : ''}` : '';
    return `[PI-HIVE]${senderLine}${originLine}${meta}${callbackDelta}${directDelta}${originHint}\n---\n${taskPayload}`;
  }

  private hasDefinedAllowedTools(agent: IAgent): boolean {
    const raw = (agent as any)?.allowed_tools;
    if (Array.isArray(raw)) return true;
    if (typeof raw === 'string') {
      try {
        return Array.isArray(JSON.parse(raw));
      } catch {
        return false;
      }
    }
    return false;
  }

  private isShellBatchingOrExplorationRule(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed) return false;
    const mentionsShellTool = /(?:`(?:bash|shell)`|\b(?:bash|shell)\b)/i.test(trimmed);
    if (!mentionsShellTool) return false;
    if (/\bbatch(?:ing)?\b/i.test(trimmed)) return true;
    if (/1\s*[-–]\s*2\s*(?:comandos?|llamadas?|commands?|calls?)?\s*(?:de\s+)?[`'"]?(?:bash|shell)[`'"]?/i.test(trimmed)) return true;
    if (/(?:comando|llamada|command|call)s?\s*[`'"]?(?:bash|shell)[`'"]?\s*(?:compuest|individual|en\s+bloque|en\s+1\s+sola)/i.test(trimmed)) return true;
    if (/(?:1\s+sol[oa]\s+(?:comando|llamada)\s*[`'"]?(?:bash|shell)[`'"]?|(?:llamadas?|comandos?)\s*[`'"]?(?:bash|shell)[`'"]?\s+individuales)/i.test(trimmed)) return true;
    if (/(?:explor\w*|inspecci[óo]n|leer|lecturas?)\b[^.\n]*\b(?:con|via|vía|en|por|mediante)\s+[`'"]?(?:bash|shell)[`'"]?/i.test(trimmed)) return true;
    if (/[`'"]?(?:bash|shell)[`'"]?\s+(?:exploratori[oa]s?|para\s+explorar|para\s+inspecci[óo]n)/i.test(trimmed)) return true;
    return false;
  }

  private stripShellBatchingGuidance(text: string): string {
    if (!text) return text;
    const lines = text.split('\n');
    const kept: string[] = [];
    let omittedHeadingIndent: number | null = null;
    for (const line of lines) {
      const indent = line.search(/\S/);
      if (omittedHeadingIndent !== null && indent >= 0 && indent <= omittedHeadingIndent) {
        omittedHeadingIndent = null;
      }
      if (this.isShellBatchingOrExplorationRule(line)) {
        if (indent >= 0 && (/^\s*(?:\d+\.|#{1,6})\s/.test(line) || /:\s*$/.test(line))) {
          omittedHeadingIndent = indent;
        }
        continue;
      }
      if (omittedHeadingIndent !== null && indent > omittedHeadingIndent) {
        kept.push(line.trimStart());
        continue;
      }
      kept.push(line);
    }
    return kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  private parseAgentAllowedTools(agent: IAgent): string[] {
    const raw = (agent as any)?.allowed_tools;
    if (Array.isArray(raw)) return normalizeToolList(raw);
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return normalizeToolList(parsed);
      } catch {
        return [];
      }
    }
    return [];
  }

  private async resolveSystemPrompt(workspace: IWorkspace | null): Promise<string> {
    try {
      if (workspace?.active_system_prompt_id) {
        const row = await WorkspaceSystemPromptEntity.findByPk(workspace.active_system_prompt_id);
        if (row?.content) return row.content;
      }
      const def = await WorkspaceSystemPromptEntity.findByPk(DEFAULT_SYSTEM_PROMPT_ID);
      if (def?.content) return def.content;
    } catch {}
    return this.prompts.systemDefaultContent;
  }
}
