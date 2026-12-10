import type { Measurement } from '@anwc/protocol';
import { stackingContextReasons } from './stacking.js';

export type RemeasureOptions = {
  maxSamplesPerNode?: number;
  textLimit?: number;
};

export type RemeasureResult = {
  nodeIds: string[];
  nodes: Measurement[];
  timingsMs: number;
};

type RuntimeDeps = {
  // Wired from `index.ts`; keep `state` loosely typed to avoid a circular type dependency.
  measure(element: Element, selected: Set<Element>, state: object, textLimit: number, maxSamplesPerNode: number): Measurement;
  stateFor(document: Document): object;
  elementForNodeId(id: string): Element | null;
  elementsWithNodeIds(): Element[];
};

let deps: RuntimeDeps | null = null;

/** Wired from `index.ts` after `measure` exists; avoids a circular import at module init. */
export function wireRemeasure(runtime: RuntimeDeps): void {
  deps = runtime;
}

const defaultLimits = { maxSamplesPerNode: 25, textLimit: 160 };

function clipsDescendants(element: Element): boolean {
  const style = getComputedStyle(element);
  return ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowX) || ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowY);
}

/** Requested nodes plus clip and stacking ancestors, in document order. */
export function expandRemeasureScope(requestedNodeIds: string[], elementForNodeId: (id: string) => Element | null): Element[] {
  const scope = new Set<Element>();
  const ordered: Element[] = [];
  const push = (element: Element) => {
    if (scope.has(element)) return;
    scope.add(element);
    ordered.push(element);
  };
  for (const id of requestedNodeIds) {
    const element = elementForNodeId(id);
    if (!element) continue;
    push(element);
    for (let parent = element.parentElement; parent; parent = parent.parentElement) if (clipsDescendants(parent)) push(parent);
    for (let current: Element | null = element; current; current = current.parentElement) if (stackingContextReasons(current).length > 0) push(current);
  }
  ordered.sort((left, right) => {
    const position = left.compareDocumentPosition(right);
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });
  return ordered;
}

/**
 * Re-measure `nodeIds` and their clip and stacking ancestors using the same `measure` path as
 * `capture`, without waiting for readiness or re-discovering the page.
 */
export function remeasure(nodeIds: string[], options: RemeasureOptions = {}): RemeasureResult {
  if (!deps) throw new Error('ANWC_REMEASURE_NOT_WIRED');
  const limits = { ...defaultLimits, ...options };
  if (!Number.isInteger(limits.maxSamplesPerNode) || limits.maxSamplesPerNode < 1 || limits.maxSamplesPerNode > defaultLimits.maxSamplesPerNode) {
    throw new RangeError(`maxSamplesPerNode must be an integer from 1 to ${defaultLimits.maxSamplesPerNode}.`);
  }
  const started = performance.now();
  const state = deps.stateFor(document);
  const selected = new Set(deps.elementsWithNodeIds());
  const scope = expandRemeasureScope(nodeIds, deps.elementForNodeId);
  const nodes = scope.map((element) => deps!.measure(element, selected, state, limits.textLimit, limits.maxSamplesPerNode));
  return { nodeIds: nodes.map((node) => node.nodeId), nodes, timingsMs: Math.round(performance.now() - started) };
}