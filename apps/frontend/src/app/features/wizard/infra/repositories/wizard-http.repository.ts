import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import {
  ArchitectureBlueprint,
  ArchifyDiagramPayload,
  MaterializeResult,
  WizardChatResponse,
  WizardMessage,
  WizardPresetResponse,
} from '../../domain/models/wizard.models';

const BASE_URL = 'http://localhost:8090';

@Injectable({ providedIn: 'root' })
export class WizardHttpRepository {
  constructor(private readonly http: HttpClient) {}

  private wizardBaseUrl(workspaceId: string): string {
    return `${BASE_URL}/api/workspaces/${encodeURIComponent(workspaceId)}/wizard`;
  }

  chat(
    workspaceId: string,
    messages: WizardMessage[],
    currentBlueprint?: ArchitectureBlueprint | null,
  ): Observable<WizardChatResponse> {
    return this.http.post<WizardChatResponse>(`${this.wizardBaseUrl(workspaceId)}/chat`, {
      messages,
      ...(currentBlueprint ? { currentBlueprint } : {}),
    });
  }

  materialize(
    workspaceId: string,
    blueprint: ArchitectureBlueprint,
    options?: { chiefAction?: 'replace_existing' | 'create_additional' | 'degrade_to_orchestrator' },
  ): Observable<MaterializeResult> {
    return this.http.post<MaterializeResult>(`${this.wizardBaseUrl(workspaceId)}/materialize`, {
      blueprint,
      ...(options ? { options } : {}),
    });
  }

  getLandingPipelinePreset(workspaceId: string): Observable<WizardPresetResponse> {
    return this.http
      .get<ArchitectureBlueprint | { blueprint: ArchitectureBlueprint; diagram?: ArchifyDiagramPayload | null }>(
        `${this.wizardBaseUrl(workspaceId)}/presets/landing-pipeline`,
      )
      .pipe(
        map((res) => {
          if (res && 'blueprint' in res && res.blueprint) {
            return {
              blueprint: res.blueprint,
              diagram: res.diagram ?? null,
            };
          }
          return {
            blueprint: res as ArchitectureBlueprint,
            diagram: null,
          };
        }),
      );
  }
}
