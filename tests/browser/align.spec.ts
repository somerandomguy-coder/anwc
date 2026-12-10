import { expect, test } from '@playwright/test';
import { alignExitCode, alignUrl, formatAlignText, parseAlignArguments } from '../../packages/cli/src/align.js';
import { alignResultSchema } from '../../packages/protocol/src/index.js';
import { labOrigin } from './ports.ts';

const lab = `${labOrigin()}/?case=near-miss`;

test.describe('anwc align', () => {
  test.describe.configure({ mode: 'serial' });

  test('planted near-misses: a 3 px text indent, a 4 px short gap, a title 3 px off centre, matched by a DOM oracle', async ({ page }) => {
    test.setTimeout(60_000);
    const result = alignResultSchema.parse(await alignUrl(parseAlignArguments(['align', lab, '--viewport', '1024x768'])));
    expect(alignExitCode(result)).toBe(0);
    const byKind = Object.fromEntries(result.nearMisses.map((miss) => [`${miss.kind}:${miss.axis}`, miss]));
    expect(Object.keys(byKind).sort()).toEqual(['centre:horizontal', 'edge:text-left', 'gap:row']);
    expect(byKind['edge:text-left']!.subject?.selector).toBe('p.price');
    expect(byKind['gap:row']!.subject?.label).toBe('Audit log');
    expect(byKind['centre:horizontal']!.subject?.selector).toBe('h2.hero-title');
    for (const miss of result.nearMisses) expect(miss.subject?.source?.file).toBe('examples/tools-lab/src/main.tsx');

    // Oracle: the same offsets from plain DOM geometry in a fresh page, no ANWC code.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(lab);
    await page.locator('.features').waitFor();
    const oracle = await page.evaluate(() => {
      const textStart = (element: Element) => { const range = document.createRange(); range.selectNodeContents(element); return range.getClientRects()[0]!.x; };
      const title = document.querySelector('.card h3')!;
      const price = document.querySelector('.card .price')!;
      const items = [...document.querySelectorAll('.features li')].map((item) => item.getBoundingClientRect());
      const gaps = items.slice(1).map((rect, index) => rect.x - items[index]!.right);
      const hero = document.querySelector('.hero-title')!.getBoundingClientRect();
      const parent = document.querySelector('.hero-title')!.parentElement!.getBoundingClientRect();
      return { indent: textStart(price) - textStart(title), gaps, centre: ((hero.x - parent.x) - (parent.right - hero.right)) / 2 };
    });
    expect(byKind['edge:text-left']!.offsetPx).toBeCloseTo(oracle.indent, 1);
    expect(oracle.indent).toBeCloseTo(3, 1);
    expect(byKind['gap:row']!.values).toEqual(oracle.gaps.map((gap) => Math.round(gap * 10) / 10));
    expect(byKind['gap:row']!.offsetPx).toBeCloseTo(oracle.gaps[2]! - oracle.gaps[0]!, 1);
    expect(byKind['centre:horizontal']!.offsetPx).toBeCloseTo(oracle.centre, 1);
    expect(oracle.centre).toBeCloseTo(3, 1);

    expect(formatAlignText(result)).toContain('the gap before li "Audit log" is 12 px; the others are 16 px (gaps: 16, 16, 12)');
  });

  test('healthy control: nothing near-missed, and the relations that hold are counted', async () => {
    const result = await alignUrl(parseAlignArguments(['align', `${lab}&variant=healthy`, '--viewport', '1024x768']));
    expect(result.nearMisses).toEqual([]);
    expect(result.held.edgeGroups).toBeGreaterThan(0);
    expect(result.held.gapRuns).toBeGreaterThan(0);
    expect(result.held.centred).toBeGreaterThan(0);
  });

  test('data-anwc-allow="alignment" acknowledges a near-miss without hiding it', async () => {
    const result = await alignUrl(parseAlignArguments(['align', `${lab}&allow=price`, '--viewport', '1024x768']));
    const price = result.nearMisses.find((miss) => miss.subject?.selector === 'p.price')!;
    expect(price.acknowledged).toBe(true);
    expect(result.summary).toEqual({ nearMisses: 3, acknowledged: 1 });
    expect(formatAlignText(result)).toContain('2 near-misses, 1 acknowledged');
  });
});
