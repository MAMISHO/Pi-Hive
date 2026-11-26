import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ArchitectureBlueprint } from '../../domain/models/wizard-blueprint.interface.js';
import { MaterializeResult, BitacoraEntry, MaterializeOptions } from '../../domain/models/wizard-materialize.interface.js';
import { SetupGuideBuilderDomain } from '../../domain/services/setup-guide-builder.domain.js';
import { IWorkspaceRepository, IWorkspaceRepositoryToken } from '../../../workspace/domain/repositories/workspace-repository.interface.js';
import { IAgentRepository, IAgentRepositoryToken } from '../../../agent/domain/repositories/agent-repository.interface.js';
import { IAgent } from '../../../agent/domain/models/agent.interface.js';
import { AgentRole } from '../../../agent/domain/models/agent-role.enum.js';
import { AgentStatus } from '../../../agent/domain/models/agent-status.enum.js';

const PALETTE = ['#22c55e','#3b82f6','#a855f7','#f59e0b','#06b6d4','#ec4899','#84cc16','#f97316','#14b8a6','#eab308','#8b5cf6','#ef4444','#10b981','#6366f1','#f43f5e'];

const PI_TOOL_ALIAS_MAP: Record<string, string[]> = {
  run_command: ['bash'],
  read_file: ['read'],
  edit_file: ['edit', 'write'],
  write_file: ['write'],
  manage_agents: ['delegate_task', 'plan_delegation'],
  search: ['grep', 'find'],
  list_dir: ['ls'],
};

function normalizePiTools(
  rawTools: string[] | null | undefined,
  role: string,
  profile: string,
  nature: string,
): string[] | null {
  if (nature === 'pure-inference') return [];
  if (!rawTools || rawTools.length === 0) return null;
  const out = new Set<string>();
  for (const t of rawTools) {
    const key = String(t || '').trim();
    if (!key) continue;
    if (PI_TOOL_ALIAS_MAP[key]) {
      for (const mapped of PI_TOOL_ALIAS_MAP[key]) out.add(mapped);
    } else {
      out.add(key);
    }
  }
  if (role === 'CHIEF' || profile === 'ORCHESTRATOR') {
    out.add('delegate_task');
    out.add('plan_delegation');
    out.delete('edit');
    out.delete('write');
  } else if (profile === 'SPECIALIST_P2P') {
    out.add('delegate_task');
  }
  return Array.from(out);
}

function pickColor(used: Set<string>): string {
  for (const c of PALETTE) if (!used.has(c)) return c;
  return '#3b82f6';
}

@Injectable()
export class MaterializeBlueprintUseCase {
  constructor(
    @Inject(IWorkspaceRepositoryToken) private readonly workspaceRepository: IWorkspaceRepository,
    @Inject(IAgentRepositoryToken) private readonly agentRepository: IAgentRepository,
  ) {}

  async execute(
    workspaceId: string,
    blueprint: ArchitectureBlueprint,
    options?: MaterializeOptions,
  ): Promise<MaterializeResult> {
    const workspace = await this.workspaceRepository.get(workspaceId);
    if (!workspace) {
      throw new NotFoundException(`Workspace con id ${workspaceId} no encontrado.`);
    }

    const bitacora: BitacoraEntry[] = [];
    const nowIso = () => new Date().toISOString();
    const chiefStrategy = options?.chiefAction || 'replace_existing';

    bitacora.push({
      timestamp: nowIso(),
      level: 'info',
      message: `Iniciando materialización del blueprint "${blueprint.title}" en workspace ${workspaceId} (Estrategia CHIEF: ${chiefStrategy}).`,
    });

    // Obtener agentes activos actuales del workspace
    const allAgents = await this.agentRepository.getAll();
    const inWs = allAgents.filter((a) => a.workspace_id === workspaceId && !a.archived_at);
    const usedColors = new Set(inWs.map((a) => a.color).filter(Boolean) as string[]);
    const existingChief = inWs.find((a) => a.role === 'CHIEF');

    const blueprintChief = blueprint.agents.find((a) => a.role === 'CHIEF');
    let chiefDegraded = false;
    let chiefDegradedNotice: string | undefined = undefined;

    let agentsToProcess = [...blueprint.agents];

    if (existingChief && blueprintChief) {
      if (chiefStrategy === 'replace_existing') {
        // Opción A: Reutilizar e integrar el CHIEF existente, actualizando su rol, nombre e instrucciones del Wizard
        bitacora.push({
          timestamp: nowIso(),
          level: 'info',
          message: `Integrando CHIEF existente (${existingChief.name} [${existingChief.id}]) adoptando la identidad y configuración del Wizard: "${blueprintChief.name}".`,
        });

        await this.agentRepository.update({
          ...existingChief,
          name: blueprintChief.name,
          nickname: blueprintChief.name,
          coordination_profile: blueprintChief.coordination_profile,
          allowed_tools: normalizePiTools(
            blueprintChief.allowed_tools,
            'CHIEF',
            blueprintChief.coordination_profile,
            blueprintChief.nature,
          ),
          additional_instruction: blueprintChief.system_prompt_snippet || null,
          thinkingLevel: (blueprintChief.estimated_effort as any) || 'medium',
          task_state: {
            ...(existingChief.task_state || {}),
            blueprintId: blueprintChief.id,
            tier: blueprintChief.tier_recommendation,
            suggestedProviders: blueprintChief.suggested_providers,
            responsibilities: blueprintChief.responsibilities,
            nature: blueprintChief.nature,
          },
        });

        // Excluir el chief del blueprint para no duplicarlo como nuevo registro
        agentsToProcess = agentsToProcess.filter((a) => a.id !== blueprintChief.id);
      } else if (chiefStrategy === 'create_additional') {
        // Opción B: Crear un nuevo CHIEF adicional (permitido en el workspace)
        bitacora.push({
          timestamp: nowIso(),
          level: 'info',
          message: `Creando un CHIEF adicional ("${blueprintChief.name}") conviviendo con el CHIEF existente ("${existingChief.name}").`,
        });
      } else if (chiefStrategy === 'degrade_to_orchestrator') {
        // Opción C: Mantener el CHIEF existente y degradar el nuevo a WORKER / ORCHESTRATOR
        chiefDegraded = true;
        chiefDegradedNotice = `El nuevo agente solicitado ("${blueprintChief.name}") ha sido configurado como WORKER con perfil ORCHESTRATOR, manteniendo a "${existingChief.name}" como CHIEF principal.`;
        bitacora.push({
          timestamp: nowIso(),
          level: 'warn',
          message: chiefDegradedNotice,
        });

        agentsToProcess = agentsToProcess.map((ag) => {
          if (ag.id === blueprintChief.id) {
            return {
              ...ag,
              role: 'WORKER' as const,
              coordination_profile: 'ORCHESTRATOR' as const,
            };
          }
          return ag;
        });
      }
    }

    let createdCount = 0;

    for (const agentSpec of agentsToProcess) {
      try {
        const agentId = `${workspaceId}-${agentSpec.id}`;
        const existing = await this.agentRepository.get(agentId);

        const assignedColor = existing?.color || pickColor(usedColors);
        usedColors.add(assignedColor);

        const agentPayload: IAgent = {
          id: agentId,
          workspace_id: workspaceId,
          name: agentSpec.name,
          nickname: agentSpec.name,
          role: agentSpec.role as AgentRole,
          status: AgentStatus.IDLE,
          current_session_id: null,
          color: assignedColor,
          coordination_profile: agentSpec.coordination_profile,
          context_mode: agentSpec.nature === 'pure-inference' ? 'isolated' : 'full',
          allowed_tools: normalizePiTools(
            agentSpec.allowed_tools,
            agentSpec.role,
            agentSpec.coordination_profile,
            agentSpec.nature,
          ),
          additional_instruction: agentSpec.system_prompt_snippet || null,
          inject_context: agentSpec.nature !== 'pure-inference',
          session_policy: agentSpec.role === 'CHIEF' ? 'reuse_in_chain' : 'per_task',
          thinkingLevel: (agentSpec.estimated_effort as any) || 'low',
          memory_enabled: (workspace as any).memory_enabled === true,
          task_state: {
            blueprintId: agentSpec.id,
            tier: agentSpec.tier_recommendation,
            suggestedProviders: agentSpec.suggested_providers,
            responsibilities: agentSpec.responsibilities,
            nature: agentSpec.nature,
          },
        };

        if (existing) {
          await this.agentRepository.update({
            ...existing,
            ...agentPayload,
            archived_at: null,
          });
          bitacora.push({
            timestamp: nowIso(),
            level: 'success',
            message: `Agente existente actualizado: ${agentSpec.name} (${agentSpec.id}) [Rol: ${agentSpec.role}]`,
            agentId: agentSpec.id,
          });
        } else {
          await this.agentRepository.add(agentPayload);
          bitacora.push({
            timestamp: nowIso(),
            level: 'success',
            message: `Agente creado exitosamente: ${agentSpec.name} (${agentSpec.id}) [Rol: ${agentSpec.role}, Naturaleza: ${agentSpec.nature}]`,
            agentId: agentSpec.id,
          });
        }
        createdCount++;
      } catch (err: any) {
        bitacora.push({
          timestamp: nowIso(),
          level: 'warn',
          message: `Error al persistir agente ${agentSpec.id}: ${err?.message || err}`,
          agentId: agentSpec.id,
        });
      }
    }

    bitacora.push({
      timestamp: nowIso(),
      level: 'success',
      message: `Materialización completada con éxito. ${createdCount} agentes procesados.`,
    });

    const setupGuideMarkdown = SetupGuideBuilderDomain.generateMarkdown(blueprint);

    return {
      workspaceId,
      createdAgentsCount: createdCount,
      chiefDegraded,
      chiefDegradedNotice,
      bitacora,
      setupGuideMarkdown,
      blueprint,
    };
  }
}
