# Prove a repair: `anwc check --baseline`

`inspect` shows a finding is gone. Only `check --baseline` shows the control now works: it replays the
same declared state before and after your edit and makes an ordinary, unforced click on the same element.

## 1. Write a state manifest (before you fix anything)

```json
{
  "schemaVersion": "0.1",
  "baseUrl": "http://127.0.0.1:5173",
  "scenarios": [{
    "id": "checkout-phone",
    "title": "Checkout on a phone",
    "viewport": { "width": 390, "height": 844 },
    "checkpoints": [{
      "name": "checkout",
      "steps": [
        { "action": "navigate", "path": "/" },
        { "action": "wait-for-selector", "selector": "[data-anwc-key='checkout']" },
        { "action": "capture", "name": "checkout" },
        { "action": "click", "selector": "[data-anwc-key='checkout']" }
      ],
      "assertions": [{
        "id": "checkout-confirmed",
        "description": "Clicking Checkout shows the confirmation",
        "selector": "[role='status']",
        "expected": "text-contains",
        "expectedValue": "confirmed",
        "proves": "checkout"
      }]
    }]
  }]
}
```

- Steps: `navigate` (path), `click`, `fill` (selector, text), `scroll` (x, y or selector),
  `wait-for-selector` (state visible|attached|hidden|detached), `capture` (name).
- Assertions: `expected` is `visible`, `hidden`, `text-contains` (needs `expectedValue`) or
  `attribute-equals` (needs `attributeName`, `expectedValue`).
- `proves` names the `data-anwc-key` of the element the click must reach. The assertion must be false
  before the click and true only because of it. It may not depend on `:hover` or `:focus`.

## 2. Record the broken baseline, fix, then compare

```
anwc check states.json --output artifacts/ui/before      # exits 1 while broken: that is the baseline
# ...edit the source...
anwc check states.json --baseline artifacts/ui/before --output artifacts/ui/after
```

`check` always prints JSON. Read `data.baseline`:

- `repairVerified: true` and finding verdicts `verified(finding_absent_target_retained)`: proven.
- `unverified(reason)`: not proven. Common reasons: `behavior_unchanged` (your assertion already held
  before the click; make it depend on the click), `behavior_not_provable` (not a pointer finding, or a
  fill), `baseline_manifest_mismatch` (you changed the manifest after recording the baseline: record
  it again from the broken state).
- `contradicted`: the repair failed or cheated, for example `target_hidden`, `finding_present`,
  `behavior_assertion_failed`.

Exit 0 needs `repairVerified`. `anwc diff before.json after.json` compares two saved captures but never
reaches `verified`: two files execute nothing.
