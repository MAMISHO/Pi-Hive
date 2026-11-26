import { Component, ElementRef, EventEmitter, Input, Output, ViewChild, effect, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { WizardMessage } from '../../domain/models/wizard.models';

interface ParsedAssistantMessage {
  prose: string;
  hasBlueprintBlock: boolean;
}

@Component({
  selector: 'app-wizard-chat-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, ButtonModule],
  template: `
    <section class="chat-panel" aria-label="Conversación con el Arquitecto">
      <header class="panel-head">
        <div class="head-title">
          <h3>Entrevista de Arquitectura</h3>
          <span class="msg-count" *ngIf="messages().length">{{ messages().length }}</span>
        </div>
        <button
          pButton
          type="button"
          label="Caso de prueba: Pipeline de Templates"
          icon="pi pi-bolt"
          class="p-button-outlined p-button-sm preset-btn"
          [disabled]="loading()"
          (click)="loadPreset.emit()"
        ></button>
      </header>

      <div class="chat-scroll" #scrollBox>
        @if (!messages().length && !loading()) {
          <div class="empty-state">
            <div class="empty-icon" aria-hidden="true">
              <i class="pi pi-sitemap"></i>
            </div>
            <h4>Diseña la topología antes de crear agentes</h4>
            <p class="empty-copy">
              Describe el objetivo de tu enjambre, qué tareas requieren herramientas de sistema y qué pasos pueden resolverse con inferencia pura de bajo coste. El asistente propondrá un blueprint estructurado y un diagrama Archify.
            </p>
            <div class="starter-list">
              <button
                type="button"
                class="starter-chip"
                [disabled]="!modelConfigured()"
                (click)="useStarter('Necesito un equipo para revisar pull requests: un coordinador, un lector de diff con acceso a archivos y un revisor de estilo sin herramientas.')"
              >
                <i class="pi pi-arrow-right"></i>
                <span>Equipo de code review + QA ligero</span>
              </button>
              <button
                type="button"
                class="starter-chip"
                [disabled]="!modelConfigured()"
                (click)="useStarter('Quiero un pipeline de investigación técnica que recopile fuentes, sintetice hallazgos en inferencia pura y genere un reporte final.')"
              >
                <i class="pi pi-arrow-right"></i>
                <span>Pipeline de investigación y síntesis</span>
              </button>
            </div>
            <div class="preset-callout">
              <span>¿Prefieres evaluar el sistema al instante sin esperar al LLM?</span>
              <button
                pButton
                type="button"
                label="Cargar Pipeline de Templates"
                icon="pi pi-play"
                class="p-button-sm"
                (click)="loadPreset.emit()"
              ></button>
            </div>
          </div>
        } @else {
          <div class="message-list">
            @for (msg of messages(); track $index) {
              @if (msg.role !== 'system') {
                <article class="msg" [class.is-user]="msg.role === 'user'" [class.is-assistant]="msg.role === 'assistant'">
                  <div class="msg-meta">
                    <span class="role-label">{{ msg.role === 'user' ? 'Tú' : 'Arquitecto Wizard' }}</span>
                  </div>
                  @if (msg.role === 'user') {
                    <div class="msg-body">{{ msg.content }}</div>
                  } @else {
                    @let parsed = parseAssistantContent(msg.content);
                    @if (parsed.prose) {
                      <div class="msg-body">{{ parsed.prose }}</div>
                    }
                    @if (parsed.hasBlueprintBlock) {
                      <div class="blueprint-sync-pill">
                        <i class="pi pi-check-circle"></i>
                        <span>Blueprint estructurado sincronizado en el panel de Arquitectura</span>
                      </div>
                    }
                  }
                </article>
              }
            }

            @if (loading()) {
              <div class="msg is-assistant skeleton-msg" aria-live="polite" aria-label="El asistente está diseñando la arquitectura">
                <div class="msg-meta">
                  <span class="role-label">Arquitecto Wizard</span>
                  <span class="thinking-hint">Analizando topología y contratos…</span>
                </div>
                <div class="skeleton-line w-90"></div>
                <div class="skeleton-line w-75"></div>
                <div class="skeleton-line w-55"></div>
              </div>
            }
          </div>
        }
      </div>

      @if (error()) {
        <div class="error-strip" role="alert">
          <i class="pi pi-exclamation-circle"></i>
          <span>{{ error() }}</span>
          <button type="button" class="dismiss-btn" aria-label="Cerrar error" (click)="dismissError.emit()">
            <i class="pi pi-times"></i>
          </button>
        </div>
      }

      <footer class="composer">
        <textarea
          [(ngModel)]="draft"
          rows="3"
          [disabled]="loading() || !modelConfigured()"
          [placeholder]="modelConfigured() ? 'Describe el flujo, restricciones de herramientas o ajustes al blueprint… (Enter para enviar, Shift+Enter nueva línea)' : 'Configura un modelo para el Asistente Wizard en Configuración General para chatear…'"
          (keydown)="onKeydown($event)"
          aria-label="Mensaje para el Arquitecto Wizard"
        ></textarea>
        <div class="composer-bar">
          <span class="shortcut-hint">Enter envía · Shift+Enter salto de línea</span>
          <button
            pButton
            type="button"
            label="Enviar"
            icon="pi pi-send"
            class="p-button-sm"
            [disabled]="!canSend()"
            (click)="submit()"
          ></button>
        </div>
      </footer>
    </section>
  `,
  styles: [`
    :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
    .chat-panel {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--bg-secondary);
      border: 1px solid var(--border-color);
      border-radius: var(--radius-md);
      overflow: hidden;
    }
    .panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 14px;
      border-bottom: 1px solid var(--border-color);
      background: var(--bg-tertiary);
      flex-wrap: wrap;
    }
    .head-title { display: flex; align-items: center; gap: 8px; }
    .head-title h3 { font-size: 14px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .msg-count {
      font-size: 11px;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary);
      background: var(--bg-primary);
      border: 1px solid var(--border-color);
      border-radius: 999px;
      padding: 1px 7px;
    }
    .chat-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 16px;
    }
    .empty-state {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 12px;
      padding: 8px 4px;
      max-width: 64ch;
    }
    .empty-icon {
      width: 36px;
      height: 36px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-color);
      background: var(--bg-tertiary);
      color: var(--accent-blue);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
    }
    .empty-state h4 { font-size: 15px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .empty-copy { font-size: 13px; line-height: 1.55; color: var(--text-secondary); margin: 0; }
    .starter-list { display: flex; flex-direction: column; gap: 8px; width: 100%; margin-top: 4px; }
    .starter-chip {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      text-align: left;
      padding: 9px 12px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-color);
      background: var(--bg-primary);
      color: var(--text-primary);
      font-size: 12px;
      cursor: pointer;
      transition: border-color var(--transition-fast), background var(--transition-fast);
    }
    .starter-chip i { color: var(--accent-blue); font-size: 11px; flex-shrink: 0; }
    .starter-chip:hover:not(:disabled) { border-color: var(--accent-blue); background: var(--bg-tertiary); }
    .starter-chip:disabled { opacity: 0.45; cursor: not-allowed; }
    .preset-callout {
      margin-top: 6px;
      width: 100%;
      padding: 12px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-color);
      background: var(--bg-tertiary);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--text-secondary);
    }
    .message-list { display: flex; flex-direction: column; gap: 12px; }
    .msg {
      padding: 11px 13px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-color);
      max-width: 72ch;
    }
    .msg.is-user {
      align-self: flex-end;
      background: rgba(88, 166, 255, 0.08);
      border-color: rgba(88, 166, 255, 0.28);
    }
    .msg.is-assistant {
      align-self: flex-start;
      background: var(--bg-primary);
      width: 100%;
    }
    .msg-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
    }
    .role-label { font-size: 11px; font-weight: 600; color: var(--text-secondary); }
    .msg.is-user .role-label { color: var(--accent-blue); }
    .thinking-hint { font-size: 11px; color: var(--text-dim); }
    .msg-body {
      font-size: 13px;
      line-height: 1.58;
      color: var(--text-primary);
      white-space: pre-wrap;
      word-break: break-word;
    }
    .blueprint-sync-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-top: 10px;
      padding: 4px 10px;
      border-radius: var(--radius-sm);
      border: 1px solid rgba(63, 185, 80, 0.35);
      background: rgba(63, 185, 80, 0.08);
      color: var(--accent-green);
      font-size: 12px;
      font-weight: 500;
    }
    .skeleton-msg { display: flex; flex-direction: column; gap: 8px; }
    .skeleton-line {
      height: 11px;
      border-radius: 4px;
      background: linear-gradient(90deg, var(--bg-tertiary) 25%, #262c36 50%, var(--bg-tertiary) 75%);
      background-size: 200% 100%;
      animation: shimmer 1.4s ease-in-out infinite;
    }
    .w-90 { width: 90%; }
    .w-75 { width: 75%; }
    .w-55 { width: 55%; }
    @keyframes shimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .skeleton-line { animation: none; }
    }
    .error-strip {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      background: rgba(248, 81, 73, 0.1);
      border-top: 1px solid rgba(248, 81, 73, 0.32);
      color: var(--accent-red);
      font-size: 12px;
    }
    .error-strip span { flex: 1; }
    .dismiss-btn {
      background: transparent;
      border: 0;
      color: inherit;
      cursor: pointer;
      padding: 4px;
      border-radius: 4px;
    }
    .composer {
      padding: 12px 14px;
      border-top: 1px solid var(--border-color);
      background: var(--bg-tertiary);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .composer textarea {
      width: 100%;
      resize: vertical;
      min-height: 68px;
      max-height: 180px;
      padding: 9px 11px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-color);
      background: var(--bg-console);
      color: var(--text-primary);
      font-family: var(--font-ui);
      font-size: 13px;
      line-height: 1.45;
      caret-color: var(--accent-blue);
    }
    .composer textarea:disabled { opacity: 0.55; cursor: not-allowed; }
    .composer-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .shortcut-hint { font-size: 11px; color: var(--text-dim); }
  `],
})
export class WizardChatPanelComponent {
  readonly messages = input<WizardMessage[]>([]);
  readonly loading = input<boolean>(false);
  readonly modelConfigured = input<boolean>(false);
  readonly error = input<string | null>(null);

  @Output() sendMessage = new EventEmitter<string>();
  @Output() loadPreset = new EventEmitter<void>();
  @Output() dismissError = new EventEmitter<void>();

  @ViewChild('scrollBox') private scrollBox?: ElementRef<HTMLDivElement>;

  draft = '';

  constructor() {
    effect(() => {
      const len = this.messages().length;
      const isLoading = this.loading();
      if (len >= 0 || isLoading) {
        queueMicrotask(() => {
          const el = this.scrollBox?.nativeElement;
          if (el) el.scrollTop = el.scrollHeight;
        });
      }
    });
  }

  canSend(): boolean {
    return !this.loading() && this.modelConfigured() && this.draft.trim().length > 0;
  }

  submit(): void {
    if (!this.canSend()) return;
    const text = this.draft.trim();
    this.draft = '';
    this.sendMessage.emit(text);
  }

  useStarter(prompt: string): void {
    if (this.loading() || !this.modelConfigured()) return;
    this.sendMessage.emit(prompt);
  }

  onKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      this.submit();
    }
  }

  parseAssistantContent(raw: string): ParsedAssistantMessage {
    const bpRegex = /<BLUEPRINT_JSON>[\s\S]*?<\/BLUEPRINT_JSON>/gi;
    const hasBlueprintBlock = bpRegex.test(raw);
    const prose = raw.replace(/<BLUEPRINT_JSON>[\s\S]*?<\/BLUEPRINT_JSON>/gi, '').trim();
    return { prose, hasBlueprintBlock };
  }
}
