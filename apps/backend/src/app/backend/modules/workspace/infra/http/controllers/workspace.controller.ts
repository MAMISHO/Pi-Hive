import { Body, Controller, Delete, Get, Inject, Optional, Param, Post, Put, Query } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { IWorkspace } from '../../../domain/models/workspace.interface.js';
import { IWorkspaceRepository, IWorkspaceRepositoryToken } from '../../../domain/repositories/workspace-repository.interface.js';
import { IAgentRepository, IAgentRepositoryToken } from '../../../../agent/domain/repositories/agent-repository.interface.js';
import { DEFAULT_SYSTEM_PROMPT_ID } from '../../../../../core/infra/prompts/prompt.constants.js';
import { agentEventEmitter } from '../../../../agent-runner/agent-runner.service.js';
import { AgentEntity } from '../../../../agent/infra/persistence/sequalize/entities/agent.schema.js';
import { TaskQueueEntity } from '../../../../task-queue/infra/persistence/sequalize/entities/task-queue.schema.js';
import { AgentSessionHistoryEntity } from '../../../../session-history/infra/persistence/sequalize/entities/agent-session-history.schema.js';
import { NexoPalaceMemoryService } from '../../../../memory-mcp/nexo-palace-memory.service.js';

@Controller('workspaces')
export class WorkspaceController {
  constructor(
    @Inject(IWorkspaceRepositoryToken) private workspaceRepository: IWorkspaceRepository,
    @Inject(IAgentRepositoryToken) private agentRepository: IAgentRepository,
    @Optional() @Inject(NexoPalaceMemoryService) private readonly memory?: NexoPalaceMemoryService,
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
  async resetSession(@Param('id') id: string): Promise<{ ok: boolean; agents: number }> {
    const agents = await AgentEntity.findAll({ where: { workspace_id: id } as any });
    for (const a of agents) {
      agentEventEmitter.emit('agent:session:compact', a.get('id'));
      agentEventEmitter.emit('agent:session:clear', a.get('id'));
      await AgentSessionHistoryEntity.create({ workspace_id: id, agent_id: a.get('id'), session_id: a.get('current_session_id'), event_type: 'WORKSPACE_RESET', summary: 'Workspace session reset', details: null, created_at: new Date() } as any).catch(()=>{});
    }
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
    const agents = await AgentEntity.findAll({ where: { workspace_id: id } as any });
    const busy = (agents as any[]).filter(a => String(a.get('status') || '') === 'WORKING').map(a => a.get('nickname') || a.get('id'));
    if (busy.length) return { ok: false, busy, cleared: 0 };
    // Clear task lineage/queue for the whole workspace and notify UI immediately
    await TaskQueueEntity.destroy({ where: { workspace_id: id } as any }).catch(() => {});
    try { agentEventEmitter.emit('tasks:cleared', { workspaceId: id }); } catch {}
    const ephemeralAgents = (agents as any[]).filter(a => Boolean(a.get('is_ephemeral')));
    const persistentAgents = (agents as any[]).filter(a => !Boolean(a.get('is_ephemeral')));
    if (ephemeralAgents.length) {
      await AgentEntity.destroy({ where: { workspace_id: id, is_ephemeral: true } as any }).catch(() => {});
    }
    const sorted = [...persistentAgents].sort((a: any, b: any) => (a.get('role') === 'CHIEF' ? 0 : 1) - (b.get('role') === 'CHIEF' ? 0 : 1) || String(a.get('nickname')||a.get('id')).localeCompare(String(b.get('nickname')||b.get('id'))));
    for (const a of sorted) {
      agentEventEmitter.emit('agent:session:clear', a.get('id'));
      await AgentSessionHistoryEntity.create({ workspace_id: id, agent_id: a.get('id'), session_id: a.get('current_session_id'), event_type: 'WORKSPACE_RESET', summary: 'Workspace clear-all sessions', details: null, created_at: new Date() } as any).catch(()=>{});
    }
    return { ok: true, cleared: sorted.length, ephemeralRemoved: ephemeralAgents.length };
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

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: boolean }> {
    await TaskQueueEntity.destroy({ where: { workspace_id: id } as any }).catch(()=>{});
    await AgentEntity.destroy({ where: { workspace_id: id } as any }).catch(()=>{});
    await this.workspaceRepository.delete(id);
    return { ok: true };
  }
}
