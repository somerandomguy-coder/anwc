import { expect, test } from '@playwright/test';
import { parseTryArguments, tryExitCode, tryUrl } from '../../packages/cli/src/try.js';
import { tryResultSchema } from '../../packages/protocol/src/index.js';
import { labOrigin } from './ports.ts';

const url = `${labOrigin()}/?case=band-clip`;

test.describe('anwc try', () => {
  test('band-clip fixes: nowrap vs overflow visible', async () => {
    test.setTimeout(240_000);
    const nowrap = tryResultSchema.parse(await tryUrl(parseTryArguments([
      'try', url,
      '--edit', 'css:"examples/tools-lab/src/styles.css:28 white-space: normal"',
      '--from', '480', '--to', '1100'
    ])));
    expect(nowrap.summary.restoreProven).toBe(true);
    expect(nowrap.summary.evidenceComplete).toBe(true);
    expect(tryExitCode(nowrap)).toBe(0);
    expect(nowrap.resolved.some((entry) => entry.code === 'CLIPPED_BY_ANCESTOR')).toBe(true);
    expect(nowrap.introduced).toEqual([]);

    const overflow = tryResultSchema.parse(await tryUrl(parseTryArguments([
      'try', url,
      '--edit', 'css:"examples/tools-lab/src/styles.css:27 overflow: visible"',
      '--from', '480', '--to', '1100'
    ])));
    expect(overflow.summary.restoreProven).toBe(true);
    expect(overflow.resolved.some((entry) => entry.code === 'CLIPPED_BY_ANCESTOR')).toBe(true);
    expect(overflow.introduced.some((entry) => entry.code === 'HORIZONTAL_OVERFLOW')).toBe(true);
  });
});