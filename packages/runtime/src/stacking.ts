/**
 * Paint-order model for one covered control: why the blocker is painted (and hit-tested) above
 * the target. Implements the stacking-context rules of CSS 2 Appendix E and CSS Positioned
 * Layout 3, simplified to four layers per context plus the top layer:
 *
 *   negative z-index  <  in-flow content  <  positioned z-index auto/0  <  positive z-index
 *
 * In-flow content (non-positioned blocks, floats and inline content) is ordered by tree order
 * here; the real order also separates block backgrounds from inline content, so a comparison that
 * relies on it is `estimated`. Everything else follows the spec. The caller checks the predicted
 * winner against `elementFromPoint` and refuses to report a model that disagrees.
 */

export type ContextReason = { text: string; properties: string[] };
export type PaintLayer = 'negative-z' | 'in-flow' | 'z-auto-or-zero' | 'positive-z' | 'top-layer';
export type DecidedBy = 'top-layer' | 'paint-layer' | 'z-index' | 'tree-order';

export type SideModel = {
  representative: Element;
  layer: PaintLayer;
  zIndex: number;
  /** Stacking contexts from the element (inclusive) up to, but excluding, the shared context. */
  contexts: Array<{ element: Element; reasons: ContextReason[] }>;
  trapped: boolean;
};

export type OcclusionModel = {
  sharedContext: { element: Element; reasons: ContextReason[] };
  target: SideModel;
  blocker: SideModel;
  decidedBy: DecidedBy;
  predictedTop: 'target' | 'blocker';
  certainty: 'known' | 'estimated';
};

export type OcclusionResult =
  | { status: 'modelled'; model: OcclusionModel }
  | { status: 'unsupported'; reason: string };

const LAYER_RANK: Record<PaintLayer, number> = { 'negative-z': 0, 'in-flow': 1, 'z-auto-or-zero': 2, 'positive-z': 3, 'top-layer': 4 };

const EFFECT_PROPERTIES: ReadonlyArray<readonly [keyof CSSStyleDeclaration, string]> = [
  ['transform', 'transform'], ['scale', 'scale'], ['rotate', 'rotate'], ['translate', 'translate'],
  ['filter', 'filter'], ['backdropFilter', 'backdrop-filter'], ['perspective', 'perspective'],
  ['clipPath', 'clip-path'], ['maskImage', 'mask-image']
];

/** Properties whose `will-change` creates a stacking context even before they change. */
const WILL_CHANGE_CONTEXT = new Set(['opacity', 'transform', 'scale', 'rotate', 'translate', 'filter', 'backdrop-filter', 'perspective', 'clip-path', 'mask', 'mask-image', 'isolation', 'mix-blend-mode', 'z-index', 'position', 'contain']);

function matchesSafely(element: Element, selector: string): boolean {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}

export function inTopLayer(element: Element): boolean {
  return matchesSafely(element, ':modal') || matchesSafely(element, ':popover-open') || matchesSafely(element, ':fullscreen');
}

function isFlexOrGridItem(element: Element): boolean {
  const parent = element.parentElement;
  if (!parent) return false;
  return ['flex', 'inline-flex', 'grid', 'inline-grid'].includes(getComputedStyle(parent).display);
}

/** Whether `z-index` applies to the element: positioned boxes, and flex and grid items. */
export function zIndexApplies(element: Element, style: CSSStyleDeclaration = getComputedStyle(element)): boolean {
  return style.position !== 'static' || isFlexOrGridItem(element);
}

/** Why the browser makes `element` a stacking context. Empty when it does not. */
export function stackingContextReasons(element: Element): ContextReason[] {
  if (element === element.ownerDocument.documentElement) return [{ text: 'root element', properties: [] }];
  const style = getComputedStyle(element);
  const reasons: ContextReason[] = [];
  const zSet = style.zIndex !== 'auto';
  if ((style.position === 'absolute' || style.position === 'relative') && zSet) {
    reasons.push({ text: `position: ${style.position} with z-index: ${style.zIndex}`, properties: ['position', 'z-index'] });
  }
  if (style.position === 'fixed' || style.position === 'sticky') reasons.push({ text: `position: ${style.position}`, properties: ['position'] });
  if (style.position === 'static' && zSet && isFlexOrGridItem(element)) {
    reasons.push({ text: `flex or grid item with z-index: ${style.zIndex}`, properties: ['z-index'] });
  }
  if (style.containerType === 'size' || style.containerType === 'inline-size') reasons.push({ text: `container-type: ${style.containerType}`, properties: ['container-type'] });
  if (Number(style.opacity) < 1) reasons.push({ text: `opacity: ${style.opacity}`, properties: ['opacity'] });
  if (style.mixBlendMode && style.mixBlendMode !== 'normal') reasons.push({ text: `mix-blend-mode: ${style.mixBlendMode}`, properties: ['mix-blend-mode'] });
  for (const [key, property] of EFFECT_PROPERTIES) {
    const value = style[key];
    if (typeof value === 'string' && value !== '' && value !== 'none') reasons.push({ text: `${property}: ${value}`, properties: [property] });
  }
  if (style.isolation === 'isolate') reasons.push({ text: 'isolation: isolate', properties: ['isolation'] });
  const willChange = style.willChange.split(',').map((value) => value.trim()).filter((value) => WILL_CHANGE_CONTEXT.has(value));
  if (willChange.length > 0) reasons.push({ text: `will-change: ${willChange.join(', ')}`, properties: ['will-change'] });
  if (/\b(layout|paint|strict|content)\b/.test(style.contain)) reasons.push({ text: `contain: ${style.contain}`, properties: ['contain'] });
  if (inTopLayer(element)) reasons.push({ text: 'in the top layer (modal dialog, open popover or fullscreen)', properties: [] });
  return reasons;
}

function ancestorsInclusive(element: Element): Element[] {
  const chain: Element[] = [];
  for (let current: Element | null = element; current; current = current.parentElement) chain.push(current);
  return chain;
}

/** The elements strictly between `ancestor` and `element`, plus `element`, top-down. */
function pathBelow(ancestor: Element, element: Element): Element[] {
  const path: Element[] = [];
  for (let current: Element | null = element; current && current !== ancestor; current = current.parentElement) path.push(current);
  return path.reverse();
}

function effectiveZ(element: Element): number {
  const style = getComputedStyle(element);
  if (!zIndexApplies(element, style) || style.zIndex === 'auto') return 0;
  const value = Number.parseInt(style.zIndex, 10);
  return Number.isFinite(value) ? value : 0;
}

function sideModel(element: Element, shared: Element): SideModel {
  const path = pathBelow(shared, element);
  const contextOnPath = path.find((candidate) => stackingContextReasons(candidate).length > 0);
  let representative: Element;
  let layer: PaintLayer;
  let zIndex = 0;
  if (contextOnPath) {
    representative = contextOnPath;
    if (inTopLayer(contextOnPath)) layer = 'top-layer';
    else {
      zIndex = effectiveZ(contextOnPath);
      layer = zIndex < 0 ? 'negative-z' : zIndex > 0 ? 'positive-z' : 'z-auto-or-zero';
    }
  } else {
    // No stacking context below the shared one: the nearest positioned box paints this element
    // (as a pseudo stacking context at z-index auto), or it is plain in-flow content.
    const positioned = [...path].reverse().find((candidate) => getComputedStyle(candidate).position !== 'static');
    representative = positioned ?? element;
    layer = positioned ? 'z-auto-or-zero' : 'in-flow';
  }
  const contexts = ancestorsInclusive(element)
    .filter((candidate) => candidate !== shared && shared.contains(candidate))
    .map((candidate) => ({ element: candidate, reasons: stackingContextReasons(candidate) }))
    .filter((link) => link.reasons.length > 0);
  // Trapped only inside a real stacking context: a positioned z-index:auto ancestor is not one, so
  // the element's own position and z-index can still lift it into the shared context.
  return { representative, layer, zIndex, contexts, trapped: contextOnPath !== undefined && contextOnPath !== element };
}

/** -1 when `a` precedes `b` in tree order, 1 when it follows. */
function treeOrder(a: Element, b: Element): number {
  const position = a.compareDocumentPosition(b);
  if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
  if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  return 0;
}

/** Models why `blocker` (the element `elementFromPoint` returned) is above `target`. */
export function modelOcclusion(target: Element, blocker: Element): OcclusionResult {
  if (target === blocker || target.contains(blocker) || blocker.contains(target)) {
    return { status: 'unsupported', reason: 'The target and the blocker are nested, so paint order does not separate them.' };
  }
  if (target.ownerDocument !== blocker.ownerDocument) return { status: 'unsupported', reason: 'The target and the blocker are in different documents.' };
  for (const element of [...ancestorsInclusive(target), ...ancestorsInclusive(blocker)]) {
    const style = getComputedStyle(element);
    if (style.transformStyle === 'preserve-3d') return { status: 'unsupported', reason: 'A 3D rendering context (transform-style: preserve-3d) orders by depth, which this model does not compute.' };
  }
  const targetTop = ancestorsInclusive(target).find(inTopLayer) ?? null;
  const blockerTop = ancestorsInclusive(blocker).find(inTopLayer) ?? null;
  if (targetTop && blockerTop && targetTop !== blockerTop) {
    return { status: 'unsupported', reason: 'Both elements are in different top-layer elements; their order depends on when each was opened.' };
  }

  // Lowest stacking context that contains both (the root always does).
  const blockerAncestors = new Set(ancestorsInclusive(blocker));
  const shared = ancestorsInclusive(target).slice(1).find((candidate) => blockerAncestors.has(candidate) && stackingContextReasons(candidate).length > 0)
    ?? target.ownerDocument.documentElement;
  const targetSide = sideModel(target, shared);
  const blockerSide = sideModel(blocker, shared);
  const sharedContext = { element: shared, reasons: stackingContextReasons(shared) };

  let decidedBy: DecidedBy;
  let blockerAbove: boolean;
  let certainty: 'known' | 'estimated' = 'known';
  if (blockerSide.layer === 'top-layer' || targetSide.layer === 'top-layer') {
    decidedBy = 'top-layer';
    blockerAbove = blockerSide.layer === 'top-layer';
  } else if (blockerSide.layer !== targetSide.layer) {
    decidedBy = 'paint-layer';
    blockerAbove = LAYER_RANK[blockerSide.layer] > LAYER_RANK[targetSide.layer];
  } else if (blockerSide.zIndex !== targetSide.zIndex) {
    decidedBy = 'z-index';
    blockerAbove = blockerSide.zIndex > targetSide.zIndex;
  } else {
    decidedBy = 'tree-order';
    const [a, b] = blockerSide.representative === targetSide.representative ? [blocker, target] : [blockerSide.representative, targetSide.representative];
    blockerAbove = treeOrder(a, b) > 0;
    if (blockerSide.layer === 'in-flow' || blockerSide.representative === targetSide.representative) certainty = 'estimated';
  }
  return {
    status: 'modelled',
    model: { sharedContext, target: targetSide, blocker: blockerSide, decidedBy, predictedTop: blockerAbove ? 'blocker' : 'target', certainty }
  };
}
