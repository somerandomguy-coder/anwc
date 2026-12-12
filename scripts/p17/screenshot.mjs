// P17 vision arm: the agent's `screenshot` command. Captures the running page as a user would see
// it on load at a phone and a desktop viewport (no scrolling) and prints one `P17_IMAGE: <path>`
// line per image; agent_mini.py --images attaches those images to the model's next turn.
//
//   node scripts/p17/screenshot.mjs [URL]   (default: $P17_APP_URL; images go to $P17_SHOTS)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const url = process.argv[2] ?? process.env.P17_APP_URL;
const outDir = process.env.P17_SHOTS;
if (!url || !outDir) { console.error('usage: screenshot [URL]  (needs P17_APP_URL and P17_SHOTS)'); process.exit(2); }
mkdirSync(outDir, { recursive: true });
const stamp = Date.now();
const browser = await chromium.launch();
try {
  for (const [width, height] of [[390, 844], [1440, 900]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 });
    await page.waitForTimeout(500);
    const path = join(outDir, `${stamp}-${width}x${height}.jpg`);
    await page.screenshot({ path, type: 'jpeg', quality: 70 });
    console.log(`Screenshot of ${url} at ${width}x${height} (what a user sees on load, before scrolling).`);
    console.log(`P17_IMAGE: ${path.replaceAll('\\', '/')}`);
    await page.close();
  }
} finally {
  await browser.close();
}
