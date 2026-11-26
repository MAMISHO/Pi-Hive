import { Component, ElementRef, EventEmitter, HostListener, OnDestroy, Output, ViewChild, effect, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { ButtonModule } from 'primeng/button';
import { ArchifyDiagramPayload } from '../../domain/models/wizard.models';

@Component({
  selector: 'app-wizard-archify-viewer',
  standalone: true,
  imports: [CommonModule, ButtonModule],
  template: `
    <div class="viewer-shell" [class.is-fullscreen]="fullscreen()" #viewerHost>
      @if (diagram(); as dg) {
        <header class="viewer-toolbar">
          <div class="viewer-meta">
            <h3>{{ dg.title || 'Diagrama de Comunicación Archify' }}</h3>
            <span class="stats">
              {{ dg.layers.length || 0 }} capas · {{ dg.nodes.length || 0 }} nodos · {{ dg.edges.length || 0 }} canales
            </span>
          </div>
          <div class="viewer-actions">
            <button
              pButton
              type="button"
              label="Descargar HTML"
              icon="pi pi-download"
              class="p-button-outlined p-button-sm"
              (click)="downloadHtml(dg)"
            ></button>
            <button
              pButton
              type="button"
              [label]="fullscreen() ? 'Salir de pantalla completa' : 'Pantalla completa'"
              [icon]="fullscreen() ? 'pi pi-window-minimize' : 'pi pi-window-maximize'"
              class="p-button-outlined p-button-sm"
              (click)="toggleFullscreen()"
            ></button>
          </div>
        </header>

        <div class="iframe-stage">
          @if (safeUrl(); as url) {
            <iframe
              class="archify-frame"
              [src]="url"
              sandbox="allow-scripts"
              title="Diagrama interactivo de arquitectura Archify"
            ></iframe>
          }
        </div>
      } @else {
        <div class="empty-viewer">
          <div class="empty-icon" aria-hidden="true"><i class="pi pi-share-alt"></i></div>
          <h4>Diagrama Archify pendiente de compilación</h4>
          <p>
            El grafo interactivo de capas, nodos y canales de comunicación se genera automáticamente cuando el Arquitecto cierra o actualiza un blueprint en el chat.
          </p>
          @if (hasBlueprint() && modelConfigured()) {
            <button
              pButton
              type="button"
              label="Generar diagrama Archify desde el blueprint actual"
              icon="pi pi-refresh"
              class="p-button-outlined p-button-sm"
              (click)="requestDiagram.emit()"
            ></button>
          }
        </div>
      }
    </div>
  `,
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; }
    .viewer-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--bg-primary);
    }
    .viewer-shell.is-fullscreen {
      position: fixed;
      inset: 0;
      z-index: 1000;
      background: var(--bg-primary);
    }
    .viewer-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border-color);
      background: var(--bg-secondary);
      flex-wrap: wrap;
    }
    .viewer-meta { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
    .viewer-meta h3 { font-size: 13px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .stats {
      font-size: 11px;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary);
    }
    .viewer-actions { display: flex; align-items: center; gap: 8px; }
    .iframe-stage { flex: 1; min-height: 420px; position: relative; background: var(--bg-console); }
    .archify-frame {
      width: 100%;
      height: 100%;
      border: 0;
      display: block;
      background: var(--bg-console);
    }
    .empty-viewer {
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
    .empty-viewer h4 { font-size: 15px; font-weight: 600; color: var(--text-primary); margin: 0; }
    .empty-viewer p { font-size: 13px; line-height: 1.55; color: var(--text-secondary); margin: 0; }
  `],
})
export class WizardArchifyViewerComponent implements OnDestroy {
  readonly diagram = input<ArchifyDiagramPayload | null>(null);
  readonly hasBlueprint = input<boolean>(false);
  readonly modelConfigured = input<boolean>(false);

  @Output() requestDiagram = new EventEmitter<void>();

  @ViewChild('viewerHost') private viewerHost?: ElementRef<HTMLDivElement>;

  readonly fullscreen = signal<boolean>(false);
  readonly safeUrl = signal<SafeResourceUrl | null>(null);

  private currentBlobUrl: string | null = null;

  constructor(private readonly sanitizer: DomSanitizer) {
    effect(() => {
      const dg = this.diagram();
      this.revokeBlob();
      if (dg?.htmlArtifact) {
        const blob = new Blob([dg.htmlArtifact], { type: 'text/html;charset=utf-8' });
        this.currentBlobUrl = URL.createObjectURL(blob);
        this.safeUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.currentBlobUrl));
      } else {
        this.safeUrl.set(null);
      }
    });
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.fullscreen()) {
      this.fullscreen.set(false);
    }
  }

  toggleFullscreen(): void {
    this.fullscreen.update((v) => !v);
  }

  downloadHtml(dg: ArchifyDiagramPayload): void {
    const slug = (dg.title || 'archify-diagram')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const blob = new Blob([dg.htmlArtifact], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug || 'archify-diagram'}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private revokeBlob(): void {
    if (this.currentBlobUrl) {
      URL.revokeObjectURL(this.currentBlobUrl);
      this.currentBlobUrl = null;
    }
  }

  ngOnDestroy(): void {
    this.revokeBlob();
  }
}
