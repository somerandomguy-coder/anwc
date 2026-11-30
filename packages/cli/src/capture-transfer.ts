import type { Page } from 'playwright';

type RuntimeWindow = Window & { __ANWC__?: { capture(options?: unknown): Promise<unknown> } };
type Transferred = { text: string } | { value: unknown };

/**
 * Runs `window.__ANWC__.capture(options)` in the page and returns the raw capture.
 *
 * Playwright's structured serialization of a large object is slow (about 750 ms for a 1,400-node
 * capture whose in-page work takes about 60 ms). The capture is plain data, so the page sends it as
 * JSON text instead, which Node parses in a fraction of that time. JSON cannot carry every value
 * Playwright can (NaN, Infinity, -0, `undefined`, a BigInt, a function, a non-plain object such as
 * a Date, a cycle); when the page finds any of them it sends the object the old way, so the result
 * is the same value either way.
 */
export async function evaluateRuntimeCapture(page: Page, options: Record<string, unknown>, missingRuntimeMessage: string): Promise<unknown> {
  const transferred = await page.evaluate(async ({ captureOptions, missing }): Promise<Transferred> => {
    const api = (window as RuntimeWindow).__ANWC__;
    if (!api) throw new Error(missing);
    const capture = await api.capture(captureOptions);
    let text: string | undefined;
    try {
      text = JSON.stringify(capture); // throws on a cycle or a BigInt
    } catch {
      return { value: capture };
    }
    // JSON.stringify with a replacer leaves V8's fast path and costs more than the transfer it
    // replaces, so exactness is checked by a separate walk over the value.
    const seen = new Set<object>();
    const pending: unknown[] = [capture];
    while (pending.length > 0) {
      const value = pending.pop();
      if (value === null || typeof value === 'string' || typeof value === 'boolean') continue;
      if (typeof value === 'number') {
        if (!Number.isFinite(value) || Object.is(value, -0)) return { value: capture };
        continue;
      }
      if (typeof value !== 'object') return { value: capture }; // undefined, bigint, function, symbol
      if (seen.has(value)) continue;
      seen.add(value);
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) pending.push(value[index]);
        continue;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) return { value: capture };
      for (const key of Object.keys(value)) pending.push((value as Record<string, unknown>)[key]);
    }
    return typeof text === 'string' ? { text } : { value: capture };
  }, { captureOptions: options, missing: missingRuntimeMessage });
  return 'text' in transferred ? JSON.parse(transferred.text) : transferred.value;
}
