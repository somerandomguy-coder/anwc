import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { explainExitCode, explainUrl, formatExplainText, parseExplainArguments } from '../../packages/cli/src/explain.js';
import { explainResultSchema } from '../../packages/protocol/src/index.js';
import { labOrigin, shopOrigin } from './ports.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lab = labOrigin();

function lineOf(file: string, pattern: RegExp, after?: RegExp): number {
  const lines = readFileSync(`${root}${file}`, 'utf8').split(/\r?\n/);
  const start = after ? lines.findIndex((line) => after.test(line)) : 0;
  const index = lines.findIndex((line, i) => i >= start && pattern.test(line));
  return index + 1;
}

test.describe('anwc explain', () => {
  test.describe.configure({ mode: 'serial' });

  test('planted stacking trap: names both z-index lines and measures which overrides unblock the button', async ({ page }) => {
    test.setTimeout(60_000);
    const result = explainResultSchema.parse(await explainUrl(parseExplainArguments(['explain', `${lab}/?case=stacking-trap`, '--viewport', '1024x768'])));
    expect(explainExitCode(result)).toBe(0);
    expect(result.summary).toEqual({ pointerFindings: 1, explained: 1, unexplained: 0, unsupported: 0 });
    const [explanation] = result.explanations;
    expect(explanation!.target.source?.file).toBe('examples/tools-lab/src/main.tsx');
    expect(explanation!.blocker?.selector).toBe('aside.promo-banner');
    const model = explanation!.model!;
    expect(model).toMatchObject({ decidedBy: 'z-index', predictedTop: 'blocker', agreesWithHitTest: true, certainty: 'known' });
    expect(model.target).toMatchObject({ trapped: true, zIndex: 1, layer: 'positive-z' });
    expect(model.target.representative.selector).toBe('section.summary-card');
    expect(model.blocker).toMatchObject({ trapped: false, zIndex: 2, layer: 'positive-z' });

    // Independent oracle for the stylesheet lines: search the file itself.
    const zBlocker = explanation!.declarations.find((entry) => entry.property === 'z-index' && entry.value === '2')!;
    expect(zBlocker.location).toMatchObject({ file: 'examples/tools-lab/src/styles.css', status: 'known', line: lineOf('examples/tools-lab/src/styles.css', /^\s*z-index: 2;/, /^\.trap \.promo-banner \{/) });
    const zCard = explanation!.declarations.find((entry) => entry.property === 'z-index' && entry.value === '1')!;
    expect(zCard.location?.line).toBe(lineOf('examples/tools-lab/src/styles.css', /^\.summary-card \{.*z-index: 1/));
    expect(explanation!.declarations.find((entry) => entry.nodeId === explanation!.target.nodeId && entry.property === 'z-index')?.origin).toBe('initial');

    const outcomes = Object.fromEntries(explanation!.whatIfs.map((whatIf) => [whatIf.id, whatIf.outcome]));
    expect(outcomes).toEqual({
      'target-z-index': 'still-blocked',
      'target-positioned-z-index': 'still-blocked',
      'target-context-z-index': 'unblocked',
      'blocker-z-index-auto': 'unblocked'
    });
    expect(explanation!.whatIfs.every((whatIf) => whatIf.restored)).toBe(true);

    // Independent oracle for the what-ifs: apply each override as a stylesheet in a fresh page and ask the browser.
    await page.setViewportSize({ width: 1024, height: 768 });
    const topAtButton = async (css: string) => {
      await page.goto(`${lab}/?case=stacking-trap`);
      await page.locator('[data-anwc-key="pay-now"]').waitFor();
      if (css) await page.addStyleTag({ content: css });
      return await page.evaluate(() => {
        const button = document.querySelector('[data-anwc-key="pay-now"]')!;
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return hit === button || button.contains(hit) ? 'button' : 'other';
      });
    };
    expect(await topAtButton('')).toBe('other');
    expect(await topAtButton('[data-anwc-key="pay-now"] { z-index: 3 !important }')).toBe('other');
    expect(await topAtButton('[data-anwc-key="pay-now"] { position: relative !important; z-index: 3 !important }')).toBe('other');
    expect(await topAtButton('.summary-card { z-index: 3 !important }')).toBe('button');
    expect(await topAtButton('.promo-banner { z-index: auto !important }')).toBe('button');

    const text = formatExplainText(result);
    expect(text).toContain('examples/tools-lab/src/styles.css:');
    expect(text).toContain('decided by: z-index (2 vs 1)');
  });

  test('healthy control: no pointer finding, nothing explained, exit 0', async () => {
    const result = await explainUrl(parseExplainArguments(['explain', `${lab}/?case=stacking-trap&variant=healthy`, '--viewport', '1024x768']));
    expect(result.summary).toEqual({ pointerFindings: 0, explained: 0, unexplained: 0, unsupported: 0 });
    expect(explainExitCode(result)).toBe(0);
    expect(formatExplainText(result)).toContain('nothing to explain');
  });

  test('shop cookie notice: a positioned z-index:auto ancestor does not trap the button', async () => {
    test.setTimeout(60_000);
    const result = await explainUrl(parseExplainArguments(['explain', `${shopOrigin()}/lab?case=blocked-checkout`, '--viewport', '390x844']));
    const [explanation] = result.explanations;
    expect(explanation!.status).toBe('explained');
    expect(explanation!.model).toMatchObject({ decidedBy: 'paint-layer', target: { trapped: false, layer: 'z-auto-or-zero' }, blocker: { layer: 'positive-z', zIndex: 2 } });
    const outcomes = Object.fromEntries(explanation!.whatIfs.map((whatIf) => [whatIf.id, whatIf.outcome]));
    expect(outcomes['target-z-index']).toBe('still-blocked');
    expect(outcomes['target-positioned-z-index']).toBe('unblocked');
    expect(outcomes['target-context-z-index']).toBeUndefined();
    const declaration = explanation!.declarations.find((entry) => entry.property === 'z-index' && entry.value === '2')!;
    expect(declaration.location).toMatchObject({ file: 'examples/shop/src/styles.css', line: lineOf('examples/shop/src/styles.css', /^\.cookie-obstacle \{.*z-index: 2/), status: 'known' });
  });

  test('a scoped finding ref from another capture is refused', async () => {
    await expect(explainUrl(parseExplainArguments(['explain', `${lab}/?case=stacking-trap`, '--finding', 'c_00000000:f_n1_pointer_blocked_at_samples']))).rejects.toMatchObject({ code: 'CAPTURE_STALE', kind: 'REF_FROM_OTHER_CAPTURE' });
  });
});

test.describe('paint-order model examples', () => {
  test('in-flow siblings are estimated; flex items, opacity and the top layer are modelled', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(async () => { await import('/src/test-runtime.ts'); });
    const results = await page.evaluate(() => {
      document.body.innerHTML = `
        <div id="flow"><button id="flow-t" style="display:block;width:120px;height:40px">T</button><div id="flow-b" style="width:120px;height:40px;margin-top:-40px;background:#000"></div></div>
        <div id="flex" style="display:flex;position:relative;height:40px"><button id="flex-t" style="width:120px;z-index:2">T</button><div id="flex-b" style="position:absolute;inset:0;z-index:1"></div></div>
        <div id="op" style="position:relative;height:40px"><div style="opacity:.9"><button id="op-t" style="position:relative;z-index:99;width:120px">T</button></div><div id="op-b" style="position:absolute;inset:0;z-index:1"></div></div>
        <dialog id="dlg"><p id="dlg-b">Modal</p></dialog><button id="under">Under</button>`;
      (document.getElementById('dlg') as HTMLDialogElement).showModal();
      const api = window.__ANWC_TEST__!;
      const model = (t: string, b: string) => api.modelOcclusion(document.getElementById(t)!, document.getElementById(b)!);
      return { flow: model('flow-t', 'flow-b'), flex: model('flex-t', 'flex-b'), op: model('op-t', 'op-b'), dialog: model('under', 'dlg-b') };
    });
    expect(results.flow).toMatchObject({ status: 'modelled', model: { decidedBy: 'tree-order', certainty: 'estimated' } });
    expect(results.flex).toMatchObject({ status: 'modelled', model: { predictedTop: 'target', decidedBy: 'z-index' } });
    expect(results.op).toMatchObject({ status: 'modelled', model: { predictedTop: 'blocker', target: { trapped: true } } });
    expect(results.dialog).toMatchObject({ status: 'modelled', model: { decidedBy: 'top-layer', predictedTop: 'blocker' } });
  });
});
