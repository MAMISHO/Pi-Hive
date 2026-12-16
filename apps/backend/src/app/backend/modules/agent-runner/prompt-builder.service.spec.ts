import * as fs from 'fs';
import * as path from 'path';
import { PromptBuilderService } from './prompt-builder.service.js';
import { PromptCatalogService } from '../../core/infra/prompts/prompt-catalog.service.js';
import { PROMPT_FILES, PROMPTS_DIR } from '../../core/infra/prompts/prompt.constants.js';
import { allowedToolsForTaskFlow, buildPlannerRoster, canPlanDelegation, explicitRecipientFromRequest, formatDelegationProgressSummary, selectCallbackInstruction } from './delegation-runtime-policy.js';
import { DelegationPlanStore, type DelegationNode } from './delegation-plan.store.js';

const agent: any = { id: 'chief-id', nickname: 'Chief-X', role: 'CHIEF', workspace_id: 'ws', additional_instruction: 'Una sola vez' };
const worker: any = { id: 'worker-id', nickname: 'Alias-Now', role: 'WORKER', workspace_id: 'ws', archived_at: null };

describe('PromptBuilderService migration prompt layers', () => {
  let builder: PromptBuilderService;
  beforeEach(() => {
    const memorySkill = `[SKILL · Memoria inteligente del workspace (MCP)]\ntu primera llamada de herramienta debe ser {{QUERY_TOOL}} (nombre MCP completo), no ls/find/grep/read/bash.\nRelaciones: {{FOCUSED_TOOLS}}. {{STATUS_HINT}} {{MAP_HINT}}\nNo uses nombres cortos. Nunca ejecutes nombres MCP mediante bash.\nSi es insuficiente, refina (1-2) y luego fallback acotado.\n{{WRITE_NOTE}}\nHerramientas de memoria expuestas en esta sesión (nombre MCP completo): {{EXPOSED_TOOLS}}.`;
    builder = new PromptBuilderService({ get: async () => ({ id: 'ws', name: 'landing-template-harness', path: '/tmp/landing-template-harness', role_bindings: '{"orchestration":"worker-id","harness_engineering":"missing"}' } as any) } as any,
      { systemDefaultContent: '[BASE] rule', chiefDefaultContent: '[CHIEF] rule', memoryExplorationContent: memorySkill, ephemeralDelegationPolicyContent: '[EPHEMERAL_POLICY] delegate multi-file batches', ephemeralExecutionDisciplineContent: '[EPHEMERAL_DISCIPLINE] execute strict brief', memoryBackedDelegationContent: '[MEMORY_BACKED_DELEGATION] delegators own persistent memory', branchCallbackContinuityContent: '## Continuidad en Callbacks de Rama\n- Audita resultado y evidencia: si hay un requisito concreto incumplido o un defecto verificable, delega únicamente esa reparación al responsable de esta rama (Bob).\n- Si la rama cumple pero quedan pasos pendientes en la solicitud raíz, NO cierres el turno respondiendo texto: delega el siguiente paso ahora con delegate_task o spawn_ephemeral_worker.', renderChief: (content: string) => content, renderWorkerCoordination: () => '[ROLE] rule' } as any);
    jest.spyOn((builder as any), 'resolveSystemPrompt').mockResolvedValue('[BASE] rule');
  });

  it('composes workspace binding, current alias and additional instruction without embedding unrelated data', async () => {
    const prompt = await builder.buildSystem({ agent, team: [agent, worker] });
    expect(prompt).toContain('orchestration → Alias-Now');
    expect(prompt).not.toContain('harness_engineering →');
    expect(prompt.match(/Una sola vez/g)).toHaveLength(1);
    expect(prompt).toContain('orchestration → Alias-Now');
  });

  it('injects memory exploration skill only when effective and generic', async () => {
    const without = await builder.buildSystem({ agent, team: [agent, worker], memoryEffective: false });
    const withMem = await builder.buildSystem({ agent, team: [agent, worker], memoryEffective: true, memoryToolNames: ['mcp__nexo_palace__memory_query','mcp__nexo_palace__memory_trace','mcp__nexo_palace__memory_status','mcp__nexo_palace__memory_path','mcp__nexo_palace__memory_map','mcp__nexo_palace__memory_drift'] });
    expect(without).not.toContain('[SKILL · Memoria inteligente');
    expect(withMem).toContain('[SKILL · Memoria inteligente');
    expect(withMem).not.toContain('nexo-palace');
    expect(withMem.match(/\[SKILL · Memoria inteligente/g)).toHaveLength(1);
    expect(withMem).toContain('mcp__nexo_palace__memory_query');
    expect(withMem).toContain('nombre MCP completo');
    expect(withMem).toContain('primera llamada de herramienta debe ser');
    expect(withMem).toContain('no ls/find/grep/read/bash');
    expect(withMem).toContain('estado/cobertura del índice');
    expect(withMem).toContain('mantenimiento/reindexado');
    expect(withMem).toContain('fallback acotado');
    expect(withMem).toContain('Nunca ejecutes nombres MCP mediante bash');
    expect(withMem).not.toContain('{{QUERY_TOOL}}');
  });

  it('loads circuit-breaker and standard nexo-palace vocabulary directives from decoupled memory-backed-delegation prompt file', async () => {
    const promptsDir = [
      path.resolve(process.cwd(), 'apps', 'backend', PROMPTS_DIR),
      path.resolve(process.cwd(), PROMPTS_DIR),
    ].find((p) => fs.existsSync(p))!;
    const readPrompt = (rel: string) => fs.readFileSync(path.join(promptsDir, rel), 'utf8').trimEnd();
    const catalog = new PromptCatalogService({
      get: readPrompt,
      getSystemDefault: () => readPrompt(PROMPT_FILES.SYSTEM_DEFAULT),
      getChiefDefault: () => readPrompt(PROMPT_FILES.CHIEF_DEFAULT),
      getWorkerCoordination: () => readPrompt(PROMPT_FILES.WORKER_COORDINATION),
      getMemoryExploration: () => readPrompt(PROMPT_FILES.MEMORY_EXPLORATION),
      getEphemeralDelegationPolicy: () => readPrompt(PROMPT_FILES.EPHEMERAL_DELEGATION_POLICY),
      getEphemeralExecutionDiscipline: () => readPrompt(PROMPT_FILES.EPHEMERAL_EXECUTION_DISCIPLINE),
      getMemoryBackedDelegation: () => readPrompt(PROMPT_FILES.MEMORY_BACKED_DELEGATION),
      getBranchCallbackContinuity: () => readPrompt(PROMPT_FILES.BRANCH_CALLBACK_CONTINUITY),
      getCannotDelegateToEphemeral: () => readPrompt(PROMPT_FILES.CANNOT_DELEGATE_TO_EPHEMERAL),
      getEphemeralCannotSpawnEphemeral: () => readPrompt(PROMPT_FILES.EPHEMERAL_CANNOT_SPAWN_EPHEMERAL),
      getToolBudgetExhaustionRecovery: () => readPrompt(PROMPT_FILES.TOOL_BUDGET_EXHAUSTION_RECOVERY),
      getReadonlyInspectionSteer: () => readPrompt(PROMPT_FILES.READONLY_INSPECTION_STEER),
    });
    const fileBuilder = new PromptBuilderService(
      { get: async () => ({ id: 'ws', name: 'landing-template-harness', path: '/tmp/landing-template-harness', role_bindings: '{}' } as any) } as any,
      catalog,
    );
    jest.spyOn((fileBuilder as any), 'resolveSystemPrompt').mockResolvedValue('[BASE] rule');

    const withMem = await fileBuilder.buildSystem({
      agent,
      team: [agent, worker],
      memoryEffective: true,
      memoryToolNames: ['mcp__nexo_palace__memory_query', 'mcp__nexo_palace__memory_record_decision'],
    });
    expect(withMem).toContain('CIRCUIT-BREAKER DE INFRAESTRUCTURA');
    expect(withMem).toContain('VOCABULARIO ESTÁNDAR DE MEMORIA (nexo-palace)');
    expect(withMem).toContain('CHECKPOINT:<scope>');
    expect(withMem).toContain('BLOCKER:<scope>');
    expect(withMem).toContain('DECISION:<scope>');
    expect(withMem).toContain('ARTIFACT:<scope>');
    expect(withMem).toContain('GIVEN <estado> | WHEN <acción/fallo> | THEN <siguiente paso exacto>');

    const withoutMem = await fileBuilder.buildSystem({ agent, team: [agent, worker], memoryEffective: false });
    expect(withoutMem).not.toContain('CIRCUIT-BREAKER DE INFRAESTRUCTURA');
    expect(withoutMem).not.toContain('VOCABULARIO ESTÁNDAR DE MEMORIA (nexo-palace)');

    const ephemeral = await fileBuilder.buildSystem({
      agent: { ...worker, is_ephemeral: true, context_mode: 'minimal', allowed_tools: ['bash', 'read'] },
      team: [agent, worker],
      memoryEffective: true,
      memoryToolNames: ['mcp__nexo_palace__memory_query'],
    });
    expect(ephemeral).not.toContain('CIRCUIT-BREAKER DE INFRAESTRUCTURA');
    expect(ephemeral).not.toContain('VOCABULARIO ESTÁNDAR DE MEMORIA (nexo-palace)');
  });

  it('derives memory skill from runtime tool names and warns on write tools', async () => {
    const withAlias = await builder.buildSystem({ agent, team: [agent, worker], memoryEffective: true, memoryToolNames: ['mcp__custom__memory_map','mcp__custom__memory_query','mcp__custom__memory_trace','mcp__custom__memory_record_decision'] });
    expect(withAlias).toContain('mcp__custom__memory_map');
    expect(withAlias).toContain('mcp__custom__memory_query');
    expect(withAlias).toContain('mcp__custom__memory_record_decision');
    expect(withAlias).toContain('mantenimiento/reindexado');
    expect(withAlias).toContain('puede modificar memoria');
    expect(withAlias).not.toContain('mcp__nexo_palace__');
  });

  it('keeps invalid/absent bindings compatible and rejects agents from other workspaces', () => {
    const resolve = (builder as any).resolveRoleBindings.bind(builder);
    expect(resolve({ role_bindings: '{broken' } as any, [worker], 'ws')).toContain('sin bindings válidos');
    expect(resolve({ role_bindings: '{"ux_ui":"worker-id"}' } as any, [{ ...worker, workspace_id: 'other' }], 'ws')).toContain('sin bindings válidos');
  });

  it('uses compact progress and final callback deltas and estimates each section', async () => {
    const progress = await builder.build({ agent, team: [agent, worker], taskPayload: 'avance', isResumed: true, isDelegationProgress: true, callbackContext: 'full old plan' });
    const final = await builder.build({ agent, team: [agent, worker], taskPayload: 'resultado', isResumed: true, isDelegationResult: true, callbackContext: 'instrucción activa', origin: { nickname: 'User', rootUserPayload: 'objetivo raíz largo' } });
    expect(progress).toContain('espera RESULT final');
    expect(progress).not.toContain('full old plan');
    expect(final).toContain('instrucción activa');
    expect(final).not.toContain('objetivo raíz largo');
    const stats = builder.promptStats({ system: 'abcd', turn: 'abc' });
    expect(stats).toEqual({ system: { chars: 4, estimatedTokens: 1 }, turn: { chars: 3, estimatedTokens: 1 } });
  });

  it('injects ephemeral delegation policy via PromptCatalogService for template specialists and agents with spawn_ephemeral_worker, and ephemeral execution discipline for ephemerals', async () => {
    const specialistPrompt = await builder.buildSystem({ agent: { ...worker, is_ephemeral: false }, team: [agent, worker] });
    expect(specialistPrompt).toContain('[EPHEMERAL_POLICY] delegate multi-file batches');
    expect(specialistPrompt).not.toContain('[EPHEMERAL_DISCIPLINE]');

    const chiefWithSpawn = await builder.buildSystem({
      agent: { ...agent, is_ephemeral: false, allowed_tools: ['delegate_task', 'spawn_ephemeral_worker'] },
      team: [agent, worker],
    });
    expect(chiefWithSpawn).toContain('[EPHEMERAL_POLICY] delegate multi-file batches');
    expect(chiefWithSpawn).not.toContain('[EPHEMERAL_DISCIPLINE]');

    const chiefWithoutSpawn = await builder.buildSystem({
      agent: { ...agent, is_ephemeral: false, allowed_tools: ['delegate_task', 'plan_delegation'] },
      team: [agent, worker],
    });
    expect(chiefWithoutSpawn).not.toContain('[EPHEMERAL_POLICY]');
    expect(chiefWithoutSpawn).not.toContain('[EPHEMERAL_DISCIPLINE]');

    const ephemeralPrompt = await builder.buildSystem({
      agent: { ...worker, is_ephemeral: true, context_mode: 'minimal', allowed_tools: ['bash', 'read'] },
      team: [agent, worker],
    });
    expect(ephemeralPrompt).not.toContain('[EPHEMERAL_POLICY]');
    expect(ephemeralPrompt).toContain('[EPHEMERAL_DISCIPLINE] execute strict brief');
  });

  it('enforces memory-backed delegation asymmetry between delegators and ephemeral workers', async () => {
    const delegatorWithMemory = await builder.buildSystem({
      agent: { ...worker, is_ephemeral: false, memory_enabled: true },
      team: [agent, worker],
    });
    expect(delegatorWithMemory).toContain('[MEMORY_BACKED_DELEGATION] delegators own persistent memory');
    expect(delegatorWithMemory).toContain('[EPHEMERAL_POLICY] delegate multi-file batches');
    expect(delegatorWithMemory).not.toContain('[EPHEMERAL_DISCIPLINE]');
    expect(delegatorWithMemory.match(/\[MEMORY_BACKED_DELEGATION\]/g)).toHaveLength(1);

    const delegatorWithoutMemory = await builder.buildSystem({
      agent: { ...worker, is_ephemeral: false, memory_enabled: false },
      team: [agent, worker],
    });
    expect(delegatorWithoutMemory).not.toContain('[MEMORY_BACKED_DELEGATION]');
    expect(delegatorWithoutMemory).toContain('[EPHEMERAL_POLICY] delegate multi-file batches');

    const delegatorWithMemoryFlagButDisabledRuntime = await builder.buildSystem({
      agent: { ...worker, is_ephemeral: false, memory_enabled: true },
      team: [agent, worker],
      memoryEffective: false,
    });
    expect(delegatorWithMemoryFlagButDisabledRuntime).not.toContain('[MEMORY_BACKED_DELEGATION]');

    const ephemeralWithMemoryFlag = await builder.buildSystem({
      agent: { ...worker, is_ephemeral: true, memory_enabled: true, context_mode: 'minimal', allowed_tools: ['bash', 'read'] },
      team: [agent, worker],
      memoryEffective: true,
      memoryToolNames: ['mcp__nexo_palace__memory_query'],
    });
    expect(ephemeralWithMemoryFlag).toContain('[EPHEMERAL_DISCIPLINE] execute strict brief');
    expect(ephemeralWithMemoryFlag).not.toContain('[MEMORY_BACKED_DELEGATION]');
    expect(ephemeralWithMemoryFlag).not.toContain('[EPHEMERAL_POLICY]');
    expect(ephemeralWithMemoryFlag).not.toContain('[SKILL · Memoria inteligente');
  });

  it('resolves a roleKey to the active workspace agent and tolerates renamed aliases', async () => {
    const result = await builder.buildSystem({ agent, team: [agent, worker] });
    expect(result).toContain('orchestration → Alias-Now');
    const invalid = (builder as any).resolveRoleBindings({ role_bindings: '{"orchestration":"worker-id"}' }, [{ ...worker, archived_at: new Date() }], 'ws');
    expect(invalid).toContain('sin bindings válidos');
  });

  it('makes a callback length retry decisive without reopening the root objective', () => {
    const nudge = builder.buildLengthRetryNudge({ agent: worker, isDelegationResult: true, callbackContext: 'dile a Pam que diga ping y tráeme su pong', taskPayload: '[RESULT] Pam dijo ping' });
    expect(nudge).toContain('Instrucción activa: dile a Pam que diga ping y tráeme su pong');
    expect(nudge).toContain('Resultado recibido: [RESULT] Pam dijo ping');
    expect(nudge).toContain('No reinterpretes el objetivo raíz');
    expect(nudge).not.toContain('plan_delegation');
  });

  it('keeps a root final-result retry from reopening the delegation', () => {
    const nudge = builder.buildLengthRetryNudge({ agent, isDelegationResult: true, isRootUserCallback: true, isRootFinalCallback: true,
      callbackContext: 'Ask Pam what 2+2 is, add 100.', taskPayload: '[RESULT] Bob returned 104.' });
    expect(nudge).toContain('La rama delegada cerró, no necesariamente la solicitud raíz');
    expect(nudge).toContain('No repitas pasos');
  });

  it('routes a root callback with its active instruction and permits in-scope verification', async () => {
    const final = await builder.build({ agent, team: [agent, worker], taskPayload: '[RESULT] Pam respondió pong', isResumed: true,
      isDelegationResult: true, isRootUserCallback: true, callbackContext: 'Continúa la prueba: Bob pide ping a Pam; trae el pong y entrégamelo.' });
    expect(final).toContain('[RESULT CALLBACK en raíz]');
    expect(final).toContain('responde al usuario');
    expect(final).toContain('verifica la evidencia');
    expect(final).toContain('Pam respondió pong');
    expect(final).not.toContain('OBJETIVO RAÍZ');
  });

  it('treats a root final callback as branch closure and retains audit/remediation context', async () => {
    const final = await builder.build({ agent, team: [agent, worker], taskPayload: '[RESULT] Bob asked Pam, added 100, and returned 104.',
      isResumed: true, isDelegationResult: true, isRootUserCallback: true, isRootFinalCallback: true,
      callbackContext: '[DELEGATION | from=Chief | to=Bob]\nAsk Pam what 2+2 is, add 100, and return the result.',
      origin: { nickname: 'User', rootUserPayload: 'Step 1: ask Bob. Step 2: delegate verification to QA.' },
      sender: { nickname: 'Bob', role: 'WORKER' } });
    expect(final).toContain('[RESULT FINAL DE RAMA, no de la solicitud raíz]');
    expect(final).toContain('si hay un requisito concreto incumplido o un defecto verificable');
    expect(final).toContain('delega únicamente esa reparación al responsable de esta rama (Bob)');
    expect(final).toContain('NO cierres el turno respondiendo texto: delega el siguiente paso ahora');
    expect(final).toContain('[SOLICITUD RAÍZ] Step 1: ask Bob. Step 2: delegate verification to QA.');
    expect(final).toContain('Ask Pam what 2+2 is');
    expect(final).not.toContain('[DELEGATION |');
  });

  it('offers planning after a result only for an unplanned remaining subchain', async () => {
    const callback = await builder.build({ agent: worker, team: [agent, worker], taskPayload: '[RESULT] subtask completed',
      isResumed: true, isDelegationResult: true, callbackContext: 'Complete the remaining workflow.' });
    expect(callback).toContain('solo ese tramo pendiente');
    expect(allowedToolsForTaskFlow('delegation_result', 'WORKER', true)).toContain('plan_delegation');
    expect(allowedToolsForTaskFlow('delegation_result', 'WORKER', false)).toContain('plan_delegation');
    expect(allowedToolsForTaskFlow('delegation_result', 'WORKER', false, true)).toEqual(['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls', 'delegate_task', 'plan_delegation']);
    expect(allowedToolsForTaskFlow('delegation_result', 'CHIEF', false, true)).toEqual(['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls', 'delegate_task', 'plan_delegation']);
  });

  it('does not reopen a route that already reached a terminal state', () => {
    expect(canPlanDelegation({ flow: 'delegation_result', planState: null })).toBe(true);
    expect(canPlanDelegation({ flow: 'delegation_result', planState: 'active' })).toBe(true);
    expect(canPlanDelegation({ flow: 'delegation_result', planState: 'done' })).toBe(true);
    expect(canPlanDelegation({ flow: 'delegation_progress', planState: null })).toBe(true);
    expect(canPlanDelegation({ flow: 'direct', planState: null, explicitlyAddressedRecipient: true })).toBe(true);
  });

  it('selects the active direct request over stale inherited callback context', () => {
    expect(selectCallbackInstruction(
      { payload: 'active QA instruction', callback_context: 'stale earlier result' } as any,
      { callback_context: 'another stale result', payload: 'latest callback' } as any,
    )).toBe('active QA instruction');
    expect(selectCallbackInstruction(
      { payload: '[DELEGATION | from=Chief | to=Bob]\nAsk Pam and add 100.' } as any,
      { payload: 'callback result' } as any,
    )).toBe('Ask Pam and add 100.');
  });

  it('exposes all Pi-provided tools to every agent/session', () => {
    const all = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls', 'delegate_task', 'plan_delegation'];
    expect(allowedToolsForTaskFlow('delegation_result', 'WORKER', true)).toEqual(all);
    expect(allowedToolsForTaskFlow('delegation_progress')).toEqual(all);
    expect(allowedToolsForTaskFlow('direct')).toEqual(all);
    expect(allowedToolsForTaskFlow('direct', 'CHIEF')).toEqual(all);
    expect(allowedToolsForTaskFlow('direct', 'CHIEF', false)).toEqual(all);
    expect(allowedToolsForTaskFlow('delegation_result', 'CHIEF', false)).toEqual(all);
    expect(allowedToolsForTaskFlow('delegation_result', 'CHIEF', true)).toEqual(all);
    expect(allowedToolsForTaskFlow('delegation_progress', 'CHIEF')).toEqual(all);
  });

  it('resolves an explicitly named Chief recipient from the live roster', () => {
    const roster = [{ nickname: 'Bob' }, { nickname: 'Pam' }];
    expect(explicitRecipientFromRequest('Dile a Bob que le pregunte a Pam qué es 2+2', roster)).toBe('Bob');
    expect(explicitRecipientFromRequest('Tell Bob to ask Pam for the result', roster)).toBe('Bob');
    expect(explicitRecipientFromRequest('Bob y Pam pueden revisar esto', roster)).toBeNull();
  });

  it('adds the invoking agent as a deterministic plan entry and renders owners and handoffs', () => {
    const store = new DelegationPlanStore();
    const node = (id: string, owner: string, delegate_to: string | null): DelegationNode => ({
      id, owner, delegate_to, action: `step ${id}`, deliver_to: delegate_to || 'requester', stop: `stop ${id}`,
      status: 'PENDING', children: [],
    });
    const normalized = store.normalizeEntryOwnership([
      node('1', 'Bob', 'Pam'), node('2', 'Pam', null), node('3', 'Bob', null),
    ], 'Chief');
    expect(normalized.wrapped).toBe(1);
    expect(normalized.nodes[0]).toMatchObject({ owner: 'Chief', delegate_to: 'Bob' });
    expect(normalized.nodes[0].children?.map(n => n.id)).toEqual(['1', '3']);
    expect(normalized.nodes[0].children?.[0].children?.map(n => n.id)).toEqual(['2']);
    expect(store.collectOwnedPending(normalized.nodes, 'Chief').map(n => n.id)).toEqual(['__entry__1']);
    expect(store.collectOwnedPending(normalized.nodes, 'Bob').map(n => n.id)).toEqual(['1', '3']);
    expect(store.collectOwnedPending(normalized.nodes, 'Pam').map(n => n.id)).toEqual(['2']);
    const chiefView = store.formatForAgent({ plan_ref: 3, root_task_id: 1, workspace_id: 'ws', owner_agent_id: 'chief-id', requester: 'user',
      raw_text: '', schema: 'v2', nodes: normalized.nodes, parada: null, cursor: 0, state: 'active' }, 'Chief');
    expect(chiefView).toContain('__entry__1 [PENDING] Chief → Bob:');
    expect(chiefView).toContain('1 [PENDING] Bob → Pam:');
    expect(chiefView).toContain('Responsabilidad: Chief');
    expect(chiefView).toContain('No ejecutes nodos propiedad de otros');
  });

  it('closes delegated substeps only when the parent branch returns a final result', () => {
    const store = new DelegationPlanStore();
    const branch: DelegationNode = { id: '1', owner: 'Bob', delegate_to: 'Pam', action: 'ask', deliver_to: 'Pam', stop: 'answer', status: 'PENDING', children: [
      { id: '1.1', owner: 'Pam', delegate_to: null, action: 'answer', deliver_to: 'Bob', stop: 'delivered', status: 'PENDING', children: [] },
      { id: '1.2', owner: 'Pam', delegate_to: null, action: 'other', deliver_to: 'Bob', stop: 'done', status: 'FAILED', children: [] },
    ] };
    store.markDelegatedBranchDone(branch, 42);
    expect(branch.status).toBe('DONE');
    expect(branch.result_ref).toBe(42);
    expect(branch.children?.map(n => n.status)).toEqual(['DONE', 'FAILED']);
  });

  it('interpolates {{STAGE_DIR}}, {{SANDBOX_DIR}} and {{WORKSPACE_PATH}} consistently across prompts', async () => {
    const customWorker = {
      ...worker,
      additional_instruction: 'Opera en {{STAGE_DIR}}, sandbox={{SANDBOX_DIR}}, repo={{WORKSPACE_PATH}}.',
    };
    const prompt = await builder.buildSystem({ agent: customWorker, team: [agent, customWorker], stageDir: '/tmp/shared-sandbox/slug' });
    expect(prompt).toContain('Directorio sandbox compartido (STAGE_DIR): /tmp/shared-sandbox/slug.');
    expect(prompt).toContain('Opera en /tmp/shared-sandbox/slug, sandbox=/tmp/shared-sandbox/slug, repo=/tmp/landing-template-harness.');
    expect(prompt).not.toContain('{{STAGE_DIR}}');
    expect(prompt).not.toContain('{{SANDBOX_DIR}}');
    expect(prompt).not.toContain('{{WORKSPACE_PATH}}');
  });

  it('omits vision fallback block when supportsVision is true or omitted', async () => {
    const omitted = await builder.buildSystem({ agent, team: [agent, worker] });
    const supported = await builder.buildSystem({ agent, team: [agent, worker], supportsVision: true });
    expect(omitted).not.toContain('[FALLBACK DE VISIÓN]');
    expect(supported).not.toContain('[FALLBACK DE VISIÓN]');
    expect(supported).toBe(omitted);
  });

  it('appends vision fallback block with exact tool names after shared prefix when supportsVision is false', async () => {
    const baseline = await builder.buildSystem({ agent, team: [agent, worker], supportsVision: true });
    const fallback = await builder.buildSystem({
      agent,
      team: [agent, worker],
      supportsVision: false,
      visionFallbackTools: ['mcp__browserlens__analyze_image', 'mcp__browserlens__compare_images'],
    });
    expect(fallback.startsWith(baseline)).toBe(true);
    expect(fallback).toContain('[FALLBACK DE VISIÓN]');
    expect(fallback).toContain('mcp__browserlens__analyze_image, mcp__browserlens__compare_images');
    expect(fallback.indexOf('[FALLBACK DE VISIÓN]')).toBeGreaterThan(fallback.indexOf('[INSTRUCCIÓN DEL AGENTE]'));
  });

  it('omits bash batching and bash exploration rules when allowed_tools is defined without bash or shell', async () => {
    const wsWithBashRules = {
      id: 'ws',
      name: 'pipeline',
      path: '/tmp/pipeline',
      workspace_prompt: [
        '1. **Exclusividad**:',
        '   - No paralelicen ediciones.',
        '2. **Batching de inspección en 1–2 comandos `bash` (Evitar coste cuadrático)**:',
        '   - PROHIBIDO hacer 10–15 llamadas `bash` individuales para explorar (`ls`, luego `cat`).',
        '   - Agrupa lecturas y comprobaciones relacionadas en **1 solo comando `bash` compuesto**.',
        '   - PROHIBIDO re-explorar rutas fuera del `stageDir` asignado.',
      ].join('\n'),
    };
    const customBuilder = new PromptBuilderService(
      { get: async () => wsWithBashRules as any } as any,
      {
        systemDefaultContent: '[BASE]\n- Explora el código con bash en 1-2 comandos.',
        chiefDefaultContent: '[CHIEF] rule',
        memoryExplorationContent: '[MEM] usa {{QUERY_TOOL}}.',
        ephemeralDelegationPolicyContent: '[EPHEMERAL_POLICY]',
        ephemeralExecutionDisciplineContent: '[EPHEMERAL_DISCIPLINE]',
        memoryBackedDelegationContent: '',
        branchCallbackContinuityContent: '',
        renderChief: (content: string) => content,
        renderWorkerCoordination: () => '[ROLE] rule',
      } as any,
    );
    jest.spyOn((customBuilder as any), 'resolveSystemPrompt').mockResolvedValue('[BASE]\n- Explora el código con bash en 1-2 comandos.');

    const noBashPrompt = await customBuilder.buildSystem({
      agent: { ...agent, allowed_tools: ['delegate_task', 'plan_delegation', 'spawn_ephemeral_worker'] },
      team: [agent, worker],
      memoryEffective: true,
      memoryToolNames: ['mcp__nexo_palace__memory_query'],
    });
    expect(noBashPrompt).not.toContain('Batching de inspección');
    expect(noBashPrompt).not.toContain('llamadas `bash` individuales');
    expect(noBashPrompt).not.toContain('comando `bash` compuesto');
    expect(noBashPrompt).not.toContain('Explora el código con bash');
    expect(noBashPrompt).not.toContain('`bash` exploratorios');
    expect(noBashPrompt).toContain('PROHIBIDO re-explorar rutas fuera del `stageDir` asignado.');

    const withBashPrompt = await customBuilder.buildSystem({
      agent: { ...worker, allowed_tools: ['bash', 'read'] },
      team: [agent, worker],
      memoryEffective: true,
      memoryToolNames: ['mcp__nexo_palace__memory_query'],
    });
    expect(withBashPrompt).toContain('Batching de inspección en 1–2 comandos `bash`');
    expect(withBashPrompt).toContain('1 solo comando `bash` compuesto');
    expect(withBashPrompt).toContain('`bash` exploratorios');

    const withNullToolsPrompt = await customBuilder.buildSystem({
      agent: { ...worker, allowed_tools: null },
      team: [agent, worker],
      memoryEffective: true,
      memoryToolNames: ['mcp__nexo_palace__memory_query'],
    });
    expect(withNullToolsPrompt).toContain('Batching de inspección en 1–2 comandos `bash`');
  });
});

describe('delegation progress summary', () => {
  it('reports the registered handoff and task id without model narration', () => {
    const summary = formatDelegationProgressSummary('Pam', 17);
    expect(summary).toBe('Subdelegación registrada a Pam (task #17); esperando el resultado final.');
    expect(summary).not.toContain('plan');
    expect(summary).not.toContain('razonamiento');
  });

  it('uses a concise generic status when handoff details are unavailable', () => {
    expect(formatDelegationProgressSummary()).toBe('Subdelegación registrada; esperando el resultado final.');
  });
});

describe('planner roster', () => {
  it('includes the active planner as a valid local step owner without duplicating it', () => {
    const roster = buildPlannerRoster({ id: 'bob-id', nickname: 'Bob', role: 'WORKER' }, [
      { id: 'bob-id', nickname: 'Bob-old', role: 'WORKER' },
      { id: 'pam-id', nickname: 'Pam', role: 'WORKER' },
    ]);
    expect(roster).toEqual([
      { id: 'bob-id', nickname: 'Bob', role: 'WORKER' },
      { id: 'pam-id', nickname: 'Pam', role: 'WORKER' },
    ]);
  });
});
