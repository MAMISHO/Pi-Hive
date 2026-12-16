import { Body, Controller, Delete, forwardRef, Get, Inject, Optional, Param, Post, Put, Query } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { IWorkspace } from '../../../domain/models/workspace.interface.js';
import { IWorkspaceRepository, IWorkspaceRepositoryToken } from '../../../domain/repositories/workspace-repository.interface.js';
import { IAgentRepository, IAgentRepositoryToken } from '../../../../agent/domain/repositories/agent-repository.interface.js';
import { DEFAULT_SYSTEM_PROMPT_ID } from '../../../../../core/infra/prompts/prompt.constants.js';
import { agentEventEmitter, AgentRunnerService } from '../../../../agent-runner/agent-runner.service.js';
import { AgentEntity } from '../../../../agent/infra/persistence/sequalize/entities/agent.schema.js';
import { TaskQueueEntity } from '../../../../task-queue/infra/persistence/sequalize/entities/task-queue.schema.js';
import { AgentChatEventEntity } from '../../../../chat-transcript/infra/persistence/sequalize/entities/agent-chat-event.schema.js';
import { deleteSelfReferencedSafely } from '../../../../../core/infra/database/sequalize/fk-safe-delete.js';
import { NexoPalaceMemoryService } from '../../../../memory-mcp/nexo-palace-memory.service.js';

@Controller('workspaces')
export class WorkspaceController {
  constructor(
    @Inject(IWorkspaceRepositoryToken) private workspaceRepository: IWorkspaceRepository,
    @Inject(IAgentRepositoryToken) private agentRepository: IAgentRepository,
    @Optional() @Inject(forwardRef(() => NexoPalaceMemoryService)) private readonly memory?: NexoPalaceMemoryService,
    @Optional() @Inject(forwardRef(() => AgentRunnerService)) private readonly agentRunner?: AgentRunnerService,
  ) {}

  private isMemoryFlagEnabled(value: any): boolean {
    return value === true || value === 1 || value === '1';
  }

  private async withMemoryState<T extends Record<string, any>>(ws: T | null): Promise<any> {
    if (!ws) return ws;
    if (!this.memory) return { ...ws, memoryPreference: this.isMemoryFlagEnabled((ws as any).memory_enabled), memoryEffective: false, memoryAvailable: false, memoryGlobalEnabled: false, memoryConfigured: false };
    return this.memory.decorateWorkspace(ws);
  }

  private async withMemoryStateList(list: any[]): Promise<any[]> {
    return Promise.all((list || []).map((ws) => this.withMemoryState(ws)));
  }

  private async deactivateAll() {
    const all = await this.workspaceRepository.getAll();
    for (const w of all) if ((w as any).is_active) { (w as any).is_active = false; await this.workspaceRepository.update(w as any); }
  }

  @Get() async getAll(): Promise<any[]> { return this.withMemoryStateList(await this.workspaceRepository.getAll()); }
  @Get('active') async getActive(): Promise<any | null> { return this.withMemoryState(await this.workspaceRepository.getActive()); }

  @Get('browse/dirs')
  browseDirs(@Query('path') dirPath?: string): any {
    const base = dirPath && dirPath.trim() ? path.resolve(dirPath) : process.env.HOME || '/';
    try {
      const entries = fs.readdirSync(base, { withFileTypes: true });
      const dirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => ({ name: e.name, path: path.join(base, e.name) })).sort((a,b)=>a.name.localeCompare(b.name));
      const parent = path.dirname(base);
      return { current: base, parent: parent !== base ? parent : null, dirs };
    } catch (e: any) { return { current: base, parent: null, dirs: [], error: e?.message || 'Cannot read directory' }; }
  }

  @Post()
  async create(@Body() body: { name: string; path: string; hitl_enabled?: boolean; workspace_prompt?: string | null; memory_enabled?: boolean | null; token_limit_enabled?: boolean | null; max_tokens_per_task?: number | null; turn_idle_seconds?: number | null; turn_max_seconds?: number | null }): Promise<any> {
    await this.deactivateAll();
    const memStatus = this.memory ? await this.memory.getSanitizedStatus() : null;
    const hasExplicit = body && Object.prototype.hasOwnProperty.call(body, 'memory_enabled') && body.memory_enabled !== null && body.memory_enabled !== undefined;
    // Default preference follows global memory enabled/configured in general settings (not transient availability).
    const memoryEnabled = hasExplicit ? body.memory_enabled === true : !!(memStatus?.globalEnabled && memStatus?.configured);
    const created = await this.workspaceRepository.add({
      name: body.name,
      path: body.path,
      is_active: true,
      hitl_enabled: body.hitl_enabled ?? false,
      active_system_prompt_id: DEFAULT_SYSTEM_PROMPT_ID,
      workspace_prompt: body.workspace_prompt ?? null,
      token_limit_enabled: body.token_limit_enabled != null ? (body.token_limit_enabled === true) : null,
      max_tokens_per_task: body.max_tokens_per_task != null ? Number(body.max_tokens_per_task) : null,
      turn_idle_seconds: body.turn_idle_seconds != null ? Number(body.turn_idle_seconds) : null,
      turn_max_seconds: body.turn_max_seconds != null ? Number(body.turn_max_seconds) : null,
      memory_enabled: memoryEnabled,
    } as any);
    return this.withMemoryState(created);
  }

  @Get(':id/agents')
  async getAgents(@Param('id') id: string) {
    const list = await this.agentRepository.getByWorkspace(id);
    console.log(`[workspaces][GET agents] workspaceId=${id} returned=${list.length}`);
    if (!this.memory) return list;
    return Promise.all((list || []).map((a) => this.memory!.decorateAgent(a)));
  }

  @Get(':id') async getById(@Param('id') id: string): Promise<any> { return this.withMemoryState(await this.workspaceRepository.get(id) as IWorkspace); }

  @Put(':id/activate')
  async activate(@Param('id') id: string): Promise<{ ok: boolean }> {
    await this.deactivateAll();
    const ws = await this.workspaceRepository.get(id);
    if (!ws) return { ok: false };
    (ws as any).is_active = true; await this.workspaceRepository.update(ws as any);
    return { ok: true };
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: Partial<IWorkspace>): Promise<any> {
    const ws = await this.workspaceRepository.get(id);
    if (!ws) throw new Error('Workspace not found');
    Object.assign(ws as any, body, { id });
    await this.workspaceRepository.update(ws as any);
    return this.withMemoryState(await this.workspaceRepository.get(id) as IWorkspace);
  }

  @Post(':id/session/reset')
  async resetSession(@Param('id') id: string): Promise<{ ok: boolean; agents: number; busy?: string[] }> {
    if (this.agentRunner) {
      const res = await this.agentRunner.clearWorkspaceSessions(id);
      return { ok: res.ok, agents: res.cleared, ...(res.busy ? { busy: res.busy } : {}) };
    }
    const agents = await AgentEntity.findAll({ where: { workspace_id: id } as any });
    return { ok: true, agents: agents.length };
  }

  @Post(':id/stop-all')
  async stopAll(@Param('id') id: string): Promise<any> {
    agentEventEmitter.emit('workspace:stop-all', { workspaceId: id });
    const agents = await AgentEntity.findAll({ where: { workspace_id: id } as any });
    let stopped = 0;
    for (const a of agents) {
      const st = String(a.get('status') || '');
      if (st === 'WORKING') { agentEventEmitter.emit('agent:stop', { agentId: a.get('id'), reason: 'workspace_stop_all', notifySender: false }); stopped++; }
    }
    return { ok: true, stopped, agents: agents.length };
  }

  @Post(':id/sessions/clear-all')
  async clearAll(@Param('id') id: string): Promise<any> {
    if (this.agentRunner) {
      return this.agentRunner.clearWorkspaceSessions(id);
    }
    const agents = await AgentEntity.findAll({ where: { workspace_id: id } as any });
    const busy = (agents as any[]).filter(a => String(a.get('status') || '') === 'WORKING').map(a => a.get('nickname') || a.get('id'));
    if (busy.length) return { ok: false, busy, cleared: 0, ephemeralRemoved: 0 };
    await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', { workspace_id: id });
    await deleteSelfReferencedSafely(AgentChatEventEntity, 'request_id', { workspace_id: id });
    try { agentEventEmitter.emit('tasks:cleared', { workspaceId: id }); } catch {}
    const ephemeralAgents = (agents as any[]).filter(a => Boolean(a.get('is_ephemeral')));
    const persistentAgents = (agents as any[]).filter(a => !Boolean(a.get('is_ephemeral')));
    if (ephemeralAgents.length) {
      await AgentEntity.destroy({ where: { workspace_id: id, is_ephemeral: true } as any });
    }
    try { fs.rmSync(path.resolve(process.cwd(), 'data', 'sessions', id), { recursive: true, force: true }); } catch {}
    return { ok: true, cleared: persistentAgents.length, ephemeralRemoved: ephemeralAgents.length };
  }

  @Put(':id/usage/reset')
  async resetWorkspaceUsage(@Param('id') id: string): Promise<{ ok: boolean; reset: number }> {
    const agents = await AgentEntity.findAll({ where: { workspace_id: id } as any });
    const now = new Date();
    let reset = 0;
    for (const a of agents) {
      if ((a as any).archived_at) continue;
      await a.update({ usage_reset_at: now } as any);
      reset++;
      agentEventEmitter.emit('agent:usage:reset', { agentId: a.get('id'), workspaceId: id, usage_reset_at: now });
    }
    return { ok: true, reset };
  }

  @Get(':id/blueprint')
  async exportBlueprint(@Param('id') id: string): Promise<any> {
    const ws = await this.workspaceRepository.get(id);
    if (!ws) return { ok: false, error: 'Workspace not found' };
    const rows = await AgentEntity.findAll({
      where: { workspace_id: id, is_ephemeral: false, archived_at: null } as any,
    });
    const parseJsonMaybe = (v: any) => {
      if (v === null || v === undefined || v === '') return null;
      if (typeof v !== 'string') return v;
      try { return JSON.parse(v); } catch { return null; }
    };
    const sorted = [...rows].sort((a: any, b: any) =>
      (a.get('role') === 'CHIEF' ? 0 : 1) - (b.get('role') === 'CHIEF' ? 0 : 1) ||
      String(a.get('id')).localeCompare(String(b.get('id'))),
    );
    return {
      schemaVersion: 1,
      workspace: {
        id: ws.id,
        name: ws.name,
        path: ws.path,
        active_system_prompt_id: ws.active_system_prompt_id ?? null,
        hitl_enabled: Boolean(ws.hitl_enabled),
        memory_enabled: ws.memory_enabled ?? null,
        sandbox_mode: ws.sandbox_mode ?? 'off',
        allowed_paths: parseJsonMaybe(ws.allowed_paths),
        token_limit_enabled: Boolean((ws as any).token_limit_enabled),
        max_tokens_per_task: (ws as any).max_tokens_per_task ?? null,
        turn_idle_seconds: (ws as any).turn_idle_seconds ?? null,
        turn_max_seconds: (ws as any).turn_max_seconds ?? null,
        role_bindings: parseJsonMaybe(ws.role_bindings),
        topology_policy: parseJsonMaybe(ws.topology_policy),
        workspace_prompt: ws.workspace_prompt ?? null,
        custom_chief_prompt: ws.custom_chief_prompt ?? null,
      },
      agents: sorted.map((r: any) => ({
        id: r.get('id'),
        name: r.get('name'),
        nickname: r.get('nickname') ?? null,
        role: r.get('role'),
        color: r.get('color') ?? null,
        coordination_profile: r.get('coordination_profile') ?? 'STANDARD',
        context_mode: r.get('context_mode') ?? 'full',
        thinking_level: r.get('thinking_level') ?? 'low',
        session_policy: r.get('session_policy') ?? 'reuse_in_chain',
        inject_context: r.get('inject_context') !== false && r.get('inject_context') !== 0,
        memory_enabled: r.get('memory_enabled') ?? null,
        allow_inline_code: Boolean(r.get('allow_inline_code')),
        allow_acp_native_tools: Boolean(r.get('allow_acp_native_tools')),
        allowed_tools: parseJsonMaybe(r.get('allowed_tools')),
        additional_instruction: r.get('additional_instruction') ?? null,
      })),
    };
  }

  @Post(':id/blueprint/import')
  async importBlueprint(@Param('id') id: string, @Body() body: any): Promise<any> {
    if (!body || !Array.isArray(body.agents)) {
      return { ok: false, error: 'Invalid blueprint JSON: missing agents array' };
    }
    const existingWs = await this.workspaceRepository.get(id);
    if (!existingWs) return { ok: false, error: 'Workspace not found' };

    const ws = body.workspace || {};
    await this.workspaceRepository.update({
      ...existingWs,
      id,
      name: ws.name ?? existingWs.name,
      path: ws.path ?? existingWs.path,
      active_system_prompt_id: ws.active_system_prompt_id !== undefined ? ws.active_system_prompt_id : existingWs.active_system_prompt_id,
      hitl_enabled: ws.hitl_enabled !== undefined ? Boolean(ws.hitl_enabled) : existingWs.hitl_enabled,
      memory_enabled: ws.memory_enabled !== undefined ? ws.memory_enabled : existingWs.memory_enabled,
      sandbox_mode: ws.sandbox_mode ?? existingWs.sandbox_mode,
      allowed_paths: ws.allowed_paths !== undefined ? (Array.isArray(ws.allowed_paths) ? JSON.stringify(ws.allowed_paths) : ws.allowed_paths) : existingWs.allowed_paths,
      role_bindings: ws.role_bindings !== undefined ? (typeof ws.role_bindings === 'object' && ws.role_bindings !== null ? JSON.stringify(ws.role_bindings) : ws.role_bindings) : existingWs.role_bindings,
      topology_policy: ws.topology_policy !== undefined ? (typeof ws.topology_policy === 'object' && ws.topology_policy !== null ? JSON.stringify(ws.topology_policy) : ws.topology_policy) : existingWs.topology_policy,
      workspace_prompt: ws.workspace_prompt !== undefined ? ws.workspace_prompt : existingWs.workspace_prompt,
      custom_chief_prompt: ws.custom_chief_prompt !== undefined ? ws.custom_chief_prompt : existingWs.custom_chief_prompt,
    } as any);

    let updated = 0;
    let inserted = 0;
    for (const a of body.agents) {
      if (!a?.id || !a?.name || !a?.role) continue;
      const existing = await AgentEntity.findByPk(a.id);
      const payload: any = {
        name: a.name,
        nickname: a.nickname ?? null,
        role: a.role,
        workspace_id: id,
        color: a.color ?? null,
        coordination_profile: a.coordination_profile ?? 'STANDARD',
        context_mode: a.context_mode ?? 'full',
        thinking_level: a.thinking_level ?? 'low',
        session_policy: a.session_policy ?? 'reuse_in_chain',
        inject_context: a.inject_context !== false,
        memory_enabled: a.memory_enabled ?? null,
        allow_inline_code: Boolean(a.allow_inline_code),
        allow_acp_native_tools: Boolean(a.allow_acp_native_tools),
        allowed_tools: a.allowed_tools ? (typeof a.allowed_tools === 'string' ? a.allowed_tools : JSON.stringify(a.allowed_tools)) : null,
        additional_instruction: a.additional_instruction ?? null,
        is_ephemeral: false,
        archived_at: null,
      };
      if (existing) {
        await existing.update(payload);
        updated++;
      } else {
        await AgentEntity.create({ id: a.id, status: 'IDLE', ...payload });
        inserted++;
      }
    }
    return { ok: true, workspaceId: id, updated, inserted };
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: boolean }> {
    await deleteSelfReferencedSafely(TaskQueueEntity, 'parent_task_id', { workspace_id: id }).catch(() => {});
    await deleteSelfReferencedSafely(AgentChatEventEntity, 'request_id', { workspace_id: id }).catch(() => {});
    await AgentEntity.destroy({ where: { workspace_id: id } as any }).catch(()=>{});
    try { fs.rmSync(path.resolve(process.cwd(), 'data', 'sessions', id), { recursive: true, force: true }); } catch {}
    await this.workspaceRepository.delete(id);
    return { ok: true };
  }
}
