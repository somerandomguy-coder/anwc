# Experiment tools: why, which CSS, where, and what if

All take a page URL and `--format json`. They change the live page only inside a trial and restore it;
none of them edits files or grades a repair.

| Question | Command | What you get |
| --- | --- | --- |
| Why is the blocker on top? | `anwc explain URL --viewport 390x844` | The stacking contexts, the deciding z-index or paint layer, and the stylesheet `file:line` of each deciding declaration, plus measured what-ifs |
| Which CSS declaration or class causes this finding? | `anwc blame URL --viewport 390x844` | Declarations or utility classes that, switched off alone, clear the finding (`decisive`) |
| At which widths does it happen? | `anwc sweep URL --from 320 --to 1440` | Each finding's exact width ranges to 1 px and the media query that changes at each edge |
| Does it happen when scrolled, or with larger text? | `anwc sweep URL --axis scroll` / `--axis text-scale` | Ranges of `scrollY`, or root font-size percent |
| Would my edit fix it at every width, before I make it? | `anwc try URL --edit "class-off:src/App.tsx:12 min-h-[360px]"` | Findings resolved, introduced and unchanged across widths. Edit kinds: `css:"file:line decl"`, `css-off:file:line`, `add-css:"rule"`, `class-off:file:line class`, `class-on:file:line class` |
| Compare my real edit with before | `anwc sweep URL --output before.json`, edit, then `anwc try URL --before before.json` | The same diff, measured on the edited page |
| How much text or how many items fit? | `anwc capacity URL --widths 390,768,1440` | The longest text or item count each slot holds before a finding appears |
| What layout relations should stay true? | `anwc contract learn URL --output layout.contract`, later `anwc contract check URL layout.contract` | Relations learned on a healthy build, and which ones a later build broke |
| Near-miss alignment | `anwc align URL` | Edges, gaps and centring off by a few pixels among siblings that otherwise line up |

Limits: predictions in `try` are in-page only (Tailwind classes that were never generated, PostCSS and
JS-measured layout can differ from a real edit). `blame` can be slow on large pages. Treat all of these
as evidence to choose an edit; prove the edit with `check --baseline`.
