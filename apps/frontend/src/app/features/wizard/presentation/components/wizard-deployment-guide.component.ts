import { Component, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { MaterializeResult } from '../../domain/models/wizard.models';
import { UiFeedbackService } from '../../../../core/services/ui-feedback.service';

@Component({
  selector: 'app-wizard-deployment-guide',
  standalone: true,
  imports: [CommonModule, RouterLink, ButtonModule],
  template: `
    <div class="guide-wrap">
      @if (result(); as res) {
        <header class="guide-head">
          <div>
            <h3>Despliegue en Workspace completado</h3>
            <p class="sub">
              <strong>{{ res.createdAgentsCount }}</strong> agentes registrados en el workspace <span class="mono">{{ res.workspaceId }}</span>.
            </p>
          </div>
          <a
            pButton
            [routerLink]="['/workspaces', res.workspaceId, 'swarm-monitor']"
            label="Abrir Swarm Monitor"
            icon="pi pi-external-link"
            class="p-button-sm"
          ></a>
        </header>

        @if (res.chiefDegraded && res.chiefDegradedNotice) {
          <div class="notice-banner" role="status">
            <i class="pi pi-info-circle"></i>
            <div>
              <strong>Degradación automática de rol CHIEF</strong>
              <p>{{ res.chiefDegradedNotice }}</p>
            </div>
          </div>
        }

        <section class="section-block" aria-label="Bitácora de creación">
          <h4 class="section-title">Bitácora de materialización</h4>
          <div class="log-list">
            @for (entry of res.bitacora; track $index) {
              <div class="log-row">
                <span class="log-time">{{ entry.timestamp | date:'HH:mm:ss' }}</span>
                <span class="log-level" [class]="entry.level">{{ entry.level }}</span>
                @if (entry.agentId) {
                  <span class="log-agent">{{ entry.agentId }}</span>
                }
                <span class="log-msg">{{ entry.message }}</span>
              </div>
            }
          </div>
        </section>

        <section class="section-block" aria-label="Manual corto de conexión de modelos">
          <div class="manual-head">
            <h4 class="section-title">Manual corto de conexión de modelos en Pi</h4>
            <div class="manual-actions">
              <button
                pButton
                type="button"
                [label]="copied() ? 'Manual copiado' : 'Copiar Manual'"
                [icon]="copied() ? 'pi pi-check' : 'pi pi-copy'"
                class="p-button-outlined p-button-sm"
                (click)="copyGuide(res.setupGuideMarkdown)"
              ></button>
            </div>
          </div>
          <pre class="markdown-box">{{ res.setupGuideMarkdown }}</pre>
        </section>
      } @else {
        <div class="empty-guide">
          <div class="empty-icon" aria-hidden="true"><i class="pi pi-book"></i></div>
          <h4>Aún no se ha materializado ningún equipo</h4>
          <p>
            Cuando apruebes una arquitectura desde la pestaña <strong>Arquitectura</strong>, aquí aparecerán la bitácora de creación en la base de datos del workspace, las advertencias de rol (si ya existía un CHIEF) y el manual corto para conectar los modelos sugeridos en Pi.
          </p>
        </div>
      }
    </div>
  `,
  styles: [`
    :host { display: block; height: 100%; min-height: 0; overflow-y: auto; }
    .guide-wrap { padding: 16px; display: flex; flex-direction: column; gap: 20px; }
    .guide-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border-color);
      flex-wrap: wrap;
    }
    .guide-head h3 { font-size: 16px; font-weight: 600; color: var(--text-primary); margin: 0 0 4px; }
    .sub { font-size: 13px; color: var(--text-secondary); margin: 0; font-variant-numeric: tabular-nums; }
    .mono { font-family: var(--font-mono); font-size: 12px; color: var(--text-primary); }

    .notice-banner {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 12px 14px;
      border-radius: var(--radius-md);
      border: 1px solid rgba(210, 153, 34, 0.35);
      background: rgba(210, 153, 34, 0.08);
      color: var(--text-primary);
      font-size: 13px;
    }
    .notice-banner i { color: var(--accent-amber); margin-top: 2px; }
    .notice-banner strong { display: block; margin-bottom: 3px; color: var(--accent-amber); font-size: 13px; }
    .notice-banner p { margin: 0; line-height: 1.5; color: var(--text-secondary); max-width: 72ch; }

    .section-block { display: flex; flex-direction: column; gap: 10px; }
    .section-title { font-size: 13px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .manual-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }

    .log-list {
      border: 1px solid var(--border-color);
      border-radius: var(--radius-md);
      background: var(--bg-console);
      overflow: hidden;
    }
    .log-row {
      display: flex;
      align-items: baseline;
      gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid rgba(48, 54, 61, 0.55);
      font-size: 12px;
      flex-wrap: wrap;
    }
    .log-row:last-child { border-bottom: 0; }
    .log-time {
      font-family: var(--font-mono);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      color: var(--text-dim);
      flex-shrink: 0;
    }
    .log-level {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      padding: 1px 6px;
      border-radius: var(--radius-sm);
      flex-shrink: 0;
    }
    .log-level.info { background: rgba(88, 166, 255, 0.12); color: var(--accent-blue); }
    .log-level.warn { background: rgba(210, 153, 34, 0.14); color: var(--accent-amber); }
    .log-level.success { background: rgba(63, 185, 80, 0.14); color: var(--accent-green); }
    .log-agent {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-secondary);
      background: var(--bg-tertiary);
      padding: 1px 6px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-color);
    }
    .log-msg { color: var(--text-primary); line-height: 1.45; flex: 1; min-width: 200px; }

    .markdown-box {
      margin: 0;
      padding: 14px 16px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-color);
      background: var(--bg-console);
      color: var(--text-primary);
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.6;
      white-space: pre-wrap;
      word-break: break-word;
      overflow-x: auto;
    }

    .empty-guide {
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
    .empty-guide h4 { font-size: 15px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .empty-guide p { font-size: 13px; line-height: 1.55; color: var(--text-secondary); margin: 0; }
  `],
})
export class WizardDeploymentGuideComponent {
  readonly result = input<MaterializeResult | null>(null);
  readonly copied = signal<boolean>(false);

  constructor(private readonly feedback: UiFeedbackService) {}

  async copyGuide(markdown: string): Promise<void> {
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      this.copied.set(true);
      this.feedback.success('Manual copiado al portapapeles.');
      setTimeout(() => this.copied.set(false), 2500);
    } catch {
      this.feedback.error('No se pudo copiar al portapapeles.');
    }
  }
}
