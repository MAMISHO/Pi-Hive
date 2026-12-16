import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, tap } from 'rxjs';

export interface IWorkspace {
  id: string; name: string; path: string; is_active: boolean;
  active_system_prompt_id?: string | null; custom_chief_prompt?: string | null; workspace_prompt?: string | null; role_bindings?: string | null; topology_policy?: string | null; hitl_enabled?: boolean;
  token_limit_enabled?: boolean | null; max_tokens_per_task?: number | null; turn_idle_seconds?: number | null; turn_max_seconds?: number | null;
  sandbox_mode?: 'off' | 'allowed_paths'; allowed_paths?: string[];
  memory_enabled?: boolean | null; memoryPreference?: boolean; memoryEffective?: boolean; memoryAvailable?: boolean; memoryGlobalEnabled?: boolean; memoryConfigured?: boolean;
  created_at?: string | null;
}
const BASE_URL = 'http://localhost:8090';

@Injectable({ providedIn: 'root' })
export class WorkspaceService {
  getActiveValue(): any { return (this as any)._active; }
  private _active: any = null;
  private activeSubject = new BehaviorSubject<IWorkspace | null>(null);
  active$ = this.activeSubject.asObservable();
  constructor(private http: HttpClient) { this.refreshActive(); }
  get active(): IWorkspace | null { return this.activeSubject.getValue(); }
  getAll(): Observable<IWorkspace[]> { return this.http.get<IWorkspace[]>(`${BASE_URL}/workspaces`); }
  getById(id: string): Observable<IWorkspace> { return this.http.get<IWorkspace>(`${BASE_URL}/workspaces/${id}`); }
  getActive(): Observable<IWorkspace | null> { return this.http.get<IWorkspace | null>(`${BASE_URL}/workspaces/active`); }
  refreshActive(): void { this.getActive().subscribe(ws => { const cur=this.activeSubject.getValue(); if((cur?.id||null)!==(ws?.id||null) || (!!cur)!==(!!ws)) this.activeSubject.next(ws); }); }
  create(name: string, path: string, hitl_enabled = false, workspace_prompt: string | null = null, memory_enabled: boolean | null = null, token_limit_enabled: boolean | null = null, max_tokens_per_task: number | null = null, turn_idle_seconds: number | null = 120, turn_max_seconds: number | null = 600, sandbox_mode: 'off' | 'allowed_paths' = 'off', allowed_paths: string[] = []): Observable<IWorkspace> {
    return this.http.post<IWorkspace>(`${BASE_URL}/workspaces`, { name, path, hitl_enabled, workspace_prompt, memory_enabled, token_limit_enabled, max_tokens_per_task, turn_idle_seconds, turn_max_seconds, sandbox_mode, allowed_paths }).pipe(tap(ws => this.activeSubject.next(ws)));
  }
  activate(id: string): Observable<any> { return this.http.put(`${BASE_URL}/workspaces/${id}/activate`, {}).pipe(tap(() => this.refreshActive())); }
  update(id: string, body: Partial<IWorkspace>) { return this.http.put<IWorkspace>(`${BASE_URL}/workspaces/${id}`, body).pipe(tap(() => this.refreshActive())); }
  delete(id: string) { return this.http.delete(`${BASE_URL}/workspaces/${id}`).pipe(tap(() => this.refreshActive())); }
  resetSession(id: string) { return this.http.post(`${BASE_URL}/workspaces/${id}/session/reset`, {}); }
  stopAll(id: string) { return this.http.post(`${BASE_URL}/workspaces/${id}/stop-all`, {}); }
  clearAllSessions(id: string) { return this.http.post(`${BASE_URL}/workspaces/${id}/sessions/clear-all`, {}); }
  exportBlueprint(id: string): Observable<any> { return this.http.get<any>(`${BASE_URL}/workspaces/${id}/blueprint`); }
  importBlueprint(id: string, payload: any): Observable<any> { return this.http.post<any>(`${BASE_URL}/workspaces/${id}/blueprint/import`, payload); }
  browseDirs(path?: string) { const params = path ? `?path=${encodeURIComponent(path)}` : ''; return this.http.get<any>(`${BASE_URL}/workspaces/browse/dirs${params}`); }
}
