# Changelog

All notable changes to `@webability/mcp`. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Published from the public mirror `Webabilityio/webability-mcp` (npm Trusted
Publishing needs `repository.url` to match the publishing repo), not from the
private monorepo — so a release here is: bump `package.json` + `server.json` in
this tree, mirror, then publish. See `docs/releases/2026-11-30-tool-output-contract.md`.

## [Unreleased]

## [1.16.0] — 2026-12-28

### Added

- **WCAG 1.4.10 Reflow** on every page scan: a line of text wider than a 320px
  window is now a finding.
- **`judge` and `unsettled`** on `scan_page` and `flow_scan`: whether the AI judge
  ran, and how many findings got no verdict. Those are not in `issues[]`, so
  0 issues with an `unsettled` count is not a clean page.
- The structured result of `scan_page` carries `issues`, `offset` and
  `nextOffset`, as `flow_scan` already did, so a client can page through the
  whole list. It had only the top six.
- `messageByPage` on a `flow_scan` finding whose message differs between pages.
- `flow_scan` pages have a new status, `skipped_time`: the hosted time limit came
  before the page was scanned.

### Fixed

- **Hosted server crash**: a scan page torn down under the request guard no
  longer ends the process.
- `scan_page` and `diff_scan` with a `rootSelector` that matches nothing return an
  error. They returned 0 issues, and `diff_scan` marked every finding as fixed.
- `scan_page` and `flow_scan` name the checks that did not run (`engineWarnings`).
- `viewport: "mobile"` loads the page as a touch device in `scan_page`,
  `verify_fix` and `visual_audit`. A control that only a phone shows was not
  scanned, and `verify_fix` called it fixed.
- `check_color_contrast` mixes a translucent text colour into the background.
- The localhost tunnel reaches a dev server that listens on `::1` only, and sends
  the query string unchanged.
- A page that fails to load no longer leaves a browser running.
- **Hosted sign-in** is finished only in the browser where the user clicked
  Allow. A person who sends their sign-in link to someone else gets no access.

### Changed

- **Hosted scans at once**: 4 per caller and 12 per server. A call above that is
  answered with a busy message and when to retry.
  A refused call is not charged to the hourly budget.
- **Hosted time limit on every browser tool**: a call whose page never answers
  is stopped, its browser closed, and it returns a timeout.
- PostHog MCP Analytics no longer sends initialize, tools/list or resource
  events for anonymous callers. Tool calls and tool errors are still sent.

## [1.15.0] — 2026-12-25

### Added

- **`skippedFrames`** on `scan_page`, `flow_scan` (per page), `diff_scan` (per
  side), `check_aria` and browser `scan_html`: the embedded frames axe could not
  check, with a line beside the counts. Before, such a page read as clean. The
  scan card shows it too, and no longer says "No issues found" for such a page.
- In-process `scan_html` says that content inside an `<iframe>` was not checked.

### Fixed

- `recheck` no longer calls a finding inside a frame `intermittent` when the
  second load could not check that frame, and `diff_scan` answers `unconfirmed`
  when only its second pair of loads skipped a frame.

## [1.14.1] — 2026-12-24

### Fixed

- `scan_page` with `recheck`: a finding whose selector changed between the two loads was marked `intermittent` and `doNotPropose`, although the same element failed both times. It is now matched by its markup, and nothing is claimed when the page changed too much to tell.

## [1.14.0] — 2026-12-24

### Added

- **Why a finding has no source file**: `unmappable` on `scan_page` and
  `flow_scan` issues.
- **`recheck` on `scan_page`**: loads the page again and sets
  `reproductionStatus`. On a page with the WebAbility script it also marks what
  the live fixes already handle (`autoRemediated`).
- **`falsePositiveLikelihood` and `doNotPropose`**, set only from what the scan
  measured. Absent when nothing was measured.
- **`.webability-mcp.json`**: suppress known findings from your repo, each with
  a reason. Local installs only. The count is always reported.

### Fixed

- React server components, and elements past React 19's owner-stack cap, no
  longer report a compiled chunk or React's own file as their `source`.

## [1.13.0] — 2026-12-23

### Added

- **Built-in prompts**: `scan`, `fix` and `scan-and-fix`. Hosts that support MCP
  prompts list them as commands. `scan` and `scan-and-fix` need a `target`.
- **Eight remediation guides** as resources under `webability://guides/*`.
- **Source file and line for more React builds.** When React does not put
  `_debugSource` on an element (webpack `jsxDEV` builds, `createElement`,
  React 19), the scan now reads the position from the JSX call or the
  `_debugStack`. Development builds only.
- The server card lists the real prompts and resources instead of empty lists.

### Changed

- **`OPENROUTER_API_KEY` is no longer read.** A local install that is signed in
  (`webability login` or `WEBABILITY_API_KEY`) uses the WebAbility judge, under
  the account's daily limit. To use your own model endpoint, set
  `WEBABILITY_JUDGE_API_KEY` and `WEBABILITY_JUDGE_BASE_URL`.

### Fixed

- `verify_fix` says why a fix could not be verified: which criteria are
  undecided, the judge error if there was one, and the call to make next.
- `check_install` suggests a retry when the hosted check could not finish (422
  `check_failed`).

## [1.12.2] — 2026-12-10

### Changed

- MCP registry name is now `io.github.Webabilityio/webability` (was
  `io.github.snayyar00/webability`). The repo moved to the Webabilityio org on
  2026-12-02, and the registry only lets the org's publish workflow write the
  org's namespace. The old entry stays at 1.12.0.

## [1.12.1] — 2026-12-09

### Fixed

- **`check_install` and the install-check CLI actually reach npm.** They merged
  in #295 (`fe6852a7`), but the published `1.12.0` tarball was built from #292, and
  the mirror `Publish` workflow skips a version that npm already has — so the
  source shipped and the package did not. Version bumped so the artifact users
  install contains the tool; verified from the registry tarball, not from the
  workflow (DEV-1660).

## [1.12.0] — 2026-12-01

### Added

- **`outputSchema` on the tools whose result is an object**, so a validating host
  can check what an agent branches on: `scan_page`, `verify_fix`, `diff_scan`,
  `flow_scan`, `start_audit`, `get_audit`. The schema is derived from the handler
  that emits the result, not from the description prose (`src/toolOutputs.ts`).
  Each is a union of the success shape and the `{error}` shape every failure and
  every "nothing ran" answer carries, because a schema'd tool may never answer
  without `structuredContent`.
- **`structuredContent` on `diff_scan`**: `{baseline, current, widget, summary,
  fixed[], new[], remaining[], unstable[], unconfirmed, truncated}` — the same
  object the verdict sentence is rendered from. A caller no longer has to parse
  "REGRESSIONS: 2 new issue(s)…" to learn whether `new[]` is empty.
- **`structuredContent` on `flow_scan`**: `{kind: "flow", startUrl,
  pagesRequested, pagesScanned, pages[], summary, pageSummary?, filters?,
  truncated, offset, nextOffset, issues[], issueEntries, issuesTotal}`. The
  single-page path (`autoNavigate` absent) still delegates to `scan_page` and
  returns a scan card (`kind: "scan"`); both members are declared.
- `kind: "flow"` on the `flow_scan` payload, so a client can tell the journey
  shape from the delegated scan card without guessing from the fields.
- **`outputSchema` on `search_docs`, `submit_feedback` and `check_install`** — the
  three tools that already returned `structuredContent` without declaring a
  schema. `search_docs` declares `{query, hits: [{id, title}], total}`;
  `submit_feedback` declares `{feedbackId, sink}`; `check_install` declares
  `InstallCheckResult` (`{url, finalUrl, state, evidence[]}`, with the hosted
  API's `sentence` / `nextStep` optional because a local result has no prose to
  give). `evidence[]` is the six-member classifier union, declared once and
  reused. `search_docs` with no `query` now also answers with
  `{query: "", hits: [], total: 0}` instead of text only, because a schema'd tool
  may not answer a success with no machine half.

### Fixed

- `start_audit` reports an error when the API returns no audit id. Before, the
  reply read "Audit #undefined queued" and there was nothing to poll.
- `get_audit` falls back to the requested id when the API omits `id`, and
  reports `status: "unknown"` rather than dropping a required field.
- An account tool called with no account answers a normal result (never
  `isError`, so connector health views do not count it as a fault) that now also
  carries `structuredContent.error.code: "auth_required"`. A validating host
  requires the machine half on any schema'd tool.

### Compatibility

- Additive on the wire: no tool name or input property changed, no text block
  lost a field, and no existing `structuredContent` field was removed. The
  `flow_scan` report embeds its payload as JSON, so that block gains `kind`.
  Existing clients that ignore `outputSchema` keep working; clients that validate
  now check it.
- The `{error}` member is also used by a non-error answer (`auth_required`), so a
  consumer must read `error.code`, not `isError`, to learn "nothing ran".

## [1.11.1]

Previous published version. No changelog was kept before this file.
