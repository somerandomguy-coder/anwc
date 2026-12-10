import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { capacityExitCode, capacityUrl, parseCapacityArguments } from '../../packages/cli/src/capacity.js';
import { inspectExitCode, parseArguments } from '../../packages/cli/src/index.js';
import { inspectInBrowser, launchInspectBrowser } from '../../packages/cli/src/page-session.js';
import { labOrigin } from './ports.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lab = `${labOrigin()}/?case=capacity`;
const widths = [390, 768];

test.describe('anwc capacity', () => {
  test('oracle: inspect clean at reported N and finding at N+1', async () => {
    const result = await capacityUrl(parseCapacityArguments(['capacity', lab, '--widths', widths.join(','), '--key', 'capacity-cta']));
    expect(capacityExitCode(result)).toBe(0);
    const row = result.results.find((entry) => entry.slotId.startsWith('text:'));
    expect(row).toBeTruthy();
    for (const width of widths) {
      const measured = row!.byWidth.find((entry) => entry.width === width);
      expect(measured?.status).toBe('known');
      if (measured?.status !== 'known') continue;
      const n = measured.fits;
      const browser = await launchInspectBrowser();
      try {
        const clean = await inspectInBrowser(browser, parseArguments(['inspect', `${lab}&len=${n}&items=4`, '--viewport', `${width}x900`]));
        expect(inspectExitCode(clean, 'none')).toBe(0);
        const ctaFindings = (snapshot: Awaited<ReturnType<typeof inspectInBrowser>>) => {
          const ctaIds = new Set(snapshot.nodes.filter((node) => node.semanticKey === 'capacity-cta').map((node) => node.nodeId));
          return snapshot.findings.filter((finding) => ctaIds.has(finding.nodeId));
        };
        expect(ctaFindings(clean).length).toBe(0);
        const over = await inspectInBrowser(browser, parseArguments(['inspect', `${lab}&len=${n + 1}&items=4`, '--viewport', `${width}x900`]));
        expect(ctaFindings(over).length).toBeGreaterThan(0);
      } finally {
        await browser.close();
      }
    }
  });

  test('text output names the tools-lab source line', async () => {
    const result = await capacityUrl(parseCapacityArguments(['capacity', lab, '--widths', '390', '--key', 'plan-name']));
    const slot = result.slots.find((entry) => entry.kind === 'text' && entry.element.selector.includes('plan-name'));
    expect(slot?.element.source?.file).toBe('examples/tools-lab/src/main.tsx');
    expect(readFileSync(`${root}examples/tools-lab/src/main.tsx`, 'utf8')).toContain('plan-name');
  });
});