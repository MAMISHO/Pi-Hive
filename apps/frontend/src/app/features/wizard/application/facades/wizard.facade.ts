import { Injectable, computed, signal } from '@angular/core';
import { AppSettingsService } from '../../../../core/services/app-settings.service';
import { AgentService } from '../../../../core/services/agent.service';
import {
  ArchitectureBlueprint,
  ArchifyDiagramPayload,
  MaterializeResult,
  WizardMessage,
} from '../../domain/models/wizard.models';
import { WizardHttpRepository } from '../../infra/repositories/wizard-http.repository';

@Injectable({ providedIn: 'root' })
export class WizardFacade {
  private currentWorkspaceId: string | null = null;

  readonly workspaceId = signal<string | null>(null);
  readonly messages = signal<WizardMessage[]>([]);
  readonly blueprint = signal<ArchitectureBlueprint | null>(null);
  readonly diagram = signal<ArchifyDiagramPayload | null>(null);
  readonly materializeResult = signal<MaterializeResult | null>(null);
  readonly loading = signal<boolean>(false);
  readonly materializing = signal<boolean>(false);
  readonly error = signal<string | null>(null);
  readonly settingsLoaded = signal<boolean>(false);
  readonly wizardModelConfigured = signal<boolean>(false);
  readonly wizardModelName = signal<string | null>(null);
  readonly wizardThinkingLevel = signal<string | null>(null);
  readonly completed = signal<boolean>(false);

  readonly hasBlueprint = computed(() => !!this.blueprint());
  readonly hasDiagram = computed(() => !!this.diagram()?.htmlArtifact);
  readonly hasMaterializeResult = computed(() => !!this.materializeResult());

  constructor(
    private readonly repo: WizardHttpRepository,
    private readonly appSettings: AppSettingsService,
    private readonly agentService: AgentService,
  ) {}

  setWorkspace(workspaceId: string): void {
    if (!workspaceId) return;
    if (this.currentWorkspaceId !== workspaceId) {
      this.currentWorkspaceId = workspaceId;
      this.workspaceId.set(workspaceId);
      this.resetSession();
    }
    this.refreshWizardSettings();
  }

  refreshWizardSettings(): void {
    this.appSettings.get().subscribe({
      next: (res) => {
        const model = res?.wizard?.model ? String(res.wizard.model).trim() : '';
        const thinkingLevel = res?.wizard?.thinkingLevel ? String(res.wizard.thinkingLevel).trim() : null;
        this.wizardModelConfigured.set(model.length > 0);
        this.wizardModelName.set(model || null);
        this.wizardThinkingLevel.set(thinkingLevel);
        this.settingsLoaded.set(true);
      },
      error: () => {
        this.settingsLoaded.set(true);
      },
    });
  }

  sendMessage(rawContent: string): void {
    const content = rawContent.trim();
    const wsId = this.currentWorkspaceId;
    if (!content || !wsId || this.loading()) return;

    this.error.set(null);
    const nextMessages: WizardMessage[] = [...this.messages(), { role: 'user', content }];
    this.messages.set(nextMessages);
    this.loading.set(true);

    this.repo.chat(wsId, nextMessages, this.blueprint()).subscribe({
      next: (res) => {
        const assistantMsg = (res?.message || '').trim();
        if (assistantMsg) {
          this.messages.update((prev) => [...prev, { role: 'assistant', content: assistantMsg }]);
        }
        if (res?.blueprint) {
          this.blueprint.set(res.blueprint);
        }
        if (res?.diagram) {
          this.diagram.set(res.diagram);
        }
        this.completed.set(!!res?.completed);
        this.loading.set(false);
      },
      error: (err) => {
        const detail = err?.error?.message || err?.message || 'No se pudo completar la consulta al Wizard.';
        this.error.set(Array.isArray(detail) ? detail.join('. ') : String(detail));
        this.loading.set(false);
      },
    });
  }

  loadLandingPipelinePreset(): void {
    const wsId = this.currentWorkspaceId;
    if (!wsId || this.loading()) return;

    this.error.set(null);
    this.loading.set(true);

    this.repo.getLandingPipelinePreset(wsId).subscribe({
      next: (preset) => {
        this.blueprint.set(preset.blueprint);
        if (preset.diagram) {
          this.diagram.set(preset.diagram);
        }
        this.completed.set(true);
        this.materializeResult.set(null);
        const summary = [
          `Caso de prueba cargado: **${preset.blueprint.title}**`,
          `${preset.blueprint.agents.length} agentes (${preset.blueprint.agents.filter((a) => a.nature === 'pure-inference').length} de inferencia pura), ${preset.blueprint.connections.length} canales de comunicación y ${preset.blueprint.workflow_steps.length} etapas de flujo.`,
          'Puedes revisar las tarjetas en Arquitectura, pedir ajustes aquí en el chat o aprobar la materialización directamente.',
        ].join('\n\n');
        this.messages.update((prev) => [
          ...prev,
          { role: 'user', content: 'Cargar caso de prueba: Pipeline de Migración y Curación de Templates.' },
          { role: 'assistant', content: summary },
        ]);
        this.loading.set(false);
      },
      error: (err) => {
        const detail = err?.error?.message || err?.message || 'No se pudo cargar el preset de Pipeline de Templates.';
        this.error.set(Array.isArray(detail) ? detail.join('. ') : String(detail));
        this.loading.set(false);
      },
    });
  }

  materialize(
    options?: { chiefAction?: 'replace_existing' | 'create_additional' | 'degrade_to_orchestrator' },
    onSuccess?: () => void,
  ): void {
    const wsId = this.currentWorkspaceId;
    const bp = this.blueprint();
    if (!wsId || !bp || this.materializing()) return;

    this.error.set(null);
    this.materializing.set(true);

    this.repo.materialize(wsId, bp, options).subscribe({
      next: (res) => {
        this.materializeResult.set(res);
        if (res?.blueprint) {
          this.blueprint.set(res.blueprint);
        }
        this.materializing.set(false);
        this.agentService.notifyAgentsChanged();
        onSuccess?.();
      },
      error: (err) => {
        const detail = err?.error?.message || err?.message || 'No se pudo materializar el blueprint en el workspace.';
        this.error.set(Array.isArray(detail) ? detail.join('. ') : String(detail));
        this.materializing.set(false);
      },
    });
  }

  clearError(): void {
    this.error.set(null);
  }

  resetSession(): void {
    this.messages.set([]);
    this.blueprint.set(null);
    this.diagram.set(null);
    this.materializeResult.set(null);
    this.completed.set(false);
    this.error.set(null);
    this.loading.set(false);
    this.materializing.set(false);
  }
}
