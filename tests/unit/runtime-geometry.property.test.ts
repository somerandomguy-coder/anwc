import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { EDGE_TOLERANCE, applyAxis, fraction, leftScrollbarOffset, scrollbarSize } from '../../packages/runtime/src/clipping.js';
import { intersection, samplePoints } from '../../packages/runtime/src/hit-test.js';
import { contentVisibilityApplies, movingElements } from '../../packages/runtime/src/index.js';
import { lineCount } from '../../packages/runtime/src/text.js';
import type { Rect } from '../../packages/protocol/src/index.js';
import { check } from '../property/config.js';
import { layoutUnit, rectArb } from '../property/arbitraries.js';

/**
 * Properties of the browser runtime's pure geometry, run in Node. Each block names the
 * bug in docs/BUG_LEDGER.md it would have caught, or the invariant in docs/INVARIANTS.md.
 */

const inside = (p: { x: number; y: number }, r: Rect) => p.x > r.x && p.x < r.x + r.width && p.y > r.y && p.y < r.y + r.height;
const positiveRect = rectArb({ minSize: 1 / 64, maxSize: 600 });
const dprArb = fc.constantFrom(1, 1.25, 1.5, 2, 3);

describe('samplePoints (pointer sampling, INV-SAMPLES)', () => {
  test('at most `limit` (<= 25) points, each strictly inside a usable box, never two on one device pixel', () => {
    check(300, fc.property(fc.array(positiveRect, { minLength: 1, maxLength: 4 }), fc.integer({ min: 1, max: 25 }), dprArb, (boxes, limit, dpr) => {
      const points = samplePoints(boxes, limit, dpr);
      expect(points.length).toBeLessThanOrEqual(limit);
      expect(points.length).toBeGreaterThan(0);
      for (const p of points) expect(boxes.some((b) => inside(p, b))).toBe(true);
      const pixels = points.map((p) => `${Math.round(p.x * dpr)},${Math.round(p.y * dpr)}`);
      expect(new Set(pixels).size).toBe(points.length);
    }));
  });

  test('is deterministic and a smaller limit gives a prefix of the full sequence', () => {
    check(300, fc.property(fc.array(positiveRect, { minLength: 1, maxLength: 3 }), fc.integer({ min: 1, max: 25 }), dprArb, (boxes, limit, dpr) => {
      const full = samplePoints(boxes, 25, dpr);
      expect(samplePoints(boxes, 25, dpr)).toEqual(full);
      expect(samplePoints(boxes, limit, dpr)).toEqual(full.slice(0, limit));
    }));
  });

  test('a box of at least 6 device pixels per axis gets exactly 25 samples, centre first', () => {
    check(200, fc.property(rectArb({ minSize: 6, maxSize: 600 }), dprArb, (box, dpr) => {
      const points = samplePoints([box], 25, dpr);
      expect(points).toHaveLength(25);
      expect(points[0]!.x).toBeCloseTo(box.x + box.width / 2, 9);
      expect(points[0]!.y).toBeCloseTo(box.y + box.height / 2, 9);
    }));
  });

  test('zero-area boxes are ignored, and with no usable box there are no samples', () => {
    const zero = fc.record({ x: layoutUnit(-500, 500), y: layoutUnit(-500, 500), width: fc.constant(0), height: layoutUnit(0, 50) });
    check(200, fc.property(fc.array(positiveRect, { maxLength: 3 }), fc.array(zero, { maxLength: 3 }), dprArb, (boxes, zeros, dpr) => {
      expect(samplePoints([...zeros, ...boxes], 25, dpr)).toEqual(samplePoints(boxes, 25, dpr));
    }));
  });

  test('wrapped inline fragments (bug 2026-11-25 wrapped-link): every fragment centre is sampled before any other point, and no sample falls outside the fragments', () => {
    // Line fragments of one wrapped inline element: same height, stacked lines, different widths.
    const fragments = fc.record({ x0: layoutUnit(0, 300), y0: layoutUnit(0, 600), h: layoutUnit(12, 30), widths: fc.array(layoutUnit(20, 400), { minLength: 2, maxLength: 4 }) })
      .map(({ x0, y0, h, widths }) => widths.map((width, i) => ({ x: i === 0 ? x0 : 0, y: y0 + i * h * 1.2, width, height: h })));
    check(200, fc.property(fragments, dprArb, (boxes, dpr) => {
      const points = samplePoints(boxes, 25, dpr);
      boxes.forEach((box, i) => {
        expect(points[i]!.x).toBeCloseTo(box.x + box.width / 2, 9);
        expect(points[i]!.y).toBeCloseTo(box.y + box.height / 2, 9);
      });
      // The bounding box of the fragments covers neighbouring text; no sample may land there.
      for (const p of points) expect(boxes.some((b) => inside(p, b))).toBe(true);
    }));
  });
});

describe('applyAxis / fraction (clip math, INV-CLIP)', () => {
  const axes = fc.tuple(fc.boolean(), fc.boolean());

  test('a box inside its clip box (within EDGE_TOLERANCE) is returned unchanged, so it is never reported clipped (bug: sub-pixel exact fit)', () => {
    const fit = fc.record({ clip: rectArb({ minSize: 1, maxSize: 600 }), inset: fc.tuple(layoutUnit(0, 20), layoutUnit(0, 20), layoutUnit(0, 20), layoutUnit(0, 20)), noise: fc.double({ min: -EDGE_TOLERANCE * 0.99, max: EDGE_TOLERANCE * 0.99, noNaN: true }) })
      .filter(({ clip, inset: [l, t, r, b] }) => l + r < clip.width && t + b < clip.height)
      .map(({ clip, inset: [l, t, r, b], noise }) => ({ clip, rect: { x: clip.x + l - Math.abs(noise) * (l === 0 ? 1 : 0), y: clip.y + t, width: clip.width - l - r + (r === 0 ? Math.abs(noise) : 0), height: clip.height - t - b } }));
    check(400, fc.property(fit, axes, ({ clip, rect }, [x, y]) => {
      const result = applyAxis(rect, clip, x, y);
      expect(result).toBe(rect);
      expect(fraction(rect, result)).toBe(1);
    }));
  });

  test('exact fits at fractional sizes and offsets are unclipped (the 100.39px-in-100.4px case, exhaustively over 1/64 offsets)', () => {
    let checked = 0;
    for (let size = 100; size <= 101; size += 1 / 64) for (let offset = 0; offset < 1; offset += 1 / 64) {
      const clip = { x: offset, y: offset, width: size, height: 12.4 };
      expect(applyAxis({ ...clip }, clip, true, true)).toEqual(clip);
      checked++;
    }
    expect(checked).toBe(65 * 64);
  });

  test('the result is contained in the rect and, on the clipping axes, in the clip box; it is idempotent', () => {
    check(400, fc.property(rectArb({ minSize: 1 / 64 }), rectArb({ minSize: 0 }), axes, (rect, clip, [x, y]) => {
      const result = applyAxis(rect, clip, x, y);
      if (!x && !y) expect(result).toBe(rect);
      if (result === null) return;
      expect(result.width).toBeGreaterThan(0);
      expect(result.height).toBeGreaterThan(0);
      expect(result.x).toBeGreaterThanOrEqual(rect.x);
      expect(result.x + result.width).toBeLessThanOrEqual(rect.x + rect.width + 1e-9);
      if (x) {
        expect(result.x).toBeGreaterThanOrEqual(Math.min(rect.x, clip.x) - 1e-9);
        expect(result.x + result.width).toBeLessThanOrEqual(Math.max(clip.x + clip.width, rect.x + rect.width) + 1e-9);
        expect(result.x).toBeGreaterThanOrEqual(clip.x - EDGE_TOLERANCE - 1e-9);
        expect(result.x + result.width).toBeLessThanOrEqual(clip.x + clip.width + EDGE_TOLERANCE + 1e-9);
      }
      if (y) {
        expect(result.y).toBeGreaterThanOrEqual(clip.y - EDGE_TOLERANCE - 1e-9);
        expect(result.y + result.height).toBeLessThanOrEqual(clip.y + clip.height + EDGE_TOLERANCE + 1e-9);
      }
      expect(applyAxis(result, clip, x, y)).toEqual(result);
      const f = fraction(rect, result);
      expect(f).toBeGreaterThan(0);
      expect(f).toBeLessThanOrEqual(1);
    }));
  });

  test('nested clips commute up to EDGE_TOLERANCE (exact commutativity has counterexamples; see INVARIANTS)', () => {
    check(400, fc.property(rectArb({ minSize: 1 / 64 }), rectArb(), rectArb(), (rect, a, b) => {
      const ab = (() => { const r = applyAxis(rect, a, true, true); return r && applyAxis(r, b, true, true); })();
      const ba = (() => { const r = applyAxis(rect, b, true, true); return r && applyAxis(r, a, true, true); })();
      if (ab === null || ba === null) {
        // One order may keep a sliver thinner than the tolerance that the other order removes.
        const other = ab ?? ba;
        if (other) expect(Math.min(other.width, other.height)).toBeLessThanOrEqual(EDGE_TOLERANCE + 1e-9);
        return;
      }
      for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(ab[k] - ba[k])).toBeLessThanOrEqual(2 * EDGE_TOLERANCE + 1e-9);
    }));
    // Minimal counterexample to exact commutativity: two right edges 0.005px apart. Whichever clip
    // comes second is within the tolerance of the first cut and is ignored.
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    const a = { x: 0, y: 0, width: 9.5, height: 10 };
    const b = { x: 0, y: 0, width: 9.495, height: 10 };
    expect(applyAxis(applyAxis(rect, a, true, true)!, b, true, true)!.width).toBe(9.5);
    expect(applyAxis(applyAxis(rect, b, true, true)!, a, true, true)!.width).toBe(9.495);
  });

  test('fraction is in [0, 1] and is 0 for a zero-area box (bug 2026-11-25: zero-area boxes reported clipped)', () => {
    check(300, fc.property(rectArb({ minSize: 0 }), fc.option(rectArb({ minSize: 0 })), (original, clipped) => {
      const f = fraction(original, clipped);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThanOrEqual(1);
      if (original.width * original.height === 0 || clipped === null) expect(f).toBe(0);
    }));
  });
});

describe('scrollbarSize (classic scrollbars, bug 2026-11-25 zoom clip box 1px small)', () => {
  // Model: a classic scrollbar of S whole pixels takes S out of a fractional padding box P;
  // Chromium reports clientWidth rounded to whole unzoomed px: round((P - S) / zoom).
  const model = fc.record({ padding: layoutUnit(20, 900), bar: fc.integer({ min: 0, max: 20 }), zoom: fc.constantFrom(1, 0.5, 0.75, 1.25, 1.5, 2, 3) })
    .filter(({ padding, bar }) => padding - bar > 2);

  test('never larger than the real scrollbar, so it can never invent a clip; exact at zoom 1', () => {
    check(500, fc.property(model, ({ padding, bar, zoom }) => {
      const client = Math.round((padding - bar) / zoom);
      const size = scrollbarSize(padding, client * zoom, true, zoom);
      expect(size).toBeLessThanOrEqual(bar);
      expect(size === 0 || (Number.isInteger(size) && size >= 2)).toBe(true);
      if (zoom === 1) expect(size).toBe(bar >= 2 ? bar : 0);
      // What it may miss is bounded: about one zoomed pixel plus rounding.
      if (size > 0 || bar > Math.ceil(zoom) + 2) expect(bar - size).toBeLessThanOrEqual(Math.ceil(zoom) + 1);
    }));
  });

  test('leftScrollbarOffset: a rounded clientLeft under zoom is never taken for a left scrollbar; a real left scrollbar always is', () => {
    // Model: border b (device-snapped, in zoomed px), clientLeft = round((b + left) / zoom) in
    // unzoomed px, where left is 0 (LTR) or the scrollbar width (RTL).
    const m = fc.record({ border: fc.integer({ min: 0, max: 8 }), bar: fc.integer({ min: 2, max: 20 }), zoom: fc.constantFrom(1, 1.1, 1.25, 1.333, 1.5, 1.75, 2, 2.5, 3), rtl: fc.boolean() });
    check(500, fc.property(m, ({ border, bar, zoom, rtl }) => {
      const clientLeft = Math.round((border + (rtl ? bar : 0)) / zoom);
      const expected = rtl ? bar : 0;
      // A 2px custom scrollbar cannot be told from rounding at zoom >= 2; skip only that corner.
      fc.pre(bar / 2 > zoom / 2 + 1e-9);
      expect(leftScrollbarOffset(clientLeft * zoom, border, bar)).toBe(expected);
      expect(leftScrollbarOffset(clientLeft * zoom, border, 0)).toBe(0);
    }));
    // Pinned counterexample measured in Chromium (zoom 1.75, 1px border, LTR): the old rule
    // `round(clientLeft * zoom - border)` gave 1 and reported a fitting child as clipped.
    expect(leftScrollbarOffset(1 * 1.75, 1, 15)).toBe(0);
  });

  test('an axis that cannot scroll has no scrollbar, whatever the rounding says', () => {
    check(200, fc.property(model, ({ padding, bar, zoom }) => {
      expect(scrollbarSize(padding, Math.round((padding - bar) / zoom) * zoom, false, zoom)).toBe(0);
    }));
  });
});

describe('lineCount (text lines, INV-LINES)', () => {
  test('k stacked lines of equal height with line spacing >= the fragment height count as k lines; empty is 0', () => {
    expect(lineCount([])).toBe(0);
    const lines = fc.record({ k: fc.integer({ min: 1, max: 8 }), h: layoutUnit(8, 40), spacing: fc.double({ min: 1, max: 2, noNaN: true }), x: layoutUnit(0, 300), y: layoutUnit(0, 800), perLine: fc.integer({ min: 1, max: 3 }) });
    check(300, fc.property(lines, ({ k, h, spacing, x, y, perLine }) => {
      const rects: Rect[] = [];
      for (let line = 0; line < k; line++) for (let i = 0; i < perLine; i++) rects.push({ x: x + i * 40, y: y + line * h * spacing, width: 30, height: h });
      expect(lineCount(rects)).toBe(k);
    }));
  });

  test('is at most the number of fragments and does not depend on input order or translation', () => {
    check(300, fc.property(fc.array(rectArb({ minSize: 1, maxSize: 60, span: 300 }), { maxLength: 8 }), fc.integer({ min: -200, max: 200 }), (rects, d) => {
      const n = lineCount(rects);
      expect(n).toBeLessThanOrEqual(rects.length);
      if (rects.length) expect(n).toBeGreaterThanOrEqual(1);
      expect(lineCount([...rects].reverse())).toBe(n);
      expect(lineCount(rects.map((r) => ({ ...r, x: r.x + d, y: r.y + d })))).toBe(n);
    }));
  });

  test('one line of mixed font sizes is one line (baseline-aligned fragments of different heights)', () => {
    // A 16px text run beside a 40px run on the same line: Chromium's Range rects are the
    // runs' content areas, aligned on a shared baseline, so the small one sits low.
    const mixed = fc.record({ y: layoutUnit(0, 600), big: layoutUnit(24, 64), small: layoutUnit(10, 20) }).map(({ y, big, small }) => {
      const baseline = y + big * 0.8;
      return [{ x: 0, y, width: 80, height: big * 1.15 }, { x: 90, y: baseline - small * 0.92, width: 60, height: small * 1.15 }];
    });
    check(300, fc.property(mixed, (rects) => {
      expect(lineCount(rects)).toBe(1);
    }));
    // Pinned counterexample, measured in Chromium 140 on Windows: `<p style="font: 16px/60px
    // sans-serif">Price <span style="font-size:40px">$9</span></p>` has these Range rects and
    // renders one line; before the fix lineCount said 2 (false TEXT_LINE_BUDGET_EXCEEDED at max-lines 1).
    expect(lineCount([{ x: 0, y: 38, width: 41, height: 17 }, { x: 41, y: 16, width: 38, height: 44 }])).toBe(1);
  });
});

describe('intersection (viewport clamp for pointer samples)', () => {
  test('is commutative, contained in both rectangles, and null exactly when they share no area', () => {
    check(300, fc.property(rectArb({ minSize: 0 }), rectArb({ minSize: 0 }), (a, b) => {
      const ab = intersection(a, b);
      expect(intersection(b, a)).toEqual(ab);
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(ab === null).toBe(overlapX <= 0 || overlapY <= 0);
      if (ab) for (const r of [a, b]) {
        expect(ab.x).toBeGreaterThanOrEqual(r.x);
        expect(ab.x + ab.width).toBeLessThanOrEqual(r.x + r.width + 1e-9);
      }
    }));
  });
});

describe('contentVisibilityApplies (bug 2026-11-25 content-visibility ancestor not hidden)', () => {
  test('exhaustively over the CSS display values: applies to every box with size containment, never to none/contents/inline/ruby/internal table boxes', () => {
    // Computed `display` values as Chromium serializes them (shortest form).
    const values = ['none', 'contents', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'flow-root', 'list-item', 'table', 'inline-table',
      'table-row', 'table-row-group', 'table-header-group', 'table-footer-group', 'table-column', 'table-column-group', 'table-cell', 'table-caption',
      'ruby', 'ruby-base', 'ruby-text', 'ruby-base-container', 'ruby-text-container', 'math', 'inline math'];
    const never = new Set(['none', 'contents', 'inline', 'ruby', 'ruby-base', 'ruby-text', 'ruby-base-container', 'ruby-text-container',
      'table-row', 'table-row-group', 'table-header-group', 'table-footer-group', 'table-column', 'table-column-group']);
    for (const display of values) expect(contentVisibilityApplies(display), display).toBe(!never.has(display));
  });
});

describe('movingElements (readiness, INV-SETTLE)', () => {
  test('reports exactly the keys that appeared, disappeared or moved more than 1 CSS px', () => {
    const geometry = fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd', 'e'), rectArb({ minSize: 0, span: 500 }));
    const delta = fc.dictionary(fc.constantFrom('a', 'b', 'c', 'd', 'e'), fc.double({ min: -3, max: 3, noNaN: true }));
    check(300, fc.property(geometry, delta, fc.subarray(['a', 'b', 'c', 'd', 'e']), (base, moves, removed) => {
      const keys = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((k) => [k, { k }]));
      const before = new Map(Object.entries(base).map(([k, r]) => [keys[k] as unknown as Element, r]));
      const afterEntries = Object.entries(base).filter(([k]) => !removed.includes(k)).map(([k, r]) => [k, { ...r, x: r.x + (moves[k] ?? 0) }] as const);
      const after = new Map(afterEntries.map(([k, r]) => [keys[k] as unknown as Element, r]));
      const moving = new Set(movingElements(before, after).map((e) => (e as unknown as { k: string }).k));
      for (const k of Object.keys(base)) {
        const expected = removed.includes(k) || Math.abs(moves[k] ?? 0) > 1;
        expect(moving.has(k), k).toBe(expected);
      }
    }));
  });
});
