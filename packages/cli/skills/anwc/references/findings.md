# Finding codes and their usual causes

Every finding names the element and its JSX `file:line`; blockers and clipping ancestors have their own
source lines. Fix the cause there, not the symptom.

| Code | Means | Usual fix |
| --- | --- | --- |
| `HORIZONTAL_OVERFLOW` | Content is wider than its box or the viewport | Let it wrap (`flex-wrap`, `min-width: 0`, `overflow-wrap: anywhere`), drop a fixed width, or make the scroll deliberate with `data-anwc-allow="horizontal-scroll"` |
| `CLIPPED_BY_ANCESTOR` | An ancestor with `overflow: hidden`/`clip` cuts the element | Size the ancestor to its content (`height: auto`), or make the child fit; the ancestor's line is in the finding |
| `TEXT_CLIPPED` | Text is cut off by its own box | Remove the fixed height, or truncate deliberately with `data-anwc-allow="text-truncation"` |
| `TEXT_LINE_BUDGET_EXCEEDED` | Text wraps past `data-anwc-max-lines` | Shorten the text, widen the box, or lower the font size at that width |
| `EXPECTED_VISIBLE_BUT_HIDDEN` | `data-anwc-expect` content is `display:none`, `visibility:hidden`, zero size or `opacity: 0` | Find which rule hides it at this size or state |
| `OUTSIDE_VIEWPORT` | Expected content is outside the viewport in this state | Bring it into the layout (no huge margins, no off-screen positioning), or declare the scroll state in a manifest |
| `UNSUPPORTED_VISIBILITY` | ANWC cannot judge visibility here (for example a transform or filter it does not model) | Not a defect by itself; check by hand |
| `POINTER_BLOCKED_AT_SAMPLES` | Another element receives every sampled click point of the control | Move or reflow the blocker (often a fixed banner, a sticky header or an overflowing sibling); do not put `pointer-events: none` on the control |
| `POINTER_PARTIALLY_BLOCKED` | Some sample points hit another element | Same as above; a thin strip at the edge can still be missed |

A finding that is a deliberate design choice can be declared with `data-anwc-allow`; it is then reported
as acknowledged, never as fixed.
