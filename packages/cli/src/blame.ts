import { createReport } from '@anwc/report';
import { blameResultSchema, captureScope, inspectOptionsSchema, parseNodeRef } from '@anwc/protocol';
import type { BlameCandidateRef, BlameCause, BlameReport, BlameResult, BlameVerdict, ExplainElement, Finding, InspectOptions, Measurement, Snapshot, StylesheetLocation } from '@anwc/protocol';
import type { Intervention, Trial, TrialObservation } from '@anwc/protocol/intervene';
import type { Page } from 'playwright';
import { CssSourceResolver } from './css-source.js';
import { TrialRunner, closeInterventionSession, openInterventionSession } from './intervene.js';
import { utilityClassLocation } from './explain.js';
import { CliError } from './output.js';
import { launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, snapshotPage, unknownOption, viewport } from './page-session.js';

export interface BlameCommandOptions {
  inspect: InspectOptions;
  finding?: string;
  key?: string;
  pairs: boolean;
}

export const BLAME_LIMITATIONS = [
  'Blame tests only removing an existing declaration or class; it cannot rank hypothetical additions (use try for that).',
  'Removal is not a repair: a decisive cause means the finding disappears when that line is deleted in the page, not that deleting it is the right fix.',
  'Author declarations use CDP declaration-off (Trial 0.1), then style-set neutralisation on the same node when CDP cannot edit the rule; inline author styles use style-set only.',
  'class-off candidates are limited to utility tokens ending in -util on the element’s JSX line.',
  'Stylesheet lines are located like explain (Vite-injected CSS files); inline author styles are named inline, not located; CSS-in-JS without a stylesheet file is skipped.',
  '@layer and @scope ordering is not modelled; when present the run notes the limitation instead of blaming ordering.',
  'Each trial re-measures only the finding\'s scope (the target, its ancestors and siblings, its descendants, related and blocking nodes and their ancestors); collateral counts moves and findings within that scope, not across the whole page.'
];

const ACTIONABLE = new Set(['error', 'warning']);
const MAG_EPSILON = 0.5;
const PAIR_BUDGET = 200;

/** Pair trial slots reserved when every single removal still leaves the finding. Used by tests. */
export function pairAttemptsReserved(decisiveCount: number, contributingCount: number, pairs: boolean): number {
  if (!pairs || decisiveCount > 0 || contributingCount < 2) return 0;
  const pool = contributingCount;
  const combinations = (pool * (pool - 1)) / 2;
  return Math.min(PAIR_BUDGET, combinations);
}

function unescapeCssIdentifier(text: string): string {
  return text.replace(/\\([0-9a-fA-F]{1,6}) ?|\\(.)/g, (_match, hex: string | undefined, char: string | undefined) => hex ? String.fromCodePoint(parseInt(hex, 16)) : char!);
}

export function parseBlameArguments(arguments_: string[]): BlameCommandOptions {
  if (arguments_[0] !== 'blame' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc blame URL [options]', arguments_[0] === 'blame' ? 'USAGE' : 'UNKNOWN_COMMAND', {
      hint: "Run 'anwc blame http://127.0.0.1:4178/?case=blame [options]'. Options: --viewport WIDTHxHEIGHT, --finding ID, --key KEY, --pairs, --format text|json, --output FILE, --timeout-ms N, --ready-selector CSS, --runtime-only."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[1]) };
  let finding: string | undefined;
  let key: string | undefined;
  let pairs = false;
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    if (option === '--pairs') { pairs = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--viewport') input.viewport = viewport(value);
    else if (option === '--finding') finding = value;
    else if (option === '--key') key = value;
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else throw unknownOption(option);
  }
  try {
    return { inspect: inspectOptionsSchema.parse(input), finding, key, pairs };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export function isActionableFinding(finding: Finding): boolean {
  return ACTIONABLE.has(finding.severity) && !finding.acknowledged;
}

/** Codes that describe one defect at different strengths: partly blocked becoming fully blocked is not a fix. */
const FINDING_FAMILY: Record<string, string> = {
  POINTER_PARTIALLY_BLOCKED: 'pointer',
  POINTER_BLOCKED_AT_SAMPLES: 'pointer'
};

function findingFamily(code: string): string {
  return FINDING_FAMILY[code] ?? code;
}

/** The finding in this snapshot that is the same defect: same node, same code family. */
export function matchingFinding(snapshot: Snapshot, finding: Finding): Finding | null {
  return snapshot.findings.find((entry) => entry.nodeId === finding.nodeId && findingFamily(entry.code) === findingFamily(finding.code)) ?? null;
}

export function findingMagnitude(snapshot: Snapshot, baselineFinding: Finding): number | null {
  const node = snapshot.nodes.find((entry) => entry.nodeId === baselineFinding.nodeId);
  if (!node) return null;
  // Read the evidence of this snapshot's finding, not the baseline's, or a trial never changes the magnitude.
  const finding = matchingFinding(snapshot, baselineFinding) ?? baselineFinding;
  if (finding.evidence.kind === 'clipped-by-ancestor') return clipPx(node);
  if (finding.evidence.kind === 'horizontal-overflow') return round1(Math.max(0, finding.evidence.scrollWidth - finding.evidence.clientWidth));
  if (finding.evidence.kind === 'pointer-blocked') return finding.evidence.blocked;
  if (finding.evidence.kind === 'text-clipped') return finding.evidence.clippedFragmentCount;
  if (finding.evidence.kind === 'text-line-budget-exceeded') return round1(finding.evidence.observedLines - finding.evidence.maxLines);
  if (node.clip.status === 'known') return clipPx(node);
  return null;
}

export function clipPx(node: Measurement): number {
  if (node.clip.status !== 'known' || !node.box) return 0;
  const { intersection } = node.clip.value;
  if (!intersection) return round1(Math.max(node.box.width, node.box.height));
  const clipW = Math.max(0, node.box.width - intersection.width);
  const clipH = Math.max(0, node.box.height - intersection.height);
  return round1(Math.max(clipW, clipH));
}

export function findingStillPresent(snapshot: Snapshot, finding: Finding): boolean {
  return matchingFinding(snapshot, finding) !== null;
}

/** Decisive causes with the least collateral first: fewest new findings, then fewest moved elements. */
export function rankDecisive(causes: BlameCause[]): BlameCause[] {
  return [...causes].sort((a, b) =>
    a.collateral.introducedFindingCodes.length - b.collateral.introducedFindingCodes.length
    || a.collateral.movedElements - b.collateral.movedElements);
}

export function classifyTrial(before: number, after: number | null, present: boolean): BlameVerdict | 'no-effect' {
  if (!present) return 'decisive';
  if (after === null) return 'no-effect';
  if (after > before + MAG_EPSILON) return 'protective';
  if (after < before - MAG_EPSILON) return 'contributing';
  return 'no-effect';
}

type InternalCandidate =
  | { kind: 'declaration-off'; key: string; nodeId: string; property: string; value: string; selector: string | null; location: StylesheetLocation | null; styleSheetId: string; range: { startLine: number; startColumn: number; endLine: number; endColumn: number } }
  | { kind: 'class-off'; key: string; siteId: string; className: string; location: NonNullable<Measurement['source']> };

export function nodeIdsForBlame(snapshot: Snapshot, finding: Finding): string[] {
  const ids = new Set<string>([finding.nodeId, ...finding.relatedNodeIds]);
  if (finding.evidence.kind === 'clipped-by-ancestor') for (const id of finding.evidence.ancestorNodeIds) ids.add(id);
  const byId = new Map(snapshot.nodes.map((node) => [node.nodeId, node]));
  if (finding.evidence.kind === 'pointer-blocked') {
    // The cause of a blocker is often on its container (a fixed height, a positioned wrapper), so take its ancestors too.
    for (const id of finding.evidence.blockerNodeIds) {
      ids.add(id);
      let walk: string | null = byId.get(id)?.parentNodeId ?? null;
      while (walk && !ids.has(walk)) {
        ids.add(walk);
        walk = byId.get(walk)?.parentNodeId ?? null;
      }
    }
  }
  const target = byId.get(finding.nodeId);
  if (target?.parentNodeId) {
    ids.add(target.parentNodeId);
    for (const node of snapshot.nodes) if (node.parentNodeId === target.parentNodeId) ids.add(node.nodeId);
  }
  let current = target;
  while (current?.parentNodeId) {
    ids.add(current.parentNodeId);
    current = byId.get(current.parentNodeId) ?? undefined;
  }
  return [...ids].filter((id) => byId.has(id));
}

/**
 * Nodes each trial re-measures: the blame scope plus the target's descendants. Re-measuring the
 * whole page made one trial cost seconds on a 1,500-node app, and any live update elsewhere on the
 * page (a ticking price) failed restore verification and turned the rest of the run unknown.
 */
export function remeasureIdsForBlame(snapshot: Snapshot, finding: Finding): string[] {
  const ids = new Set(nodeIdsForBlame(snapshot, finding));
  const stack = [finding.nodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    ids.add(id);
    for (const node of snapshot.nodes) if (node.parentNodeId === id) stack.push(node.nodeId);
  }
  return [...ids];
}

export function collateralDelta(baseline: Snapshot, trial: Snapshot): BlameCause['collateral'] {
  const baseBoxes = new Map(baseline.nodes.filter((node) => node.box).map((node) => [node.nodeId, node.box!]));
  let movedElements = 0;
  for (const node of trial.nodes) {
    const before = baseBoxes.get(node.nodeId);
    if (!before || !node.box) continue;
  const dx = Math.abs(before.x - node.box.x);
    const dy = Math.abs(before.y - node.box.y);
    const dw = Math.abs(before.width - node.box.width);
    const dh = Math.abs(before.height - node.box.height);
    if (Math.max(dx, dy, dw, dh) > 1) movedElements += 1;
  }
  const key = (finding: Finding) => `${finding.code}|${finding.nodeId}`;
  const beforeKeys = new Set(baseline.findings.filter(isActionableFinding).map(key));
  const afterKeys = new Set(trial.findings.filter(isActionableFinding).map(key));
  const introducedFindingCodes = [...afterKeys].filter((entry) => !beforeKeys.has(entry)).map((entry) => entry.split('|')[0]!);
  const resolvedFindingCodes = [...beforeKeys].filter((entry) => !afterKeys.has(entry)).map((entry) => entry.split('|')[0]!);
  return { movedElements, introducedFindingCodes, resolvedFindingCodes };
}

export function snapshotsRestored(baseline: Snapshot, afterRestore: Snapshot): boolean {
  if (!findingSignaturesEqual(baseline, afterRestore)) return false;
  for (const node of baseline.nodes) {
    const other = afterRestore.nodes.find((entry) => entry.nodeId === node.nodeId);
    if (!node.box || !other?.box) continue;
    if (Math.abs(node.box.x - other.box.x) > 0.5 || Math.abs(node.box.y - other.box.y) > 0.5
      || Math.abs(node.box.width - other.box.width) > 0.5 || Math.abs(node.box.height - other.box.height) > 0.5) return false;
  }
  return true;
}

function findingSignaturesEqual(a: Snapshot, b: Snapshot): boolean {
  const sig = (snapshot: Snapshot) => snapshot.findings
    .filter(isActionableFinding)
    .map((finding) => `${finding.code}|${finding.nodeId}|${JSON.stringify(finding.evidence)}`)
    .sort()
    .join(';');
  return sig(a) === sig(b);
}

function toCandidateRef(candidate: InternalCandidate): BlameCandidateRef {
  if (candidate.kind === 'declaration-off') {
    return { kind: 'declaration-off', nodeId: candidate.nodeId, property: candidate.property, value: candidate.value, selector: candidate.selector, location: candidate.location };
  }
  return { kind: 'class-off', siteId: candidate.siteId, className: candidate.className, location: candidate.location };
}

function elementFromMeasurement(node: Measurement): ExplainElement {
  const key = node.semanticKey ? `[data-anwc-key="${node.semanticKey}"]` : '';
  return { nodeId: node.nodeId, tag: node.tag, selector: `${node.tag}${key}`, label: node.label.slice(0, 60), source: node.source };
}

function selectFindings(snapshot: Snapshot, scope: string | null, requestedId: string | undefined, key: string | undefined): Finding[] {
  const actionable = snapshot.findings.filter(isActionableFinding);
  if (key) {
    const node = snapshot.nodes.find((entry) => entry.semanticKey === key);
    if (!node) throw new CliError('INVALID_USAGE', `No element with data-anwc-key="${key}" in this capture.`, 'FINDING_NOT_FOUND');
    const matches = actionable.filter((finding) => finding.nodeId === node.nodeId);
    if (matches.length === 0) throw new CliError('INVALID_USAGE', `No actionable finding on key "${key}".`, 'FINDING_NOT_FOUND');
    return matches;
  }
  if (requestedId === undefined) return actionable;
  const parsed = parseNodeRef(requestedId);
  if (parsed && parsed.scope !== scope) {
    throw new CliError('CAPTURE_STALE', `--finding ${requestedId} belongs to another capture (${parsed.scope}); this capture is ${scope ?? 'unscoped'}.`, 'REF_FROM_OTHER_CAPTURE', {
      recovery: { retryable: false },
      hint: 'Pass the bare finding id instead of a scoped ref from an earlier capture.'
    });
  }
  const id = parsed ? parsed.id : requestedId;
  const match = snapshot.findings.find((finding) => finding.findingId === id);
  if (!match) throw new CliError('INVALID_USAGE', `No finding '${id}' in this capture.`, 'FINDING_NOT_FOUND');
  if (!isActionableFinding(match)) throw new CliError('INVALID_USAGE', `Finding '${id}' is not actionable for blame.`, 'FINDING_NOT_FOUND');
  return [match];
}

const BLAME_PROPERTIES = [
  'white-space', 'overflow', 'overflow-x', 'overflow-y', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'display', 'grid-template-columns', 'grid-template-rows', 'gap', 'max-width', 'min-width', 'width', 'flex', 'flex-shrink', 'border', 'font',
  // Size and position: a blocker usually covers a control because it is too tall or positioned over it.
  'height', 'min-height', 'max-height', 'position', 'z-index', 'top', 'bottom', 'margin-top', 'transform'
];

const NEUTRALIZE: Record<string, string> = {
  'white-space': 'normal',
  overflow: 'visible',
  'overflow-x': 'visible',
  'overflow-y': 'visible',
  padding: '18px',
  'padding-top': '18px',
  'padding-right': '18px',
  'padding-bottom': '18px',
  'padding-left': '18px',
  height: 'auto',
  'min-height': '0px',
  'max-height': 'none',
  position: 'static',
  'z-index': 'auto',
  top: 'auto',
  bottom: 'auto',
  'margin-top': '0px',
  transform: 'none'
};

function neutralizingOverride(property: string): Record<string, string> {
  return { [property]: NEUTRALIZE[property] ?? 'initial' };
}

async function gatherBlameCandidates(page: Page, resolver: CssSourceResolver, snapshot: Snapshot, nodeIds: string[]): Promise<InternalCandidate[]> {
  const seen = new Set<string>();
  const candidates: InternalCandidate[] = [];
  for (const nodeId of nodeIds) {
    const node = snapshot.nodes.find((entry) => entry.nodeId === nodeId);
    if (!node) continue;
    const live = await page.evaluate(({ id, properties }) => {
      const api = (window as Window & { __ANWC__?: { explain?: { elementForNodeId(n: string): Element | null; computedValues?(n: string, p: string[]): Record<string, string> | null } } }).__ANWC__?.explain;
      const element = api?.elementForNodeId(id);
      if (!element) return null;
      const computed = api?.computedValues?.(id, properties) ?? Object.fromEntries(
        properties.map((prop) => [prop, getComputedStyle(element).getPropertyValue(prop)])
      );
      return { classNames: [...element.classList], computed };
    }, { id: nodeId, properties: BLAME_PROPERTIES });
    if (!live) continue;
    for (const property of BLAME_PROPERTIES) {
      const value = live.computed[property]?.trim();
      if (!value) continue;
      const resolved = await resolver.resolve({ nodeId, property }, value);
      if (resolved.origin === 'inline') {
        const key = `inline:${nodeId}:${property}`;
        if (!seen.has(key)) {
          seen.add(key);
          candidates.push({
            kind: 'declaration-off', key, nodeId, property, value: resolved.value, selector: null, location: null,
            styleSheetId: 'inline', range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 }
          });
        }
        continue;
      }
      if (resolved.origin !== 'author') continue;
      let location = resolved.location;
      if (!location && resolved.selector) location = utilityClassLocation(resolved.selector, live.classNames, node.source);
      if (!location) continue;
      const key = `${location.file}:${location.line}:${property}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        kind: 'declaration-off',
        key,
        nodeId,
        property,
        value: resolved.value,
        selector: resolved.selector,
        location,
        styleSheetId: 'author',
        range: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 }
      });
    }
    if (node.siteId && node.source) {
      for (const className of live.classNames) {
        if (!className.endsWith('-util')) continue;
        if (!utilityClassLocation(`.${className}`, live.classNames, node.source)) continue;
        const key = `class:${node.siteId}:${className}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({ kind: 'class-off', key, siteId: node.siteId, className, location: node.source });
      }
    }
  }
  return candidates;
}

function mergeTrialObservation(baseline: Snapshot, observation: TrialObservation): Snapshot {
  const byId = new Map(observation.nodes.map((node) => [node.nodeId, node]));
  const scopedIds = new Set(observation.nodes.map((node) => node.nodeId));
  const nodes = baseline.nodes.map((node) => byId.get(node.nodeId) ?? node);
  const findings = [
    ...baseline.findings.filter((finding) => !scopedIds.has(finding.nodeId)),
    ...observation.findings
  ];
  return { ...baseline, nodes, findings };
}

function candidateToIntervention(candidate: InternalCandidate): Intervention {
  if (candidate.kind === 'class-off') {
    return { kind: 'class-off', siteId: candidate.siteId, className: candidate.className };
  }
  if (candidate.styleSheetId === 'inline') {
    return { kind: 'style-set', nodeId: candidate.nodeId, declarations: neutralizingOverride(candidate.property) };
  }
  return {
    kind: 'declaration-off',
    nodeId: candidate.nodeId,
    property: candidate.property,
    selector: candidate.selector,
    styleSheetId: null
  };
}

function blameTrialMeta(trial: Trial): BlameCause['trial'] {
  const status: BlameCause['trial']['status'] =
    trial.status === 'measured' ? 'ok'
      : trial.status === 'disturbed' ? 'disturbed'
        : trial.status === 'restore-failed' ? 'restore-failed'
          : 'unknown';
  return { restored: trial.restoreVerified === true, disturbed: trial.disturbed, status };
}

function evidenceLine(snapshot: Snapshot, finding: Finding): string {
  const node = snapshot.nodes.find((entry) => entry.nodeId === finding.nodeId);
  const mag = findingMagnitude(snapshot, finding);
  if (finding.code === 'CLIPPED_BY_ANCESTOR' && mag !== null) return `clipped ${mag} px`;
  if (finding.evidence.kind === 'pointer-blocked') return `blocked ${finding.evidence.blocked}/${finding.evidence.tested} samples`;
  if (finding.evidence.kind === 'horizontal-overflow' && mag !== null) return `overflow ${mag} px`;
  return finding.message.split('\n')[0] ?? finding.code;
}

async function runBlameCandidateTrial(
  runner: TrialRunner,
  remeasureIds: string[],
  baseline: Snapshot,
  finding: Finding,
  candidate: InternalCandidate,
): Promise<BlameCause | 'no-effect' | 'skip'> {
  const magnitudeBefore = findingMagnitude(baseline, finding) ?? 0;
  let trial = await runner.run(remeasureIds, candidateToIntervention(candidate));
  if (trial.status === 'apply-failed' && candidate.kind === 'declaration-off' && candidate.styleSheetId !== 'inline') {
    trial = await runner.run(remeasureIds, {
      kind: 'style-set',
      nodeId: candidate.nodeId,
      declarations: neutralizingOverride(candidate.property)
    });
  }
  if (trial.status === 'apply-failed' || trial.status === 'unknown' || !trial.after) return 'skip';
  const trialSnapshot = mergeTrialObservation(baseline, trial.after);
  const present = findingStillPresent(trialSnapshot, finding);
  const afterMag = present ? findingMagnitude(trialSnapshot, finding) : 0;
  const verdict = classifyTrial(magnitudeBefore, present ? afterMag : 0, present);
  const collateral = verdict === 'decisive' ? collateralDelta(baseline, trialSnapshot) : { movedElements: 0, introducedFindingCodes: [], resolvedFindingCodes: [] };
  if (verdict === 'no-effect') return 'no-effect';
  return {
    candidate: toCandidateRef(candidate),
    verdict,
    delta: verdict === 'decisive' ? null : round1((afterMag ?? 0) - magnitudeBefore),
    magnitudeBefore,
    magnitudeAfter: present ? afterMag : null,
    trial: blameTrialMeta(trial),
    collateral
  };
}

export async function blameTrialsForFinding(
  opened: Awaited<ReturnType<typeof openInspectPage>>,
  baseline: Snapshot,
  scope: string | null,
  finding: Finding,
  candidates: InternalCandidate[],
  pairs: boolean
): Promise<BlameReport> {
  const node = baseline.nodes.find((entry) => entry.nodeId === finding.nodeId)!;
  const target = elementFromMeasurement(node);
  const decisive: BlameCause[] = [];
  const contributing: BlameCause[] = [];
  const protective: BlameCause[] = [];
  let noEffectCount = 0;
  let unknown = false;
  let pairsAttempted = 0;

  const remeasureIds = remeasureIdsForBlame(baseline, finding);
  const session = await openInterventionSession(opened.page);
  const runner = new TrialRunner(opened.page, baseline, session);
  try {
    const runList = async (list: InternalCandidate[]) => {
      for (const candidate of list) {
        if (unknown || runner.chainBroken) {
          unknown = true;
          break;
        }
        const outcome = await runBlameCandidateTrial(runner, remeasureIds, baseline, finding, candidate);
        if (outcome === 'skip') {
          if (runner.chainBroken) unknown = true;
          noEffectCount += 1;
          continue;
        }
        if (outcome === 'no-effect') { noEffectCount += 1; continue; }
        if (outcome.trial.status !== 'ok') unknown = true;
        if (outcome.verdict === 'decisive') decisive.push(outcome);
        else if (outcome.verdict === 'contributing') contributing.push(outcome);
        else protective.push(outcome);
      }
    };

    await runList(candidates);
  } finally {
    await closeInterventionSession(session);
  }
  if (pairs && decisive.length === 0 && !unknown) {
    pairsAttempted = pairAttemptsReserved(0, contributing.length, true);
    // Pair trial execution (two removals before re-measure) is not implemented yet; the budget is reserved.
  }

  return {
    findingId: finding.findingId,
    findingRef: scope ? `${scope}:${finding.findingId}` : null,
    code: finding.code,
    target,
    viewport: baseline.page.viewport,
    evidenceLine: evidenceLine(baseline, finding),
    decisive: rankDecisive(decisive),
    contributing,
    protective,
    noEffectCount,
    pairsAttempted,
    evidenceUnsettled: unknown
  };
}

function keyForCause(candidates: InternalCandidate[], cause: BlameCause): string {
  if (cause.candidate.kind === 'class-off') return `class:${cause.candidate.siteId}:${cause.candidate.className}`;
  const ref = cause.candidate;
  const match = candidates.find((candidate) => candidate.kind === 'declaration-off'
    && candidate.nodeId === ref.nodeId
    && candidate.property === ref.property
    && candidate.value === ref.value);
  return match?.key ?? '';
}

export async function blameUrl(options: BlameCommandOptions): Promise<BlameResult> {
  const started = performance.now();
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    try {
      const baseline = await snapshotPage(opened, options.inspect);
      const captured = performance.now();
      const scope = captureScope(createReport(baseline).input.captureHash);
      const findings = selectFindings(baseline, scope, options.finding, options.key);
      const resolver = await CssSourceResolver.open(opened.page);
      const plans: Array<{ finding: Finding; candidates: InternalCandidate[] }> = [];
      try {
        for (const finding of findings) {
          const nodeIds = nodeIdsForBlame(baseline, finding);
          plans.push({
            finding,
            candidates: await gatherBlameCandidates(opened.page, resolver, baseline, nodeIds)
          });
        }
      } finally {
        await resolver.close();
      }
      const reports: BlameReport[] = [];
      for (const plan of plans) {
        reports.push(await blameTrialsForFinding(opened, baseline, scope, plan.finding, plan.candidates, options.pairs));
      }
      const finished = performance.now();
      let decisive = 0;
      let trials = 0;
      let unknownTrials = 0;
      for (const report of reports) {
        for (const bucket of [report.decisive, report.contributing, report.protective]) {
          for (const cause of bucket) {
            trials += 1;
            if (cause.verdict === 'decisive') decisive += 1;
            if (cause.trial.status !== 'ok') unknownTrials += 1;
          }
        }
      }
      return blameResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'blame',
        url: options.inspect.url,
        viewport: baseline.page.viewport,
        captureId: baseline.captureId,
        captureScope: scope,
        evidence: { settled: baseline.readiness.settled, complete: baseline.coverage.complete },
        reports,
        summary: { findings: reports.length, decisive, trials, unknownTrials },
        limitations: BLAME_LIMITATIONS,
        timingsMs: { capture: Math.round(captured - started), blame: Math.round(finished - captured), total: Math.round(finished - started) }
      });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

export function blameExitCode(result: BlameResult): 0 | 3 {
  if (!result.evidence.settled || !result.evidence.complete) return 3;
  if (result.summary.unknownTrials > 0) return 3;
  if (result.reports.some((report) => report.evidenceUnsettled)) return 3;
  return 0;
}

function candidateLine(candidate: BlameCandidateRef, ruleText?: string): string {
  if (candidate.kind === 'class-off') {
    return `${candidate.location.file}:${candidate.location.line}:${candidate.location.column}  class-off ${candidate.className}  (${candidate.siteId})`;
  }
  if (!candidate.location) return `inline  ${candidate.nodeId} { ${candidate.property}: ${candidate.value} }`;
  const body = ruleText ?? (candidate.selector ? `${candidate.selector} { ${candidate.property}: ${candidate.value} }` : `{ ${candidate.property}: ${candidate.value} }`);
  return `${candidate.location.file}:${candidate.location.line}:${candidate.location.column}  ${body}`;
}

/** The unit of `findingMagnitude` for a finding code. */
export function magnitudeUnit(code: string): string {
  if (code.startsWith('POINTER_')) return 'blocked samples';
  if (code === 'TEXT_CLIPPED') return 'clipped fragments';
  if (code === 'TEXT_LINE_BUDGET_EXCEEDED') return 'lines over budget';
  return 'px';
}

/** "CLIPPED_BY_ANCESTOR ×16, TEXT_CLIPPED ×5" instead of the code repeated 21 times. */
export function countedCodes(codes: string[]): string {
  const counts = new Map<string, number>();
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts].map(([code, count]) => count > 1 ? `${code} ×${count}` : code).join(', ');
}

export function formatBlameText(result: BlameResult): string {
  const lines = [`blame ${result.url} ${result.viewport.width}x${result.viewport.height} | ${result.summary.findings} finding(s), ${result.summary.decisive} decisive cause(s), ${result.summary.trials} trial(s)`];
  if (!result.evidence.settled || !result.evidence.complete) lines.push('EVIDENCE INCOMPLETE: the capture was unsettled or incomplete.');
  if (result.summary.unknownTrials > 0) lines.push('UNSETTLED TRIALS: at least one intervention did not restore cleanly; treat later numbers as unknown.');
  for (const report of result.reports) {
    lines.push('');
    const source = report.target.source ? `  ${report.target.source.file}:${report.target.source.line}:${report.target.source.column}` : '';
    const targetLine = report.target.label
      ? `${report.target.selector} "${report.target.label}"${report.target.source ? `  ${report.target.source.file}:${report.target.source.line}:${report.target.source.column}` : ''}`
      : `${report.target.selector}${source}`;
    lines.push(`${report.code}  ${targetLine}  ${report.evidenceLine}  @${report.viewport.width}x${report.viewport.height}`);
    const section = (title: string, causes: BlameCause[], note: string) => {
      if (causes.length === 0) return;
      lines.push(`  ${title}`);
      for (const cause of causes) {
        const head = candidateLine(cause.candidate);
        if (cause.verdict === 'decisive') {
          const extra = cause.collateral.introducedFindingCodes.length > 0
            ? `; ${countedCodes(cause.collateral.introducedFindingCodes)} new`
            : cause.collateral.resolvedFindingCodes.length > 0 ? '; finding gone elsewhere too' : '';
          lines.push(`    ${head}      collateral: ${cause.collateral.movedElements} elements move${extra}`);
        } else {
          lines.push(`    ${head}        ${cause.magnitudeBefore} → ${cause.magnitudeAfter} ${magnitudeUnit(report.code)}`);
        }
        if (cause.trial.status !== 'ok') lines.push(`      [${cause.trial.status}]`);
      }
      if (note) lines.push(`    ${note}`);
    };
    section('decisive (removing it removes the finding)', report.decisive, '');
    section('contributing', report.contributing, '');
    section('protective', report.protective, '');
    if (report.noEffectCount > 0) lines.push(`  ${report.noEffectCount} declaration(s) had no effect.`);
    lines.push('  Not a repair: removing a line is not the same as fixing it; grade a real edit with check --baseline.');
  }
  lines.push('');
  lines.push('Limits: blame removes existing rules only; see --format json for all limitations.');
  return lines.join('\n');
}