/**
 * Agent-surface parity (DEV-1589 / DEV-1590 / DEV-1591).
 *
 * The three gaps this pins, all from the same rule — an agent is a first-class
 * caller, so the server has to answer its questions and take its complaints:
 *
 * 1. search_docs exists, works anonymously on both transports, and returns the
 *    right section for the questions agents actually ask.
 * 2. submit_feedback exists, refuses a placeholder, captures to PostHog when
 *    there is a key, and appends one JSONL line when there is not.
 * 3. tool results carry a dashboard deep link for the human, only on routes the
 *    dashboard registers.
 */
import './setup.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'wa-surface-home-'))
process.env.HOME = HOME
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
delete process.env.WEBABILITY_API_KEY
delete process.env.ABILYO_API_KEY
delete process.env.POSTHOG_API_KEY
delete process.env.POSTHOG_PROJECT_API_KEY
delete process.env.WEBABILITY_POSTHOG_MCP_ANALYTICS

import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createServer } from '../src/server.ts'
import { DOCS, docIndex } from '../src/docsIndex.ts'
import { errorHint } from '../src/toolErrorHint.ts'

const realFetch = globalThis.fetch
let calls: Array<{ url: string; body: any }> = []
let auditStatus = 'complete'

beforeEach(() => {
  calls = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    let body: any = undefined
    try { body = init?.body ? JSON.parse(String(init.body)) : undefined } catch { body = undefined }
    calls.push({ url, body })
    if (url.includes('/cli/audit/')) {
      return new Response(
        JSON.stringify({ id: 7, status: auditStatus, url: 'https://www.webability.io/', summary: { total: 3, Critical: 1, High: 1 }, downloads: { report: 'https://x/report.json', workbook: 'https://x/report.xlsx' }, steps: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (url.includes('/capture/')) return new Response('{"status":1}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url.includes('/graphql')) return new Response(JSON.stringify({ data: { getUserSites: { sites: [{ id: 1, url: 'shop.example', planTier: 'free' }] } } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return new Response(null, { status: 204 })
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
})
after(() => rmSync(HOME, { recursive: true, force: true }))

async function connect(opts: Record<string, unknown>) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const cl = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([createServer(opts as any).connect(s), cl.connect(c)])
  return cl
}
async function call(name: string, args: Record<string, unknown>, opts: Record<string, unknown>) {
  const cl = await connect(opts)
  const r: any = await cl.callTool({ name, arguments: args })
  await cl.close()
  return { isError: r.isError === true, text: r.content.map((x: any) => x.text).join('\n'), structured: r.structuredContent }
}
const ANON_HOSTED = { remote: true, anonymous: true }

test('both tools are advertised, on hosted anonymous and on local', async () => {
  for (const opts of [ANON_HOSTED, {}]) {
    const cl = await connect(opts)
    const names = (await cl.listTools()).tools.map((t) => t.name)
    await cl.close()
    assert.ok(names.includes('search_docs'), `search_docs missing for ${JSON.stringify(opts)}`)
    assert.ok(names.includes('submit_feedback'), `submit_feedback missing for ${JSON.stringify(opts)}`)
  }
})

test('the docs index only names tools this server actually has', async () => {
  const cl = await connect({})
  const names = new Set((await cl.listTools()).tools.map((t) => t.name))
  await cl.close()
  for (const doc of DOCS) {
    for (const tool of doc.tools) assert.ok(names.has(tool), `${doc.id} names ${tool}, which is not in tools/list`)
  }
})

test('search_docs answers the questions that cost a turn', async () => {
  const cases: Array<[string, string]> = [
    ['minImpact', 'output-controls'],
    ['fixability', 'fix-ops'],
    ['localhost', 'hosts-and-transports'],
    ['not-found', 'verify-fix'],
    ['wcag143', 'rules-and-tags'],
    ['rate limit', 'limits'],
    ['excel workbook', 'reports-and-audits'],
  ]
  for (const [query, expected] of cases) {
    const r = await call('search_docs', { query }, ANON_HOSTED)
    assert.equal(r.isError, false, `${query}: ${r.text}`)
    assert.equal(r.structured.hits[0].id, expected, `${query} returned ${r.structured.hits[0].id}`)
    assert.ok(r.text.length > 200, `${query} returned an empty body`)
  }
})

test('search_docs never errors: no query and no match both return the index', async () => {
  const empty = await call('search_docs', {}, {})
  assert.equal(empty.isError, false)
  assert.ok(empty.text.includes('output-controls'), empty.text)

  const miss = await call('search_docs', { query: 'zzzzqqqq' }, {})
  assert.equal(miss.isError, false)
  assert.ok(miss.text.includes('Nothing matched'), miss.text)
  assert.ok(miss.text.includes('fix-ops'))
})

test('search_docs clamps the section count to 5', async () => {
  const r = await call('search_docs', { query: 'fixability scan', limit: 99 }, {})
  assert.ok(r.structured.hits.length <= 5)
  const one = await call('search_docs', { query: 'fixability', limit: 1 }, {})
  assert.equal(one.structured.hits.length, 1)
})

test('submit_feedback refuses a placeholder instead of sending it', async () => {
  const r = await call('submit_feedback', { task: 'scan a page', kind: 'broken', impact: 'blocked', description: 'todo' }, ANON_HOSTED)
  assert.equal(r.isError, true)
  assert.match(r.text, /placeholder/i)
  assert.match(r.text, /skip submit_feedback/i)
  assert.equal(calls.filter((c) => c.url.includes('/capture/')).length, 0)
})

test('submit_feedback rejects an unknown kind or impact before sending', async () => {
  const r = await call('submit_feedback', { task: 'scan', kind: 'nope', impact: 'blocked', description: 'the tool returned nothing' }, {})
  assert.equal(r.isError, true)
  assert.match(r.text, /kind must be one of/)
})

test('submit_feedback captures one PostHog event with the five fields and nothing else', async () => {
  process.env.POSTHOG_API_KEY = 'phc_test'
  try {
    const r = await call(
      'submit_feedback',
      { task: 'fix contrast on the footer', kind: 'confusing', impact: 'worked_around', description: 'verify_fix said not-verifiable with no reason for a contrast rule. Token abc123 was in the message.', toolName: 'verify_fix' },
      { remote: true, authToken: 'tok' },
    )
    assert.equal(r.isError, false, r.text)
    assert.match(r.text, /fb_[0-9a-f]{12}/)
    assert.equal(r.structured.sink, 'posthog')

    const capture = calls.filter((c) => c.url.includes('/capture/'))
    assert.equal(capture.length, 1, 'expected exactly one capture call')
    const props = capture[0]!.body.properties
    assert.equal(capture[0]!.body.event, 'webability_mcp_feedback')
    assert.equal(props.feedback_kind, 'confusing')
    assert.equal(props.feedback_impact, 'worked_around')
    assert.equal(props.feedback_tool, 'verify_fix')
    assert.ok(props.feedback_id.startsWith('fb_'))
    assert.match(props.feedback_message, /Task: fix contrast on the footer/)
    assert.equal(props.transport, 'hosted')
    // The report is the five fields, never a scan result.
    assert.equal('issues' in props, false)
  } finally {
    delete process.env.POSTHOG_API_KEY
  }
})

test('submit_feedback without a key writes exactly one JSONL line to ~/.webability', async () => {
  const r = await call('submit_feedback', { task: 'scan a 404 page', kind: 'broken', impact: 'blocked', description: 'scan_page returned 0 issues for a page that has none of its own h1.' }, {})
  assert.equal(r.isError, false, r.text)
  assert.equal(r.structured.sink, 'file')
  const path = join(HOME, '.webability', 'feedback.jsonl')
  const lines = readFileSync(path, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const entry = JSON.parse(lines[0]!)
  assert.equal(entry.kind, 'broken')
  assert.equal(entry.impact, 'blocked')
  assert.equal(entry.transport, 'local')
})

test('a completed audit hands the human its dashboard page', async () => {
  const r = await call('get_audit', { id: 7 }, { remote: true, authToken: 'tok' })
  assert.equal(r.isError, false, r.text)
  assert.match(r.text, /COMPLETE/)
  assert.ok(r.text.includes('https://app.webability.io/audits/7'), r.text)
})

test('a running audit carries the same link', async () => {
  auditStatus = 'running'
  try {
    const r = await call('get_audit', { id: 7 }, { remote: true, authToken: 'tok' })
    assert.ok(r.text.includes('https://app.webability.io/audits/7'), r.text)
  } finally {
    auditStatus = 'complete'
  }
})

test('the account tools point at the site list, and sign-in errors at the dashboard', async () => {
  const sites = await call('list_sites', {}, { remote: true, authToken: 'tok' })
  assert.equal(sites.isError, false, sites.text)
  assert.ok(sites.text.includes('https://app.webability.io/scanner'), sites.text)

  const hint = errorHint('visual_audit', { url: 'https://x' }, 'visual_audit needs a free WebAbility account')
  assert.equal(hint.code, 'auth_required')
  assert.ok(hint.next.action!.includes('https://app.webability.io'), hint.next.action)
})

test('the doc index is not empty and ids are unique', () => {
  const ids = docIndex().map((d) => d.id)
  assert.ok(ids.length >= 8)
  assert.equal(new Set(ids).size, ids.length)
})

test('the local fallback file keeps no token or email the report scrubbed', async () => {
  const r = await call(
    'submit_feedback',
    { task: 'scan the payload for me@example.com', kind: 'broken', impact: 'blocked', description: 'scan_page sent Authorization: Bearer sk_live_abc and copied me@example.com into the error.' },
    {},
  )
  assert.equal(r.isError, false, r.text)
  const lines = readFileSync(join(HOME, '.webability', 'feedback.jsonl'), 'utf8').trim().split('\n')
  const entry = JSON.parse(lines[lines.length - 1]!)
  const raw = JSON.stringify(entry)
  assert.doesNotMatch(raw, /sk_live_abc/)
  assert.doesNotMatch(raw, /me@example\.com/)
  assert.match(entry.message, /\[redacted\]/)
})

test('a Lite Full-tool refusal and a hosted-only refusal are classified unsupported, never exception', async () => {
  const { classifyToolError } = await import('../src/telemetry.ts')
  const lite = await call('start_audit', { url: 'https://example.com' }, {})
  assert.equal(lite.isError, true)
  assert.match(classifyToolError(lite.text), /^unsupported:/, lite.text)
  assert.match(classifyToolError('generate_report_pdf is not available on the hosted MCP server — it saves a file to your machine.'), /^unsupported:/)
})
