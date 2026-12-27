import './setup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isCallerMisuseNoise } from '../src/posthog.ts'

const noise = [
  'Error: Unknown tool: __mcpcheckup_probe_nonexistent_tool__',
  'Error: Unknown tool: __verifymcp_auth_probe_e93d1b3ef66ad230__',
  "Error: unknown argument 'context' — valid keys: html, nodeLimit",
  'Error: foreground and background are required',
  'Error: engine must be one of all | axe | webability',
  'Error: pass foreground and background colors, or `url` + `selector` to read them from an element',
  'Error: pass `html` (a markup snippet) or `url` (a live page to check).',
  'Error: visual_audit needs a free WebAbility account, and this connection is not signed in.',
  'Error: selector "h1" matches no element on https://example.com — nothing was checked.',
  'Error: BLOCKED: https://www.ikea.com/gb/en/ was not actually scanned. Scan did not reach the real page.',
]

for (const value of noise) {
  test(`drops caller misuse: ${value.slice(0, 60)}`, () => {
    assert.equal(
      isCallerMisuseNoise({
        event: '$exception',
        properties: { $exception_list: [{ type: 'Error', value }] },
      }),
      true,
    )
  })
}

test('keeps real backend and scan failures', () => {
  for (const value of [
    'Error: AI service unavailable (500) and no safe deterministic fallback exists',
    'Error: Scan failed: page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://accesio.ro/',
    'Error: Visual audit failed (502): <!DOCTYPE html>',
    'TypeError: t.entries.at is not a function',
  ]) {
    assert.equal(
      isCallerMisuseNoise({
        event: '$exception',
        properties: { $exception_list: [{ type: 'Error', value }] },
      }),
      false,
    )
  }
})

test('ignores non-exception events and malformed payloads', () => {
  assert.equal(isCallerMisuseNoise({ event: '$mcp_tool_call', properties: {} }), false)
  assert.equal(isCallerMisuseNoise({ event: '$exception', properties: {} }), false)
  assert.equal(isCallerMisuseNoise({ event: '$exception' }), false)
})

// PostHog self-driving inbox, Nov 27 - Dec 9 2026: each of these intended
// refusals opened its own error-tracking issue. The texts are the server's own
// refusal strings (server.ts, fastScan.ts, storageState.ts, blockedUrlMessage.ts).
const refusals = [
  'Error: Unknown tool: find_source',
  'Error: Unknown tool: definitely_not_a_tool',
  'Error: the background behind .hero h1 on https://example.com is a gradient or image (background-image on div.hero) — there is no single color to measure. pass `background` with the color the text actually sits on, or check it with visual_audit.',
  'Error: No stored scan with id "abc123" (it may have been pruned — the last 500 full results are kept).',
  'Error: engine must be "in-process" or "browser"',
  'interactions[0] must set exactly one of click, fill, waitFor, wait (got none)',
  '`visual_audit` runs on **WebAbility MCP Full** (hosted) — free with a WebAbility account.',
  'Error: selector "div[" is not a valid CSS selector.',
  'storageState is refused on the hosted MCP server: it takes no file paths. Pass `cookies` ([{name, value}]) instead.',
  'flow_scan on the hosted server takes at most 10 URLs per call (startUrl + autoNavigate) and scans at most 10 pages.',
  'scan_html html is 300 KB; the in-process engine caps a snippet at 256 KB. Split it into smaller snippets, or use scan_page on the URL.',
  'scan_html html nests 140 levels deep; the in-process engine caps nesting at 100 levels. Flatten the markup.',
  'generate_report_pdf is not available on the hosted MCP server — it saves a file to your machine.',
  'Error: WebAbility API rate limit reached (429). Try again in a minute.',
  'Blocked URL: "169.254.169.254" resolves to blocked internal address 169.254.169.254',
  'Authentication failed: Authentication fail',
]

for (const value of refusals) {
  test(`drops an intended refusal: ${value.slice(0, 60)}`, () => {
    assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'Error', value }] } }), true)
  })
}

test('keeps real failures that look close to a refusal', () => {
  for (const value of [
    'Scan failed: e.trim is not a function',
    'Detection failed: e.split is not a function',
    "TypeError: o?.url?.trim is not a function",
    'Scan failed: page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://example.com/',
    'Error: The page took longer than 25s to scan, so it stopped before the 30s limit on hosted tool calls.',
    'check_color_contrast failed: Target page, context or browser has been closed',
    'Error: Visual audit failed (502): <!DOCTYPE html>',
  ]) {
    assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'Error', value }] } }), false, value)
  }
})

test('a chained exception is dropped only when every link is a refusal', () => {
  const list = [
    { type: 'Error', value: 'Error: selector "div[" is not a valid CSS selector.' },
    { type: 'TypeError', value: "Cannot read properties of undefined (reading 'x')" },
  ]
  assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: list } }), false)
})

test('drops every cookies / interactions argument refusal', () => {
  for (const value of [
    'Error: interactions takes at most 10 steps (got 12)',
    'Error: cookies[0] sets both url and domain — pass one',
    'Error: cookies[1].value cannot contain a newline',
    'Error: interactions[2].fill.value is over 2000 chars',
  ]) {
    assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'Error', value }] } }), true, value)
  }
})

test('drops the refusal texts listed on DEV-2095', () => {
  for (const value of [
    'Error: get_audit is rate-limited. Wait and retry.',
    'Error: add_site: Too many site additions from this account. Try again later.',
    'Error: Blocked URL: cannot resolve host "[2606:4700:4700::1111]"',
    'Error: find_source is disabled on the hosted MCP server',
    'Error: scan_history is not available in remote mode.',
    'Error: format must be "json" or "compact"',
    'Error: wcag must be a string',
    'Error: Unknown tool: nope',
    'Error: No audit #807 for this account',
    'Error: flow_scan on the hosted server takes at most 50 URLs per call',
  ]) {
    assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'Error', value }] } }), true, value)
  }
})

const zodIssue = (path: string[]) => JSON.stringify([{ code: 'invalid_type', expected: 'string', received: 'undefined', path, message: 'Required' }], null, 2)

test('drops the SDK ZodError on malformed request params only', () => {
  assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'ZodError', value: zodIssue(['params', 'name']) }] } }), true)
  assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'ZodError', value: zodIssue(['structuredContent', 'summary']) }] } }), false)
})

test('a redirect loop on the target page is not read as our rate limit', () => {
  assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'Error', value: 'Scan failed: page.goto: net::ERR_TOO_MANY_REDIRECTS at https://example.com/' }] } }), false)
})

test('a 429 in a URL or a 5xx page answer is a real failure, not a refusal', () => {
  for (const value of [
    'Scan failed: page.goto: net::ERR_ABORTED at https://shop.example/items/429',
    'get_audit error: the judge answered HTTP 500',
  ]) {
    assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'Error', value }] } }), false, value)
  }
  assert.equal(isCallerMisuseNoise({ event: '$exception', properties: { $exception_list: [{ type: 'Error', value: 'Error: the page answered HTTP 403 — it blocks automated fetches.' }] } }), true)
})
