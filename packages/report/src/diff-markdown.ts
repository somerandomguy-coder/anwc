import type { DiffReport } from './diff-schema.js';

/** Page text (labels, keys, messages) must not start a Markdown line. */
const oneLine = (text: string) => text.replace(/\r\n|[\n\v\f\r\u{85}\u{2028}\u{2029}]/gu, ' ');

export function renderDiffMarkdown(diff: DiffReport): string {
  const lines: string[] = [];

  const verdictBadge =
    diff.summary.repairIntegrityVerdict === 'verified-repair'
      ? '**Verified Repair**'
      : diff.summary.repairIntegrityVerdict === 'unresolved-defects'
      ? '**Unresolved Defects**'
      : diff.summary.repairIntegrityVerdict === 'regressions-introduced'
      ? '**Regressions Introduced**'
      : diff.summary.repairIntegrityVerdict === 'inconclusive-evidence'
      ? '**Inconclusive Evidence**'
      : '**Incompatible Comparison**';

  lines.push(`# ANWC Repair Diff: ${verdictBadge}\n`);
  if (diff.summary.verdictReason) lines.push(`> ${diff.summary.verdictReason}\n`);
  lines.push(`- **Diff ID**: \`${diff.diffId}\``);
  lines.push(`- **Generated**: ${diff.generatedAt}`);
  lines.push(`- **Before**: \`${diff.before.captureId}\` (${diff.before.actionableFindings} actionable findings)`);
  lines.push(`- **After**: \`${diff.after.captureId}\` (${diff.after.actionableFindings} actionable findings)\n`);

  const v = diff.summary.verdicts;
  lines.push(`**Finding verdicts**: ${v.verified} verified, ${v.unverified} unverified, ${v.contradicted} contradicted\n`);

  if (!diff.compatibility.comparable) {
    lines.push('### Incompatible Comparison');
    lines.push('This comparison cannot certify repair integrity because inputs differ in execution environment:');
    for (const r of diff.compatibility.reasons) {
      lines.push(`- ${r}`);
    }
    return lines.join('\n');
  }

  lines.push('### Summary\n');
  lines.push('| Status | Count |');
  lines.push('| --- | --- |');
  lines.push(`| Verified Fixed | ${diff.summary.verifiedFixed} |`);
  lines.push(`| Persistent | ${diff.summary.persistent} |`);
  lines.push(`| New Findings (Regressions) | ${diff.summary.newFindings} |`);
  lines.push(`| Inconclusive | ${diff.summary.inconclusive} |\n`);

  lines.push('### Finding Details\n');
  for (const f of diff.findings) {
    const badge =
      f.status === 'verified-fixed'
        ? 'Fixed'
        : f.status === 'persistent'
        ? 'Persistent'
        : f.status === 'new-finding'
        ? 'Regression'
        : 'Inconclusive';

    lines.push(`#### [${badge}] ${f.ruleCode} — \`${oneLine(f.targetKey)}\``);
    lines.push(`- **Target**: \`<${f.target.tag}>\` "${oneLine(f.target.label)}"`);
    if (f.target.source) {
      lines.push(`- **Source**: \`${oneLine(f.target.source.file)}:${f.target.source.line}\``);
    }
    lines.push(`- **Verdict**: \`${f.verdict}\` (\`${f.reason}\`) — ${oneLine(f.explanation)}`);
    if (f.beforeFinding) {
      lines.push(`- **Before**: ${oneLine(f.beforeFinding.message)}`);
    }
    if (f.afterFinding) {
      lines.push(`- **After**: ${oneLine(f.afterFinding.message)}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
