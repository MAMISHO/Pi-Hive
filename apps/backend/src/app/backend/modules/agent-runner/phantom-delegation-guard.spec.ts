import { isPhantomDelegationNarration, isPhantomActionNarration } from './phantom-delegation-guard.js';

describe('isPhantomDelegationNarration', () => {
  it('returns true for CHIEF with 0 tool calls narrating a delegation', () => {
    expect(
      isPhantomDelegationNarration({
        role: 'CHIEF',
        toolCallsTotal: 0,
        finalText: 'Delegado (async) a Transformador para aplicar los cambios.',
        alreadyNudged: false,
      }),
    ).toBe(true);
  });

  it('returns false when toolCallsTotal > 0', () => {
    expect(
      isPhantomDelegationNarration({
        role: 'CHIEF',
        toolCallsTotal: 1,
        finalText: 'Delegado (async) a Transformador.',
        alreadyNudged: false,
      }),
    ).toBe(false);
  });

  it('returns false when alreadyNudged is true', () => {
    expect(
      isPhantomDelegationNarration({
        role: 'CHIEF',
        toolCallsTotal: 0,
        finalText: 'Delegado (async) a Transformador.',
        alreadyNudged: true,
      }),
    ).toBe(false);
  });

  it('returns false for a worker (non-chief / non-orchestrator)', () => {
    expect(
      isPhantomDelegationNarration({
        role: 'WORKER',
        profile: 'CODER',
        toolCallsTotal: 0,
        finalText: 'Delegado (async) a Transformador.',
        alreadyNudged: false,
      }),
    ).toBe(false);
  });

  it('returns false when terminal exclusion marker is present', () => {
    expect(
      isPhantomDelegationNarration({
        profile: 'ORCHESTRATOR',
        toolCallsTotal: 0,
        finalText: 'STOP 3: Delegado pendiente de revisión humana.',
        alreadyNudged: false,
      }),
    ).toBe(false);
  });
});

describe('isPhantomActionNarration', () => {
  it('detects WORKER narrating future action with 0 tool calls', () => {
    expect(
      isPhantomActionNarration({
        role: 'WORKER',
        toolCallsTotal: 0,
        finalText: 'Voy a ejecutar los pasos de Etapa 2a. Primero consulto memoria...',
        alreadyNudged: false,
      }),
    ).toBe(true);
    expect(
      isPhantomActionNarration({
        role: 'WORKER',
        toolCallsTotal: 0,
        finalText: 'Let me check the files first.',
        alreadyNudged: false,
      }),
    ).toBe(true);
  });

  it('does not nudge WORKER returning final PASS/REJECTED/BLOCKED or question without tools', () => {
    expect(
      isPhantomActionNarration({
        role: 'WORKER',
        toolCallsTotal: 0,
        finalText: 'PASS: verificación completada sin errores.',
        alreadyNudged: false,
      }),
    ).toBe(false);
    expect(
      isPhantomActionNarration({
        role: 'WORKER',
        toolCallsTotal: 0,
        finalText: '¿Confirmas si procedo?',
        alreadyNudged: false,
      }),
    ).toBe(false);
  });

  it('nudges CHIEF with toolCallsTotal > 0 and delegatedThisRun = false when narrating future intent', () => {
    expect(
      isPhantomActionNarration({
        role: 'CHIEF',
        toolCallsTotal: 1,
        delegatedThisRun: false,
        finalText: 'Voy a iniciar la migración del template miniport-h5u. Primero necesito verificar el estado actual del workspace y...',
        alreadyNudged: false,
      }),
    ).toBe(true);
    expect(
      isPhantomActionNarration({
        role: 'CHIEF',
        toolCallsTotal: 1,
        delegatedThisRun: true,
        finalText: 'Voy a iniciar la migración del template miniport-h5u.',
        alreadyNudged: false,
      }),
    ).toBe(false);
  });
});
