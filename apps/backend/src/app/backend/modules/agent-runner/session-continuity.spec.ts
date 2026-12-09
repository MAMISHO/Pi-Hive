import { buildSessionContinuityPrefix } from './session-continuity.js';

describe('buildSessionContinuityPrefix', () => {
  it('injects compact context on fresh session after HOLD + "continúa"', () => {
    const out = buildSessionContinuityPrefix({
      isFreshSession: true,
      currentPrompt: 'continúa',
      recentTasks: [
        {
          id: 179,
          status: 'HOLD',
          payload: 'Ejecuta la auditoría de STOP 1',
          response: 'stream_stalled tras revisar curation.css',
        },
      ],
    });
    expect(out).toContain('[CONTEXTO PREVIO DE SESIÓN]');
    expect(out).toContain('#179 (HOLD)');
    expect(out).toContain('stream_stalled tras revisar curation.css');
  });

  it('returns empty string when session is reused (isFreshSession = false)', () => {
    const out = buildSessionContinuityPrefix({
      isFreshSession: false,
      currentPrompt: 'continúa',
      recentTasks: [{ id: 179, status: 'HOLD', payload: 'foo', response: 'bar' }],
    });
    expect(out).toBe('');
  });

  it('returns empty string when there are no recent tasks', () => {
    const out = buildSessionContinuityPrefix({
      isFreshSession: true,
      currentPrompt: 'continúa',
      recentTasks: [],
    });
    expect(out).toBe('');
  });

  it('enforces strict maxChars limit and at most 2 tasks', () => {
    const longText = 'A'.repeat(2000);
    const out = buildSessionContinuityPrefix({
      isFreshSession: true,
      currentPrompt: 'sigue',
      recentTasks: [
        { id: 1, status: 'HOLD', payload: longText, response: longText },
        { id: 2, status: 'COMPLETED', payload: longText, response: longText },
        { id: 3, status: 'COMPLETED', payload: 'should not appear', response: 'nope' },
      ],
      maxChars: 500,
    });
    expect(out.length).toBeLessThanOrEqual(502);
    expect(out).not.toContain('#3');
  });

  it('prioritizes sessionSummary when present and works without recentTasks', () => {
    const out = buildSessionContinuityPrefix({
      isFreshSession: true,
      currentPrompt: 'continúa',
      recentTasks: [],
      sessionSummary: 'Migración aerial-h5u en STOP 2 con curation.css validado.',
    });
    expect(out).toContain('[CONTEXTO PREVIO DE SESIÓN]');
    expect(out).toContain('Resumen previo: Migración aerial-h5u en STOP 2');
  });

  it('skips trivial resume/STOPPED/Model-not-found tasks and picks meaningful context', () => {
    const out = buildSessionContinuityPrefix({
      isFreshSession: true,
      currentPrompt: 'continúa',
      recentTasks: [
        { id: 160, status: 'STOPPED', payload: 'algo', response: 'Solicitud detenida por intervención del usuario' },
        { id: 159, status: 'HOLD', payload: 'continúa', response: "Model 'foo/bar' not found" },
        { id: 158, status: 'HOLD', payload: 'Tarea real de auditoría STOP 2', response: 'Faltó validar 1920x1080' },
      ],
    });
    expect(out).not.toContain('#160');
    expect(out).not.toContain('#159');
    expect(out).toContain('#158 (HOLD)');
    expect(out).toContain('Tarea real de auditoría STOP 2');
  });
});
