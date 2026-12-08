import { Component, OnInit, OnDestroy, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { AgentService } from '../../core/services/agent.service';
import { WebsocketService } from '../../core/services/websocket.service';
import { AgentSelectionService } from '../../core/services/agent-selection.service';
import { WorkspaceService } from '../../core/services/workspace.service';
import { UiFeedbackService } from '../../core/services/ui-feedback.service';
import { IAgent, AgentStatus } from '../../core/models/agent.model';
import { Subscription } from 'rxjs';
import { CreateAgentModalComponent } from '../create-agent-modal/create-agent-modal.component';
import { effortFull, effortShort } from '../../core/utils/thinking-level.util';

@Component({
  selector: 'app-sidebar-left',
  standalone: true,
  imports: [CommonModule, RouterLink, RouterLinkActive, ButtonModule, CreateAgentModalComponent],
  template: `
    <div class="sidebar-left">
      @if (activeWorkspaceId) {
        <a
          class="wizard-nav-link"
          [routerLink]="['/workspaces', activeWorkspaceId, 'wizard']"
          routerLinkActive="active"
        >
          <i class="pi pi-sitemap" aria-hidden="true"></i>
          <span>Arquitecto / Wizard</span>
          <i class="pi pi-angle-right nav-arrow" aria-hidden="true"></i>
        </a>
      }
      <div class="header">
        <h2>Agent Roster</h2>
        <div class="header-actions">
          <button pButton type="button" label="Create" icon="pi pi-plus" class="p-button-sm" (click)="openCreate()"></button>
        </div>
      </div>
      @if (chiefAgents.length) { <div class="section-label">Chief</div>
        @for (agent of chiefAgents; track agent.id) {
          <div class="agent-group">
            <div class="agent-card" [class.selected]="selectedId === agent.id && !isArchived(agent)" [class.archived]="isArchived(agent)" [class.menu-open]="menuFor === agent.id" (click)="select(agent)">
              <span class="status-dot" [class]="statusClass(agent.status)" [class.is-active]="isActive(agent) && !isArchived(agent)" [style.--agent-color]="agent.color || statusBg(agent)"></span>
              <span class="agent-kind" [class.independent]="!hasContext(agent)" [title]="hasContext(agent) ? 'Agente con contexto de equipo' : 'Agente independiente (sin contexto)'">
                @if (hasContext(agent)) {
                  <svg viewBox="0 0 16 16" aria-hidden="true" class="kind-icon hive"><polygon points="8,1.5 12.8,4.2 12.8,9.8 8,12.5 3.2,9.8 3.2,4.2" /><polygon points="3.2,1 5.6,2.4 5.6,5 3.2,6.4 0.8,5 0.8,2.4" transform="translate(1.2,0.2) scale(0.7)" /><polygon points="12.8,1 15.2,2.4 15.2,5 12.8,6.4 10.4,5 10.4,2.4" transform="translate(-0.4,0.2) scale(0.7)" /></svg>
                } @else {
                  <svg viewBox="0 0 16 16" aria-hidden="true" class="kind-icon bot"><rect x="3" y="5" width="10" height="7" rx="2" /><circle cx="6" cy="8.5" r="1" /><circle cx="10" cy="8.5" r="1" /><path d="M8 3v2M5.5 12v1.5M10.5 12v1.5M1.8 8.5h1.2M13 8.5h1.2" /></svg>
                }
              </span>
              <div class="agent-info">
                <div class="name-row"><span class="agent-name" [style.color]="agent.color||''">{{ agent.nickname }}</span><span class="agent-role">CHIEF</span>@if (isArchived(agent)) { <span class="archived-badge">Deshabilitado</span> }</div>
                <div class="status-line" [class.live]="isActive(agent) && !isArchived(agent)">
                  <span class="status-label">{{ isArchived(agent) ? 'Deshabilitado' : statusLabel(agent) }}</span>
                  @if (!isArchived(agent) && queueDepth(agent.id) > 0) { <span class="q-mini">{{ queueDepth(agent.id) }} in queue</span> }
                </div>
                <div class="agent-model" [title]="modelTitle(agent)">{{ modelOf(agent) }}</div>
              </div>
              <div class="row-actions">
                <button type="button" class="more-btn" title="Opciones del agente" aria-label="Opciones del agente" (click)="toggleMenu(agent, $event)">
                  <i class="pi pi-ellipsis-v"></i>
                </button>
                @if (menuFor === agent.id) {
                  <div class="agent-menu" (mousedown)="$event.stopPropagation()" (click)="$event.stopPropagation()">
                    @if (isArchived(agent)) {
                      <button type="button" class="menu-item" (click)="restoreAgent(agent, $event)"><i class="pi pi-check-circle"></i><span>Habilitar agente</span></button>
                      <button type="button" class="menu-item danger" (click)="destroyAgent(agent, $event)"><i class="pi pi-times-circle"></i><span>Eliminar agente</span></button>
                    } @else {
                      <button type="button" class="menu-item" (click)="editAgent(agent, $event)"><i class="pi pi-pencil"></i><span>Editar agente</span></button>
                      <button type="button" class="menu-item danger" [disabled]="isBusy(agent)" [title]="isBusy(agent) ? 'Detén la actividad del agente para poder deshabilitarlo' : ''" (click)="deleteAgent(agent, $event)"><i class="pi pi-ban"></i><span>Deshabilitar agente</span></button>
                    }
                  </div>
                }
              </div>
            </div>
            @if (ephemeralsFor(agent.id).length) {
              <ng-container *ngTemplateOutlet="ephemeralSubgroupTpl; context: { $implicit: ephemeralsFor(agent.id), groupId: agent.id }"></ng-container>
            }
          </div>
        }
      }
      <div class="section-label">Workers</div>
      @for (agent of workers; track agent.id) {
        <div class="agent-group">
          <div class="agent-card" [class.selected]="selectedId === agent.id && !isArchived(agent)" [class.archived]="isArchived(agent)" [class.menu-open]="menuFor === agent.id" (click)="select(agent)">
            <span class="status-dot" [class]="statusClass(agent.status)" [class.is-active]="isActive(agent) && !isArchived(agent)" [style.--agent-color]="agent.color || statusBg(agent)"></span>
            <span class="agent-kind" [class.independent]="!hasContext(agent)" [title]="hasContext(agent) ? 'Agente con contexto de equipo' : 'Agente independiente (sin contexto)'">
              @if (hasContext(agent)) {
                <svg viewBox="0 0 16 16" aria-hidden="true" class="kind-icon hive"><polygon points="8,1.5 12.8,4.2 12.8,9.8 8,12.5 3.2,9.8 3.2,4.2" /><polygon points="3.2,1 5.6,2.4 5.6,5 3.2,6.4 0.8,5 0.8,2.4" transform="translate(1.2,0.2) scale(0.7)" /><polygon points="12.8,1 15.2,2.4 15.2,5 12.8,6.4 10.4,5 10.4,2.4" transform="translate(-0.4,0.2) scale(0.7)" /></svg>
              } @else {
                <svg viewBox="0 0 16 16" aria-hidden="true" class="kind-icon bot"><rect x="3" y="5" width="10" height="7" rx="2" /><circle cx="6" cy="8.5" r="1" /><circle cx="10" cy="8.5" r="1" /><path d="M8 3v2M5.5 12v1.5M10.5 12v1.5M1.8 8.5h1.2M13 8.5h1.2" /></svg>
              }
            </span>
            <div class="agent-info">
              <div class="name-row"><span class="agent-name" [style.color]="agent.color||''">{{ agent.nickname }}</span>@if (isArchived(agent)) { <span class="archived-badge">Deshabilitado</span> }</div>
              <div class="status-line" [class.live]="isActive(agent) && !isArchived(agent)">
                <span class="status-label">{{ isArchived(agent) ? 'Deshabilitado' : statusLabel(agent) }}</span>
                @if (!isArchived(agent) && queueDepth(agent.id) > 0) { <span class="q-mini">{{ queueDepth(agent.id) }} in queue</span> }
              </div>
              <div class="agent-model" [title]="modelTitle(agent)">{{ modelOf(agent) }}</div>
            </div>
            <div class="row-actions">
              <button type="button" class="more-btn" title="Opciones del agente" aria-label="Opciones del agente" (click)="toggleMenu(agent, $event)">
                <i class="pi pi-ellipsis-v"></i>
              </button>
              @if (menuFor === agent.id) {
                <div class="agent-menu" (click)="$event.stopPropagation()">
                  @if (isArchived(agent)) {
                    <button type="button" class="menu-item" (click)="restoreAgent(agent, $event)"><i class="pi pi-check-circle"></i><span>Habilitar agente</span></button>
                  } @else {
                    <button type="button" class="menu-item" (click)="editAgent(agent, $event)"><i class="pi pi-pencil"></i><span>Editar agente</span></button>
                    <button type="button" class="menu-item danger" [disabled]="isBusy(agent)" (click)="deleteAgent(agent, $event)"><i class="pi pi-trash"></i><span>Deshabilitar agente</span></button>
                  }
                </div>
              }
            </div>
          </div>
          @if (ephemeralsFor(agent.id).length) {
            <ng-container *ngTemplateOutlet="ephemeralSubgroupTpl; context: { $implicit: ephemeralsFor(agent.id), groupId: agent.id }"></ng-container>
          }
        </div>
      } @empty {
        @if (!orphanEphemerals.length) { <div class="empty">No worker agents yet</div> }
      }
      @if (orphanEphemerals.length) {
        <div class="orphan-ephemerals-wrap">
          <div class="section-label">Efímeros</div>
          <ng-container *ngTemplateOutlet="ephemeralSubgroupTpl; context: { $implicit: orphanEphemerals, groupId: '__orphans__' }"></ng-container>
        </div>
      }
      <ng-template #ephemeralSubgroupTpl let-ephemerals let-groupId="groupId">
        <div class="ephemeral-subgroup" [class.has-working]="ephemeralWorkingCount(ephemerals) > 0" [class.expanded]="isEphemeralGroupExpanded(groupId)">
          <button
            type="button"
            class="ephemeral-toggle"
            [attr.aria-expanded]="isEphemeralGroupExpanded(groupId)"
            (click)="toggleEphemeralGroup(groupId, $event)"
            [title]="isEphemeralGroupExpanded(groupId) ? 'Colapsar workers efímeros' : 'Expandir workers efímeros'"
          >
            <svg class="eph-bolt" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M9.3 1.5L3.5 9h4.3l-1.1 5.5L12.5 7H8.2l1.1-5.5z" />
            </svg>
            <span class="eph-count">{{ ephemeralCountLabel(ephemerals) }}</span>
            @if (ephemeralWorkingCount(ephemerals) > 0) {
              <span class="eph-sep" aria-hidden="true">·</span>
              <span class="eph-working">
                <span class="eph-working-dot" aria-hidden="true"></span>
                <span>{{ ephemeralWorkingCount(ephemerals) }} working</span>
              </span>
            }
            <i class="pi pi-chevron-right eph-chevron" aria-hidden="true"></i>
          </button>
          @if (isEphemeralGroupExpanded(groupId)) {
            <div class="ephemeral-list">
              @for (eph of ephemerals; track eph.id) {
                <button
                  type="button"
                  class="ephemeral-item"
                  [class.selected]="selectedId === eph.id"
                  [class.is-working]="isActive(eph)"
                  [class.is-archived]="isArchived(eph) && !isActive(eph)"
                  [attr.aria-pressed]="selectedId === eph.id"
                  (click)="select(eph, $event)"
                  [title]="ephemeralTooltip(eph)"
                >
                  <span class="status-dot eph-dot" [class]="statusClass(eph.status)" [class.is-active]="isActive(eph)" [style.--agent-color]="eph.color || statusBg(eph)"></span>
                  <span class="eph-name">{{ ephemeralShortName(eph) }}</span>
                  @if (ephemeralModelShort(eph)) {
                    <span class="model-chip">{{ ephemeralModelShort(eph) }}</span>
                  }
                  <span class="eph-status" [class.live]="isActive(eph)" [class.hold]="isHold(eph)" [class.error]="eph.status === 'ERROR'">{{ ephemeralStatusText(eph) }}</span>
                </button>
              }
            </div>
          }
        </div>
      </ng-template>
      <app-create-agent-modal [(visible)]="showCreateModal" [agent]="editingAgent" (created)="onAgentCreated($event)" (updated)="onAgentUpdated($event)"></app-create-agent-modal>
    </div>
  `,
  styles: [`
    .sidebar-left{height:100%;min-height:0;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column}
    .wizard-nav-link{display:flex;align-items:center;gap:8px;padding:9px 11px;margin-bottom:12px;border-radius:var(--radius-md);border:1px solid var(--border-color);background:var(--bg-primary);color:var(--text-primary);text-decoration:none;font-size:13px;font-weight:500;transition:background var(--transition-fast),border-color var(--transition-fast),color var(--transition-fast)}
    .wizard-nav-link i{font-size:13px;color:var(--accent-blue)}
    .wizard-nav-link .nav-arrow{margin-left:auto;color:var(--text-dim);font-size:12px}
    .wizard-nav-link:hover{background:var(--bg-tertiary);border-color:var(--accent-blue)}
    .wizard-nav-link.active{background:rgba(88,166,255,0.12);border-color:rgba(88,166,255,0.4);color:var(--accent-blue);font-weight:600}
    .header{position:sticky;top:0;z-index:5;display:flex;justify-content:space-between;align-items:center;padding-bottom:12px;margin-bottom:0;background:var(--bg-secondary, #161b22)}
    .header h2{font-size:14px;font-weight:600;color:var(--text-primary)}
    .section-label{font-size:10px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.08em;margin:14px 0 6px}
    .agent-card{display:flex;align-items:flex-start;gap:10px;padding:10px;border-radius:10px;cursor:pointer;border:1px solid transparent;position:relative}
    .agent-card.menu-open{z-index:40}
    .agent-card:hover{background:rgba(255,255,255,0.03);border-color:var(--border-color)} .agent-card.selected{background:rgba(59,130,246,0.08);border-color:rgba(59,130,246,0.25)}
    .agent-info{display:flex;flex-direction:column;flex:1;min-width:0;gap:2px}
    .name-row{display:flex;align-items:center;gap:6px}
    .agent-name{font-weight:600;font-size:14px;line-height:1.2}
    .agent-model{font-size:10px;color:var(--text-muted);font-family:var(--font-mono)}

    .agent-kind{width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2px;color:var(--accent-amber,#f59e0b)}
    .agent-kind.independent{color:var(--text-secondary)}
    .kind-icon{width:14px;height:14px;display:block}
    .kind-icon.hive polygon{fill:currentColor;fill-opacity:.18;stroke:currentColor;stroke-width:1.1;stroke-linejoin:round}
    .kind-icon.bot rect,.kind-icon.bot circle,.kind-icon.bot path{fill:none;stroke:currentColor;stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round}
    .kind-icon.bot circle{fill:currentColor;stroke:none}
    .status-line{display:flex;align-items:center;gap:6px;min-height:16px}
    .status-label{font-size:11px;color:var(--text-secondary);line-height:1.2}
    .status-line.live .status-label{color:var(--accent-blue);font-weight:500;}
    .q-mini{font-size:10px;color:var(--accent-amber);font-family:var(--font-mono);background:rgba(210,153,34,0.12);padding:1px 6px;border-radius:999px}
    .agent-role{font-size:9px;color:var(--accent-purple);font-weight:700;letter-spacing:.04em}
    .empty{font-size:12px;color:var(--text-muted);padding:8px 0}
    .agent-card.archived{opacity:.28;filter:grayscale(.7) saturate(.1) brightness(.85);cursor:default}
    .agent-card.archived:hover{background:rgba(255,255,255,0.01);border-color:transparent}
    .agent-card.archived .agent-name{color:var(--text-muted) !important}
    .agent-card.archived .status-dot{opacity:.5;filter:grayscale(1)}
    .agent-card.archived .agent-model,.agent-card.archived .status-label,.agent-card.archived .agent-kind{opacity:.8}
    .archived-badge{font-size:9px;color:var(--text-muted);border:1px solid var(--border-color);border-radius:999px;padding:1px 6px;letter-spacing:.02em}
    .row-actions{position:relative;margin-left:auto;flex-shrink:0}
    .more-btn{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;background:transparent;color:var(--text-muted);border-radius:6px;cursor:pointer}
    .more-btn:hover{background:rgba(255,255,255,0.05);color:var(--text-primary);border-color:var(--border-color)}
    .agent-menu{position:absolute;right:0;top:30px;min-width:170px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:10px;box-shadow:var(--shadow-md);padding:6px;z-index:50;pointer-events:auto}
    .menu-item{width:100%;display:flex;align-items:center;gap:8px;padding:8px 10px;border:0;background:transparent;color:var(--text-primary);font-size:13px;border-radius:8px;cursor:pointer;text-align:left}
    .menu-item:hover{background:rgba(255,255,255,0.05)}
    .menu-item.danger{color:var(--accent-red,#f85149)}
    .menu-item:disabled{opacity:.45;cursor:not-allowed}
    .status-dot{width:10px;height:10px;border-radius:50%;margin-top:5px;flex-shrink:0;background:var(--text-muted)}
    .status-dot.is-active{background:var(--agent-color,var(--accent-blue));box-shadow:0 0 0 0 rgba(88,166,255,0.45);animation:agent-pulse 1.4s ease-in-out infinite}
    .agent-group{display:flex;flex-direction:column}
    .orphan-ephemerals-wrap{margin-top:8px;padding-top:4px;border-top:1px solid rgba(48,54,61,0.6)}
    .orphan-ephemerals-wrap .section-label{margin-top:8px}
    .ephemeral-subgroup{position:relative;margin:2px 0 8px 14px;padding-left:12px;border-left:1px dashed var(--border-color);display:flex;flex-direction:column;gap:4px}
    .ephemeral-subgroup.has-working{border-left-color:rgba(88,166,255,0.48)}
    .orphan-ephemerals-wrap .ephemeral-subgroup{margin:0 0 8px 0;padding-left:0;border-left:0}
    .orphan-ephemerals-wrap .ephemeral-toggle::before,.orphan-ephemerals-wrap .ephemeral-item::before{display:none}
    .ephemeral-toggle{position:relative;width:100%;min-height:28px;display:flex;align-items:center;gap:6px;padding:4px 8px;border:1px dashed var(--border-color);background:rgba(13,17,23,0.45);color:var(--text-secondary);border-radius:var(--radius-md);cursor:pointer;font-family:inherit;font-size:11.5px;line-height:1.2;text-align:left;transition:background var(--transition-fast),border-color var(--transition-fast),color var(--transition-fast)}
    .ephemeral-toggle::before{content:'';position:absolute;left:-13px;top:50%;width:12px;height:1px;background:var(--border-color);transition:background var(--transition-fast)}
    .ephemeral-subgroup.has-working .ephemeral-toggle::before{background:rgba(88,166,255,0.42)}
    .ephemeral-subgroup.has-working .ephemeral-toggle{border-color:rgba(88,166,255,0.3);background:rgba(88,166,255,0.05);color:var(--text-primary)}
    .ephemeral-toggle:hover{background:rgba(255,255,255,0.05);color:var(--text-primary);border-color:rgba(88,166,255,0.45)}
    .ephemeral-toggle:active{background:rgba(255,255,255,0.08)}
    .ephemeral-toggle:focus-visible{outline:2px solid var(--accent-blue);outline-offset:-1px}
    .ephemeral-subgroup.expanded .ephemeral-toggle{background:rgba(255,255,255,0.045);border-color:rgba(139,148,158,0.4);color:var(--text-primary)}
    .ephemeral-subgroup.expanded.has-working .ephemeral-toggle{background:rgba(88,166,255,0.08);border-color:rgba(88,166,255,0.42)}
    .eph-bolt{width:12px;height:12px;flex-shrink:0;color:var(--accent-amber);opacity:.88;transition:opacity var(--transition-fast)}
    .eph-bolt path{fill:currentColor}
    .ephemeral-subgroup.has-working .eph-bolt,.ephemeral-toggle:hover .eph-bolt{opacity:1}
    .eph-count{font-weight:500;font-variant-numeric:tabular-nums;color:inherit;white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}
    .eph-sep{color:var(--text-secondary);font-size:11px;line-height:1;flex-shrink:0}
    .eph-working{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--accent-blue);white-space:nowrap;flex-shrink:0}
    .eph-working-dot{width:5px;height:5px;border-radius:50%;background:var(--accent-blue);flex-shrink:0;animation:eph-pulse 1.4s ease-in-out infinite}
    .eph-chevron{margin-left:auto;font-size:10px;color:var(--text-secondary);flex-shrink:0;transition:transform var(--transition-fast),color var(--transition-fast)}
    .ephemeral-toggle:hover .eph-chevron,.ephemeral-subgroup.expanded .eph-chevron{color:var(--text-primary)}
    .ephemeral-subgroup.expanded .eph-chevron{transform:rotate(90deg)}
    .ephemeral-list{display:flex;flex-direction:column;gap:2px;animation:eph-reveal 140ms ease-out}
    .ephemeral-item{position:relative;width:100%;min-height:28px;display:flex;align-items:center;gap:7px;padding:4px 8px;border-radius:7px;cursor:pointer;border:1px solid transparent;background:transparent;color:inherit;font-family:inherit;font-size:12px;line-height:1.25;text-align:left;appearance:none;transition:background var(--transition-fast),border-color var(--transition-fast),color var(--transition-fast)}
    .ephemeral-item::before{content:'';position:absolute;left:-13px;top:50%;width:12px;height:1px;background:var(--border-color);opacity:.75;transition:background var(--transition-fast),opacity var(--transition-fast)}
    .ephemeral-item.is-working::before,.ephemeral-item.selected::before{background:rgba(88,166,255,0.48);opacity:1}
    .ephemeral-item:hover{background:rgba(255,255,255,0.045);border-color:var(--border-color)}
    .ephemeral-item:active{background:rgba(255,255,255,0.075)}
    .ephemeral-item:focus-visible{outline:2px solid var(--accent-blue);outline-offset:-2px}
    .ephemeral-item.selected{background:rgba(88,166,255,0.13);border-color:rgba(88,166,255,0.45)}
    .ephemeral-item.selected:hover{background:rgba(88,166,255,0.17);border-color:rgba(88,166,255,0.58)}
    .ephemeral-item.selected .eph-name{font-weight:600;color:var(--text-primary)}
    .ephemeral-item.is-archived .eph-name{color:var(--text-secondary)}
    .ephemeral-item.is-archived:hover .eph-name,.ephemeral-item.is-archived.selected .eph-name{color:var(--text-primary)}
    .eph-dot{width:7px;height:7px;margin-top:0}
    .eph-dot.working{background:var(--agent-color,var(--accent-blue));animation:eph-pulse 1.4s ease-in-out infinite}
    .eph-dot.is-active{background:var(--agent-color,var(--accent-blue));box-shadow:0 0 0 0 rgba(88,166,255,0.45);animation:eph-pulse 1.4s ease-in-out infinite}
    .eph-dot.idle{background:var(--accent-green)}
    .ephemeral-item.is-archived .eph-dot.idle{background:transparent;border:1.5px solid var(--text-secondary)}
    .eph-dot.hold{background:var(--accent-amber)}
    .eph-dot.error{background:var(--accent-red)}
    .eph-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;color:var(--text-primary);transition:color var(--transition-fast)}
    .model-chip{font-family:var(--font-mono);font-size:9.5px;color:var(--text-secondary);background:rgba(255,255,255,0.04);border:1px dashed var(--border-color);border-radius:4px;padding:1px 4px;max-width:78px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-shrink:0}
    .eph-status{font-size:10px;font-family:var(--font-mono);font-variant-numeric:tabular-nums;color:var(--text-muted);flex-shrink:0}
    .eph-status.live{color:var(--accent-blue);font-weight:600}
    .eph-status.hold{color:var(--accent-amber);font-weight:500}
    .eph-status.error{color:var(--accent-red);font-weight:600}
    @keyframes agent-pulse{0%,100%{transform:scale(1);box-shadow:0 0 0 0 rgba(88,166,255,0.45)}50%{transform:scale(1.08);box-shadow:0 0 0 5px rgba(88,166,255,0)}}
    @keyframes eph-pulse{0%,100%{transform:scale(1);box-shadow:0 0 0 0 rgba(88,166,255,0.45)}50%{transform:scale(1.1);box-shadow:0 0 0 3.5px rgba(88,166,255,0)}}
    @keyframes eph-reveal{from{opacity:0;transform:translateY(-2px)}to{opacity:1;transform:translateY(0)}}
    @media (prefers-reduced-motion: reduce){.status-line.live .status-label,.status-dot.working,.status-dot.is-active,.eph-dot.working,.eph-dot.is-active,.eph-working-dot,.ephemeral-list{animation:none}.status-dot.is-active,.eph-dot.is-active,.eph-working-dot{box-shadow:0 0 0 2.5px rgba(88,166,255,0.24)}.ephemeral-toggle,.ephemeral-item,.eph-chevron,.eph-bolt,.ephemeral-subgroup::before,.ephemeral-toggle::before,.ephemeral-item::before{transition:none}.status-line.live .status-label{color:var(--agent-color,var(--accent-blue));background:none;-webkit-text-fill-color:currentColor}}
  `],
})
export class SidebarLeftComponent implements OnInit, OnDestroy {
  chiefAgents: IAgent[] = []; workers: IAgent[] = []; agents: IAgent[] = [];
  orphanEphemerals: IAgent[] = [];
  selectedId: string | null = null; showCreateModal = false; editingAgent: IAgent | null = null; subs: Subscription[] = []; private _lastWsId: string|null=null;
  menuFor: string | null = null;
  private queueCounts = new Map<string, number>();
  private ephemeralsByParent = new Map<string, IAgent[]>();
  private expandedEphemeralGroups = new Set<string>();
  private reloadTimer: any = null;
  get activeWorkspaceId(): string | null { return this.workspace.active?.id ?? null; }
  constructor(private readonly agentService: AgentService, private readonly ws: WebsocketService, private readonly selection: AgentSelectionService, private readonly workspace: WorkspaceService, private readonly feedback: UiFeedbackService) {}
  ngOnInit(): void {
    this.loadAgents();
    this.workspace.refreshActive(); this.subs.push(this.workspace.active$.subscribe((ws)=>{ if(ws && ws.id!==this._lastWsId){ this._lastWsId=ws.id; this.loadAgents(); } }));
    this.subs.push(this.agentService.agentChanged$.subscribe(() => this.loadAgents()));
    this.subs.push(this.ws.statusChange$.subscribe((e) => {
      const a = this.agents.find((x) => x.id === e.agentId);
      if (a) {
        a.status = e.status as AgentStatus;
        this.split();
        if (this.selection.selectedAgent?.id === e.agentId) this.selection.select(a);
        if (this.isEphemeral(a) && e.status === 'IDLE') this.scheduleLoadAgents();
      } else if (!e.workspaceId || e.workspaceId === this.activeWorkspaceId) {
        this.scheduleLoadAgents();
      }
    }));
    this.subs.push(this.selection.selectedAgent$.subscribe((a) => { this.selectedId = a?.id ?? null; }));
    this.subs.push(this.ws.queueUpdated$.subscribe((e: any) => {
      if (e?.agentId) {
        this.queueCounts.set(e.agentId, e.pendingCount || 0);
        if (!this.agents.some((x) => x.id === e.agentId) && (!e.workspaceId || e.workspaceId === this.activeWorkspaceId)) {
          this.scheduleLoadAgents();
        }
      }
    }));
  }
  private scheduleLoadAgents(delayMs = 150): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.loadAgents();
    }, delayMs);
  }
  loadAgents(): void {
    const ws=this.workspace.active;
    const activeId = ws?.id || this.workspace.active?.id;
    if (!activeId) { this.agents = []; this.split(); return; }
    this.agentService.getByWorkspace(activeId).subscribe((list) => {
      this.agents = list || [];
      this.split();
      const permanentActive = this.agents.filter(a => !this.isArchived(a) && !this.isEphemeral(a));
      const fallbackActive = permanentActive.length ? permanentActive : this.agents.filter(a => !this.isArchived(a));
      const sel = this.selection.selectedAgent;
      const selInList = sel ? this.agents.find(a => a.id === sel.id) : null;
      const selKeepable = selInList && (this.isEphemeral(selInList) || !this.isArchived(selInList));
      if (!selKeepable) {
        this.selection.select((fallbackActive[0] ?? null) as any);
      }
    });
  }
  split(): void {
    const sort = (arr: IAgent[]) => [...arr].sort((a,b)=> (this.isArchived(a)?1:0)-(this.isArchived(b)?1:0) || (a.nickname||'').localeCompare(b.nickname||''));
    const permanent = this.agents.filter((a) => !this.isEphemeral(a));
    const ephemerals = this.agents.filter((a) => this.isEphemeral(a));
    this.chiefAgents = sort(permanent.filter((a) => a.role === 'CHIEF'));
    this.workers = sort(permanent.filter((a) => a.role !== 'CHIEF'));

    const byId = new Map<string, IAgent>(this.agents.map((a) => [a.id, a]));
    const grouped = new Map<string, IAgent[]>();
    const orphans: IAgent[] = [];
    for (const eph of ephemerals) {
      const parentId = this.resolveVisibleParentId(eph, byId);
      if (parentId) {
        const list = grouped.get(parentId) || [];
        list.push(eph);
        grouped.set(parentId, list);
      } else {
        orphans.push(eph);
      }
    }
    const sortEphemerals = (arr: IAgent[]) => [...arr].sort((a, b) => {
      const rankDiff = this.ephemeralOrderRank(a) - this.ephemeralOrderRank(b);
      if (rankDiff !== 0) return rankDiff;
      const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (tA !== tB) return tB - tA;
      return (a.nickname || '').localeCompare(b.nickname || '');
    });
    this.ephemeralsByParent = new Map<string, IAgent[]>();
    grouped.forEach((list, parentId) => this.ephemeralsByParent.set(parentId, sortEphemerals(list)));
    this.orphanEphemerals = sortEphemerals(orphans);
  }
  private resolveVisibleParentId(agent: IAgent, byId: Map<string, IAgent>): string | null {
    let curParentId = agent.parent_agent_id ?? null;
    const visited = new Set<string>([agent.id]);
    while (curParentId) {
      if (visited.has(curParentId)) return null;
      visited.add(curParentId);
      const parent = byId.get(curParentId);
      if (!parent) return null;
      if (!this.isEphemeral(parent)) return parent.id;
      curParentId = parent.parent_agent_id ?? null;
    }
    return null;
  }
  private ephemeralOrderRank(agent: IAgent): number {
    if (agent.status === 'WORKING') return 0;
    if (agent.status === 'PAUSED' || agent.status === 'HOLD') return 1;
    if (!this.isArchived(agent)) return 2;
    return 3;
  }
  isEphemeral(agent: IAgent | any): boolean { return agent?.is_ephemeral === true; }
  ephemeralsFor(parentId: string): IAgent[] { return this.ephemeralsByParent.get(parentId) || []; }
  ephemeralWorkingCount(list: IAgent[]): number { return list.filter((a) => this.isActive(a)).length; }
  ephemeralCountLabel(list: IAgent[]): string { return list.length === 1 ? '1 efímero' : `${list.length} efímeros`; }
  isEphemeralGroupExpanded(groupId: string): boolean { return this.expandedEphemeralGroups.has(groupId); }
  toggleEphemeralGroup(groupId: string, ev: Event): void {
    ev.stopPropagation();
    if (this.expandedEphemeralGroups.has(groupId)) this.expandedEphemeralGroups.delete(groupId);
    else this.expandedEphemeralGroups.add(groupId);
  }
  ephemeralShortName(agent: IAgent): string { return agent.nickname || agent.name || agent.id.slice(-6); }
  isHold(agent: IAgent): boolean { return agent.status === 'PAUSED' || agent.status === 'HOLD'; }
  ephemeralStatusText(agent: IAgent): string {
    if (agent.status === 'WORKING') return 'working';
    if (agent.status === 'PAUSED' || agent.status === 'HOLD') return 'hold';
    if (agent.status === 'ERROR') return 'error';
    return 'idle';
  }
  ephemeralTooltip(agent: IAgent): string {
    const state = this.isArchived(agent) && !this.isActive(agent) ? `${this.ephemeralStatusText(agent)} (finalizado)` : this.ephemeralStatusText(agent);
    return `${this.ephemeralShortName(agent)} · ${state} · ${this.modelOf(agent)}`;
  }
  isArchived(agent: IAgent | any): boolean { return !!agent?.archived_at; }
  statusClass(status: AgentStatus): string { const s = (status||'').toLowerCase(); return s === 'paused' ? 'hold' : s; }
  statusBg(agent: IAgent): string { return agent.color || 'var(--accent-blue)'; }
  isActive(agent: IAgent): boolean { return agent.status === 'WORKING'; }
  queueDepth(id: string): number { return this.queueCounts.get(id) || 0; }
  hasContext(agent: IAgent): boolean { return (agent as any).inject_context !== false; }
  statusLabel(agent: IAgent): string {
    switch (agent.status) {
      case 'WORKING': return 'Working — procesando';
      case 'PAUSED': return 'Paused — en espera de aprobación';
      case 'IDLE': return 'Idle — disponible';
      default: return agent.status || 'Desconocido';
    }
  }
  toggleMenu(agent: IAgent, ev: Event): void { ev.stopPropagation(); this.menuFor = this.menuFor === agent.id ? null : agent.id; }
  @HostListener('document:click') closeMenu(): void { this.menuFor = null; }
  modelOf(agent: IAgent): string { const ts = agent.task_state as any; const m = ts?.model ? String(ts.model).split('/').pop() : agent.name; const eff = effortShort((agent as any).thinkingLevel || ts?.thinkingLevel); return eff ? `${m} · ${eff}` : String(m||''); }
  ephemeralModelShort(agent: IAgent): string { const ts = agent.task_state as any; const raw = ts?.model ? String(ts.model).split('/').pop() || '' : ''; return raw.replace(/-preview$|-latest$/i, ''); }
  modelTitle(agent: IAgent): string { const ts = agent.task_state as any; const m = ts?.model ? String(ts.model).split('/').pop() : agent.name; const eff = effortFull((agent as any).thinkingLevel || ts?.thinkingLevel); const effS = effortShort((agent as any).thinkingLevel || ts?.thinkingLevel); return effS ? `${m} — esfuerzo: ${eff}` : String(m||''); }
  select(agent: IAgent, ev?: Event): void {
    ev?.stopPropagation();
    if (!this.isEphemeral(agent) && this.isArchived(agent)) return;
    this.selection.select(agent);
  }
  isBusy(agent: IAgent): boolean { return (agent.status as any) === 'WORKING'; }
  openCreate(): void { this.editingAgent = null; this.showCreateModal = true; }
  editAgent(agent: IAgent, ev?: Event): void { ev?.stopPropagation(); this.menuFor = null; this.editingAgent = { ...agent }; this.showCreateModal = true; }
  onAgentCreated(agent: IAgent): void { this.agents = [...this.agents, agent]; this.split(); this.editingAgent = null; }
  onAgentUpdated(agent: IAgent): void { this.agents = this.agents.map(a => a.id === agent.id ? { ...a, ...agent } : a); this.split(); if (this.selection.selectedAgent?.id === agent.id) this.selection.select(this.agents.find(a=>a.id===agent.id) as any); this.editingAgent = null; this.loadAgents(); }
  async restoreAgent(agent: IAgent, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    this.menuFor = null;
    if (!this.isArchived(agent)) return;
    this.agentService.restore(agent.id).subscribe({
      next: (res) => {
        const updated = res?.agent || { ...agent, archived_at: null, status: 'IDLE' };
        this.agents = this.agents.map(a => a.id === agent.id ? { ...a, ...updated, archived_at: null } : a);
        this.split();
        this.feedback.success(`Agente "${agent.nickname}" habilitado.`);
        this.loadAgents();
      },
      error: () => this.feedback.error('No se pudo habilitar el agente.')
    });
  }
  async deleteAgent(agent: IAgent, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    this.menuFor = null;
    if (this.isBusy(agent)) { this.feedback.error('Detén la actividad del agente antes de deshabilitarlo.'); return; }
    const ok = await this.feedback.confirm({ title: 'Deshabilitar agente', message: `¿Deshabilitar al agente "${agent.nickname}"? Quedará inhabilitado (opaco) y podrás volver a habilitarlo.`, confirmLabel: 'Deshabilitar', danger: true });
    if (!ok) return;
    this.agentService.deactivate(agent.id).subscribe({
      next: (res: any) => {
        if (res && res.ok === false) {
          this.feedback.error(res.message || (res.reason === 'agent_working' ? 'Detén la actividad del agente antes de deshabilitarlo.' : 'No se pudo deshabilitar el agente.'));
          return;
        }
        this.feedback.success(`Agente "${agent.nickname}" deshabilitado.`);
        this.loadAgents();
      },
      error: () => this.feedback.error('No se pudo deshabilitar el agente.')
    });
  }

  async destroyAgent(agent: IAgent, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    this.menuFor = null;
    if (!this.isArchived(agent)) return;
    const ok = await this.feedback.confirm({ title: 'Eliminar agente', message: `¿Eliminar definitivamente al agente "${agent.nickname}"? Esta acción es permanente y no se podrá recuperar.`, confirmLabel: 'Eliminar definitivamente', danger: true });
    if (!ok) return;
    this.agentService.destroyPermanently(agent.id).subscribe({
      next: (res: any) => {
        if (res && res.ok === false) {
          this.feedback.error(res.message || 'No se pudo eliminar el agente.');
          return;
        }
        this.agents = this.agents.filter((a) => a.id !== agent.id); this.split();
        if (this.selection.selectedAgent?.id === agent.id) this.selection.select(this.agents.find(a => !this.isArchived(a) && !this.isEphemeral(a)) || this.agents.find(a => !this.isArchived(a)) || null as any);
        this.feedback.success(`Agente "${agent.nickname}" eliminado definitivamente.`);
        this.loadAgents();
      },
      error: () => this.feedback.error('No se pudo eliminar el agente.')
    });
  }
  ngOnDestroy(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.subs.forEach((s) => s.unsubscribe());
  }
}
