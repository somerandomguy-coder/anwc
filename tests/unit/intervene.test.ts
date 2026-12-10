import { describe, expect, test } from 'vitest';
import { interventionSchema, trialSchema } from '../../packages/protocol/src/intervene.js';
import { findingsEqual, measurementsEqual, observationFromNodes, observationsEqual } from '../../packages/cli/src/intervene.js';
import type { RawCapture } from '../../packages/protocol/src/index.js';
import { validRawCaptureFixture } from '../../packages/protocol/test/fixtures.js';

function captureWithFindings(): RawCapture {
  const capture = JSON.parse(JSON.stringify(validRawCaptureFixture)) as RawCapture;
  const card = capture.nodes.find((node) => node.nodeId === 'n-card-1')!;
  card.clip = {
    status: 'known', method: 'fixture', limitations: [],
    value: { intersection: { x: 8, y: 40, width: 60, height: 40 }, boxFraction: 0.5, ancestors: [{ nodeId: 'n-root', axes: 'x', box: { x: 0, y: 0, width: 60, height: 80 } }] }
  };
  return capture;
}

describe('intervention protocol', () => {
  test('accepts each intervention kind', () => {
    expect(interventionSchema.parse({ kind: 'declaration-off', nodeId: 'n1', property: 'overflow', selector: '.x', styleSheetId: 'ss' })).toBeTruthy();
    expect(interventionSchema.parse({ kind: 'class-off', siteId: 's_a', className: 'pad' })).toBeTruthy();
    expect(interventionSchema.parse({ kind: 'style-set', nodeId: 'n1', declarations: { width: '10px' } })).toBeTruthy();
    expect(interventionSchema.parse({ kind: 'text-set', nodeId: 'n1', text: 'hi' })).toBeTruthy();
    expect(interventionSchema.parse({ kind: 'clone-instances', siteId: 's_a', count: 2 })).toBeTruthy();
  });
});

describe('observation helpers', () => {
  test('observationFromNodes keeps findings scoped to returned nodes', () => {
    const capture = captureWithFindings();
    const nodes = capture.nodes.slice(0, 2);
    const observation = observationFromNodes(capture, nodes);
    expect(observation.nodes).toEqual(nodes);
    for (const finding of observation.findings) expect(nodes.some((node) => node.nodeId === finding.nodeId)).toBe(true);
  });

  test('measurementsEqual and findingsEqual detect drift', () => {
    const capture = captureWithFindings();
    const nodes = capture.nodes.slice(0, 1);
  const left = observationFromNodes(capture, nodes);
    const right = observationFromNodes(capture, nodes);
    expect(observationsEqual(left, right)).toBe(true);
    const shifted = { ...left, nodes: [{ ...nodes[0]!, label: `${nodes[0]!.label}x` }] };
    expect(measurementsEqual(left.nodes, shifted.nodes)).toBe(false);
    expect(findingsEqual(left.findings, right.findings)).toBe(true);
  });

  test('trial schema accepts a measured style-set trial shape', () => {
    const capture = captureWithFindings();
    const observation = observationFromNodes(capture, capture.nodes.slice(0, 1));
    const trial = trialSchema.parse({
      schemaVersion: '0.1',
      intervention: { kind: 'style-set', nodeId: observation.nodes[0]!.nodeId, declarations: { width: '1px' } },
      nodeIds: [observation.nodes[0]!.nodeId],
      before: observation,
      after: observation,
      restored: observation,
      restoreVerified: true,
      disturbed: false,
      status: 'measured',
      timingsMs: { before: 1, apply: 1, after: 1, restore: 1, verify: 1, total: 5 },
      limitations: []
    });
    expect(trial.status).toBe('measured');
  });
});