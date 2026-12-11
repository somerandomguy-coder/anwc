import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import { clipCause, renderBlameCase } from '../property/blame-cases.js';
import { runs } from '../property/config.js';

describe('blame corpus generator', () => {
  test('renders one property per line and a corpus marker', () => {
      const [value] = fc.sample(clipCause, { numRuns: 1, seed: 20261130 });
    expect(value).toBeDefined();
    const generated = renderBlameCase(7, value!);
    expect(generated.css).toContain('/* corpus-7 */');
    expect(generated.css).not.toMatch(/white-space:[^;]+;.*overflow:/);
    expect(generated.decoyLines.length).toBeGreaterThan(0);
  });

  test('sample size meets the V1 minimum', () => {
    expect(runs(50)).toBeGreaterThanOrEqual(50);
  });
});