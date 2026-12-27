/**
 * Offline documentation index behind the `search_docs` tool (DEV-1589).
 *
 * An agent mid-task cannot see the 3000 lines of server.ts, and the argument
 * surface it has to guess is large: the output controls, the wcag[]/tags[]
 * forms, the seven fix ops and three fixability tiers, the verify_fix reason
 * codes, the Lite-vs-hosted split, and every error code the server can return.
 * Guessing those costs a turn per guess and sometimes a wrong answer.
 *
 * So the answers live here as text, in the package, scored in-process. No
 * network, no key, no credits — the same index works on a plane and on the
 * hosted server. Add a doc when a question repeats; keep every claim true of
 * the code in this package, and say which file holds it.
 */

export interface DocEntry {
  id: string
  title: string
  /** Tools the doc is about; a query naming one of them ranks this doc up. */
  tools: string[]
  /** Extra search terms (aliases, error codes) that do not appear in the body. */
  keywords: string[]
  body: string
  url?: string
}

/** One verified page; the site serves /docs/mcp (checked 200 on 2026-11-30). */
const DOCS_URL = 'https://www.webability.io/docs/mcp'

export const DOCS: DocEntry[] = [
  {
    id: 'output-controls',
    title: 'Narrowing a scan: level, minImpact, rules, wcag, format, offset',
    tools: ['scan_page', 'flow_scan', 'scan_html', 'diff_scan'],
    keywords: ['output controls', 'truncate', 'too many issues', 'token', 'compact', 'paging', 'limit', 'minimpact', 'level', 'aaa', 'offset', 'nextoffset'],
    body: [
      'level, minImpact, rules, wcag and format are taken by every scan tool (src/outputControls.ts). offset is not: only scan_page and flow_scan page their issue list (OFFSET_PROPERTY), so do not pass it to scan_html or diff_scan.',
      '- level: "A" | "AA" (default) | "AAA". AAA criteria are NOT reported by default. Opt in with level "AAA", or by naming one AAA criterion exactly in wcag (e.g. "3.2.5"). A prefix such as "2.4" never opts in.',
      '- minImpact: "critical" | "serious" | "moderate" | "minor" — keeps that severity and above.',
      '- rules: array of rule ids, WebAbility type ("missing_alt") or axe rule id ("image-alt"). Use get_rules to find ids.',
      '- wcag: array of criteria. An exact criterion ("1.4.3"), a guideline prefix ("1.4"), or a principle prefix ("2").',
      '- format: "json" (default when it fits inline) | "compact" (one line per element, rule metadata printed once). The hosted server defaults to compact.',
      '- offset (scan_page, flow_scan): integer >= 0. The response carries nextOffset when more issues remain; pass it to read the next page. Each call scans the page again, so the list can shift between calls.',
      'To cut tokens, prefer minImpact + format "compact" over dropping findings: a filter changes what is measured, compact only changes how it is printed.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'fix-ops',
    title: 'What to do with a finding: fix.op and fixability',
    tools: ['scan_page', 'flow_scan', 'scan_html', 'generate_ai_fix', 'verify_fix'],
    keywords: ['fix', 'fixability', 'mechanical', 'contextual', 'visual', 'apply', 'autofix', 'remediation', 'op'],
    body: [
      'Every issue carries a structured fix (src/fixOps.ts):',
      '- fix.op is one of a closed set: add-attribute, set-attribute, remove-attribute, add-element, remove-element, add-text-content, suggest.',
      '- fix.attribute / fix.value are present only when the engine already knows them.',
      '- fixability is the tier that decides whether you may apply it blind:',
      '  mechanical — the value is known; apply as given.',
      '  contextual — the op is known but the value needs judgment (alt text, a label, a link target). Read `html` and `message`, then write the value.',
      '  visual — the verdict depends on rendered output (contrast, focus ring, target size). Propose the change and check it on the page; never auto-apply.',
      'fix.op "suggest" means read the message: the engine knows the shape of the fix, not its content.',
      'generate_ai_fix returns ready-to-paste code for one issue, per framework — use detect_framework first. Then edit the source, serve it, and confirm with verify_fix.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'rules-and-tags',
    title: 'get_rules: rule ids, tag filters and the accepted argument names',
    tools: ['get_rules', 'scan_html', 'scan_page'],
    keywords: ['rules', 'tags', 'wcag tag', 'cat.aria', 'best-practice', 'axe', 'rule id', 'criterion', 'engine'],
    body: [
      'get_rules lists both engines: axe-core and the WebAbility detectors. Canonical arguments (src/getRulesArgs.ts): tags, rule, fixability, engine.',
      'Tags:',
      '- axe tags such as "wcag2aa", "wcag21aa", "wcag22aa", "best-practice", "cat.aria". A category also works without the "cat." prefix ("aria").',
      '- a WCAG criterion as "wcag143" (or pass it as wcag/level/criterion and it is converted for you).',
      '- "A" | "AA" | "AAA" expands to wcag2/21/22 + level.',
      '- WebAbility rules match their WCAG criterion tag.',
      '- an unknown tag or category is an error that lists the valid ones.',
      'rule: word match on the rule id, so "link" finds link-name and identical-links-same-purpose but not blink. Case and -/_ insensitive.',
      'Aliases are accepted (ruleId, id, query, category, filter, wcag, level, criterion); an unknown argument name is an error naming the valid keys.',
      'Every rule carries fixability and a fix op template, so you can decide what is worth auto-fixing before scanning.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'verify-fix',
    title: 'verify_fix: when a fix counts as verified, and what the failures mean',
    tools: ['verify_fix', 'diff_scan'],
    keywords: ['verify', 'confirmed', 'not-found', 'not-verifiable', 'unsupported-selector', 'regression', 'did my fix work'],
    body: [
      'verify_fix re-scans one element after the code is edited AND served. Local-only edits do not count: pass the URL that serves the change.',
      'verified: true requires the selector to match at least one element AND the criterion to be one the DOM engines check. The tool fails closed — a blocked page (bot challenge, HTTP error) is unverified, never a pass.',
      'reasons:',
      '- not-found — the selector matched no elements. Pass the element\'s current selector, or re-run scan_page if the fix removed the element.',
      '- not-verifiable — the criterion is outside the DOM engines, or a criterion in scope needs the AI judge and it was off, failed or gave no verdict. The card names those criteria in unsettled[] and the cause in reasonText. With no wcag every criterion on the element is in scope: pass wcag with the criterion you fixed to verify just that one.',
      '- unsupported-selector — shadow-DOM (>>>) and iframe selectors are not supported; re-scan the page instead.',
      'For a whole page, diff_scan compares a baseline scan with the current one and reports fixed / new / remaining / unstable. Check new[] before calling a difference a regression: findings are matched by rule + element, so a changed class or id reads as both fixed and new.',
      'A visual-tier finding needs visual_audit or a human check; verify_fix only covers the DOM engines.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'hosts-and-transports',
    title: 'Lite (local) vs hosted Full: which tools exist, and how to scan localhost',
    tools: ['scan_page', 'flow_scan', 'start_audit', 'generate_report_pdf', 'find_source', 'scan_history'],
    keywords: ['lite', 'hosted', 'full', 'localhost', '127.0.0.1', 'private address', 'tunnel', 'storage state', 'logged in', 'login', 'local server', 'npx'],
    body: [
      'Two installs, different tools (README "Lite vs Full"):',
      '- Local stdio (`npx -y @webability/mcp`): the browser runs on the caller\'s machine, so http://localhost:3000 works. find_source, scan_history and generate_report_pdf exist only here — they read or write local paths. visual_audit, start_audit and get_audit are listed as stubs and refuse until you connect Full.',
      '- Hosted (https://mcp.webability.io/mcp): no local filesystem. The SSRF guard refuses loopback and private addresses before any fetch — it runs in our cloud, so localhost there means OUR localhost. It is not relaxed for anyone.',
      'To scan a local dev server from a remote agent or CI, open a tunnel: `WEBABILITY_API_KEY=<token> npx -y -p @webability/mcp webability-tunnel --port 3000`. Pass the printed URL as `url` AND the printed secret as `tunnel_secret`; the URL alone is refused by the relay. The secret is sent with that call only.',
      'Pages behind a login or a consent wall: pass `cookies` and/or `interactions` (both transports — see the page-setup entry), or `storageState` on a local install. The hosted server never reads a file path, so `storageState` is refused there.',
      'If a hosted call refuses a localhost URL, do not retry it — switch to the local install or a tunnel.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'page-setup',
    title: 'Pages that hide their content: cookies, interactions, storageState',
    tools: ['scan_page', 'flow_scan', 'verify_fix', 'diff_scan'],
    keywords: ['cookie', 'cookies', 'login', 'logged in', 'sign in', 'consent', 'cookie banner', 'gdpr', 'onetrust', 'click', 'fill', 'type', 'interaction', 'interactions', 'wait', 'waitfor', 'blocked', 'auth wall', 'storage state', 'session', 'behind a paywall'],
    body: [
      'A consent wall or a sign-in screen means the scan measured something other than the app. Two arguments fix that inside the call, on both transports (src/pageSetup.ts):',
      '- cookies: array of {name, value} plus optional {url} or {domain} and {path}. Set on the browser context for that call only, before the first navigation. At most 20, value at most 4096 chars. Values are secrets: they are never echoed — the result reports a count, never content.',
      '- interactions: array of up to 10 steps, run in order after the page loads and before any detector: {click: "selector"}, {fill: {selector, value}}, {waitFor: "selector"}, {wait: milliseconds}. One action per step, 5s per step and 20s total. The result lists each step under `setup`; the first failure stops the list, and the scan still runs on the page it left behind (the note says so).',
      'On flow_scan the steps run once on startUrl; the session they create (a login, a consent choice) carries through the rest of the journey.',
      'verify_fix takes the same two arguments: a fix inside a login cannot be confirmed on the sign-in screen. Without them it reports reason "not-found", which means the element was not on the page we measured — not that the fix failed.',
      'diff_scan applies them to both live sides. A baseline measured signed-out against a signed-in current reads as a page full of new findings. A cookie with no domain or url is scoped to the host of the side it is applied to, so a staging-versus-production comparison signs both in.',
      'storageState (local installs only) is a Playwright session file with cookies AND localStorage — needed when the app keeps the session in localStorage rather than a cookie. Make one with `npx @webability/cli flow <login-url> --save-storage-state auth.json`.',
      'Order of preference: cookies for a known session cookie; interactions to accept consent or submit a form; storageState when the session lives in localStorage.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'scoped-surface',
    title: "Fewer tools: the scan / fix / audit / setup presets",
    tools: ['search_docs'],
    keywords: ['toolset', 'tools', 'scope', 'scoped', 'fewer tools', 'too many tools', 'hidden tool', 'missing tool', 'not in this session', 'tool not found', 'WEBABILITY_MCP_TOOLSET', 'tools=scan'],
    body: [
      'A session can be scoped to a named subset (src/toolset.ts), and the rest is omitted from tools/list — hidden, not refused:',
      '- scan: scan_page, flow_scan, scan_html, diff_scan, get_rules, check_color_contrast, check_aria.',
      '- fix: scan_page, scan_html, detect_framework, generate_ai_fix, verify_fix, diff_scan and the check tools.',
      '- audit: scan_page, flow_scan, scan_html, diff_scan, visual_audit, start_audit, get_audit and the check tools.',
      '- setup: add_site, list_sites, get_install_snippet, create_upgrade_link, check_color_contrast.',
      'search_docs and submit_feedback are in every preset. all (the default) is everything the transport has.',
      'How to set it: hosted `?tools=scan` on the MCP URL; local stdio `WEBABILITY_MCP_TOOLSET=scan`; or `webability mcp install --tools scan`.',
      "A call for a hidden tool answers \"not in this session's <name> toolset\" plus the way back — it is not \"Unknown tool\". A scope grants nothing: the transport and account rules still apply.",
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'errors',
    title: 'Tool error codes, which ones are retriable, and the next call',
    tools: [],
    keywords: ['error', 'failed', 'retry', 'retriable', 'code', 'auth_required', 'rate_limited', 'blocked', 'invalid_args', 'unsupported', 'timeout', 'structuredcontent', 'next'],
    body: [
      'A failed call carries structuredContent.error with three fields (src/toolErrorHint.ts): `code`, `retriable`, and `next` (the tool to call, with arguments and/or an action in words).',
      'codes:',
      '- auth_required — the connection is not signed in, or the token expired. Sign in, then repeat. Not retriable as-is.',
      '- rate_limited / timeout / a 5xx fetch_failed — retriable: wait, then repeat the same call.',
      '- blocked / blocked_url — the page could not be fetched (bot challenge, HTTP error). Pass its markup to scan_html, or run the local server.',
      '- unsupported — the tool does not exist on this install (the hosted server has no find_source / scan_history / generate_report_pdf; Lite has no visual_audit / start_audit / get_audit).',
      '- invalid_args — fix the named arguments and repeat. The message names the valid keys.',
      'Branch on `code`, not on the prose: the text is for humans and may be reworded, the code is stable and matches the telemetry event for the same failure.',
      'When a call fails in a way the code does not explain, call submit_feedback once — that report is the only channel the maintainers see from inside your session.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'limits',
    title: 'Fair-use limits and the caps on inline HTML',
    tools: ['scan_page', 'flow_scan', 'scan_html', 'generate_ai_fix', 'visual_audit'],
    keywords: ['limits', 'rate limit', 'quota', 'cap', '429', 'too big', '256 kb', 'elements', 'nesting', 'timeout', 'deadline'],
    body: [
      'Hosted, without an account: 30 browser scans per hour and 10 AI fixes per hour per IP. Signing in with a free account lifts them. Both are per IP and shared across your tools.',
      'scan_html is in-process (jsdom) and capped at 256 KB, 300 elements, 100 nesting levels and 24s per call; past any of those the call is refused and names the alternative. For a whole page use scan_page.',
      'Scan deadlines are per tool call on the hosted server; a slow site returns a timeout error with retriable: true. Scan the one page you need, or use format "compact".',
      'diff_scan can take twice as long as one scan: a difference that does not hold on a second load is moved to unstable[].',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'reports-and-audits',
    title: 'Reports: generate_report_pdf, start_audit and get_audit compared',
    tools: ['generate_report_pdf', 'start_audit', 'get_audit'],
    keywords: ['report', 'pdf', 'excel', 'workbook', 'vpat', 'audit', 'evidence', 'compliance', 'download', 'deliverable'],
    body: [
      'Three different deliverables — pick by who reads it:',
      '- generate_report_pdf (local installs only): a branded PDF from the issues[] a scan returned, saved next to the project. Free, no account, capped at 500 findings. For an email, ticket or compliance thread.',
      '- start_audit (needs a free account): a persistent server-side audit — axe + advanced checks + mobile viewports + annotated screenshots, optionally an agent spot-check. Returns an id immediately; poll get_audit every ~15s.',
      '- get_audit: status, per-step progress and, when complete, a severity summary plus short-lived download URLs (report JSON and an Excel workbook, ~1h). Only the account that started it can read it. The text also gives the audit\'s dashboard link (https://app.webability.io/audits/<id>) — hand that to a human rather than the JSON.',
      'Iterating on code: scan_page + verify_fix, not an audit. An audit is evidence of testing effort; a scan is a work item.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'output-shape',
    title: 'What a scan result contains: issues, judged, summary, nextOffset',
    tools: ['scan_page', 'flow_scan', 'scan_html', 'diff_scan'],
    keywords: ['result', 'shape', 'json', 'issue', 'selector', 'judged', 'summary', 'truncated', 'pages', 'outcome', 'fields', 'suppress', 'suppressed', 'ignore', 'unmappable', 'recheck', 'reproductionStatus', 'falsePositiveLikelihood', 'autoRemediated', 'doNotPropose'],
    body: [
      'A scan result carries `issues` (violations the engines stand behind) and a `summary`. Findings the engines cannot decide are settled by the AI judge and appear either as a violation with a fix, or as a pass in `judged[]` with its reason. Anything neither engine nor judge can settle is dropped — never listed as "needs review".',
      'Each issue: message, type (rule id), wcag, selector, html, impact, fix {op, attribute?, value?}, fixability, and — on React <=18 / Vue dev builds — `source` {file, line, column, component}. On a production build pass sourceRoot (local installs) to get sourceCandidates[].',
      'Before you edit source, read these; each is absent when it was not measured. `unmappable`: why there is no source file (pageShell, thirdPartyIframe, shadowDom, cmsRendered, rsc, ownerStackCap). `doNotPropose`: do not propose a source fix (a frame from another site, or the finding did not come back). `falsePositiveLikelihood`: low | medium | high. With scan_page recheck: true, `reproductionStatus` (reproduced | intermittent) and `autoRemediated` (the live fixes already cover visitors; the source still has the defect).',
      'Local installs read `.webability-mcp.json` from sourceRoot or the working folder: { "suppress": [{ "rule", "selector"?, "url"?, "reason" }] }. scan_page and flow_scan leave matches out of `issues` and count them in `suppressed`.',
      'flow_scan returns one consolidated report plus `pages[]`: every requested URL gets an explicit outcome (scanned / nav_failed / scan_failed / redirected_duplicate / duplicate_request / skipped_cap / skipped_time / blocked / auth_redirect). On the hosted server one call has a time limit; `skipped_time` pages were not scanned. A page is never silently dropped; read pages[] before claiming a journey is clean.',
      'Output is capped. When it is, the response says so and carries nextOffset (paging) or truncation counts per rule (check_aria: nodesTotal + truncated, raise nodeLimit). Counts you did not see are not zero.',
    ].join('\n'),
    url: DOCS_URL,
  },
  {
    id: 'contrast-and-aria',
    title: 'check_color_contrast and check_aria: how to call them',
    tools: ['check_color_contrast', 'check_aria'],
    keywords: ['contrast', 'color', 'colour', 'aria', 'accessible name', 'label', 'role', '1.4.3', '4.1.2', 'brand', 'palette'],
    body: [
      'check_color_contrast: pass foreground + background (hex or rgb), or url + selector to read the element\'s own colours, background (composited from painted ancestors), size and weight from the live page. Explicit colours win over the page.',
      '- The AA threshold is 4.5:1 (3:1 for large text). The AAA verdict appears only with level: "AAA".',
      '- A gradient or image background is an error, never a guessed ratio — read the pixels or state the colour you measured.',
      '- On a failure it suggests brand-aligned replacements, from the url page or a brandColors array.',
      'check_aria: pass html (a snippet) or url (+ selector to limit to one element and its descendants; ARIA references outside it still resolve). Runs axe cat.aria and cat.name-role-value rules.',
      '- A selector that matches nothing, or a page that returns an HTTP error, is an error — never "no violations".',
      '- Nodes cap at 5 per rule; every rule reports nodesTotal + truncated. Raise nodeLimit (max 50) or read the full result from scan_history in a local install.',
    ].join('\n'),
    url: DOCS_URL,
  },
]

/** Query words that carry no signal on their own. */
const STOPWORDS = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'do', 'does', 'how', 'i', 'we', 'it', 'and', 'or', 'with', 'my', 'me', 'can', 'should', 'what', 'when', 'which', 'this', 'that', 'be', 'if', 'get', 'use', 'using', 'not', 'no', 'why', 'did', 'was'])

const tokenize = (text: string): string[] =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => t.length >= 2 && !STOPWORDS.has(t))

const count = (haystack: string, needle: string): number => {
  if (!needle) return 0
  let n = 0
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) n++
  return n
}

export interface DocHit {
  id: string
  title: string
  score: number
  body: string
  url?: string
}

/** Field weights: a word in the title or a tool name outranks the same word in prose. */
const W_TITLE = 6
const W_TOOL = 5
const W_KEYWORD = 4
const W_BODY = 1
const W_PHRASE = 8
const BODY_HITS_CAP = 3

/**
 * Score every doc against the query and return the best ones.
 *
 * Deterministic: equal scores fall back to the id, so the same query always
 * answers with the same order (a test asserts the first hit for the questions
 * agents actually ask).
 */
export function searchDocs(query: string, limit = 3): { hits: DocHit[]; total: number } {
  const terms = [...new Set(tokenize(query))]
  const phrase = query.trim().toLowerCase()
  const hits: DocHit[] = []
  for (const doc of DOCS) {
    const title = doc.title.toLowerCase()
    const tools = doc.tools.join(' ').toLowerCase()
    const keywords = doc.keywords.join(' ').toLowerCase()
    const body = doc.body.toLowerCase()
    let score = 0
    for (const t of terms) {
      let s = 0
      if (title.includes(t)) s += W_TITLE
      if (tools.includes(t)) s += W_TOOL
      if (keywords.includes(t)) s += W_KEYWORD
      const inBody = count(body, t)
      if (inBody) s += W_BODY * Math.min(inBody, BODY_HITS_CAP)
      score += s
    }
    // An exact phrase in the body means the doc quotes what the caller pasted.
    if (phrase.length >= 4 && body.includes(phrase)) score += W_PHRASE
    if (score > 0) hits.push({ id: doc.id, title: doc.title, score, body: doc.body, ...(doc.url ? { url: doc.url } : {}) })
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  return { hits: hits.slice(0, Math.max(1, Math.min(limit, 5))), total: hits.length }
}

/** The table of contents, for an empty query or no match. */
export const docIndex = (): Array<{ id: string; title: string }> => DOCS.map((d) => ({ id: d.id, title: d.title }))
