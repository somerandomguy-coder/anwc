import { describe, expect, test } from 'vitest';
import { interventionSchema, trialSchema } from '../../packages/protocol/src/intervene.js';
import { findingsEqual, measurementsEqual, observationFromNodes, observationsEqual, restoreMatches } from '../../packages/cli/src/intervene.js';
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
describe('restoreMatches (live pages, V5 solar run)', () => {
  const observation = () => observationFromNodes(captureWithFindings(), captureWithFindings().nodes.slice(0, 2));

  test('a live label change on an untouched node does not fail restore; a moved box does', () => {
    const before = observation();
    const ticked = { ...before, nodes: before.nodes.map((node, index) => index === 0 ? { ...node, label: `${node.label} $0.3046` } : node) };
    expect(restoreMatches(before, ticked)).toBe(true);
    expect(observationsEqual(before, ticked)).toBe(false);
    const moved = { ...before, nodes: before.nodes.map((node, index) => index === 0 && node.box ? { ...node, box: { ...node.box, x: node.box.x + 3 } } : node) };
    expect(restoreMatches(before, moved)).toBe(false);
  });

  test('the node a text-set changed must get its label back, and findings must match by code and node', () => {
    const before = observation();
    const target = before.nodes[0]!;
    const relabelled = { ...before, nodes: before.nodes.map((node, index) => index === 0 ? { ...node, label: 'changed' } : node) };
    expect(restoreMatches(before, relabelled, { kind: 'text-set', nodeId: target.nodeId, text: 'x' })).toBe(false);
    expect(restoreMatches(before, { ...before, findings: [] })).toBe(before.findings.length === 0);
  });
});
