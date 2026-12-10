import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { measurementsEqual, observationsEqual } from '../../packages/cli/src/intervene.js';
import type { Measurement } from '../../packages/protocol/src/index.js';
import { validRawCaptureFixture } from '../../packages/protocol/test/fixtures.js';

function cloneMeasurement(node: Measurement, label: string): Measurement {
  return { ...structuredClone(node), label };
}

describe('intervene property', () => {
  test('observationsEqual agrees with identical restored measurements on fixture nodes', () => {
    const capture = structuredClone(validRawCaptureFixture);
    const nodes = capture.nodes.slice(0, 3);
    fc.assert(fc.property(fc.array(fc.string({ maxLength: 20 }), { minLength: 3, maxLength: 3 }), (labels) => {
      const before = nodes;
      const perturbed = nodes.map((node, index) => cloneMeasurement(node, labels[index]!));
      const restored = nodes;
      expect(measurementsEqual(before, restored)).toBe(true);
      expect(measurementsEqual(perturbed, restored)).toBe(false);
      expect(observationsEqual({ nodes: before, findings: [] }, { nodes: restored, findings: [] })).toBe(true);
    }));
  });
});