# Changelog

ANWC is alpha. Versions are local tarballs (`npm run pack:packages`), not npm releases. Evidence for every claim below is in [docs/STATUS.md](docs/STATUS.md) and [docs/HISTORY.md](docs/HISTORY.md).

## 0.2.0-alpha.0 (2026-12-12)

Tools that answer why, where and what if, on top of the 0.1 capture, rules and verdicts. Status per tool: [STATUS](docs/STATUS.md).

### Added

- `anwc explain` (Explain 0.1, [PROTOCOL §12](docs/PROTOCOL.md)): why a blocker is on top (stacking contexts, deciding declarations with stylesheet lines) and measured what-ifs.
- `anwc sweep` (Sweep 0.2, §13): exact ranges, to 1 px, where each finding starts and stops, with the media query that changes there; `--axis scroll` and `--axis text-scale`.
- `anwc align` (Align 0.1, §14): near-misses in alignment and spacing with numbers and source lines.
- Intervention engine (Trial 0.1, §15): change the live page, re-measure, restore, and prove the restore.
- `anwc blame` (Blame 0.1, §16): which author declarations or classes cause a finding (decisive, contributing, protective) and what else each removal breaks.
- `anwc capacity` (Capacity 0.1, §17): how much text or how many list items fit per width before a finding.
- `anwc try` (Try 0.1, §18): what a proposed class or style edit would resolve, introduce or move across widths, without editing files.
- `anwc contract learn|check` (LayoutContract 0.1, §19): layout relations learned from a healthy build, checked against a later build.
- `--ready-selector` waits for the first of several matching elements.
- Example app `examples/tools-lab` and `npm run demo:tools`.

### Consumer impact

- No 0.1 contract changed: Snapshot, Report, Diff, Check and the Envelope are the same. Sweep 0.1 was never in a tagged release; Sweep 0.2 adds `axis` and `viewportWidth`.
- `@anwc/protocol` exports the new result schemas; import them rather than copying shapes.
- New commands are listed by `anwc --help`; `--format json` output is one `Envelope 0.1` as before.

### Known limits

- `blame` and `capacity` have both an independent oracle and a hand-checked real-app run; `contract` has a real-app hand check but no independent oracle; `try` disagreed with a real edit at one width on a page whose chart sizes itself in JavaScript.
- A page that changes by itself during a long run (a timed reminder, live data) makes later trial results unknown rather than wrong.
- Pages over the 1,500-node budget give incomplete evidence; the tools mark affected results `unknown` instead of clean.
- No measured benefit for agents yet (P17).
