import { expect, test } from '@playwright/test';
import fc from 'fast-check';
import { corpus } from '../property/config.js';

/**
 * Oracle for the explain paint-order model (packages/runtime/src/stacking.ts): random stacking
 * trees are laid out by Chromium and the model's predicted top element is compared with the
 * browser's own hit test (`elementFromPoint`) at a point both leaves cover.
 *
 * Property: whenever the model says its answer is `known`, it agrees with the hit test. An
 * `estimated` answer (in-flow content ordered by tree order) may disagree; `anwc explain` then
 * reports the finding as unexplained instead of using the model, so those cases are counted but
 * not required to agree.
 */

type WrapperStyle = { position: 'static' | 'relative' | 'absolute' | 'fixed' | 'sticky'; zIndex: 'auto' | '-1' | '0' | '1' | '2' | '3'; opacity: '1' | '0.95'; transform: 'none' | 'translateX(0px)'; isolation: 'auto' | 'isolate' };

const wrapperStyle: fc.Arbitrary<WrapperStyle> = fc.record({
  position: fc.constantFrom('static', 'static', 'relative', 'absolute', 'fixed', 'sticky'),
  zIndex: fc.constantFrom('auto', 'auto', '-1', '0', '1', '2', '3'),
  opacity: fc.constantFrom('1', '1', '1', '0.95'),
  transform: fc.constantFrom('none', 'none', 'none', 'translateX(0px)'),
  isolation: fc.constantFrom('auto', 'auto', 'auto', 'isolate')
});

const branch = fc.array(wrapperStyle, { minLength: 0, maxLength: 3 });
const leafStyle = fc.record({ position: fc.constantFrom('static', 'relative'), zIndex: fc.constantFrom('auto', '1', '4') });
const scenario = fc.record({
  targetPath: branch,
  blockerPath: branch,
  targetLeaf: leafStyle,
  blockerLeaf: leafStyle,
  blockerFirst: fc.boolean(),
  arenaPositioned: fc.boolean()
});

function css(style: WrapperStyle): string {
  const inset = style.position === 'absolute' || style.position === 'fixed' ? 'inset:0;' : '';
  return `position:${style.position};${inset}z-index:${style.zIndex};opacity:${style.opacity};transform:${style.transform};isolation:${style.isolation};width:200px;height:120px;`;
}

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

function html(index: number, value: Scenario): string {
  const wrap = (path: WrapperStyle[], inner: string) => path.reduceRight((content, style) => `<div style="${css(style)}">${content}</div>`, inner);
  const leaf = (tag: string, id: string, style: { position: string; zIndex: string }) =>
    `<${tag} id="${id}-${index}" style="display:block;margin:0;padding:0;border:0;width:200px;height:40px;position:${style.position};z-index:${style.zIndex};background:#888">${tag === 'button' ? 'T' : 'B'}</${tag}>`;
  const target = `<div style="grid-area:1/1;width:200px;height:120px">${wrap(value.targetPath, leaf('button', 't', value.targetLeaf))}</div>`;
  const blocker = `<div style="grid-area:1/1;width:200px;height:120px">${wrap(value.blockerPath, leaf('div', 'b', value.blockerLeaf))}</div>`;
  return `<div id="arena-${index}" style="display:grid;width:200px;height:120px;${value.arenaPositioned ? 'position:relative;' : ''}">${value.blockerFirst ? blocker + target : target + blocker}</div>`;
}

test('the paint-order model agrees with the browser hit test whenever it claims a known answer', async ({ page }) => {
  test.setTimeout(120_000);
  const cases = corpus(scenario, 160);
  await page.goto('/');
  await page.evaluate(async () => { await import('/src/test-runtime.ts'); });
  const results: Array<{ index: number; actual: string; predicted: string | null; certainty: string | null; decidedBy: string | null; reason: string | null }> = [];
  for (const [index, value] of cases.entries()) {
    const result = await page.evaluate(({ markup, index: i }) => {
      for (const node of document.querySelectorAll('style, link[rel="stylesheet"]')) node.remove();
      document.body.setAttribute('style', 'margin:0');
      document.body.innerHTML = markup;
      window.scrollTo(0, 0);
      const target = document.getElementById(`t-${i}`)!;
      const blocker = document.getElementById(`b-${i}`)!;
      const hit = document.elementFromPoint(100, 20);
      const actual = !hit ? 'none' : target.contains(hit) ? 'target' : blocker.contains(hit) ? 'blocker' : 'other';
      const model = window.__ANWC_TEST__!.modelOcclusion(target, blocker);
      if (model.status === 'unsupported') return { actual, predicted: null, certainty: null, decidedBy: null, reason: model.reason };
      return { actual, predicted: model.model.predictedTop, certainty: model.model.certainty, decidedBy: model.model.decidedBy, reason: null };
    }, { markup: html(index, value), index });
    results.push({ index, ...result });
  }

  const comparable = results.filter((entry) => (entry.actual === 'target' || entry.actual === 'blocker') && entry.predicted !== null);
  const known = comparable.filter((entry) => entry.certainty === 'known');
  const knownDisagreements = known.filter((entry) => entry.actual !== entry.predicted).map((entry) => ({ ...entry, case: cases[entry.index] }));
  expect(knownDisagreements, JSON.stringify(knownDisagreements.slice(0, 3), null, 2)).toEqual([]);

  // The corpus must actually exercise the model: every way of deciding appears, both outcomes occur.
  expect(known.length).toBeGreaterThan(cases.length / 3);
  const decided = new Set(known.map((entry) => entry.decidedBy));
  for (const way of ['paint-layer', 'z-index', 'tree-order']) expect(decided, `decidedBy ${way} never occurred`).toContain(way);
  expect(new Set(known.map((entry) => entry.actual))).toEqual(new Set(['target', 'blocker']));

  const estimated = comparable.filter((entry) => entry.certainty === 'estimated');
  test.info().annotations.push({ type: 'corpus', description: `${cases.length} cases, ${known.length} known (all agree), ${estimated.length} estimated (${estimated.filter((entry) => entry.actual === entry.predicted).length} agree), ${results.length - comparable.length} not comparable` });
});
