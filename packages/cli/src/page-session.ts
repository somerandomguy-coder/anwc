import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { diagnose } from '@anwc/diagnostics';
import { rawCaptureSchema, snapshotSchema } from '@anwc/protocol';
import type { InspectOptions, RawCapture, Snapshot } from '@anwc/protocol';
import type { Browser, BrowserContext, Page } from 'playwright';
import { loadChromium } from './playwright-loader.js';
import { evaluateRuntimeCapture } from './capture-transfer.js';
import { CliError } from './output.js';

/**
 * Shared by every command that opens a page: argument parsing helpers, the runtime-only bundle,
 * browser launch, page opening and one capture with the nine rules.
 */

let bundledRuntime: Promise<string> | undefined;

export async function runtimeScript(): Promise<string> {
  let entryPoint: string;
  try {
    entryPoint = fileURLToPath(import.meta.resolve('@anwc/runtime/browser-entry'));
  } catch {
    entryPoint = fileURLToPath(new URL('../../runtime/src/browser-entry.ts', import.meta.url));
  }
  bundledRuntime ??= build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    logLevel: 'silent'
  }).then((result) => result.outputFiles[0]!.text);
  return bundledRuntime;
}

export function positiveInteger(value: string, option: string): number {
  if (!/^\d+$/.test(value) || Number(value) <= 0) throw new CliError('INVALID_USAGE', `${option} must be a positive integer.`, 'INVALID_OPTION_VALUE');
  return Number(value);
}

export function viewport(value: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/i.exec(value);
  if (!match) throw new CliError('INVALID_USAGE', '--viewport must use WIDTHxHEIGHT.', 'INVALID_OPTION_VALUE');
  return { width: positiveInteger(match[1]!, '--viewport width'), height: positiveInteger(match[2]!, '--viewport height') };
}

export function parseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('data:')) {
    return trimmed;
  }
  const mdMatch = /^\[(?:[^\]]*)\]\((https?:\/\/[^)]+)\)$/.exec(trimmed)
    || /^<(https?:\/\/[^>]+)>$/.exec(trimmed)
    || /^\[(https?:\/\/[^\]]+)\]$/.exec(trimmed);
  if (mdMatch) {
    throw new CliError(
      'INVALID_USAGE',
      `Invalid URL '${raw}'. Markdown link syntax is not allowed; provide a raw URL like '${mdMatch[1]}'.`,
      'MARKDOWN_URL',
      { hint: `Strip Markdown formatting. Run: anwc inspect "${mdMatch[1]}"` }
    );
  }
  if (trimmed.startsWith('[') || (trimmed.endsWith(')') && !trimmed.includes('('))) {
    throw new CliError(
      'INVALID_USAGE',
      `Invalid URL '${raw}'. It appears to contain Markdown formatting characters.`,
      'MARKDOWN_URL',
      { hint: "Provide a plain HTTP or HTTPS URL, e.g. 'http://127.0.0.1:5173/'." }
    );
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported protocol '${parsed.protocol}'. Only http: and https: URLs are supported.`);
    }
  } catch (error) {
    throw new CliError(
      'INVALID_USAGE',
      `Invalid URL '${raw}': ${error instanceof Error ? error.message : 'Must be a valid HTTP or HTTPS URL.'}`,
      'INVALID_URL',
      { hint: "Provide a valid absolute URL, e.g. 'http://127.0.0.1:5173/'." }
    );
  }
  return trimmed;
}

export function missingValue(option: string): CliError {
  return new CliError('INVALID_USAGE', `${option} requires a value.`, 'MISSING_OPTION_VALUE');
}

export function unknownOption(option: string): CliError {
  return new CliError('INVALID_USAGE', `Unknown or invalid option: ${option}.`, 'UNKNOWN_OPTION');
}

/** `--viewport` value: one `WxH`, or a comma-separated list for a batch (`390x844,1440x900`). */
export function viewportList(value: string): Array<{ width: number; height: number }> {
  return value.split(',').map((item) => viewport(item.trim()));
}

const RUNTIME_SETUP_HINT = "Ensure '@anwc/vite-plugin' is added to plugins in vite.config.ts before '@vitejs/plugin-react', the dev server is running in development mode (e.g. 'npm run dev'), and the page loaded without errors. For uninstrumented pages, pass '--runtime-only'.";

function isDocumentReplaced(message: string): boolean {
  return message.includes('Execution context was destroyed') || message.includes('navigation');
}

async function evaluateCapture(page: Page, options: InspectOptions): Promise<RawCapture> {
  return await evaluateRuntimeCapture(page, { textLimit: 160, timeoutMs: options.timeoutMs }, 'ANWC runtime disappeared before capture.') as RawCapture;
}

function cspBlocked(cause: string, violations: readonly string[], runtimeOnly: boolean): CliError {
  return new CliError(
    'CSP_BLOCKED',
    "The page's Content Security Policy blocked the ANWC runtime script.",
    'RUNTIME_SCRIPT_BLOCKED_BY_CSP',
    {
      details: { cause, violations: violations.slice(0, 3) },
      hint: runtimeOnly
        ? "This page's CSP forbids the injected collector. Inspect the page through the Vite dev server with '@anwc/vite-plugin', or allow the script in the development CSP."
        : "Allow the ANWC development runtime in the page's development CSP (script-src), or remove the CSP in development mode."
    }
  );
}

export async function capturePage(page: Page, options: InspectOptions, cspViolations: readonly string[]): Promise<RawCapture> {
  if (options.runtimeOnly) {
    try {
      await page.addScriptTag({ content: await runtimeScript() });
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      if (/Content Security Policy/i.test(cause)) throw cspBlocked(cause, cspViolations, true);
      throw error;
    }
  }
  try {
    await page.waitForFunction(() => Boolean((window as Window & { __ANWC__?: unknown }).__ANWC__), undefined, { timeout: Math.min(options.timeoutMs, 2_000) });
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    if (cspViolations.length > 0) throw cspBlocked(cause, cspViolations, options.runtimeOnly);
    throw new CliError('RUNTIME_MISSING', 'ANWC runtime is not present on this page.', 'RUNTIME_MISSING', { details: { cause }, hint: RUNTIME_SETUP_HINT });
  }
  try {
    return await new Promise<RawCapture>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new CliError(
        'BUDGET_EXCEEDED',
        'Runtime capture exceeded the timeout budget.',
        'CAPTURE_TIMEOUT',
        {
          details: { timeoutMs: options.timeoutMs },
          hint: `Capture timed out after ${options.timeoutMs}ms. Check for infinite loops or pending fonts, or increase the timeout using '--timeout-ms ${options.timeoutMs * 2}'.`
        }
      )), options.timeoutMs);
      async function doCapture(): Promise<RawCapture> {
        try {
          return await evaluateCapture(page, options);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!isDocumentReplaced(msg)) throw err;
          // The document was replaced mid-capture. Retry once on the new document; never merge the two.
          try {
            await page.waitForFunction(() => Boolean((window as Window & { __ANWC__?: unknown }).__ANWC__), undefined, { timeout: Math.min(options.timeoutMs, 5_000) });
            return await evaluateCapture(page, options);
          } catch (retryError: unknown) {
            const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
            throw new CliError(
              'CAPTURE_STALE',
              'The document was replaced during capture, twice; no consistent capture was produced.',
              'DOCUMENT_REPLACED_DURING_CAPTURE',
              {
                details: { firstCause: msg, retryCause: retryMessage },
                hint: 'The page navigated or reloaded while ANWC was reading it. Wait for the page to stop navigating (for example with --ready-selector) and capture again.'
              }
            );
          }
        }
      }
      doCapture().then(
        (capture) => { clearTimeout(timeout); resolve(capture); },
        (error: unknown) => { clearTimeout(timeout); reject(error); }
      );
    });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('INTERNAL', error instanceof Error ? error.message : 'The ANWC runtime failed during capture.', 'RUNTIME_CAPTURE_FAILED');
  }
}

export async function launchInspectBrowser(): Promise<Browser> {
  try {
    return await (await loadChromium()).launch({ headless: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Executable doesn't exist") || message.includes('playwright install')) {
      throw new CliError(
        'INTERNAL',
        "Playwright browser executable is missing. Please run 'npx playwright install chromium' to install the required browser.",
        'BROWSER_MISSING',
        { recovery: { strategy: 'fix_environment' }, hint: "Run 'npx playwright install chromium' in your project terminal." }
      );
    }
    throw new CliError('INTERNAL', message, 'BROWSER_LAUNCH_FAILED', { recovery: { strategy: 'fix_environment' } });
  }
}

export type OpenedPage = { context: BrowserContext; page: Page; cspViolations: string[] };

/**
 * Opens `options.url` in a new browser context at `options.viewport` and waits for
 * `--ready-selector`. The caller owns the context and must close it.
 */
export async function openInspectPage(browser: Browser, options: InspectOptions): Promise<OpenedPage> {
  const context = await browser.newContext({ viewport: options.viewport });
  try {
    const page = await context.newPage();
    const cspViolations: string[] = [];
    page.on('console', (message) => {
      const text = message.text();
      if (message.type() === 'error' && /Content Security Policy/i.test(text) && /script/i.test(text)) cspViolations.push(text);
    });
    try {
      await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: options.timeoutMs });
    } catch (error) {
      throw new CliError(
        'TARGET_UNREACHABLE',
        error instanceof Error ? error.message : 'Navigation failed.',
        'NAVIGATION_FAILED',
        { details: { url: options.url }, hint: `Could not navigate to '${options.url}'. Ensure the development server is running and accessible (e.g. 'npm run dev').` }
      );
    }
    if (options.readySelector) {
      try {
        // first(): a ready selector usually names a list item; strict mode would reject more than one match.
        await page.locator(options.readySelector).first().waitFor({ state: 'attached', timeout: options.timeoutMs });
      } catch (error) {
        throw new CliError(
          'NOT_SETTLED',
          error instanceof Error ? error.message : 'Readiness selector timed out.',
          'READY_SELECTOR_TIMEOUT',
          { details: { readySelector: options.readySelector, timeoutMs: options.timeoutMs }, hint: `Selector '${options.readySelector}' was not attached within ${options.timeoutMs}ms.` }
        );
      }
    }
    return { context, page, cspViolations };
  } catch (error) {
    await context.close();
    throw error;
  }
}

/** Captures the current state of an opened page and runs the nine rules: one Snapshot 0.1. */
export async function snapshotPage(opened: OpenedPage, options: InspectOptions): Promise<Snapshot> {
  const capture = rawCaptureSchema.parse(await capturePage(opened.page, options, opened.cspViolations));
  const rulesStarted = performance.now();
  const findings = diagnose(capture);
  const rules = Math.round(performance.now() - rulesStarted);
  const serializeStarted = performance.now();
  const snapshot = snapshotSchema.parse({ ...capture, timingsMs: { ...capture.timingsMs, rules, serialize: 0 }, findings });
  snapshot.timingsMs.serialize = Math.round(performance.now() - serializeStarted);
  return snapshot;
}

/**
 * One capture on an already-launched browser: its own browser context (cookies, storage and
 * cache are not shared with other captures) and a fresh navigation. The context is always closed.
 */
export async function inspectInBrowser(browser: Browser, options: InspectOptions): Promise<Snapshot> {
  const opened = await openInspectPage(browser, options);
  try {
    return await snapshotPage(opened, options);
  } finally {
    await opened.context.close();
  }
}
