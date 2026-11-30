import fc from 'fast-check';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { App } from '../../packages/studio/src/App.js';
import { clampSplitRatio, computeFitZoom } from '../../packages/studio/src/components/split-utils.js';
import { check } from '../property/config.js';

describe('studio zoom (bug 2026-11-25: zoom applied twice, 75% drawn at 56%)', () => {
  test('for any zoom, each pane is scaled exactly once: one scale() per pane, none nested', () => {
    const zoom = fc.integer({ min: 10, max: 200 }).filter((z) => z !== 100).map((z) => z / 100);
    check(15, fc.property(zoom, (z) => {
      const html = renderToStaticMarkup(React.createElement(App, { initialZoom: z, initialZoomMode: `${Math.round(z * 100)}%` }));
      const scales = [...html.matchAll(/scale\(([0-9.]+)\)/g)].map((m) => Number(m[1]));
      // Two panes (live page and x-ray), each transformed once by exactly the chosen zoom; any other
      // transform on the way is the identity (the x-ray pane's own scale(1)).
      expect(scales.filter((s) => s !== 1)).toEqual([z, z]);
    }));
  });

  test('zoom 1 adds no scaling at all', () => {
    const html = renderToStaticMarkup(React.createElement(App, { initialZoom: 1, initialZoomMode: '100%' }));
    expect([...html.matchAll(/scale\(([0-9.]+)\)/g)].every((m) => Number(m[1]) === 1)).toBe(true);
  });
});

describe('split-utils', () => {
  const dims = fc.record({ width: fc.integer({ min: 1, max: 4000 }), height: fc.integer({ min: 1, max: 4000 }) });

  test('fit zoom is in [0.1, 1], never upscales, and a fitted viewport fits the padded container when the zoom is not clamped at 0.1', () => {
    check(300, fc.property(dims, dims, fc.integer({ min: 0, max: 64 }), (viewport, container, padding) => {
      const zoom = computeFitZoom(viewport, container, padding);
      expect(zoom).toBeGreaterThanOrEqual(0.1);
      expect(zoom).toBeLessThanOrEqual(1);
      const scaled = { width: Math.round(viewport.width * zoom), height: Math.round(viewport.height * zoom) };
      const available = { width: Math.max(container.width - padding * 2, 40), height: Math.max(container.height - padding * 2, 40) };
      // Rounding to two decimals may overshoot by up to 0.005 of the viewport, plus pixel rounding.
      if (zoom > 0.1) {
        expect(scaled.width).toBeLessThanOrEqual(available.width + viewport.width * 0.005 + 1);
        expect(scaled.height).toBeLessThanOrEqual(available.height + viewport.height * 0.005 + 1);
      }
    }));
  });

  test('clampSplitRatio is idempotent and stays in [0.1, 0.9]', () => {
    check(300, fc.property(fc.double({ noNaN: false }), (ratio) => {
      const once = clampSplitRatio(ratio);
      expect(once).toBeGreaterThanOrEqual(0.1);
      expect(once).toBeLessThanOrEqual(0.9);
      expect(clampSplitRatio(once)).toBe(once);
    }));
  });
});
