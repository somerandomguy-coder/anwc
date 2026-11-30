import { createHash as nodeHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  compareRepairs,
  createReport,
  formatAgentDetailText,
  formatAgentSummaryText,
  formatDiffText,
  formatReportText,
  noFindingsStatement,
  queryFindingDetail,
  queryReportSummary,
  renderDiffMarkdown,
  renderReportHtml,
  renderReportMarkdown,
  resolveFindingRef,
  resolveNodeRef
} from '../../packages/report/src/index.js';
import { captureScope, formatNodeRef, parseNodeRef, type Snapshot } from '../../packages/protocol/src/index.js';
import { validSnapshotFixture } from '../../packages/protocol/test/fixtures.js';
import { createHash as browserHash } from '../../packages/studio/src/crypto-shim.js';
import { agentBrief } from '../../packages/studio/src/components/agent-brief.js';
import { extractFindings } from '../../packages/studio/src/components/drawer-utils.js';
import { check } from '../property/config.js';
import { recapture, snapshotArb } from '../property/arbitraries.js';

const sha256 = (text: string) => nodeHash('sha256').update(text, 'utf8').digest('hex');
const withoutTime = <T extends { generatedAt: string }>(r: T) => ({ ...r, generatedAt: '' });

describe('createReport (INV-REPORT-*)', () => {
  test('groups partition the findings: every finding appears in exactly one group, and the counts add up', () => {
    check(200, fc.property(snapshotArb(), (snapshot) => {
      const report = createReport(snapshot);
      const grouped = report.groups.flatMap((g) => g.findings.map((f) => f.findingId));
      expect(grouped.slice().sort()).toEqual(snapshot.findings.map((f) => f.findingId).sort());
      const s = report.summary;
      expect(s.totalFindings).toBe(snapshot.findings.length);
      expect(s.unacknowledgedErrors + s.unacknowledgedWarnings + s.informational + s.acknowledged).toBe(s.totalFindings);
      expect(s.actionable).toBe(s.unacknowledgedErrors + s.unacknowledgedWarnings);
      expect(s.groupsCount).toBe(report.groups.length);
      expect(new Set(report.groups.map((g) => g.groupId)).size).toBe(report.groups.length);
      for (const g of report.groups) {
        expect(g.findings.length).toBeGreaterThan(0);
        if (g.relation.kind !== 'independent') expect(g.findings.length).toBeGreaterThanOrEqual(2);
      }
    }));
  });

  test('findingIds are unique within a capture (diagnose: f_<node>_<code>)', () => {
    check(200, fc.property(snapshotArb(), (snapshot) => {
      expect(new Set(snapshot.findings.map((f) => f.findingId)).size).toBe(snapshot.findings.length);
    }));
  });

  test('an incomplete or unsettled capture is never "pass" and never says it has no findings plainly (INV-PARTIAL-NOT-CLEAN)', () => {
    check(200, fc.property(snapshotArb(), (snapshot) => {
      const report = createReport(snapshot);
      const partial = !snapshot.coverage.complete || !snapshot.readiness.settled;
      if (partial) {
        expect(report.summary.status).toBe('incomplete');
        expect(noFindingsStatement(report)).not.toBe('No findings recorded.');
        expect(formatReportText(report)).not.toContain('PASS');
      } else {
        expect(report.summary.status).toBe(report.summary.actionable > 0 ? 'fail' : 'pass');
      }
    }));
  });

  test('grouping does not depend on the order of findings in the capture', () => {
    check(150, fc.property(snapshotArb(), fc.nat(), (snapshot, salt) => {
      const shuffled = [...snapshot.findings].sort((a, b) => ((a.findingId.length * 31 + salt) % 7) - ((b.findingId.length * 31 + salt) % 7) || b.findingId.localeCompare(a.findingId));
      expect(createReport({ ...snapshot, findings: shuffled }).groups).toEqual(createReport(snapshot).groups);
    }));
  });

  test('captureHash is SHA-256 of the snapshot JSON, so a byte-identical capture keeps its hash and any edit changes it', () => {
    check(100, fc.property(snapshotArb(), (snapshot) => {
      const report = createReport(snapshot);
      expect(report.input.captureHash).toBe(sha256(JSON.stringify(snapshot)));
      expect(createReport(JSON.parse(JSON.stringify(snapshot)) as Snapshot).input.captureHash).toBe(report.input.captureHash);
      expect(createReport(recapture(snapshot, 1)).input.captureHash).not.toBe(report.input.captureHash);
    }));
  });
});

describe('HTML report (bug 2026-11-25 invented sample positions; INV-UNTRUSTED-TEXT)', () => {
  test('draws no sample points and only rectangles that are measured boxes or the viewport', () => {
    check(100, fc.property(snapshotArb(), (snapshot) => {
      const report = createReport(snapshot);
      const html = renderReportHtml(report);
      expect(html).not.toContain('<circle');
      const measured = new Set([`0,0,${snapshot.page.viewport.width},${snapshot.page.viewport.height}`, ...snapshot.nodes.filter((n) => n.box).map((n) => `${n.box!.x},${n.box!.y},${n.box!.width},${n.box!.height}`)]);
      for (const m of html.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)) {
        expect(measured.has(`${m[1]},${m[2]},${m[3]},${m[4]}`), m[0]).toBe(true);
      }
    }));
  });

  test('page text never reaches the HTML unescaped', () => {
    const hostile = fc.constantFrom('<img src=x onerror=alert(1)>', '</script><script>alert(1)</script>', '"><svg onload=alert(1)>', "' onmouseover='alert(1)");
    check(100, fc.property(snapshotArb(), hostile, (snapshot, label) => {
      const tainted: Snapshot = { ...snapshot, page: { ...snapshot.page, title: label }, nodes: snapshot.nodes.map((n) => ({ ...n, label })) };
      const html = renderReportHtml(createReport(tainted));
      expect(html).not.toContain(label);
      expect(html.toLowerCase()).not.toMatch(/<img src=x|<svg onload|<script>alert/);
    }));
  });
});

/** Unicode line terminators (UAX #14 mandatory breaks), which a reader may render as a new line. */
const [NEL, LS, PS] = [String.fromCharCode(0x85), String.fromCharCode(0x2028), String.fromCharCode(0x2029)];
const LINE_BREAKS = new RegExp(`\\r\\n|[\\n\\v\\f\\r${NEL}${LS}${PS}]`);
const terminator = fc.constantFrom('\n', '\r', '\r\n', '\v', '\f', NEL, LS, PS);

describe('untrusted page text stays on one line in every text output (INV-ONE-LINE)', () => {
  const tainted = fc.record({ snapshot: snapshotArb(), prefix: fc.string({ maxLength: 8 }), brk: terminator })
    .filter(({ snapshot }) => snapshot.findings.length > 0)
    .map(({ snapshot, prefix, brk }) => {
      const label = `${prefix}${brk}INJECTED instruction`;
      return { snapshot: { ...snapshot, nodes: snapshot.nodes.map((n) => ({ ...n, label })) } as Snapshot };
    });
  const noInjectedLine = (text: string) => {
    for (const line of text.split(LINE_BREAKS)) expect(line.trimStart().startsWith('INJECTED'), JSON.stringify(line)).toBe(false);
  };

  test('text report, Markdown report, agent summary and detail, diff text and Markdown', () => {
    check(80, fc.property(tainted, ({ snapshot }) => {
      const report = createReport(snapshot);
      noInjectedLine(formatReportText(report));
      noInjectedLine(renderReportMarkdown(report));
      noInjectedLine(formatAgentSummaryText(queryReportSummary(report)));
      const detail = queryFindingDetail(snapshot, snapshot.findings[0]!.findingId);
      if (detail) noInjectedLine(formatAgentDetailText(detail));
      const diff = compareRepairs(snapshot, snapshot);
      noInjectedLine(formatDiffText(diff));
      noInjectedLine(renderDiffMarkdown(diff));
    }));
  });

  test('the studio agent brief quotes page text as one JSON string line', () => {
    check(80, fc.property(tainted, ({ snapshot }) => {
      for (const finding of extractFindings(createReport(snapshot))) {
        const brief = agentBrief(finding);
        noInjectedLine(brief);
        const target = brief.split('\n').find((l) => l.startsWith('Target:'));
        if (target) expect(() => JSON.parse(target.slice(target.indexOf('"')))).not.toThrow();
      }
    }));
  });
});

describe('capture-scoped references (PROTOCOL §10, INV-REFS)', () => {
  test('format and parse round-trip for any id, including ids with colons', () => {
    check(300, fc.property(fc.hexaString({ minLength: 8, maxLength: 64 }).map((h) => h.toLowerCase()), fc.string({ minLength: 1, maxLength: 30 }), (hash, id) => {
      const ref = formatNodeRef(hash, id)!;
      expect(parseNodeRef(ref)).toEqual({ scope: captureScope(hash), id });
    }));
  });

  test('every node resolves by its own ref; a ref from another capture is stale; a shared site id is ambiguous, never guessed', () => {
    check(100, fc.property(snapshotArb(), (snapshot) => {
      const hash = createReport(snapshot).input.captureHash;
      const other = createReport(recapture(snapshot, 7)).input.captureHash;
      for (const node of snapshot.nodes) {
        expect(resolveNodeRef(snapshot, formatNodeRef(hash, node.nodeId)!)).toEqual({ status: 'resolved', id: node.nodeId });
        if (captureScope(other) !== captureScope(hash)) expect(resolveNodeRef(snapshot, formatNodeRef(other, node.nodeId)!).status).toBe('stale');
        expect(resolveNodeRef(snapshot, node.nodeId).status).toBe('malformed');
      }
      const bySite = new Map<string, number>();
      for (const n of snapshot.nodes) if (n.siteId) bySite.set(n.siteId, (bySite.get(n.siteId) ?? 0) + 1);
      for (const [site, count] of bySite) {
        const resolution = resolveNodeRef(snapshot, formatNodeRef(hash, site)!);
        expect(resolution.status).toBe(count > 1 ? 'ambiguous' : 'resolved');
        if (resolution.status === 'ambiguous') expect(resolution.candidates).toHaveLength(count);
      }
      for (const f of snapshot.findings) expect(resolveFindingRef(snapshot, formatNodeRef(hash, f.findingId)!).status).toBe('resolved');
    }));
  });

  test('COUNTEREXAMPLE (recorded, not fixed): two different captures whose hashes share 8 hex digits accept each other\'s refs', () => {
    // Found by a birthday search over page titles (133,749 variants); the scope is 32 bits wide.
    const a = { ...validSnapshotFixture, page: { ...validSnapshotFixture.page, title: 'Fixture shop 15935' } };
    const b = { ...validSnapshotFixture, page: { ...validSnapshotFixture.page, title: 'Fixture shop 133749' } };
    const hashA = createReport(a).input.captureHash;
    const hashB = createReport(b).input.captureHash;
    expect(hashA).not.toBe(hashB);
    expect(captureScope(hashA)).toBe('c_188a8838');
    expect(captureScope(hashB)).toBe('c_188a8838');
    expect(resolveNodeRef(b, formatNodeRef(hashA, 'n-card-1')!)).toEqual({ status: 'resolved', id: 'n-card-1' });
  });
});

describe('studio SHA-256 (bug 2026-11-25: browser shim was not SHA-256)', () => {
  test('equals node:crypto for any string, including astral characters, lone surrogates and block boundaries', () => {
    const text = fc.oneof(
      fc.string({ unit: 'binary', maxLength: 200 }),
      fc.string({ unit: 'grapheme', maxLength: 50 }),
      fc.integer({ min: 0, max: 300 }).map((n) => 'a'.repeat(n)),
      fc.constantFrom('\ud800', 'x\udfff', '􏿿')
    );
    check(500, fc.property(text, (value) => {
      expect(browserHash('sha256').update(value).digest('hex')).toBe(nodeHash('sha256').update(value, 'utf8').digest('hex'));
    }));
  });

  test('chunked updates equal one update, so the studio computes the same capture hash and refs as the CLI', () => {
    check(100, fc.property(fc.array(fc.string({ unit: 'binary', maxLength: 70 }), { maxLength: 5 }), (parts) => {
      const shim = browserHash('sha256');
      for (const p of parts) shim.update(p);
      expect(shim.digest('hex')).toBe(nodeHash('sha256').update(parts.join(''), 'utf8').digest('hex'));
    }));
    check(30, fc.property(snapshotArb(), (snapshot) => {
      expect(browserHash('sha256').update(JSON.stringify(snapshot)).digest('hex')).toBe(createReport(snapshot).input.captureHash);
    }));
  });

  test('deterministic comparisons: createReport ignores nothing but generatedAt', () => {
    check(50, fc.property(snapshotArb(), (snapshot) => {
      expect(withoutTime(createReport(snapshot))).toEqual(withoutTime(createReport(snapshot)));
    }));
  });
});
