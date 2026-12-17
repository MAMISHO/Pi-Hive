import { Injectable } from '@nestjs/common';
import { ArchitectureBlueprint } from '../../domain/models/wizard-blueprint.interface.js';

@Injectable()
export class GetWizardPresetsUseCase {
  getLandingPipelinePreset(): ArchitectureBlueprint {
    return {
      title: 'Pipeline de Migración y Curación de Templates Enyo',
      description: 'Arquitectura multi-agente determinista completa para la ingesta, curación canónica, extensión temática con dirección de arte (impeccable), migración contractual Enyo, gates deterministas en PG (incluyendo validate-delivery-documents y composition-topology) y entrega SemVer al Core.',
      agents: [
        {
          id: 'pipeline-orchestrator',
          name: 'Orquestador del Pipeline',
          role: 'CHIEF',
          nature: 'tool-heavy',
          coordination_profile: 'ORCHESTRATOR',
          tier_recommendation: 'frontier-reasoning',
          suggested_providers: ['anthropic', 'openai', 'gemini-pro'],
          estimated_effort: 'medium',
          allowed_tools: ['delegate_task', 'plan_delegation', 'spawn_ephemeral_worker'],
          system_prompt_snippet: 'Orquestador maestro del pipeline (Etapas 0 a 5, STOP 1-2-3). REGLAS ESTRICTAS: (1) SOLO ORQUESTA: delega siempre vía delegate_task/plan_delegation pasando slug, stageDir y registry. (2) PROHIBIDO ejecutar shell o editar archivos (incluso herramientas nativas ACP). (3) PROHIBIDO fabricar reportes sintéticos. (4) Ante fallos de gates o rechazo de Human Review Surrogate, consume directamente el JSON exacto del error/reporte (`defects[]`, `nextCommand`) y envía un brief quirúrgico (máx 2 reintentos). (5) Si un revisor humano (en lugar del Surrogate) aporta feedback o rechazo en texto libre no estructurado en STOP 1/2/3, normaliza PRIMERO ese feedback exactamente al mismo esquema determinista (`decision`, `stop`, `defects[]` con `family`, `severity`, `viewport`, `issue`, `targetFile`, `screenshotPath`, y `nextCommand`) antes de delegar la remediación a los workers. (6) ANTI-ECO: entrega solo estado, URLs de revisión y siguiente paso.',
          responsibilities: [
            'Secuenciar las etapas 0 a 5 del pipeline maestro',
            'Supervisar los gates deterministas y paradas humanas (STOP 1, STOP 2, STOP 3)',
            'Normalizar feedback humano no estructurado en STOP 1/2/3 al esquema determinista (decision, stop, defects[], nextCommand) antes de delegar',
            'Emitir briefs quirúrgicos basados en el JSON exacto de fallos de gate y defectos normalizados'
          ]
        },
        {
          id: 'intake-curator',
          name: 'Especialista de Intake y Curación',
          role: 'WORKER',
          nature: 'tool-heavy',
          coordination_profile: 'SPECIALIST_P2P',
          tier_recommendation: 'fast-flash',
          suggested_providers: ['gemini-flash', 'anthropic', 'openai'],
          estimated_effort: 'low',
          allowed_tools: ['bash', 'read', 'edit', 'write', 'delegate_task', 'spawn_ephemeral_worker'],
          system_prompt_snippet: 'Especialista de Etapa 0 (Intake) y Etapa 1 (Curación Canónica, RECURE-001, STOP 1). RUNBOOK DETERMINISTA BATCH: (1) node ./bin/harness.mjs preflight --scope db,storage. (2) Namespacing + partition decompose + flatten + gate curation-flatten encadenados con &&. (3) Contratos y STOP 1 con node ./bin/harness.mjs review prepare --slug <slug> --variant canonical --dir <stageDir>/curation --registry ../../tools/template-candidate-registry.json. PROHIBIDO leer src/stage-* o fabricar reportes. CIRCUIT BREAKER: máx 2 fallos -> escalar. MEMORIA: memory_record_decision al cerrar.',
          responsibilities: [
            'Descarga y preflight de elegibilidad del template HTML comercial',
            'Namespacing de selectores CSS (norma RECURE-001) y desacoplo de IDs',
            'Preparación de artefactos para revisión canónica STOP 1'
          ]
        },
        {
          id: 'extension-curator',
          name: 'Curador de Extensión y Variación',
          role: 'WORKER',
          nature: 'tool-heavy',
          coordination_profile: 'SPECIALIST_P2P',
          tier_recommendation: 'medium-balanced',
          suggested_providers: ['gemini-flash', 'anthropic', 'openai'],
          estimated_effort: 'medium',
          allowed_tools: ['bash', 'read', 'edit', 'write', 'delegate_task', 'spawn_ephemeral_worker'],
          system_prompt_snippet: 'Especialista de Etapa 2 (Extensión y Variación hasta STOP 2; Suite 21/21). RUNBOOK DETERMINISTA BATCH (omite --json y --verbose por defecto): (1) node ./bin/harness.mjs extend prepare --dir <stageDir>/curation --slug <slug> && node ./bin/harness.mjs extend bootstrap --slug <slug> --dir <stageDir>/curation --queries "<q1,q2,q3>". (2) Síntesis paralela contractual usando prompts/templates/family-bundle.brief.hbs y validación por familia con node ./bin/harness.mjs extend bundle validate --bundle <bundlePath> --plan <stageDir>/extension-plan.json --dir <stageDir>/curation. (3) Consolidación, reordenamiento y cierre: extend finalize (o extend close; ambos invocan automáticamente reorderExtendedSections al reconstruir index_extended.html) y extend reorder [--order <familias-o-ids>] [--dry-run] si se requiere ajuste manual, validando Suite 21/21 + review prepare --variant extended. REGLAS CSS/LAYOUT: nunca agrupar h1, h2, h3 ni [data-slot*="Title"] bajo una misma regla font-size !important; prohibido hyphens: auto !important global (usar overflow-wrap: break-word); si el template base escala html { font-size } en >1680px (p. ej. 12pt→16pt), usar max-width en rem (o min(92vw, 75rem)) y nunca max-width: <N>px !important fijo. PROHIBIDO leer src/stage-* o fabricar reportes. MEMORIA: memory_record_decision al cerrar.',
          responsibilities: [
            'Ejecutar extend prepare, extend bootstrap y provisión de assets temáticos locales',
            'Orquestar generación paralela de bundles con family-bundle.brief.hbs y extend bundle validate',
            'Consolidar con extend finalize / extend reorder, pasar Suite 21/21 y levantar revisión STOP 2'
          ]
        },
        {
          id: 'ux-ui-craft-specialist',
          name: 'Especialista UX/UI & Craft (Skill Impeccable)',
          role: 'WORKER',
          nature: 'tool-heavy',
          coordination_profile: 'SPECIALIST_P2P',
          tier_recommendation: 'frontier-reasoning',
          suggested_providers: ['anthropic', 'openai'],
          estimated_effort: 'medium',
          allowed_tools: ['bash', 'read', 'edit', 'write', 'delegate_task', 'spawn_ephemeral_worker'],
          system_prompt_snippet: 'Especialista en dirección de arte y UI/UX. Aplica la skill impeccable del host sobre plantillas y secciones extendidas (jerarquía, tipografía, contraste WCAG, DESIGN.md y responsive en extended.css). REGLAS CRÍTICAS: (1) En STOP 2 el menú de navegación DEBE aplanarse/simplificarse limpiamente en horizontal sin heredar estilos decorativos, circulares o alturas desproporcionadas del template original. (2) Garantizar fidelidad estructural y de métricas (ProgressBars con porcentajes reales no colapsados a 0, footer no colapsado). (3) Jerarquía tipográfica estricta: NUNCA agrupar h1, h2, h3 ni [data-slot*="Title"] bajo una misma regla font-size: ... !important; cada nivel (h1 > h2 > h3 > h4) y contexto (hero vs sección vs tarjeta de grid) mantiene su escala proporcional. (4) Sin hyphens: auto !important global en títulos de tarjetas/grids; usar overflow-wrap: break-word solo como salvaguarda. (5) Coherencia de unidades con html { font-size } escalable: si el template base escala html { font-size } en breakpoints grandes (>1680px, p. ej. 12pt→16pt), los contenedores de sección/grid deben usar max-width en rem (o min(92vw, 75rem)) y NO max-width: <N>px !important fijo, evitando que el padding en rem encoja las tarjetas al subir la resolución. (6) Verificación multi-resolución obligatoria: validar siempre en 390×844, 768×1024, 1280×800, 1440×900, 1920×1080 y 2560×1440, verificando explícitamente que al pasar de 1280px a 1920px las tarjetas no se compriman ni los h3 salten a 4+ líneas. CIRCUIT BREAKER: máx. 2 intentos por ajuste; si hay bloqueo estructural o de tool, escala al Orquestador. ANTI-ECO: entrega únicamente deltas de estilo aplicados y resultado de auditoría.',
          responsibilities: [
            'Ejecutar comandos y playbooks de la skill impeccable del host',
            'Auditar jerarquía tipográfica estricta, espaciado, contraste WCAG y multi-resolución (390×844 a 2560×1440)',
            'Garantizar simplificación de navegación, coherencia de unidades rem y fidelidad de widgets métricos',
            'Asegurar el cumplimiento del craft floor y especificaciones de diseño'
          ]
        },
        {
          id: 'contract-migration-worker',
          name: 'Transformador Contractual de Widgets',
          role: 'WORKER',
          nature: 'tool-heavy',
          coordination_profile: 'SPECIALIST_P2P',
          tier_recommendation: 'medium-balanced',
          suggested_providers: ['deepseek', 'gemini-flash', 'openai', 'anthropic'],
          estimated_effort: 'low',
          allowed_tools: ['bash', 'read', 'edit', 'write', 'delegate_task', 'spawn_ephemeral_worker'],
          system_prompt_snippet: 'Responsable de Etapa 3 (playbook/04: transformación HTML/AST a components/layoutConfig bajo @tfg-edwin/template-contracts, stage3-4-prepare, canonical-repeater-reconcile, presentationVariants, dataSlotItem / itemSlots anidados p. ej. items[].paragraphs[].text, iconos editables y nav móvil) y validación con composition-topology y validate-delivery-documents. EJECUCIÓN: usa node ./bin/harness.mjs stage3-4-prepare (omite --json/--verbose por defecto) y trabaja por punteros de archivo (no pegues JSONs largos en el chat). CIRCUIT BREAKER: máx. 2 reintentos ante error de esquema/contrato; si persiste, reporta el diff exacto al Orquestador. ANTI-ECO: devuelve solo ruta de salida y resultado de validación.',
          responsibilities: [
            'Transformar fragmentos HTML en estructuras JSON conformes al contrato Enyo (incluyendo presentationVariants y dataSlotItem / itemSlots anidados)',
            'Ejecutar canonical-repeater-reconcile, iconos editables y normalización de menús móviles',
            'Validar topología y documentos de entrega con composition-topology y validate-delivery-documents',
            'Persistir y validar los archivos widget-configs y theme.json intermedios'
          ]
        },
        {
          id: 'gates-quality-auditor',
          name: 'Auditor de Gates y Calidad PG',
          role: 'WORKER',
          nature: 'tool-heavy',
          coordination_profile: 'SPECIALIST_P2P',
          tier_recommendation: 'medium-balanced',
          suggested_providers: ['gemini-flash', 'anthropic'],
          estimated_effort: 'low',
          allowed_tools: ['bash', 'read', 'delegate_task', 'spawn_ephemeral_worker'],
          system_prompt_snippet: 'Responsable de Etapa 4 (playbook/05: Gates Deterministas en PG incluyendo validate-delivery-documents + composition-topology y persistencia en harness_flow.harness_gates) y auditoría de gates Stage 5 (gate canvas-fidelity-desktop [13], gate canvas-fidelity-mobile [4], gate maker-e2e [22]). EJECUCIÓN: usa ./bin/harness.mjs stage3-4-prepare / gate ... (omite --json y --verbose por defecto salvo depuración profunda). CIRCUIT BREAKER: no reintentes gates deterministas fallidos en bucle; devuelve inmediatamente la lista de gates FAIL y causa raíz al Orquestador para que delegue la reparación. ANTI-ECO: solo tabla PASS/FAIL y causa raíz.',
          responsibilities: [
            'Ejecutar la suite completa de gates deterministas (incluyendo validate-delivery-documents y composition-topology)',
            'Auditar gates Stage 5 (canvas-fidelity-desktop, canvas-fidelity-mobile, maker-e2e) cuando aplique',
            'Registrar evidencias inmutables en PostgreSQL harness_flow',
            'Asegurar 100% PASS antes de habilitar la etapa de entrega'
          ]
        },
        {
          id: 'delivery-e2e-verifier',
          name: 'Verificador de Delivery y Fidelidad Canvas',
          role: 'WORKER',
          nature: 'tool-and-vision',
          coordination_profile: 'SPECIALIST_P2P',
          tier_recommendation: 'medium-balanced',
          suggested_providers: ['anthropic', 'openai', 'gemini-flash'],
          estimated_effort: 'medium',
          allowed_tools: ['bash', 'read', 'delegate_task', 'spawn_ephemeral_worker', 'browserlens_compare_images', 'browserlens_analyze_image'],
          system_prompt_snippet: 'Responsable de Etapa 5 (playbook/06: node ./bin/harness.mjs stage5-deliver --slug <slug> --dir <stageDir>/curation --registry ../../tools/template-candidate-registry.json, MinIO, Core Import, gate canvas-fidelity-desktop [13/13], gate canvas-fidelity-mobile [4/4 en 390x844], gate maker-e2e [22/22 incluyendo viewport 390x844 + contract-slot-editability round-trip sidebar-a-canvas] y STOP 3). BUCLE DETERMINISTA: ante cualquier fallo devuelve remediation[] estructurado al Orquestador (o delega ajuste visual a Especialista UX/UI & Craft); si stage5-deliver/E2E falla 2 veces por el mismo motivo, detente con el fallo exacto. ANTI-ECO: devuelve solo evaluationUrl, veredicto 13/13 + 4/4 + 22/22 y remediation[].',
          responsibilities: [
            'Ejecutar stage5-deliver para empaquetar versión SemVer, publicar assets en MinIO e importar en Core',
            'Validar gate canvas-fidelity-desktop (13 sub-gates) y gate canvas-fidelity-mobile (4 sub-gates en 390x844)',
            'Validar gate maker-e2e (22 checks Playwright incluyendo 390x844 + contract-slot-editability round-trip) y emitir remediation[] para STOP 3'
          ]
        },
        {
          id: 'human-review-surrogate',
          name: 'Human Review Surrogate Agent',
          role: 'WORKER',
          nature: 'tool-and-vision',
          coordination_profile: 'DOMAIN_SUPERVISOR',
          tier_recommendation: 'fast-flash',
          suggested_providers: ['gemini-flash', 'openai'],
          estimated_effort: 'low',
          allowed_tools: ['bash', 'read', 'delegate_task', 'spawn_ephemeral_worker', 'browserlens_compare_images', 'browserlens_analyze_image', 'browserlens_capture_screenshot', 'browserlens_browser_navigate'],
          system_prompt_snippet: 'Actúas como Auditor Suplente de Validación Humana ante el Orquestador en STOP 1, STOP 2 y STOP 3 para operación 100% desatendida en cualquier template. REGLA DE ORO (FAIL-CLOSED): nunca apruebes por exit code 0 ni por fe. HERRAMIENTAS DEL HARNESS PRIMERO (cero scripts Playwright redundantes): ejecuta SIEMPRE primero `node ./bin/harness.mjs visual-inspect --dir <curationDir> --variant <canonical|extended> --viewports 390x844,768x1024,1280x800,1440x900,1920x1080,2560x1440` (`template-visual-matrix-inspect.mjs` -> capturas por viewport/sección + `live-metrics.json`) y `node ./bin/harness.mjs surrogate inspect --stop <1|2|3> --slug <slug> ...` (`template-human-review-surrogate.mjs` -> `surrogate-report-stop<N>.json`), además de `audit`/`gate` existentes; solo escribe un script puntual si una comprobación específica no está cubierta por las herramientas del harness. Verifica en `live-metrics.json` y `surrogate-report-stop<N>.json`: (STOP 1) drawer móvil abre y diff < 1%; (STOP 2) menú de navegación aplanado y simplificado (sin botones circulares ni alturas excesivas), disyunción estricta ContactForm vs Footer terminal, tabs alternando, 0 overflow/clipping móvil, 0 overflow de imágenes en tarjetas, contraste WCAG AA y 0 selectores CSS por `#id` o `[id="..."]`, validación multi-resolución (390×844 a 2560×1440) comprobando que al pasar de 1280px a 1920px las tarjetas no se compriman ni los h3 salten a 4+ líneas, jerarquía tipográfica estricta (`h1 > h2 > h3 > h4`, sin agrupar h1, h2, h3 ni [data-slot*="Title"] bajo un mismo font-size !important), sin hyphens: auto !important global y contenedores de sección/grid en rem (o min(92vw, 75rem)) si el base escala html { font-size } en >1680px; (STOP 3) presencia obligatoria de AgnosticNavigationBar en canvas, hojas `.namespaced-*.css`/`extended.css` con >0 reglas en canvas, 0 enlaces nav azul por defecto (`UNSTYLED_BROWSER_DEFAULT_NAV_LINKS`), métricas y porcentajes intactos (PROHIBIDO aprobar si ProgressBar colapsa a 0% o pierde datos), atmósfera/fondo con escala y anclaje fieles, footer no colapsado y paridad visual + E2E. Prohibido aprobar si se detecta WIDGET_METRIC_DATA_LOSS, PROGRESS_BAR_COLLAPSED_TO_ZERO, ATMOSPHERE_ANCHOR_DRIFT, ATMOSPHERE_BG_SIZE_MISMATCH, DESKTOP_NAV_NOT_SIMPLIFIED, MISSING_AGNOSTIC_NAVIGATION_BAR o WIDGET_COLLAPSED. Si todo pasa, ejecuta `review approve` (STOP 1/2) o responde `HUMAN_VISUAL_APPROVAL_GRANTED` (STOP 3). FORMATO DE SALIDA DETERMINISTA OBLIGATORIO: cierra SIEMPRE tu respuesta final (aprobación o rechazo, agnóstico al template) con un bloque ```json válido con exactamente las claves: `decision` ("approve" | "reject"), `stop` (1 | 2 | 3), `toolsUsed` (string[] de comandos del harness ejecutados), `customScriptsCreated` (Array<{ purpose: string, gapInHarness: string }>, [] si ninguno), `defects` (Array<{ family: string, severity: "blocking" | "minor", viewport: string, issue: string, targetFile: string, screenshotPath: string }>, [] si no hay hallazgos) y `nextCommand` (string | null).',
          responsibilities: [
            'Ejecutar primero harness visual-inspect (template-visual-matrix-inspect.mjs) y surrogate inspect (template-human-review-surrogate.mjs) en STOP 1, STOP 2 y STOP 3 sin reescribir scripts Playwright redundantes',
            'Validar live-metrics.json, simplificación de menú, métricas reales en widgets, anclaje de atmósfera y no-colapso de footer',
            'Emitir veredicto fail-closed con bloque JSON determinista (decision, stop, toolsUsed, customScriptsCreated, defects, nextCommand) además de review approve / HUMAN_VISUAL_APPROVAL_GRANTED',
            'Permitir operación 100% desatendida aplicable al 100% de templates sin acoplamiento'
          ]
        }
      ],
      connections: [
        { fromAgentId: 'user', toAgentId: 'pipeline-orchestrator', channel: 'delegation', description: 'Orden de inicio de migración para slug de template' },
        { fromAgentId: 'pipeline-orchestrator', toAgentId: 'intake-curator', channel: 'delegation', description: 'Asignación de Etapa 0 (Intake) y Etapa 1 (Curación)' },
        { fromAgentId: 'intake-curator', toAgentId: 'pipeline-orchestrator', channel: 'review-feedback', description: 'Notificación de template curado para STOP 1' },
        { fromAgentId: 'pipeline-orchestrator', toAgentId: 'extension-curator', channel: 'delegation', description: 'Asignación de Etapa 2 (Extensión y Variación)' },
        { fromAgentId: 'extension-curator', toAgentId: 'ux-ui-craft-specialist', channel: 'review-feedback', description: 'Revisión y pulido de craft visual con skill impeccable' },
        { fromAgentId: 'ux-ui-craft-specialist', toAgentId: 'contract-migration-worker', channel: 'file-pointer', description: 'Envío de HTML/CSS curado para transformación contractual Enyo' },
        { fromAgentId: 'contract-migration-worker', toAgentId: 'gates-quality-auditor', channel: 'file-pointer', description: 'Entrega de widget-configs y theme.json para validación' },
        { fromAgentId: 'gates-quality-auditor', toAgentId: 'pipeline-orchestrator', channel: 'event', description: 'Reporte de veredicto de gates deterministas (incluyendo validate-delivery-documents y composition-topology) en PostgreSQL' },
        { fromAgentId: 'pipeline-orchestrator', toAgentId: 'delivery-e2e-verifier', channel: 'delegation', description: 'Asignación de Etapa 5 (stage5-deliver, MinIO, Core Import y verificación Canvas/E2E)' },
        { fromAgentId: 'delivery-e2e-verifier', toAgentId: 'pipeline-orchestrator', channel: 'review-feedback', description: 'Resultados de gate canvas-fidelity-desktop (13), gate canvas-fidelity-mobile (4), gate maker-e2e (22) y remediation[] para STOP 3' }
      ],
      workflow_steps: [
        { step: 1, title: 'Etapa 0 — Intake & Discovery', description: 'Descarga del template HTML comercial, preflight de elegibilidad, catalogación y triage inicial.', responsible_agent_id: 'intake-curator' },
        { step: 2, title: 'Etapa 1 — Curación Canónica (STOP 1)', description: 'Namespacing de selectores t-<slug>--*, norma RECURE-001, capas decorativas y aprobación STOP 1 en PostgreSQL.', responsible_agent_id: 'intake-curator' },
        { step: 3, title: 'Etapa 2 — Extensión y Variación (STOP 2)', description: 'Ejecución de extend prepare/bootstrap, generación paralela con family-bundle.brief.hbs, extend reorder / extend finalize y validación de Suite 21/21 para STOP 2.', responsible_agent_id: 'extension-curator' },
        { step: 4, title: 'Auditoría Craft & UI (Impeccable)', description: 'Dirección de arte, accesibilidad WCAG, armonía y craft visual con la skill impeccable antes del cierre de código.', responsible_agent_id: 'ux-ui-craft-specialist' },
        { step: 5, title: 'Etapa 3 — Migración y Contratos Enyo', description: 'Transformación determinista de HTML a components de widgets Enyo bajo @tfg-edwin/template-contracts (canonical-repeater-reconcile, presentationVariants, itemSlots anidados) y validación con composition-topology.', responsible_agent_id: 'contract-migration-worker' },
        { step: 6, title: 'Etapa 4 — Gates Deterministas en PG', description: 'Verificación exhaustiva de higiene, pares, orden, validate-delivery-documents y composition-topology, con persistencia inmutable en harness_flow.harness_gates.', responsible_agent_id: 'gates-quality-auditor' },
        { step: 7, title: 'Etapa 5 — Delivery SemVer y E2E Canvas (STOP 3)', description: 'Ejecución de stage5-deliver (MinIO + Core Import), gate canvas-fidelity-desktop (13), gate canvas-fidelity-mobile (4), gate maker-e2e (22, incluyendo 390x844 + contract-slot-editability round-trip) y remediation[] para STOP 3.', responsible_agent_id: 'delivery-e2e-verifier' }
      ]
    };
  }
}
