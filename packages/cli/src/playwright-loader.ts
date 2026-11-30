import type { BrowserType } from 'playwright';

let chromiumType: Promise<BrowserType> | undefined;

/**
 * Loads Playwright on first use. Importing it costs about 200 ms, which `report`, `diff` and
 * usage errors never need; only commands that drive a browser pay it.
 */
export function loadChromium(): Promise<BrowserType> {
  chromiumType ??= import('playwright').then((playwright) => playwright.chromium);
  return chromiumType;
}
