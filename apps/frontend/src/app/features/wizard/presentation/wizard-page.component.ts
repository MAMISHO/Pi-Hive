import { Component, OnDestroy, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { WorkspaceService } from '../../../core/services/workspace.service';
import { UiFeedbackService } from '../../../core/services/ui-feedback.service';
import { WizardFacade } from '../application/facades/wizard.facade';
import { WizardChatPanelComponent } from './components/wizard-chat-panel.component';
import { WizardBlueprintPanelComponent } from './components/wizard-blueprint-panel.component';
import { WizardArchifyViewerComponent } from './components/wizard-archify-viewer.component';
import { WizardDeploymentGuideComponent } from './components/wizard-deployment-guide.component';

type WorkbenchTab = 'architecture' | 'diagram' | 'guide';

@Component({
  selector: 'app-wizard-page',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    ButtonModule,
    DialogModule,
    WizardChatPanelComponent,
    WizardBlueprintPanelComponent,
    WizardArchifyViewerComponent,
    WizardDeploymentGuideComponent,
  ],
  template: `
    <div class="wizard-page">
      <header class="page-head">
        <div class="head-copy">
          <h2>Constructor de Arquitectura Agéntica</h2>
          <p class="sub">Diseña equipos multi-agente, separa inferencia pura de herramientas pesadas y valida su comunicación con Archify.</p>
        </div>
        <div class="head-controls">
          @if (facade.settingsLoaded()) {
            @if (facade.wizardModelConfigured()) {
              <div class="model-pill" [title]="'Esfuerzo configurado: ' + (facade.wizardThinkingLevel() || 'medium')">
                <span class="dot-ok" aria-hidden="true"></span>
                <span class="mono">{{ facade.wizardModelName() }}</span>
                @if (facade.wizardThinkingLevel()) {
                  <span class="effort-tag">{{ facade.wizardThinkingLevel() }}</span>
                }
              </div>
            } @else {
              <a pButton routerLink="/workspaces" label="Configurar modelo" icon="pi pi-cog" class="p-button-outlined p-button-sm p-button-warning"></a>
            }
          }
          <button
            pButton
            type="button"
            label="Reiniciar sesión"
            icon="pi pi-refresh"
            class="p-button-outlined p-button-sm"
            [disabled]="facade.loading() || (!facade.messages().length && !facade.hasBlueprint())"
            (click)="onReset()"
          ></button>
        </div>
      </header>

      @if (facade.settingsLoaded() && !facade.wizardModelConfigured()) {
        <div class="config-banner" role="alert">
          <i class="pi pi-exclamation-triangle" aria-hidden="true"></i>
          <div class="banner-body">
            <strong>Asistente Wizard sin modelo asignado</strong>
            <span>Configura el proveedor, modelo y nivel de esfuerzo en Configuración General para iniciar conversaciones. Mientras tanto puedes cargar el caso de prueba del Pipeline de Templates.</span>
          </div>
          <a pButton routerLink="/workspaces" label="Ir a Configuración" icon="pi pi-arrow-right" iconPos="right" class="p-button-sm p-button-outlined"></a>
        </div>
      }

      <div class="split-workspace">
        <div class="left-pane">
          <app-wizard-chat-panel
            [messages]="facade.messages()"
            [loading]="facade.loading()"
            [modelConfigured]="facade.wizardModelConfigured()"
            [error]="facade.error()"
            (sendMessage)="facade.sendMessage($event)"
            (loadPreset)="onLoadPreset()"
            (dismissError)="facade.clearError()"
          />
        </div>

        <section class="right-pane" aria-label="Inspección y despliegue de arquitectura">
          <nav class="tab-bar" role="tablist" aria-label="Vistas de arquitectura">
            <button
              type="button"
              role="tab"
              class="tab-btn"
              [class.active]="activeTab() === 'architecture'"
              [attr.aria-selected]="activeTab() === 'architecture'"
              (click)="activeTab.set('architecture')"
            >
              <i class="pi pi-sitemap" aria-hidden="true"></i>
              <span>Arquitectura</span>
              @if (facade.blueprint(); as bp) {
                <span class="tab-badge">{{ bp.agents.length }}</span>
              }
            </button>

            <button
              type="button"
              role="tab"
              class="tab-btn"
              [class.active]="activeTab() === 'diagram'"
              [attr.aria-selected]="activeTab() === 'diagram'"
              (click)="activeTab.set('diagram')"
            >
              <i class="pi pi-share-alt" aria-hidden="true"></i>
              <span>Diagrama Archify</span>
              @if (facade.hasDiagram()) {
                <span class="tab-dot ready" title="Diagrama disponible" aria-hidden="true"></span>
              }
            </button>

            <button
              type="button"
              role="tab"
              class="tab-btn"
              [class.active]="activeTab() === 'guide'"
              [attr.aria-selected]="activeTab() === 'guide'"
              (click)="activeTab.set('guide')"
            >
              <i class="pi pi-book" aria-hidden="true"></i>
              <span>Bitácora y Manual</span>
              @if (facade.hasMaterializeResult()) {
                <span class="tab-dot ready" title="Materialización completada" aria-hidden="true"></span>
              }
            </button>
          </nav>

          <div class="tab-panel" role="tabpanel">
            @switch (activeTab()) {
              @case ('architecture') {
                <app-wizard-blueprint-panel
                  [blueprint]="facade.blueprint()"
                  [materializing]="facade.materializing()"
                  (approveMaterialize)="onMaterialize()"
                />
              }
              @case ('diagram') {
                <app-wizard-archify-viewer
                  [diagram]="facade.diagram()"
                  [hasBlueprint]="facade.hasBlueprint()"
                  [modelConfigured]="facade.wizardModelConfigured()"
                  (requestDiagram)="onRequestDiagram()"
                />
              }
              @case ('guide') {
                <app-wizard-deployment-guide [result]="facade.materializeResult()" />
              }
            }
          </div>
        </section>
      </div>

      <!-- Diálogo de confirmación e integración de CHIEF -->
      <p-dialog
        [(visible)]="chiefModalOpen"
        [modal]="true"
        [closable]="!facade.materializing()"
        header="Integración del Agente CHIEF"
        [style]="{ width: '480px', maxWidth: '95vw' }"
      >
        <div class="chief-dialog-content">
          <p class="dialog-desc">
            El blueprint incluye un agente con rol <strong>CHIEF</strong>. ¿Cómo deseas proceder respecto al CHIEF del workspace?
          </p>

          <div class="strategy-options">
            <label class="strategy-card" [class.is-selected]="selectedChiefStrategy === 'replace_existing'">
              <input type="radio" name="chiefStrategy" value="replace_existing" [(ngModel)]="selectedChiefStrategy" />
              <div class="strategy-info">
                <strong>Integrar y renombrar CHIEF actual (Recomendado)</strong>
                <span>El CHIEF existente asume el nombre, rol y configuración de la nueva arquitectura del Wizard.</span>
              </div>
            </label>

            <label class="strategy-card" [class.is-selected]="selectedChiefStrategy === 'create_additional'">
              <input type="radio" name="chiefStrategy" value="create_additional" [(ngModel)]="selectedChiefStrategy" />
              <div class="strategy-info">
                <strong>Crear un nuevo CHIEF adicional</strong>
                <span>Crea el nuevo CHIEF manteniendo el CHIEF existente intacto (conviven en el workspace).</span>
              </div>
            </label>

            <label class="strategy-card" [class.is-selected]="selectedChiefStrategy === 'degrade_to_orchestrator'">
              <input type="radio" name="chiefStrategy" value="degrade_to_orchestrator" [(ngModel)]="selectedChiefStrategy" />
              <div class="strategy-info">
                <strong>Conservar CHIEF y asignar nuevo como Orchestrator</strong>
                <span>El CHIEF existente no se toca; el nuevo agente se crea como WORKER con perfil ORCHESTRATOR.</span>
              </div>
            </label>
          </div>
        </div>

        <ng-template pTemplate="footer">
          <button
            pButton
            type="button"
            label="Cancelar"
            class="p-button-text"
            [disabled]="facade.materializing()"
            (click)="chiefModalOpen = false"
          ></button>
          <button
            pButton
            type="button"
            [label]="facade.materializing() ? 'Materializando…' : 'Confirmar y Materializar'"
            icon="pi pi-check"
            severity="success"
            [disabled]="facade.materializing()"
            (click)="confirmMaterialize()"
          ></button>
        </ng-template>
      </p-dialog>
    </div>
  `,
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; }
    .chief-dialog-content {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding-top: 4px;
    }
    .dialog-desc {
      font-size: 13px;
      line-height: 1.5;
      color: var(--text-secondary);
      margin: 0;
    }
    .dialog-desc strong {
      color: var(--text-primary);
    }
    .strategy-options {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .strategy-card {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 10px 12px;
      border: 1px solid var(--border-color);
      border-radius: var(--radius-sm);
      background: var(--bg-secondary);
      cursor: pointer;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .strategy-card:hover {
      border-color: var(--accent-primary);
    }
    .strategy-card.is-selected {
      border-color: var(--accent-primary);
      background: var(--bg-tertiary);
    }
    .strategy-card input[type="radio"] {
      margin-top: 3px;
      cursor: pointer;
    }
    .strategy-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .strategy-info strong {
      font-size: 13px;
      color: var(--text-primary);
    }
    .strategy-info span {
      font-size: 12px;
      color: var(--text-secondary);
      line-height: 1.4;
    }
    .wizard-page {
      display: flex;
      flex-direction: column;
      gap: 12px;
      height: 100%;
      min-height: 0;
    }
    .page-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    .head-copy h2 {
      font-size: 18px;
      font-weight: 600;
      color: var(--text-primary);
      margin: 0 0 3px;
      letter-spacing: -0.01em;
    }
    .sub {
      font-size: 12px;
      color: var(--text-secondary);
      margin: 0;
      max-width: 72ch;
      line-height: 1.45;
    }
    .head-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .model-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 10px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-color);
      background: var(--bg-secondary);
      font-size: 12px;
      color: var(--text-primary);
    }
    .dot-ok {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--accent-green);
      flex-shrink: 0;
    }
    .mono { font-family: var(--font-mono); font-size: 11px; }
    .effort-tag {
      font-family: var(--font-mono);
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--bg-tertiary);
      color: var(--text-secondary);
      border: 1px solid var(--border-color);
    }

    .config-banner {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 14px;
      border-radius: var(--radius-md);
      border: 1px solid rgba(210, 153, 34, 0.35);
      background: rgba(210, 153, 34, 0.08);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .config-banner i { color: var(--accent-amber); font-size: 16px; flex-shrink: 0; }
    .banner-body {
      flex: 1;
      min-width: 240px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 12px;
    }
    .banner-body strong { color: var(--text-primary); font-weight: 600; }
    .banner-body span { color: var(--text-secondary); line-height: 1.45; }

    .split-workspace {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(340px, 41%) minmax(0, 1fr);
      gap: 12px;
    }
    .left-pane { min-height: 0; display: flex; flex-direction: column; }
    .right-pane {
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: var(--bg-secondary);
      border: 1px solid var(--border-color);
      border-radius: var(--radius-md);
      overflow: hidden;
    }
    .tab-bar {
      display: flex;
      align-items: center;
      gap: 2px;
      padding: 0 10px;
      border-bottom: 1px solid var(--border-color);
      background: var(--bg-tertiary);
      overflow-x: auto;
      flex-shrink: 0;
    }
    .tab-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 11px 12px;
      border: 0;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: color var(--transition-fast), border-color var(--transition-fast);
    }
    .tab-btn:hover { color: var(--text-primary); }
    .tab-btn.active {
      color: var(--text-primary);
      border-bottom-color: var(--accent-blue);
      font-weight: 600;
    }
    .tab-badge {
      font-family: var(--font-mono);
      font-size: 10px;
      font-variant-numeric: tabular-nums;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(88, 166, 255, 0.14);
      color: var(--accent-blue);
      border: 1px solid rgba(88, 166, 255, 0.28);
    }
    .tab-dot.ready {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--accent-green);
    }
    .tab-panel {
      flex: 1;
      min-height: 0;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    @media (max-width: 1080px) {
      .wizard-page { overflow-y: auto; }
      .split-workspace {
        grid-template-columns: 1fr;
        flex: none;
      }
      .left-pane { height: 480px; }
      .right-pane { min-height: 540px; }
    }
  `],
})
export class WizardPageComponent implements OnInit, OnDestroy {
  readonly activeTab = signal<WorkbenchTab>('architecture');
  private subs: Subscription[] = [];

  constructor(
    public readonly facade: WizardFacade,
    private readonly route: ActivatedRoute,
    private readonly workspaceService: WorkspaceService,
    private readonly feedback: UiFeedbackService,
  ) {}

  ngOnInit(): void {
    const parentParams$ = this.route.parent?.paramMap;
    if (parentParams$) {
      this.subs.push(
        parentParams$.subscribe((pm) => {
          const wsId = pm.get('workspaceId') || this.workspaceService.active?.id;
          if (wsId) this.facade.setWorkspace(wsId);
        }),
      );
    }
    this.subs.push(
      this.workspaceService.active$.subscribe((ws) => {
        if (ws?.id && !this.facade.workspaceId()) {
          this.facade.setWorkspace(ws.id);
        }
      }),
    );
  }

  onLoadPreset(): void {
    this.facade.loadLandingPipelinePreset();
    this.activeTab.set('architecture');
  }

  chiefModalOpen = false;
  selectedChiefStrategy: 'replace_existing' | 'create_additional' | 'degrade_to_orchestrator' = 'replace_existing';

  onMaterialize(): void {
    const bp = this.facade.blueprint();
    const hasChiefInBlueprint = bp?.agents?.some((a) => a.role === 'CHIEF');
    if (hasChiefInBlueprint) {
      this.selectedChiefStrategy = 'replace_existing';
      this.chiefModalOpen = true;
    } else {
      this.executeMaterialize();
    }
  }

  confirmMaterialize(): void {
    this.chiefModalOpen = false;
    this.executeMaterialize(this.selectedChiefStrategy);
  }

  private executeMaterialize(chiefAction?: 'replace_existing' | 'create_additional' | 'degrade_to_orchestrator'): void {
    this.facade.materialize(chiefAction ? { chiefAction } : undefined, () => {
      this.activeTab.set('guide');
      this.feedback.success('Arquitectura materializada en el workspace.');
    });
  }

  onRequestDiagram(): void {
    this.facade.sendMessage(
      'Genera y devuelve el <BLUEPRINT_JSON> final del blueprint actual sin cambios destructivos para compilar su diagrama Archify.',
    );
  }

  onReset(): void {
    this.facade.resetSession();
    this.activeTab.set('architecture');
  }

  ngOnDestroy(): void {
    this.subs.forEach((s) => s.unsubscribe());
  }
}
