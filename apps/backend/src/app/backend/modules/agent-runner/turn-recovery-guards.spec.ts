import {
  buildPassiveInspectionRecoveryNudge,
  buildPrematureClosureNudge,
  evaluatePrematureRootClosure,
} from './turn-recovery-guards.js';

describe('turn-recovery-guards', () => {
  it('blocks premature root closure when CHIEF reports FAIL without delegating', () => {
    const verdict = evaluatePrematureRootClosure({
      agentRole: 'CHIEF',
      delegatedThisRun: false,
      responseText: 'Estado: 17/20 PASS. Fallos identificados: ❌ check-a FAIL.',
      alreadyRecovered: false,
      stopped: false,
      hasError: false,
    });
    expect(verdict.shouldNudge).toBe(true);
    expect(verdict.matchedSignals).toEqual(
      expect.arrayContaining(['fail_marker', 'partial_pass_ratio(17/20)']),
    );
  });

  it('allows normal closure when CHIEF reports full pass (20/20 PASS)', () => {
    const verdict = evaluatePrematureRootClosure({
      agentRole: 'CHIEF',
      delegatedThisRun: false,
      responseText: 'Verificación completada: 20/20 PASS. Todo verificado y listo.',
      alreadyRecovered: false,
      stopped: false,
      hasError: false,
    });
    expect(verdict.shouldNudge).toBe(false);
  });

  it('allows explicit escalation when CHIEF declares an irrecoverable block', () => {
    const verdict = evaluatePrematureRootClosure({
      agentRole: 'CHIEF',
      delegatedThisRun: false,
      responseText: 'Se detectó FAIL en la conexión externa. Es un bloqueo irrecuperable que requiere intervención humana.',
      alreadyRecovered: false,
      stopped: false,
      hasError: false,
    });
    expect(verdict.shouldNudge).toBe(false);
  });

  it('never triggers for non-CHIEF agents or when delegation already occurred', () => {
    expect(
      evaluatePrematureRootClosure({
        agentRole: 'WORKER',
        delegatedThisRun: false,
        responseText: '❌ FAIL en test',
        alreadyRecovered: false,
        stopped: false,
        hasError: false,
      }).shouldNudge,
    ).toBe(false);

    expect(
      evaluatePrematureRootClosure({
        agentRole: 'CHIEF',
        delegatedThisRun: true,
        responseText: '❌ FAIL detectado, delegando remediación.',
        alreadyRecovered: false,
        stopped: false,
        hasError: false,
      }).shouldNudge,
    ).toBe(false);
  });

  it('never triggers twice after alreadyRecovered is true', () => {
    const verdict = evaluatePrematureRootClosure({
      agentRole: 'CHIEF',
      delegatedThisRun: false,
      responseText: '❌ FAIL persistente',
      alreadyRecovered: true,
      stopped: false,
      hasError: false,
    });
    expect(verdict.shouldNudge).toBe(false);
  });

  it('builds actionable recovery nudges', () => {
    expect(buildPrematureClosureNudge(['fail_marker'])).toContain('cierre prematuro bloqueado');
    expect(buildPassiveInspectionRecoveryNudge()).toContain('límite de inspección pasiva');
  });
});
