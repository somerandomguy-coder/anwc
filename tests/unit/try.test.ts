import { describe, expect, test } from 'vitest';
import { formatTryText, parseTryArguments, parseTryEdit, tryExitCode } from '../../packages/cli/src/try.js';
import { compareTryFindings, mergeWidthIntervals, subtractWidthIntervals } from '../../packages/cli/src/sweep-range.js';
import { tryResultSchema, type ExplainElement, type SweepFinding } from '../../packages/protocol/src/index.js';

function target(key: string): ExplainElement {
  return { nodeId: `n_${key}`, tag: 'button', selector: `button[data-anwc-key="${key}"]`, label: `Start the annual ${key} plan`, source: { siteId: 's1', file: 'examples/tools-lab/src/main.tsx', line: 27, column: 7, tag: 'button' } };
}

function finding(key: string, code: string, ranges: Array<[number, number]>): SweepFinding {
  return {
    key: `${code}|node:n_${key}`,
    code,
    severity: 'error',
    target: target(key),
    ranges: ranges.map(([from, to]) => ({
      from, to,
      start: { width: from, outside: from - 1, exact: true, breakpoint: null },
      end: { width: to, outside: to + 1, exact: true, breakpoint: null }
    })),
    presentAt: 1,
    worst: null,
    message: code
  };
}

describe('parseTryEdit', () => {
  test('accepts the documented edit forms', () => {
    expect(parseTryEdit('css:"examples/tools-lab/src/styles.css:28 white-space: normal"').kind).toBe('css');
    expect(parseTryEdit('css-off:examples/tools-lab/src/styles.css:28').kind).toBe('css-off');
    expect(parseTryEdit('add-css:".tier button { min-width: 0 }"').kind).toBe('add-css');
    expect(parseTryEdit('class-off:examples/tools-lab/src/main.tsx:26 tier').kind).toBe('class-off');
    expect(parseTryEdit('class-on:examples/tools-lab/src/main.tsx:26 truncate').kind).toBe('class-on');
  });
});

describe('parseTryArguments', () => {
  test('requires an edit or --before', () => {
    expect(() => parseTryArguments(['try', 'http://127.0.0.1:4178/'])).toThrow(/at least one --edit/);
    const parsed = parseTryArguments(['try', 'http://127.0.0.1:4178/', '--edit', 'css-off:examples/tools-lab/src/styles.css:28', '--from', '640', '--to', '800']);
    expect(parsed.from).toBe(640);
    expect(parsed.edits).toHaveLength(1);
  });
});

describe('compareTryFindings', () => {
  test('resolved, introduced and unchanged ranges partition widths', () => {
    const before = [finding('team', 'CLIPPED_BY_ANCESTOR', [[641, 797]]), finding('note', 'TEXT_CLIPPED', [[320, 359]])];
    const after = [finding('note', 'TEXT_CLIPPED', [[320, 359]])];
    const { resolved, introduced, unchanged } = compareTryFindings(before, after);
    expect(introduced).toEqual([]);
    expect(unchanged.map((entry) => entry.code)).toEqual(['TEXT_CLIPPED']);
    expect(resolved[0]!.ranges).toEqual([{ from: 641, to: 797 }]);
    expect(mergeWidthIntervals(subtractWidthIntervals([{ from: 641, to: 797 }], []))).toEqual([{ from: 641, to: 797 }]);
  });
});

describe('formatTryText and exit code', () => {
  test('text shape and exit 3 when restore is not proven', () => {
    const result = tryResultSchema.parse({
      schemaVersion: '0.1', kind: 'try', url: 'http://127.0.0.1:4178/?case=band-clip', height: 900, range: { from: 320, to: 1920 }, step: 16,
      mode: 'predict', edits: [{ raw: 'css:"examples/tools-lab/src/styles.css:28 white-space: normal"', kind: 'css' }], beforeFile: null,
      measuredWidths: [641, 797], unsettledWidths: [], incompleteWidths: [],
      resolved: [{ key: 'CLIPPED_BY_ANCESTOR|node:n_team', code: 'CLIPPED_BY_ANCESTOR', severity: 'error', target: target('team'), ranges: [{ from: 641, to: 797 }], message: 'clip' }],
      introduced: [], unchanged: [], moved: [],
      summary: { resolved: 1, introduced: 0, unchanged: 0, movedElements: 0, evidenceComplete: false, restoreProven: false },
      limitations: [], timingsMs: { total: 10, perCaptureMean: 2 }
    });
    const text = formatTryText(result);
    expect(text).toContain('try  css:');
    expect(text).toContain('resolved  CLIPPED_BY_ANCESTOR');
    expect(tryExitCode(result)).toBe(3);
    result.summary.evidenceComplete = true;
    result.summary.restoreProven = true;
    expect(tryExitCode(result)).toBe(0);
  });
});