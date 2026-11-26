import { Component, EventEmitter, Output, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ButtonModule } from 'primeng/button';
import {
  AgentNature,
  ArchitectureBlueprint,
  BlueprintAgentSpec,
} from '../../domain/models/wizard.models';

@Component({
  selector: 'app-wizard-blueprint-panel',
  standalone: true,
  imports: [CommonModule, ButtonModule],
  template: `
    <div class="blueprint-wrap">
      @if (blueprint(); as bp) {
        <header class="bp-header">
          <div class="bp-summary">
            <h3>{{ bp.title }}</h3>
            <p class="bp-desc">{{ bp.description }}</p>
            <div class="bp-metrics">
              <span class="metric-item"><strong>{{ bp.agents.length }}</strong> agentes</span>
              <span class="metric-sep" aria-hidden="true">·</span>
              <span class="metric-item"><strong>{{ pureInferenceCount(bp) }}</strong> inferencia pura</span>
              <span class="metric-sep" aria-hidden="true">·</span>
              <span class="metric-item"><strong>{{ bp.connections.length }}</strong> conexiones</span>
              <span class="metric-sep" aria-hidden="true">·</span>
              <span class="metric-item"><strong>{{ bp.workflow_steps.length }}</strong> etapas</span>
            </div>
          </div>

          <div class="bp-actions">
            <button
              pButton
              type="button"
              [label]="materializing() ? 'Materializando…' : 'Aprobar y Materializar en Workspace'"
              [icon]="materializing() ? 'pi pi-spin pi-spinner' : 'pi pi-check-square'"
              severity="success"
              [disabled]="materializing() || !bp.agents.length"
              (click)="approveMaterialize.emit()"
            ></button>
          </div>
        </header>

        @if (bp.workflow_steps.length) {
          <section class="section-block" aria-label="Flujo de trabajo">
            <h4 class="section-title">Secuencia del flujo</h4>
            <ol class="steps-strip">
              @for (step of bp.workflow_steps; track step.step) {
                <li class="step-item">
                  <div class="step-head">
                    <span class="step-num">{{ step.step }}</span>
                    <span class="step-name">{{ step.title }}</span>
                    <span class="owner-chip">{{ step.responsible_agent_id }}</span>
                  </div>
                  <p class="step-desc">{{ step.description }}</p>
                </li>
              }
            </ol>
          </section>
        }

        <section class="section-block" aria-label="Agentes propuestos">
          <h4 class="section-title">Especificación de agentes</h4>
          <div class="agents-grid">
            @for (agent of bp.agents; track agent.id) {
              <article class="agent-spec">
                <div class="spec-top">
                  <div class="spec-identity">
                    <div class="spec-name-row">
                      <h5>{{ agent.name }}</h5>
                      <span class="role-badge" [class.chief]="agent.role === 'CHIEF'">{{ agent.role }}</span>
                    </div>
                    <span class="agent-id">{{ agent.id }}</span>
                  </div>
                </div>

                <div class="badge-row">
                  <span class="nature-badge" [class]="natureClass(agent.nature)">
                    <i [class]="natureIcon(agent.nature)"></i>
                    <span>{{ natureLabel(agent.nature) }}</span>
                  </span>
                  <span class="profile-badge">{{ agent.coordination_profile }}</span>
                </div>

                <div class="rec-strip">
                  <div class="rec-row">
                    <span class="rec-label">Tier</span>
                    <span class="rec-val mono">{{ agent.tier_recommendation }}</span>
                  </div>
                  <div class="rec-row">
                    <span class="rec-label">Esfuerzo</span>
                    <span class="rec-val">{{ agent.estimated_effort }}</span>
                  </div>
                  @if (agent.suggested_providers.length) {
                    <div class="rec-row">
                      <span class="rec-label">Proveedores</span>
                      <span class="rec-val mono">{{ agent.suggested_providers.join(', ') }}</span>
                    </div>
                  }
                </div>

                <div class="tools-block">
                  <div class="block-label">allowed_tools</div>
                  @if (agent.allowed_tools.length) {
                    <div class="tools-list">
                      @for (tool of agent.allowed_tools; track tool) {
                        <span class="tool-chip">{{ tool }}</span>
                      }
                    </div>
                  } @else {
                    <div class="zero-tools-pill">
                      <i class="pi pi-ban"></i>
                      <span>[] · Sin herramientas (Inferencia pura)</span>
                    </div>
                  }
                </div>

                @if (agent.responsibilities.length) {
                  <ul class="resp-list">
                    @for (resp of agent.responsibilities; track $index) {
                      <li>{{ resp }}</li>
                    }
                  </ul>
                }

                @if (agent.system_prompt_snippet) {
                  <details class="prompt-details">
                    <summary>Instrucción base (system_prompt_snippet)</summary>
                    <pre>{{ agent.system_prompt_snippet }}</pre>
                  </details>
                }
              </article>
            }
          </div>
        </section>

        @if (bp.connections.length) {
          <section class="section-block" aria-label="Canales de comunicación">
            <h4 class="section-title">Canales entre agentes</h4>
            <div class="connections-list">
              @for (conn of bp.connections; track $index) {
                <div class="conn-row">
                  <span class="mono conn-node">{{ conn.fromAgentId }}</span>
                  <i class="pi pi-arrow-right conn-arrow" aria-hidden="true"></i>
                  <span class="mono conn-node">{{ conn.toAgentId }}</span>
                  <span class="channel-badge">{{ conn.channel }}</span>
                  <span class="conn-desc">{{ conn.description || 'Comunicación directa' }}</span>
                </div>
              }
            </div>
          </section>
        }
      } @else {
        <div class="empty-bp">
          <div class="empty-icon" aria-hidden="true"><i class="pi pi-box"></i></div>
          <h4>Sin arquitectura propuesta todavía</h4>
          <p>Inicia una entrevista en el panel izquierdo o carga el caso de prueba del Pipeline de Templates para inspeccionar agentes, perfiles de coordinación y recomendaciones de modelo.</p>
        </div>
      }
    </div>
  `,
  styles: [`
    :host { display: block; height: 100%; min-height: 0; overflow-y: auto; }
    .blueprint-wrap { padding: 16px; display: flex; flex-direction: column; gap: 20px; }
    .bp-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border-color);
      flex-wrap: wrap;
    }
    .bp-summary { flex: 1; min-width: 240px; }
    .bp-summary h3 { font-size: 16px; font-weight: 600; color: var(--text-primary); margin: 0 0 6px; }
    .bp-desc { font-size: 13px; line-height: 1.55; color: var(--text-secondary); margin: 0 0 10px; max-width: 72ch; }
    .bp-metrics {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }
    .bp-metrics strong { color: var(--text-primary); font-weight: 600; }
    .metric-sep { color: var(--text-dim); }
    .bp-actions { flex-shrink: 0; }

    .section-block { display: flex; flex-direction: column; gap: 10px; }
    .section-title { font-size: 13px; font-weight: 600; color: var(--text-primary); margin: 0; }

    .steps-strip {
      list-style: none;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 10px;
      margin: 0;
      padding: 0;
    }
    .step-item {
      padding: 10px 12px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-color);
      background: var(--bg-primary);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .step-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .step-num {
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: rgba(88, 166, 255, 0.14);
      color: var(--accent-blue);
      border: 1px solid rgba(88, 166, 255, 0.3);
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .step-name { font-size: 13px; font-weight: 600; color: var(--text-primary); }
    .owner-chip {
      margin-left: auto;
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-secondary);
      background: var(--bg-tertiary);
      padding: 1px 6px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-color);
    }
    .step-desc { font-size: 12px; line-height: 1.45; color: var(--text-secondary); margin: 0; }

    .agents-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 12px;
    }
    .agent-spec {
      background: var(--bg-primary);
      border: 1px solid var(--border-color);
      border-radius: var(--radius-md);
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .spec-name-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .spec-name-row h5 { font-size: 14px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .agent-id { font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); }
    .role-badge {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(88, 166, 255, 0.12);
      color: var(--accent-blue);
      border: 1px solid rgba(88, 166, 255, 0.28);
    }
    .role-badge.chief {
      background: rgba(188, 140, 255, 0.14);
      color: var(--accent-purple);
      border-color: rgba(188, 140, 255, 0.34);
    }

    .badge-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .nature-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-color);
    }
    .nature-badge.tool-heavy {
      background: rgba(210, 153, 34, 0.12);
      color: var(--accent-amber);
      border-color: rgba(210, 153, 34, 0.3);
    }
    .nature-badge.pure-inference {
      background: rgba(63, 185, 80, 0.12);
      color: var(--accent-green);
      border-color: rgba(63, 185, 80, 0.3);
    }
    .nature-badge.tool-and-vision {
      background: rgba(188, 140, 255, 0.12);
      color: var(--accent-purple);
      border-color: rgba(188, 140, 255, 0.3);
    }
    .profile-badge {
      font-size: 11px;
      font-family: var(--font-mono);
      padding: 2px 7px;
      border-radius: var(--radius-sm);
      background: var(--bg-tertiary);
      color: var(--text-secondary);
      border: 1px solid var(--border-color);
    }

    .rec-strip {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 8px 10px;
      border-radius: var(--radius-sm);
      background: var(--bg-secondary);
      border: 1px solid var(--border-color);
      font-size: 12px;
    }
    .rec-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .rec-label { color: var(--text-secondary); }
    .rec-val { color: var(--text-primary); font-weight: 500; text-align: right; }
    .mono { font-family: var(--font-mono); font-size: 11px; }

    .tools-block { display: flex; flex-direction: column; gap: 5px; }
    .block-label { font-size: 11px; color: var(--text-secondary); font-family: var(--font-mono); }
    .tools-list { display: flex; flex-wrap: wrap; gap: 5px; }
    .tool-chip {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 2px 7px;
      border-radius: var(--radius-sm);
      background: var(--bg-tertiary);
      border: 1px solid var(--border-color);
      color: var(--accent-blue);
    }
    .zero-tools-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-family: var(--font-mono);
      color: var(--accent-green);
      background: rgba(63, 185, 80, 0.08);
      border: 1px solid rgba(63, 185, 80, 0.25);
      border-radius: var(--radius-sm);
      padding: 4px 8px;
    }

    .resp-list {
      margin: 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      font-size: 12px;
      line-height: 1.45;
      color: var(--text-secondary);
    }

    .prompt-details {
      border-top: 1px solid var(--border-color);
      padding-top: 8px;
      font-size: 12px;
    }
    .prompt-details summary {
      cursor: pointer;
      color: var(--text-secondary);
      font-weight: 500;
      user-select: none;
    }
    .prompt-details summary:hover { color: var(--text-primary); }
    .prompt-details pre {
      margin-top: 6px;
      padding: 8px;
      background: var(--bg-console);
      border: 1px solid var(--border-color);
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: 11px;
      line-height: 1.45;
      color: var(--text-primary);
      white-space: pre-wrap;
      word-break: break-word;
    }

    .connections-list { display: flex; flex-direction: column; gap: 6px; }
    .conn-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-color);
      background: var(--bg-primary);
      font-size: 12px;
    }
    .conn-node { color: var(--text-primary); font-weight: 600; }
    .conn-arrow { font-size: 10px; color: var(--text-dim); }
    .channel-badge {
      font-family: var(--font-mono);
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(88, 166, 255, 0.12);
      color: var(--accent-blue);
      border: 1px solid rgba(88, 166, 255, 0.25);
    }
    .conn-desc { color: var(--text-secondary); }

    .empty-bp {
      padding: 40px 24px;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 10px;
      max-width: 58ch;
    }
    .empty-icon {
      width: 36px;
      height: 36px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-color);
      background: var(--bg-tertiary);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
    }
    .empty-bp h4 { font-size: 15px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .empty-bp p { font-size: 13px; line-height: 1.55; color: var(--text-secondary); margin: 0; }
  `],
})
export class WizardBlueprintPanelComponent {
  readonly blueprint = input<ArchitectureBlueprint | null>(null);
  readonly materializing = input<boolean>(false);

  @Output() approveMaterialize = new EventEmitter<void>();

  pureInferenceCount(bp: ArchitectureBlueprint): number {
    return bp.agents.filter((a: BlueprintAgentSpec) => a.nature === 'pure-inference').length;
  }

  natureClass(nature: AgentNature): string {
    return nature;
  }

  natureIcon(nature: AgentNature): string {
    switch (nature) {
      case 'pure-inference':
        return 'pi pi-sparkles';
      case 'tool-and-vision':
        return 'pi pi-eye';
      default:
        return 'pi pi-wrench';
    }
  }

  natureLabel(nature: AgentNature): string {
    switch (nature) {
      case 'pure-inference':
        return 'pure-inference';
      case 'tool-and-vision':
        return 'tool-and-vision';
      default:
        return 'tool-heavy';
    }
  }
}
