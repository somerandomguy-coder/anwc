import { describe, expect, test } from 'vitest';
import type { CDPSession, Page } from 'playwright';
import { TrialRunner, type InterventionSession } from '../../packages/cli/src/intervene.js';
import { validRawCaptureFixture } from '../../packages/protocol/test/fixtures.js';

describe('intervene restore chain', () => {
  test('later trials are unknown once the restore chain broke', async () => {
    const baseline = validRawCaptureFixture;
    const session = {
      page: { evaluate: async () => undefined } as unknown as Page,
      cdp: {} as CDPSession,
      rollback: { styles: [], classes: [], text: [], clones: [], declarations: [] }
    } satisfies InterventionSession;
    const runner = new TrialRunner(session.page, baseline, session);
    const nodeId = baseline.nodes[0]!.nodeId;
    (runner as TrialRunner & { restoreChainBroken: boolean }).restoreChainBroken = true;
    const trial = await runner.run([nodeId], { kind: 'style-set', nodeId, declarations: { width: '1px' } });
    expect(trial.status).toBe('unknown');
    expect(trial.restoreVerified).toBeNull();
    expect(trial.limitations[0]).toContain('restore');
  });
});