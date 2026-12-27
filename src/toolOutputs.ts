/**
 * The object half of the tool contract: a JSON Schema for every tool whose
 * result is data, not prose (MCP spec 2025-06-18, `outputSchema`).
 *
 * Why this exists: the shape of a result was documented only in prose inside
 * `description`. A host that validates — `Client.callTool` in the MCP SDK
 * compiles the declared `outputSchema` with ajv and rejects a
 * `structuredContent` that does not match, and the same for a declared schema
 * with no `structuredContent` at all — had nothing to validate against, so a
 * field an agent branches on could disappear with no version change and no
 * error anywhere.
 *
 * Every schema is READ OFF the handler named above it, never designed first:
 * `required` lists the keys that are on the wire for every result of that
 * branch, and an optional key is one a branch may omit. Nothing is
 * `additionalProperties: false` on purpose — a tool may gain a field in a minor
 * release, and a client must keep accepting what it does not know yet. What
 * makes an added field safe is `required`, not a closed object.
 *
 * Every structured tool has two shapes, so every schema is a union:
 *
 *  - the success shape, and
 *  - `{error}` — `handleCallTool` attaches the machine-readable error hint
 *    (`toolErrorHint.ts`) to every `isError` result. An account tool with no
 *    account is the other member: it answers the sign-in text WITHOUT
 *    `isError`, because connector health views count an error as a product
 *    fault, and still carries `{error: {code: 'auth_required'…}}` because
 *    nothing ran.
 *
 * A union is written as `anyOf` over a top-level `type: "object"` (the spec
 * requires the declared schema itself to be an object schema).
 */

export type ObjectSchema = { type: 'object'; [key: string]: unknown }

/** `structuredContent.error` — see `toolErrorHint.ts`. */
export const ERROR_HINT_SCHEMA: ObjectSchema = {
  type: 'object',
  properties: {
    code: { type: 'string' },
    retriable: { type: 'boolean' },
    next: {
      type: 'object',
      properties: {
        tool: { type: 'string' },
        args: { type: 'object' },
        action: { type: 'string' },
      },
      required: ['tool'],
    },
  },
  required: ['code', 'retriable', 'next'],
}

/** The failure member of every union below. */
const errorBranch = () => ({
  properties: { error: ERROR_HINT_SCHEMA },
  required: ['error'],
})

/** Severity counts, as `recountSummary` / `scan.summary` produce them. */
const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    total: { type: 'number' },
    critical: { type: 'number' },
    serious: { type: 'number' },
    moderate: { type: 'number' },
    minor: { type: 'number' },
  },
  required: ['total', 'critical', 'serious', 'moderate', 'minor'],
}

/**
 * One finding, as `enrichIssue` + the scan_page projection emit it. A collapsed
 * entry (several elements of one rule with one fix) carries `count` + `examples`
 * and no `selector`; a single finding carries `selector`.
 */
const ISSUE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    type: { type: 'string' },
    wcag: { type: 'string' },
    impact: { type: 'string' },
    message: { type: 'string' },
    selector: { type: 'string' },
    html: { type: 'string' },
    fixability: { type: 'string', enum: ['mechanical', 'contextual', 'visual'] },
    fix: { type: 'object' },
    source: { type: 'object' },
    sourceCandidates: { type: 'array', items: { type: 'string' } },
    foundOn: { type: 'array', items: { type: 'string' } },
    messageByPage: { type: 'object', additionalProperties: { type: 'string' } },
    rules: { type: 'array', items: { type: 'string' } },
    count: { type: 'number' },
    examples: { type: 'array', items: { type: 'string' } },
    expand: { type: 'string' },
    unmappable: { type: 'string', enum: ['pageShell', 'thirdPartyIframe', 'shadowDom', 'cmsRendered', 'rsc', 'ownerStackCap'] },
    reproductionStatus: { type: 'string', enum: ['reproduced', 'intermittent'] },
    falsePositiveLikelihood: { type: 'string', enum: ['low', 'medium', 'high'] },
    autoRemediated: { type: 'boolean' },
    doNotPropose: { type: 'string', enum: ['thirdPartyIframe', 'intermittent'] },
  },
  required: ['id', 'type', 'wcag', 'message', 'selector'],
}

/** What `.webability-mcp.json` hid (suppressions.ts). Present only when the file exists. */
const SUPPRESSED_SCHEMA = {
  type: 'object',
  properties: {
    file: { type: 'string' },
    total: { type: 'number' },
    entries: {
      type: 'array',
      items: {
        type: 'object',
        properties: { rule: { type: 'string' }, reason: { type: 'string' }, count: { type: 'number' } },
        required: ['rule', 'reason', 'count'],
      },
    },
    unused: { type: 'array', items: { type: 'object', properties: { rule: { type: 'string' }, selector: { type: 'string' } }, required: ['rule'] } },
    problems: { type: 'array', items: { type: 'string' } },
  },
  required: ['file', 'total', 'entries'],
}

/** Which DOM a scan measured — core's `EngineWidgetView`. */
const WIDGET_VIEW_SCHEMA = {
  type: 'object',
  properties: {
    view: { type: 'string', enum: ['source', 'applied', 'unknown'] },
    mode: { type: 'string', enum: ['blocked', 'applied', 'none'] },
    blocked: { type: 'number' },
    handshake: { type: 'string', enum: ['applied', 'timeout'] },
    visitorVerified: { type: 'boolean' },
  },
  required: ['view', 'mode', 'blocked', 'visitorVerified'],
}

/** One scan card row. `selector` and `examples` are mutually exclusive by
 *  construction; a collapsed row is the only one with `count`. */
const CARD_ISSUES_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      type: { type: 'string' },
      wcag: { type: 'string' },
      impact: { type: 'string' },
      selector: { type: 'string' },
      examples: { type: 'array', items: { type: 'string' } },
      message: { type: 'string' },
      count: { type: 'number' },
    },
  },
}

/**
 * scan_page's `structuredContent`: `scanCard()` in appCards.ts. `at` is stamped
 * by the one call site in server.ts; `framework` is present only when the
 * detector named one (never the string "unknown"), `filters`/`pageTotal` only
 * when output controls were given.
 */
const UNSETTLED_SCHEMA: ObjectSchema = {
  type: 'object',
  properties: {
    count: { type: 'number' },
    wcag: { type: 'array', items: { type: 'string' } },
  },
  required: ['count', 'wcag'],
}

export const SCAN_CARD_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        kind: { const: 'scan' },
        at: { type: 'string' },
        url: { type: 'string' },
        level: { type: 'string', enum: ['A', 'AA', 'AAA'] },
        summary: SUMMARY_SCHEMA,
        issuesTotal: { type: 'number' },
        judge: { type: 'string', enum: ['on', 'off'] },
        unsettled: UNSETTLED_SCHEMA,
        framework: { type: 'string' },
        filters: { type: 'string' },
        pageTotal: { type: 'number' },
        topIssues: CARD_ISSUES_SCHEMA,
        issues: CARD_ISSUES_SCHEMA,
        offset: { type: 'number' },
        nextOffset: { type: ['number', 'null'] },
        reportUrl: { type: 'string' },
        suppressed: SUPPRESSED_SCHEMA,
        skippedFrames: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind', 'at', 'url', 'level', 'summary', 'issuesTotal', 'topIssues', 'issues', 'offset', 'nextOffset', 'reportUrl'],
    },
    errorBranch(),
  ],
}

/**
 * verify_fix's `structuredContent`: `verifyCard()` in appCards.ts. Every
 * refusal (not-found, invalid-selector, not-verifiable, unsupported-selector,
 * unknown rule) still returns a card — `verified: false` + `reason` — so a
 * caller never has to parse prose to learn the verdict. `remainingCount` is
 * null when nothing was checked, 0 when the fix held. A refusal also carries
 * `reasonText`; a not-verifiable verdict from undecided findings names them in
 * `unsettled` and the call that can still verify the fix in `next`.
 */
export const VERIFY_CARD_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        kind: { const: 'verify' },
        at: { type: 'string' },
        url: { type: 'string' },
        selector: { type: 'string' },
        wcag: { type: 'string' },
        verified: { type: 'boolean' },
        reason: { type: 'string' },
        reasonText: { type: 'string' },
        unsettled: { type: 'array', items: { type: 'string' } },
        next: { type: 'string' },
        remainingCount: { type: ['number', 'null'] },
        remaining: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              wcag: { type: 'string' },
              impact: { type: 'string' },
              message: { type: 'string' },
            },
          },
        },
      },
      required: ['kind', 'at', 'url', 'selector', 'verified', 'remainingCount', 'remaining'],
    },
    errorBranch(),
  ],
}

/**
 * start_audit and get_audit both return `auditHints()`: the audit id, the
 * pipeline status, and the one call to make next. `pollAfterSeconds` and `next`
 * are null once the audit is complete or failed; `expiresAt` is null until the
 * API reports a retention time (the tool description says so).
 */
export const AUDIT_STATUS_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        id: { type: 'number' },
        status: { type: 'string' },
        pollAfterSeconds: { type: ['number', 'null'] },
        next: {
          anyOf: [
            { type: 'null' },
            {
              type: 'object',
              properties: {
                tool: { type: 'string' },
                args: { type: 'object' },
              },
              required: ['tool', 'args'],
            },
          ],
        },
        expiresAt: { type: ['string', 'null'] },
      },
      required: ['id', 'status', 'pollAfterSeconds', 'next', 'expiresAt'],
    },
    errorBranch(),
  ],
}

/**
 * diff_scan's `structuredContent`: the `payload` the verdict sentence is
 * rendered from (server.ts, `if (name === 'diff_scan')`). `baseline`/`current`
 * echo the baseline and current identifiers the caller gave. Each side records
 * which DOM it measured; a side that could not establish it is absent, and the
 * text reply then carries the warning instead.
 */
export const DIFF_SCAN_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        baseline: { type: 'string' },
        current: { type: 'string' },
        widget: {
          type: 'object',
          properties: {
            baseline: WIDGET_VIEW_SCHEMA,
            current: WIDGET_VIEW_SCHEMA,
          },
        },
        skippedFrames: {
          type: 'object',
          properties: { baseline: { type: 'array', items: { type: 'string' } }, current: { type: 'array', items: { type: 'string' } } },
        },
        summary: {
          type: 'object',
          properties: {
            baseline: { type: 'number' },
            current: { type: 'number' },
            fixed: { type: 'number' },
            new: { type: 'number' },
            remaining: { type: 'number' },
          },
          required: ['baseline', 'current', 'fixed', 'new', 'remaining'],
        },
        fixed: { type: 'array', items: ISSUE_SCHEMA },
        new: { type: 'array', items: ISSUE_SCHEMA },
        remaining: { type: 'array', items: ISSUE_SCHEMA },
        unstable: { type: 'array', items: ISSUE_SCHEMA },
        unconfirmed: { type: 'boolean' },
        truncated: { type: 'boolean' },
      },
      required: ['baseline', 'current', 'widget', 'summary', 'fixed', 'new', 'remaining', 'unstable', 'unconfirmed', 'truncated'],
    },
    errorBranch(),
  ],
}

/**
 * flow_scan has two success shapes, and both are real:
 *
 *  - a journey (`autoNavigate` given): the consolidated payload the report text
 *    is rendered from — every requested URL gets a `pages[]` outcome, so a
 *    dropped page is never silent.
 *  - a single page (`autoNavigate` absent): flow_scan delegates to scan_page, so
 *    the caller receives a scan card unchanged (`kind: "scan"`). Keeping the
 *    delegation is the point — one scan, one set of counters, one archive.
 *
 * The `kind` field is what distinguishes them, so a union is honest here rather
 * than a "fix" that would re-count a page scan as a journey.
 */
export const FLOW_SCAN_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        kind: { const: 'scan' },
        at: { type: 'string' },
        url: { type: 'string' },
        level: { type: 'string', enum: ['A', 'AA', 'AAA'] },
        summary: SUMMARY_SCHEMA,
        issuesTotal: { type: 'number' },
        judge: { type: 'string', enum: ['on', 'off'] },
        unsettled: UNSETTLED_SCHEMA,
        framework: { type: 'string' },
        filters: { type: 'string' },
        pageTotal: { type: 'number' },
        topIssues: CARD_ISSUES_SCHEMA,
        issues: CARD_ISSUES_SCHEMA,
        offset: { type: 'number' },
        nextOffset: { type: ['number', 'null'] },
        reportUrl: { type: 'string' },
        suppressed: SUPPRESSED_SCHEMA,
        skippedFrames: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind', 'at', 'url', 'level', 'summary', 'issuesTotal', 'topIssues', 'issues', 'offset', 'nextOffset', 'reportUrl'],
    },
    {
      properties: {
        kind: { const: 'flow' },
        startUrl: { type: 'string' },
        pagesRequested: { type: 'number' },
        pagesScanned: { type: 'number' },
        pages: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              requested: { type: 'string' },
              status: {
                type: 'string',
                enum: ['scanned', 'nav_failed', 'scan_failed', 'redirected_duplicate', 'duplicate_request', 'skipped_cap', 'skipped_time', 'blocked', 'auth_redirect'],
              },
              finalUrl: { type: 'string' },
              reason: { type: 'string' },
              issueCount: { type: 'number' },
              skippedFrames: { type: 'array', items: { type: 'string' } },
            },
            required: ['requested', 'status'],
          },
        },
        summary: {
          type: 'object',
          properties: {
            uniqueIssues: { type: 'number' },
            pagesDropped: { type: 'number' },
          },
          required: ['uniqueIssues', 'pagesDropped'],
        },
        pageSummary: {
          type: 'object',
          properties: {
            uniqueIssues: { type: 'number' },
            pagesDropped: { type: 'number' },
          },
          required: ['uniqueIssues', 'pagesDropped'],
        },
        filters: { type: 'string' },
        truncated: { type: 'boolean' },
        offset: { type: 'number' },
        nextOffset: { type: ['number', 'null'] },
        issues: { type: 'array', items: ISSUE_SCHEMA },
        suppressed: SUPPRESSED_SCHEMA,
        issueEntries: { type: 'number' },
        issuesTotal: { type: 'number' },
        judge: { type: 'string', enum: ['on', 'off'] },
        unsettled: UNSETTLED_SCHEMA,
        counts: { type: 'string' },
      },
      required: ['kind', 'startUrl', 'pagesRequested', 'pagesScanned', 'pages', 'summary', 'truncated', 'offset', 'nextOffset', 'issues', 'issueEntries', 'issuesTotal'],
    },
    errorBranch(),
  ],
}

/**
 * One piece of installation evidence: the union `installCheck.ts` classifies an
 * observation into, and the same array the hosted diagnostic validates in
 * `installApi.ts`. Declared once because the identical objects travel in a local
 * result and in a hosted one.
 *
 * The members are written out instead of one flat object with `required:
 * ['kind']`, so a client branching on `kind` gets the fields that `kind` carries.
 * `script_load` is the member whose extra fields are genuinely optional: the
 * request may have failed with no HTTP status, or answered with no failure text.
 */
const INSTALL_EVIDENCE_SCHEMA = {
  type: 'object',
  anyOf: [
    {
      properties: {
        kind: { const: 'script' },
        scriptUrl: { type: 'string' },
        httpStatus: { type: 'number' },
      },
      required: ['kind', 'scriptUrl', 'httpStatus'],
    },
    {
      properties: {
        kind: { const: 'security_policy' },
        blockedUrl: { type: 'string' },
        directive: { type: 'string' },
        policy: { type: 'string' },
      },
      required: ['kind', 'blockedUrl', 'directive', 'policy'],
    },
    {
      properties: {
        kind: { const: 'script_error' },
        scriptUrl: { type: 'string' },
        message: { type: 'string' },
      },
      required: ['kind', 'scriptUrl', 'message'],
    },
    {
      properties: {
        kind: { const: 'script_load' },
        scriptUrl: { type: 'string' },
        httpStatus: { type: 'number' },
        failure: { type: 'string' },
      },
      required: ['kind', 'scriptUrl'],
    },
    {
      properties: {
        kind: { const: 'consent' },
        scriptUrl: { type: 'string' },
        type: { type: 'string' },
        attributes: { type: 'object', additionalProperties: { type: 'string' } },
      },
      required: ['kind', 'scriptUrl', 'type', 'attributes'],
    },
    {
      properties: {
        kind: { const: 'absence' },
        inspectedScriptUrls: { type: 'array', items: { type: 'string' } },
        observationDurationMs: { type: 'number' },
      },
      required: ['kind', 'inspectedScriptUrls', 'observationDurationMs'],
    },
  ],
}

/**
 * check_install's `structuredContent`: `InstallCheckResult` from installCheck.ts
 * on a local install, and the platform diagnostic on the hosted server.
 *
 * Both branches carry `url`, `finalUrl`, `state` and `evidence` — that is what
 * the classifier returns, and the hosted handler only rewrites `installed` to
 * `present` so one enum covers both transports.
 *
 * `sentence` and `nextStep` are the hosted API's own prose, so they are present
 * on a hosted call and ABSENT on a local one. Optional in the schema rather than
 * promised, because `checkInstall()` has no text to give.
 */
export const INSTALL_CHECK_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        url: { type: 'string' },
        finalUrl: { type: 'string' },
        state: { type: 'string', enum: ['present', 'blocked', 'error', 'not_installed'] },
        evidence: { type: 'array', items: INSTALL_EVIDENCE_SCHEMA },
        sentence: { type: 'string' },
        nextStep: { type: 'string' },
      },
      required: ['url', 'finalUrl', 'state', 'evidence'],
    },
    errorBranch(),
  ],
}

/**
 * search_docs' `structuredContent`: the `{ hits, total }` that `searchDocs()`
 * returns, plus the `query` the handler echoes back.
 *
 * `total` is every section that scored, so it can exceed `hits.length` (the
 * handler caps the returned sections). A hit carries only `id` and `title`; the
 * section body is rendered into the text reply, not repeated here. An empty
 * `query` is the "no query given" answer: no hits, and the section list is in
 * the text.
 */
export const SEARCH_DOCS_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        query: { type: 'string' },
        hits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
            },
            required: ['id', 'title'],
          },
        },
        total: { type: 'number' },
      },
      required: ['query', 'hits', 'total'],
    },
    errorBranch(),
  ],
}

/**
 * submit_feedback's `structuredContent`: the id the report was recorded under,
 * and which sink took it (`FeedbackResult` in feedback.ts). The id is what the
 * text reply names, so a caller can quote the same one.
 */
export const SUBMIT_FEEDBACK_SCHEMA: ObjectSchema = {
  type: 'object',
  anyOf: [
    {
      properties: {
        feedbackId: { type: 'string' },
        sink: { type: 'string', enum: ['posthog', 'file', 'none'] },
      },
      required: ['feedbackId', 'sink'],
    },
    errorBranch(),
  ],
}

/**
 * Tool name → the schema `tools/list` advertises. Only tools whose result IS an
 * object appear here: the rest (get_rules, check_color_contrast,
 * generate_ai_fix, find_source, scan_history, generate_report_pdf, the account
 * tools, scan_html, check_aria, visual_audit, detect_framework) answer in prose
 * and keep no machine half — declaring a schema for them would mean inventing
 * structure the handler does not have.
 *
 * A text-only tool MUST NOT declare one, even though a failure does carry
 * `structuredContent.error`: the error branch would be its only branch, and a
 * validating client rejects a SUCCESS result that carries no structuredContent
 * ("has an output schema but did not return structured content"). The schema has
 * to cover what the tool returns when it works, so a tool gets one by returning
 * an object first (diff_scan and flow_scan did; scan_html returns two different
 * objects and needs a handler decision before it can).
 */
export const OUTPUT_SCHEMAS: Record<string, ObjectSchema> = {
  scan_page: SCAN_CARD_SCHEMA,
  verify_fix: VERIFY_CARD_SCHEMA,
  diff_scan: DIFF_SCAN_SCHEMA,
  flow_scan: FLOW_SCAN_SCHEMA,
  start_audit: AUDIT_STATUS_SCHEMA,
  get_audit: AUDIT_STATUS_SCHEMA,
  search_docs: SEARCH_DOCS_SCHEMA,
  submit_feedback: SUBMIT_FEEDBACK_SCHEMA,
  check_install: INSTALL_CHECK_SCHEMA,
}
