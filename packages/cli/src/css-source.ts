import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { ExplainDeclaration, StylesheetLocation } from '@anwc/protocol';
import type { CDPSession, Page } from 'playwright';

/**
 * Finds where a CSS declaration was written, through the Chrome DevTools Protocol:
 * `CSS.getMatchedStylesForNode` gives the cascade for an element, and each rule's stylesheet
 * header names the `<style>` element it came from. The Vite dev server injects each imported CSS
 * file as `<style data-vite-dev-id="/abs/path/file.css">`, which names the file on disk.
 *
 * A location is `known` only when the stylesheet text the browser parsed equals the file on disk
 * (line endings normalised), so the line number is the file's own. When the texts differ (a
 * PostCSS transform, a preprocessor) it is `estimated` if the declaration's text is found on that
 * line of the file, and otherwise it is not reported at all.
 */

type CdpProperty = { name: string; value: string; important?: boolean; implicit?: boolean; disabled?: boolean; parsedOk?: boolean; range?: { startLine: number; startColumn: number } };
type CdpStyle = { styleSheetId?: string; cssProperties: CdpProperty[] };
type CdpRule = { styleSheetId?: string; origin: string; selectorList: { text: string }; style: CdpStyle };
type CdpMatched = { inlineStyle?: CdpStyle; matchedCSSRules?: Array<{ rule: CdpRule }> };
type SheetHeader = { styleSheetId: string; sourceURL: string; ownerNode?: number; startLine: number; startColumn: number; isInline: boolean };

export type DeclarationRequest = { nodeId: string; property: string };

function normalise(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export class CssSourceResolver {
  private readonly headers = new Map<string, SheetHeader>();
  private readonly sheetFiles = new Map<string, Promise<{ file: string; display: string; status: 'known' | 'estimated' | 'unmatched'; lines: string[] } | null>>();
  private documentRequested = false;

  private constructor(private readonly session: CDPSession, private readonly cwd: string) {}

  static async open(page: Page, cwd = process.cwd()): Promise<CssSourceResolver> {
    const session = await page.context().newCDPSession(page);
    const resolver = new CssSourceResolver(session, cwd);
    session.on('CSS.styleSheetAdded', (event: { header: SheetHeader }) => { resolver.headers.set(event.header.styleSheetId, event.header); });
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    return resolver;
  }

  async close(): Promise<void> {
    await this.session.detach().catch(() => undefined);
  }

  /** CDP DOM node id for the element the ANWC capture called `nodeId`. */
  private async cdpNode(nodeId: string): Promise<number | null> {
    if (!this.documentRequested) {
      await this.session.send('DOM.getDocument', { depth: 0 });
      this.documentRequested = true;
    }
    const evaluated = await this.session.send('Runtime.evaluate', {
      expression: `(() => { const api = window.__ANWC__; return api && api.explain ? (api.explain.elementForNodeId ? api.explain.elementForNodeId(${JSON.stringify(nodeId)}) : null) : null; })()`
    }) as { result: { objectId?: string } };
    const objectId = evaluated.result.objectId;
    if (!objectId) return null;
    const requested = await this.session.send('DOM.requestNode', { objectId }) as { nodeId: number };
    await this.session.send('Runtime.releaseObject', { objectId }).catch(() => undefined);
    return requested.nodeId || null;
  }

  private sheetFile(styleSheetId: string): Promise<{ file: string; display: string; status: 'known' | 'estimated' | 'unmatched'; lines: string[] } | null> {
    const cached = this.sheetFiles.get(styleSheetId);
    if (cached) return cached;
    const pending = (async () => {
      const header = this.headers.get(styleSheetId);
      if (!header || header.ownerNode === undefined) return null;
      const described = await this.session.send('DOM.describeNode', { backendNodeId: header.ownerNode }) as { node: { attributes?: string[] } };
      const attributes = described.node.attributes ?? [];
      const index = attributes.indexOf('data-vite-dev-id');
      if (index < 0 || index % 2 !== 0) return null;
      const id = attributes[index + 1];
      if (!id || !isAbsolute(id)) return null;
      let onDisk: string;
      try {
        onDisk = normalise(await readFile(id, 'utf8'));
      } catch {
        return null;
      }
      const parsed = await this.session.send('CSS.getStyleSheetText', { styleSheetId }) as { text: string };
      const display = relative(this.cwd, resolve(id)).split('\\').join('/');
      const file = display.startsWith('..') ? resolve(id).split('\\').join('/') : display;
      // The injected text may carry a trailing source-map comment; compare the file's own text only.
      const sheetText = normalise(parsed.text).replace(/\n?\/\*# sourceMappingURL=[^*]*\*\/\s*$/, '');
      const status: 'known' | 'unmatched' = sheetText.trimEnd() === onDisk.trimEnd() ? 'known' : 'unmatched';
      return { file, display, status, lines: onDisk.split('\n') };
    })().catch(() => null);
    this.sheetFiles.set(styleSheetId, pending);
    return pending;
  }

  private async locate(styleSheetId: string | undefined, property: CdpProperty): Promise<StylesheetLocation | null> {
    if (!styleSheetId || !property.range) return null;
    const header = this.headers.get(styleSheetId);
    const sheet = await this.sheetFile(styleSheetId);
    if (!header || !sheet) return null;
    const line = property.range.startLine + (header.isInline ? header.startLine : 0) + 1;
    const column = property.range.startColumn + 1;
    if (sheet.status === 'known') return { file: sheet.file, line, column, status: 'known', method: 'cdp-matched-styles; stylesheet text equals the file' };
    const written = sheet.lines[line - 1] ?? '';
    if (written.includes(property.name)) return { file: sheet.file, line, column, status: 'estimated', method: 'cdp-matched-styles; stylesheet text differs from the file, property found on that line' };
    return null;
  }

  /** The declaration that gives `property` its value on the element, with where it was written. */
  async resolve(request: DeclarationRequest, computedValue: string): Promise<ExplainDeclaration> {
    const base = { nodeId: request.nodeId, property: request.property, value: computedValue };
    const node = await this.cdpNode(request.nodeId).catch(() => null);
    if (node === null) return { ...base, origin: 'unknown', selector: null, location: null };
    let matched: CdpMatched;
    try {
      matched = await this.session.send('CSS.getMatchedStylesForNode', { nodeId: node }) as CdpMatched;
    } catch {
      return { ...base, origin: 'unknown', selector: null, location: null };
    }
    type Candidate = { origin: ExplainDeclaration['origin']; selector: string | null; styleSheetId: string | undefined; property: CdpProperty };
    const candidates: Candidate[] = [];
    const declares = (style: CdpStyle | undefined) => (style?.cssProperties ?? []).filter((entry) => entry.name === request.property && !entry.disabled && entry.parsedOk !== false && !entry.implicit && entry.range);
    // Cascade order, lowest priority first: matched rules in the order CDP returns them, then inline style.
    for (const { rule } of matched.matchedCSSRules ?? []) {
      for (const property of declares(rule.style)) {
        candidates.push({ origin: rule.origin === 'user-agent' ? 'user-agent' : 'author', selector: rule.selectorList.text, styleSheetId: rule.style.styleSheetId ?? rule.styleSheetId, property });
      }
    }
    for (const property of declares(matched.inlineStyle)) candidates.push({ origin: 'inline', selector: null, styleSheetId: matched.inlineStyle?.styleSheetId, property });
    const important = candidates.filter((candidate) => candidate.property.important);
    const winner = (important.length > 0 ? important : candidates).at(-1);
    if (!winner) return { ...base, origin: 'initial', selector: null, location: null };
    const location = winner.origin === 'author' ? await this.locate(winner.styleSheetId, winner.property) : null;
    return { ...base, origin: winner.origin, selector: winner.selector, location };
  }

  /**
   * Width-based `@media` rules in Vite-injected stylesheets, with their source lines, read from
   * the files on disk (the CSSOM keeps no line numbers).
   */
  async mediaRules(): Promise<Array<{ query: string; file: string; line: number; status: 'known' | 'estimated' }>> {
    const rules: Array<{ query: string; file: string; line: number; status: 'known' | 'estimated' }> = [];
    for (const styleSheetId of this.headers.keys()) {
      const sheet = await this.sheetFile(styleSheetId);
      if (!sheet) continue;
      sheet.lines.forEach((text, index) => {
        for (const match of text.matchAll(/@media([^{]*)\{/g)) {
          rules.push({ query: match[1]!.trim(), file: sheet.file, line: index + 1, status: sheet.status === 'known' ? 'known' : 'estimated' });
        }
      });
    }
    return rules;
  }
}
