import { expect, test } from '@playwright/test';
import { parseArguments } from '../../packages/cli/src/index.js';
import { inspectInBrowser, launchInspectBrowser } from '../../packages/cli/src/page-session.js';
import { labOrigin } from './ports.ts';

// Found on a real app (V5, 2026-12-11): a ready selector naming list items failed with NOT_SETTLED
// because Playwright's strict mode rejects a locator that matches more than one element.
test('--ready-selector that matches several elements waits for the first and captures', async () => {
  const browser = await launchInspectBrowser();
  try {
    const snapshot = await inspectInBrowser(browser, parseArguments([
      'inspect', `${labOrigin()}/?case=near-miss`, '--viewport', '1024x768', '--ready-selector', 'ul.features>li'
    ]));
    expect(snapshot.nodes.filter((node) => node.tag === 'li').length).toBeGreaterThan(1);
    expect(snapshot.readiness.settled).toBe(true);
  } finally {
    await browser.close();
  }
});
