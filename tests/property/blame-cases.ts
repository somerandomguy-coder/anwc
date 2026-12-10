import fc from 'fast-check';

/** One generated clipping card for the blame oracle corpus. */
export type BlameGeneratedCase = {
  marker: string;
  viewport: { width: number; height: number };
  grid: boolean;
  cssPath: string;
  css: string;
  /** Line numbers of declarations that should not affect CLIPPED_BY_ANCESTOR when removed alone. */
  decoyLines: number[];
};

export const clipCause = fc.record({
  shellMax: fc.integer({ min: 72, max: 92 }),
  overflow: fc.constantFrom('hidden', 'clip'),
  padding: fc.integer({ min: 8, max: 16 }),
  nowrap: fc.constant(true),
  minHeight: fc.constantFrom(0, 32),
  minWidth: fc.constantFrom(96, 104, 112),
  width: fc.constantFrom('auto', '100%', '112px'),
  grid: fc.constant(false),
  gridCols: fc.constantFrom('1fr 40px', 'minmax(0,1fr) 48px')
});

function lineBody(property: string, value: string): string {
  return `  ${property}: ${value};`;
}

export function renderBlameCase(index: number, value: typeof clipCause extends fc.Arbitrary<infer T> ? T : never): BlameGeneratedCase {
  const marker = `corpus-${index}`;
  const lines: string[] = [`/* ${marker} */`, '.shell {', lineBody('max-width', `${value.shellMax}px`), lineBody('overflow', value.overflow), lineBody('padding', `${value.padding}px`), '  border-radius: 8px;', '  background: #fff;', '}', ''];
  const shellRuleEnd = lines.length;
  if (value.grid) {
    lines.push('.shell.grid {', lineBody('display', 'grid'), lineBody('grid-template-columns', value.gridCols), '}');
    lines.push('');
  }
  lines.push('.cta {');
  if (value.nowrap) lines.push(lineBody('white-space', 'nowrap'));
  if (value.minHeight > 0) lines.push(lineBody('min-height', `${value.minHeight}px`));
  if (value.minWidth > 0) lines.push(lineBody('min-width', `${value.minWidth}px`));
  lines.push(lineBody('width', value.width));
  lines.push('  padding: 8px 10px;', '  border: 0;', '  font: inherit;', '}');
  lines.push('');
  const decoyLine = lines.length + 1;
  lines.push('.decoy {', '  color: #224466;', '}');
  const css = `${lines.join('\n')}\n`;
  const decoyLines = [decoyLine + 1];
  void shellRuleEnd;
  return {
    marker,
    viewport: { width: 200, height: 700 },
    grid: value.grid,
    cssPath: 'tests/fixtures/blame-corpus/src/case.css',
    css,
    decoyLines
  };
}

/** Two causes that are each necessary but neither alone is decisive (pairs mode). */
export function pairsRedundantCase(): BlameGeneratedCase {
  const css = `/* corpus-pairs */
.shell {
  max-width: 88px;
  padding: 6px;
  border-radius: 8px;
  background: #fff;
}
.mid {
  overflow: hidden;
  max-width: 100%;
}
.cta {
  white-space: nowrap;
  display: inline-block;
  min-width: 104px;
  padding: 6px 8px;
  border: 0;
  font: inherit;
}
.decoy {
  color: #224466;
}
`;
  return {
    marker: 'corpus-pairs',
    viewport: { width: 240, height: 700 },
    grid: false,
    cssPath: 'tests/fixtures/blame-corpus/src/case.css',
    css,
    decoyLines: [15]
  };
}