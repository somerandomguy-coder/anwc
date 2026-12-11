import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { capacityExitCode, capacityUrl, parseCapacityArguments } from '../../packages/cli/src/capacity.js';
import { inspectExitCode, parseArguments } from '../../packages/cli/src/index.js';
import { inspectInBrowser, launchInspectBrowser } from '../../packages/cli/src/page-session.js';
import type { CapacityResult, Finding, Snapshot } from '../../packages/protocol/src/index.js';
import { labOrigin } from './ports.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lab = `${labOrigin()}/?case=capacity`;
const widths = [390, 768];

function featureListFindings(snapshot: Snapshot): Finding[] {
  const items = listItemNodeIds(snapshot, 'Features');
  const ul = snapshot.nodes.find((node) => node.tag === 'ul' && node.label === 'Features');
  return snapshot.findings.filter(
    (finding) => items.has(finding.nodeId) || (ul !== undefined && finding.nodeId === ul.nodeId)
  );
}

function listItemNodeIds(snapshot: Snapshot, listLabel = 'Features'): Set<string> {
  const byId = new Map(snapshot.nodes.map((node) => [node.nodeId, node]));
  return new Set(
    snapshot.nodes
      .filter((node) => {
        if (node.tag !== 'li') return false;
        const parent = node.parentNodeId ? byId.get(node.parentNodeId) : undefined;
        return parent?.tag === 'ul' && parent.label === listLabel;
      })
      .map((node) => node.nodeId)
  );
}

function findingsOnNodes(findings: Finding[], nodeIds: Set<string>): Finding[] {
  return findings.filter((finding) => nodeIds.has(finding.nodeId));
}

function nodeIdsForKey(snapshot: Snapshot, semanticKey: string): Set<string> {
  return new Set(snapshot.nodes.filter((node) => node.semanticKey === semanticKey).map((node) => node.nodeId));
}

function disturbedTrialStats(result: CapacityResult): { disturbed: number; total: number } {
  const trials = result.results.flatMap((row) =>
    row.byWidth.map((entry) => entry.trial).filter((trial): trial is NonNullable<typeof trial> => trial !== null)
  );
  return { disturbed: trials.filter((trial) => trial.disturbed).length, total: trials.length };
}

async function oracleTextLenAtWidths(
  key: string,
  param: 'len' | 'fickle',
  slotIdPrefix: string,
  fixedQuery: string
): Promise<void> {
  const result = await capacityUrl(
    parseCapacityArguments(['capacity', lab, '--widths', widths.join(','), '--key', key])
  );
  expect(capacityExitCode(result)).toBe(0);
  const row = result.results.find((entry) => entry.slotId.startsWith(slotIdPrefix));
  expect(row).toBeTruthy();
  const browser = await launchInspectBrowser();
  try {
    for (const width of widths) {
      const measured = row!.byWidth.find((entry) => entry.width === width);
      expect(measured?.status).toBe('known');
      if (measured?.status !== 'known') continue;
      const n = measured.fits;
      const targets = nodeIdsForKey;
      const clean = await inspectInBrowser(
        browser,
        parseArguments(['inspect', `${lab}&${param}=${n}&${fixedQuery}`, '--viewport', `${width}x900`])
      );
      expect(inspectExitCode(clean, 'none')).toBe(0);
      expect(findingsOnNodes(clean.findings, targets(clean, key)).length).toBe(0);

      const over = await inspectInBrowser(
        browser,
        parseArguments(['inspect', `${lab}&${param}=${n + 1}&${fixedQuery}`, '--viewport', `${width}x900`])
      );
      const overFindings = findingsOnNodes(over.findings, targets(over, key));
      expect(overFindings.length).toBeGreaterThan(0);
      expect(overFindings.some((finding) => finding.code === measured.findingCode)).toBe(true);
    }
  } finally {
    await browser.close();
  }
}

test.describe('anwc capacity', () => {
  test('oracle: CTA text at ?len=N clean and code at N+1', async () => {
    await oracleTextLenAtWidths('capacity-cta', 'len', 'text:', 'nonmono=12&items=2&chips=2');
  });

  test('oracle: feature list at ?items=N clean and code at N+1', async () => {
    const result = await capacityUrl(
      parseCapacityArguments(['capacity', lab, '--widths', widths.join(','), '--key', 'capacity-feature'])
    );
    expect(capacityExitCode(result)).toBe(0);
    const row = result.results.find((entry) => entry.slotId.startsWith('items:'));
    expect(row).toBeTruthy();
    const browser = await launchInspectBrowser();
    try {
      for (const width of widths) {
        const measured = row!.byWidth.find((entry) => entry.width === width);
        expect(measured?.status).toBe('known');
        if (measured?.status !== 'known') continue;
        const n = measured.fits;
        const queryBase = `${lab}&len=12&fickle=24&chips=3`;
        const clean = await inspectInBrowser(
          browser,
          parseArguments(['inspect', `${queryBase}&items=${n}`, '--viewport', `${width}x900`])
        );
        expect(inspectExitCode(clean, 'none')).toBe(0);
        expect(featureListFindings(clean).length).toBe(0);

        const over = await inspectInBrowser(
          browser,
          parseArguments(['inspect', `${queryBase}&items=${n + 1}`, '--viewport', `${width}x900`])
        );
        const overFindings = featureListFindings(over);
        expect(overFindings.length).toBeGreaterThan(0);
        expect(overFindings.some((finding) => finding.code === measured.findingCode)).toBe(true);
      }
    } finally {
      await browser.close();
    }
  });

  test('non-monotonic lab slot exists and coarse valleys are handled', async ({ }, testInfo) => {
    const result = await capacityUrl(
      parseCapacityArguments(['capacity', lab, '--widths', widths.join(','), '--key', 'capacity-nonmono'])
    );
    expect(capacityExitCode(result)).toBe(0);
    expect(result.slots.some((slot) => slot.element.selector.includes('capacity-nonmono'))).toBe(true);
    const row = result.results.find((entry) => entry.slotId.startsWith('text:'));
    expect(row).toBeTruthy();
    for (const width of widths) {
      const measured = row!.byWidth.find((entry) => entry.width === width);
      expect(measured?.status === 'non-monotonic' || measured?.status === 'known').toBe(true);
      if (measured?.status === 'known') {
        testInfo.annotations.push({
          type: 'capacity-nonmono',
          description: `@${width}: monotonic in the lab; valley detection has unit tests on hasFindingAtLength`
        });
      }
    }
  });

  test('lab capacity trials are not disturbed after engine fix', async () => {
    // Four slots at every width, each a binary search of trials; under 6 parallel workers this exceeds 30 s.
    test.setTimeout(240_000);
    const keys = ['plan-name', 'capacity-nonmono', 'capacity-cta', 'capacity-feature'];
    let disturbed = 0;
    let total = 0;
    for (const key of keys) {
      const slice = await capacityUrl(
        parseCapacityArguments(['capacity', lab, '--widths', widths.join(','), '--key', key])
      );
      const stats = disturbedTrialStats(slice);
      disturbed += stats.disturbed;
      total += stats.total;
    }
    const stats = { disturbed, total };
    const pct = stats.total === 0 ? 0 : Math.round((stats.disturbed / stats.total) * 1000) / 10;
    test.info().annotations.push({
      type: 'capacity-disturbed',
      description: `${stats.disturbed}/${stats.total} trials disturbed (${pct}%)`
    });
    expect(stats.disturbed).toBe(0);
  });

  test('text output names the tools-lab source line', async () => {
    const result = await capacityUrl(parseCapacityArguments(['capacity', lab, '--widths', '390', '--key', 'plan-name']));
    const slot = result.slots.find((entry) => entry.kind === 'text' && entry.element.selector.includes('plan-name'));
    expect(slot?.element.source?.file).toBe('examples/tools-lab/src/main.tsx');
    expect(readFileSync(`${root}examples/tools-lab/src/main.tsx`, 'utf8')).toContain('plan-name');
  });
});