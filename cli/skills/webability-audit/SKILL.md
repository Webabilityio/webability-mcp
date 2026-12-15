---
name: webability-audit
description: Audit a page, a flow or a whole site for WCAG 2.2 / ADA / Section 508 issues and return a prioritised report. Use when the user asks "is this accessible", "audit this page", "check the whole site", "what are our accessibility problems", or needs a shareable report or a compliance artefact.
---

# Audit a page or a site, and report what was measured

Scans prove violations. They do not prove conformance: a clean scan means the
automated rules found nothing, not that a person can use the product. Say that
in the report, in those words.

Tools come from the WebAbility MCP server. If a tool is missing, the session is
scoped: reconnect with `?tools=all` or `WEBABILITY_MCP_TOOLSET=all`.

## 1. Decide the scope by what the user asked for

| Ask | Do |
|---|---|
| One page | `scan_page` with `url`, `level: "AA"` (default) |
| A known journey | `flow_scan` with `startUrl` and `autoNavigate: [urls]` — it follows the URLs you list, it does not discover them |
| A page behind a login or consent wall | `scan_page` with `cookies` and/or `interactions` first; check `setup` in the reply |
| Rendered-pixel problems (icon contrast, focus visibility, looks-like-a-button) | `visual_audit` (needs a WebAbility account) |
| A client-ready deliverable (Excel + evidence) | `start_audit`, then poll `get_audit` |
| A shared PDF from findings you already have | `generate_report_pdf` (local installs only) |

## 2. Collect, then narrow

Run the scan. Read `summary` and `blocked` before anything else.

- `blocked` set means the page was **not** scanned. Fix the call (consent, login,
  a tunnel for localhost) and re-run. Never report a blocked page as clean.
- Filter with `minImpact` for the report body; keep the full count. "12 critical,
  30 serious, 64 moderate" is a finding. "issues found" is not.
- `judged[]` lists findings the engines could not settle, with a reason each.
  A pass recorded there is a pass — do not list it as a violation.
- Pass `format: "compact"` while you work; ask for the full shape only for the
  final report.

## 3. Check the claims you intend to make

- A rule id and its WCAG criterion come from the issue or `get_rules`. Never
  from memory.
- A contrast ratio comes from `check_color_contrast` on the real pair, in the
  real state (hover, disabled, dark mode if it exists).
- An ARIA or name/role/value claim comes from `check_aria` on that element.
- An "unlabelled control" claim needs the accessible name the browser computed,
  not the visible text.

## 4. Write the report

Order by what blocks a user, not by impact label alone:

1. What a screen reader or keyboard user cannot do (order, focus, name, error).
2. What is hard to read (contrast, text size, resize).
3. What is inconsistent or noisy (redundant ARIA, ambiguous links).

For each finding: rule, WCAG criterion, selector, what the user experiences, the
fix in one line, and `fixability`. Group by page for a site audit.

Close with the honest line: automated scans cover roughly a third of WCAG
success criteria; keyboard, screen reader and zoom passes are still needed. If
the user needs a defensible conformance claim, `start_audit` for the full
deliverable and say which criteria were tested by hand.

## Rules

- Never say "WCAG compliant" from a scan alone. Say "no automated violations
  for the rules tested at level AA".
- A failed or blocked page is reported as not measured, never as clean.
- Keep the numbers you measured with their denominators ("3 of 42 pages").
- Do not paste 10,000 characters of JSON into the reply. Summarise, and hand
  over the file or link.
