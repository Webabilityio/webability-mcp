---
name: webability-fix
description: Find and fix one WCAG accessibility issue in this repository, then prove it with a re-scan. Use when the user says "fix this accessibility issue", "make this component accessible", "the scanner flagged X", or asks why a control fails WCAG. Also use when a lighthouse/axe report needs a code change rather than a summary.
---

# Fix one accessibility issue, and verify it

The loop is **find → detect → generate → edit → verify**. Do not skip the last
step, and do not report a fix as done on a successful edit alone.

Tools come from the WebAbility MCP server (`scan_page`, `scan_html`,
`detect_framework`, `generate_ai_fix`, `verify_fix`, `diff_scan`, `get_rules`,
`check_color_contrast`, `check_aria`). If a tool is missing, the session is
scoped: reconnect with `?tools=all` or `WEBABILITY_MCP_TOOLSET=all`.

## 1. Get the page and the target

- A URL (dev server, staging, or prod): `scan_page` with `url`. Add
  `minImpact: "serious"` when the list is long, and `format: "compact"` when you
  only need element names.
- A component with no running app: write the rendered HTML to a file and use
  `scan_html` with `html`. `engine: "browser"` when the finding is contrast.
- A consent wall, a sign-in screen or a closed panel means the scan measured the
  wrong page. Read `blocked` in the result, then retry the same call with
  `cookies: [{name, value}]` and/or `interactions: [{click: "selector"}]`.
  Check `setup` in the reply: a step that failed is named there.

Pick ONE issue. The result carries `selector`, `fix.op`, `fix.attribute`,
`fix.value` when known, and `fixability`:

- `mechanical` — apply the op as given.
- `contextual` — the op is right, the value needs your judgement (alt text, a
  label, a heading). Write the value; do not paste a placeholder.
- `visual` — contrast, focus ring, target size. The value depends on rendered
  output; propose it, and say what it was measured against.

## 2. Find the source

`detect_framework` once per repo (`url`), and use its `framework` and
`cssToolkit` for the fix call. For the file itself:

- `source` on the issue, when the page runs a React ≤18 or Vue dev build.
- `find_source` (local installs only) with the selector and the project root.
- Otherwise search the repo for the selector's id, class or text — the same
  route the tool would take, by hand.

## 3. Generate, then edit

`generate_ai_fix` with `html` (the element's outer HTML), `framework`,
`cssToolkit`, the `issue`, and `paletteUrl` for contrast. It returns ranked
alternatives with a rationale.

Apply the fix in the source file, not in a built bundle. Match the surrounding
code style. One issue per change, so a failure is unambiguous.

## 4. Verify — and stop if it fails

`verify_fix` with the URL (or the re-served page), the original `selector`, and
the rule id. Then:

- `verified: true` — report the fix with the evidence (rule, selector, before,
  after).
- `verified: false` — **the issue is not fixed.** Read `reason`, fix again, and
  re-verify. Never report success, and never soften it to "mostly fixed". If it
  fails twice, say the fix did not hold and show what the re-scan measured.
- The selector disappeared because the element was replaced — re-run `scan_page`
  and confirm the rule is absent from the new result instead of forcing a match.

For a page with several issues, `diff_scan` the baseline against the fixed build
once at the end: `fixed[]` is the proof, `new[]` is a regression you introduced.
Pass the same `cookies` / `interactions` you gave the scan, or the diff compares
two sign-in screens.

## Rules

- Never invent a WCAG number. Take it from the issue or `get_rules`.
- Never change a color without checking the new pair: `check_color_contrast`.
- If the fix needs a design decision (new copy, a different color), say so and
  ask, instead of guessing twice.
- Report what a screen reader user gets, in one sentence, for the changed control.
