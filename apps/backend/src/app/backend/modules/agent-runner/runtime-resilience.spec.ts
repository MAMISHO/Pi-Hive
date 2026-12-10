import {
  TurnProgressTracker,
  isToolBudgetExhaustionReason,
  buildDelegationResultBlock,
  composeDelegationCallbackBody,
  withEvidenceReadPath,
  isReadOnlyEphemeralTask,
  countConsecutiveReadOnlyEphemerals,
  buildReadOnlyChainWarning,
  parseQuotaError,
  computeQuotaRequeueDelayMs,
  buildQuotaRetryMessage,
  MAX_QUOTA_REQUEUE_ATTEMPTS,
} from './runtime-resilience.js';
import { validateToolSandbox } from './sandbox-guard.js';
import { DEFAULT_EPHEMERAL_DISCIPLINE } from './ephemeral-worker.js';

describe('runtime-resilience', () => {
  describe('1. TurnProgressTracker & budget exhaustion checkpoint', () => {
    it('tracks tool calls, files written, last error, and builds a compact structured checkpoint', () => {
      const tracker = new TurnProgressTracker(5);
      tracker.onStart('read', { path: 'src/a.ts' }, 'c1');
      tracker.onEnd('read', false, 'ok', 'c1');
      tracker.onStart('edit', { path: 'src/a.ts' }, 'c2');
      tracker.onEnd('edit', false, 'updated', 'c2');
      tracker.onStart('bash', { command: 'npm test' }, 'c3');
      tracker.onEnd('bash', true, 'AssertionError: expected 1 to be 2', 'c3');

      const cp = tracker.buildCheckpoint('Presupuesto de herramientas agotado (25/25)', 25, 25);
      expect(cp).toContain('[CHECKPOINT | status=PARTIAL | code=tool_budget_exhausted | calls=25/25 | ok=2 | err=1]');
      expect(cp).toContain('files_written: src/a.ts');
      expect(cp).toContain('last_error: bash: AssertionError: expected 1 to be 2');
      expect(cp).toContain('- read src/a.ts → ok');
      expect(cp).toContain('- edit src/a.ts → ok');
      expect(cp).toContain('- bash npm test → err');
      expect(cp).toContain('next_action:');
    });

    it('detects tool budget exhaustion reasons', () => {
      expect(isToolBudgetExhaustionReason('Presupuesto de herramientas agotado (25/25)')).toBe(true);
      expect(isToolBudgetExhaustionReason('network timeout')).toBe(false);
    });
  });

  describe('2. Structured delegation result block & evidence read path', () => {
    it('prepends intact [RESULT BLOCK] ahead of bounded summary when evidence file exists', () => {
      const longBody = 'Edited src/foo.ts and src/bar.ts.\n' + 'x'.repeat(5000);
      const composed = composeDelegationCallbackBody(longBody, {
        evidencePath: '/ws/.pi-hive/evidence/task-42.md',
        sha256: 'abcdef1234567890',
        summaryLimit: 200,
        extraArtifacts: ['src/extra.ts'],
      });
      expect(composed).toContain('[RESULT BLOCK]');
      expect(composed).toContain('status: COMPLETED');
      expect(composed).toContain('artifacts: src/extra.ts, src/foo.ts, src/bar.ts');
      expect(composed).toContain('evidence: /ws/.pi-hive/evidence/task-42.md');
      expect(composed).toContain('[/RESULT BLOCK]');
      expect(composed).toContain('[EVIDENCIA COMPLETA: /ws/.pi-hive/evidence/task-42.md (sha256=abcdef123456...)]');
    });

    it('builds FAILED / PARTIAL result block with literal error', () => {
      const block = buildDelegationResultBlock({
        status: 'FAILED',
        errorCode: 'prompt_failed',
        errorMessage: 'EACCES: permission denied',
        artifacts: ['out/a.json'],
      });
      expect(block).toContain('status: FAILED');
      expect(block).toContain('error: prompt_failed — EACCES: permission denied');
      expect(block).toContain('artifacts: out/a.json');
    });

    it('adds workspace .pi-hive/evidence to allowed_paths so sandbox allows reading evidence files', () => {
      const cwd = '/tmp/ws';
      const paths = withEvidenceReadPath(['/tmp/ws/src'], cwd);
      expect(paths).toContain('/tmp/ws/.pi-hive/evidence');
      const check = validateToolSandbox(
        { path: '/tmp/ws/.pi-hive/evidence/task-99.md' },
        'allowed_paths',
        paths,
      );
      expect(check.allowed).toBe(true);
    });

    it('preserves empty allowed_paths (unrestricted) semantics', () => {
      expect(withEvidenceReadPath([], '/tmp/ws')).toEqual([]);
      expect(withEvidenceReadPath(null, '/tmp/ws')).toEqual([]);
    });
  });

  describe('3. Read-only ephemeral chain detection', () => {
    it('counts trailing consecutive read-only ephemeral spawns and emits warning above threshold (>2)', () => {
      const tasks = [
        { id: 10, sender_agent_id: 'orch', receiver_agent_id: 'ephemeral-1', root_task_id: 1, allowed_tools: ['read', 'grep'] },
        { id: 11, sender_agent_id: 'orch', receiver_agent_id: 'ephemeral-2', root_task_id: 1, payload: 'Lee la evidencia del fallo anterior' },
        { id: 12, sender_agent_id: 'orch', receiver_agent_id: 'ephemeral-3', root_task_id: 1, payload: 'Inspect the tail of the log' },
      ];
      expect(isReadOnlyEphemeralTask(tasks[0])).toBe(true);
      expect(isReadOnlyEphemeralTask(tasks[1])).toBe(true);
      expect(countConsecutiveReadOnlyEphemerals(tasks, 'orch', 1)).toBe(3);
      const warn = buildReadOnlyChainWarning(3);
      expect(warn).toContain('[AVISO CADENA DE LECTURA]');
      expect(warn).toContain('3 efímeros consecutivos');
      expect(buildReadOnlyChainWarning(2)).toBeNull();
    });

    it('resets streak when a non-read-only task occurs', () => {
      const tasks = [
        { id: 10, sender_agent_id: 'orch', receiver_agent_id: 'ephemeral-1', root_task_id: 1, allowed_tools: ['read'] },
        { id: 11, sender_agent_id: 'orch', receiver_agent_id: 'ephemeral-2', root_task_id: 1, allowed_tools: ['read', 'edit'] },
        { id: 12, sender_agent_id: 'orch', receiver_agent_id: 'ephemeral-3', root_task_id: 1, allowed_tools: ['read'] },
      ];
      expect(countConsecutiveReadOnlyEphemerals(tasks, 'orch', 1)).toBe(1);
    });
  });

  describe('4. Quota / rate-limit resilience', () => {
    it('parses quota exceeded error with ISO reset timestamp and computes delay', () => {
      const now = new Date('2026-12-10T12:00:00.000Z');
      const info = parseQuotaError('Provider quota exceeded. Resets at 2026-12-10T12:10:00.000Z', now);
      expect(info.isQuota).toBe(true);
      expect(info.resetAt?.toISOString()).toBe('2026-12-10T12:10:00.000Z');
      expect(info.retryAfterMs).toBe(600_000);
      expect(computeQuotaRequeueDelayMs(info, 0, { marginMs: 15_000 })).toBe(615_000);
    });

    it('falls back to exponential backoff when no reset time is present', () => {
      const info = parseQuotaError('HTTP 429 Too Many Requests');
      expect(info.isQuota).toBe(true);
      expect(info.resetAt).toBeNull();
      expect(computeQuotaRequeueDelayMs(info, 0, { baseMs: 60_000 })).toBe(60_000);
      expect(computeQuotaRequeueDelayMs(info, 2, { baseMs: 60_000 })).toBe(240_000);
    });

    it('builds a clear retryable message without triggering parent escalation', () => {
      const info = parseQuotaError('rate limit reached, retry after 30s');
      const msg = buildQuotaRetryMessage(info, 45_000, 0);
      expect(msg).toContain(`attempt=1/${MAX_QUOTA_REQUEUE_ATTEMPTS}`);
      expect(msg).toContain('RETRYABLE');
    });

    it('ignores non-quota errors', () => {
      expect(parseQuotaError('SyntaxError: unexpected token').isQuota).toBe(false);
    });
  });

  describe('5. Ephemeral discipline includes CERO SCRIPTS AD-HOC', () => {
    it('includes the static CERO SCRIPTS AD-HOC rule in DEFAULT_EPHEMERAL_DISCIPLINE', () => {
      expect(DEFAULT_EPHEMERAL_DISCIPLINE).toContain('CERO SCRIPTS AD-HOC');
    });
  });
});
