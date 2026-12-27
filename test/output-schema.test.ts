/**
 * The tool contract, proved at runtime instead of described in prose.
 *
 * `tools/list` used to advertise only an `inputSchema`; the shape of a result
 * existed in the `description` text and nowhere else. A host that validates —
 * `Client.callTool` compiles a declared `outputSchema` with ajv and rejects a
 * `structuredContent` that does not match, and rejects a success result that
 * carries NO structuredContent — had nothing to check, so a field an agent
 * branches on could vanish without a version change and no client noticed.
 *
 * These tests are the other half of `src/toolOutputs.ts`:
 *
 *  1. every tool whose result is an object advertises a schema, and no
 *     text-only tool pretends to have one;
 *  2. every tool that advertises a schema actually returns `structuredContent`,
 *     for its success shapes AND its failure shape;
 *  3. the schema is TRUE of the code — the real object a real call returns is
 *     validated by the SDK's own ajv validator (no hand-rolled checker that
 *     could agree with its own mistake);
 *  4. red-first: with one promised field removed in transit, the same client
 *     rejects the result. A validator that never fails proves nothing.
 *
 * The transport-level mutation in (4) is deliberate: it runs the real server,
 * over the real JSON-RPC wire, through the real client validation path, so the
 * failure cannot be an artifact of a unit-test-only code path.
 */
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_JUDGE = 'off'

import './setup.ts'
import assert from 'node:assert/strict'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { after, afterEach, before, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { Transport, TransportSendOptions } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'

import { createServer } from '../src/server.ts'
import { OUTPUT_SCHEMAS } from '../src/toolOutputs.ts'

const STRUCTURED_TOOLS = ['scan_page', 'verify_fix', 'diff_scan', 'flow_scan', 'start_audit', 'get_audit', 'search_docs', 'submit_feedback', 'check_install'] as const
/**
 * Every advertised tool. Text-only tools carry no schema, and the assertion below
 * is what keeps a newly advertised tool from arriving unnoticed.
 */
const ALL_TOOL_NAMES = [
  'scan_page', 'verify_fix', 'diff_scan', 'start_audit', 'add_site', 'list_sites', 'get_install_snippet',
  'create_upgrade_link', 'get_audit', 'flow_scan', 'detect_framework', 'generate_ai_fix', 'visual_audit',
  'find_source', 'scan_html', 'get_rules', 'check_color_contrast', 'check_aria', 'scan_history', 'generate_report_pdf',
  'search_docs', 'submit_feedback', 'check_install',
]

/**
 * Advertised tools whose result is an object but which declare no schema.
 *
 * EMPTY, and it must stay empty. It existed for DEV-1720: `search_docs`,
 * `submit_feedback` and `check_install` returned `structuredContent` while
 * `tools/list` advertised no `outputSchema`, so the gap was measured here
 * instead of implied in prose. All three now declare one.
 *
 * The loop below still runs, so a new tool can be parked here deliberately —
 * never silently — and adding a schema without removing the name fails.
 */
const STRUCTURED_WITHOUT_SCHEMA: readonly string[] = []

const PAGE = `<!doctype html><html lang="en"><head><title>Fixture</title></head>
<body><main><h1>Fixture</h1><img src="/x.png"><button></button><a href="/b"></a></main></body></html>`
const PAGE_B = PAGE.replace('<title>Fixture</title>', '<title>Fixture B</title>')
/** A vendor challenge page: core classifies it as BLOCKED, so nothing real was scanned. */
const CHALLENGE = `<!doctype html><html lang="en"><head><title>Just a moment...</title></head><body><p>Checking your browser.</p></body></html>`

let site: HttpServer
let base = ''

before(async () => {
  site = createHttpServer((req, res) => {
    if (req.url === '/challenge') {
      res.writeHead(403, { 'content-type': 'text/html' })
      return res.end(CHALLENGE)
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(req.url === '/b' ? PAGE_B : PAGE)
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(site.address() as any).port}`
})

after(() => site?.close())

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.POSTHOG_API_KEY
})

/**
 * Open a real server and a real client on the in-memory transport.
 *
 * `tools/list` is always called first: that is what makes the SDK client cache
 * the output validator, i.e. what turns "declared a schema" into "the client
 * checks it" — the same sequence a host performs.
 *
 * `mutate` runs on every server→client message, which is how the red-first case
 * removes a field the schema promises without touching the handler.
 */
async function open(opts: Record<string, unknown> = {}, mutate?: (msg: any) => void) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  if (mutate) {
    const send = serverTransport.send.bind(serverTransport)
    serverTransport.send = (message: JSONRPCMessage, options?: TransportSendOptions) => {
      mutate(message as any)
      return send(message, options)
    }
  }
  const server = createServer(opts as any)
  const client = new Client({ name: 'output-schema', version: '1' }, { capabilities: {} })
  await Promise.all([server.connect(serverTransport as Transport), client.connect(clientTransport)])
  const tools = (await client.listTools()).tools
  return {
    client,
    tools,
    /** A call the SDK client validates. Throws when the result breaks the schema. */
    call: (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }) as Promise<any>,
    close: () => client.close(),
  }
}

/** Stub the platform API: the audit tools need a token and a JSON answer. */
function stubAuditApi(audit: Record<string, unknown>) {
  globalThis.fetch = (async (input: any) => {
    const url = String(input)
    if (/\/cli\/audit(\/\d+)?$/.test(url)) {
      if (url.endsWith('/cli/audit') === false && url.match(/\/cli\/audit\/999$/)) return Response.json({ error: 'not found' }, { status: 404 })
      return Response.json(audit)
    }
    return new Response(null, { status: 404 })
  }) as typeof fetch
}

/** An IP literal, so the hosted URL guard never reaches DNS. */
const INSTALL_TARGET = 'https://8.8.8.8/'
const INSTALL_SCRIPT = 'https://widget.webability.io/widget.min.js'

/**
 * Stub the platform's /check-install: the hosted payload shape, which is the
 * `Diagnostic` in installApi.ts — evidence plus the API's own sentence/nextStep.
 */
function stubCheckInstall(evidence: Record<string, unknown>, state = 'installed') {
  globalThis.fetch = (async (input: any) => {
    if (/\/check-install$/.test(String(input))) {
      return Response.json({ url: INSTALL_TARGET, finalUrl: INSTALL_TARGET, state, sentence: 'The embed was observed loading.', nextStep: 'Nothing to do.', evidence: [evidence] })
    }
    return new Response(null, { status: 404 })
  }) as typeof fetch
}

/**
 * Route a feedback capture to a stub, so the sink is `posthog` and nothing is
 * appended to the real ~/.webability/feedback.jsonl.
 */
function stubFeedbackCapture() {
  process.env.POSTHOG_API_KEY = 'phc_test'
  globalThis.fetch = (async (input: any) => {
    if (/\/capture\/$/.test(String(input))) return Response.json({ status: 1 })
    return new Response(null, { status: 404 })
  }) as typeof fetch
}

test('every object-shaped tool advertises an outputSchema, and only those', async () => {
  const s = await open()
  try {
    const listed = s.tools.map((t) => t.name).sort()
    assert.deepEqual(listed, [...ALL_TOOL_NAMES].sort(), 'the advertised tool set changed — update this list deliberately')

    for (const name of ALL_TOOL_NAMES) {
      const tool = s.tools.find((t) => t.name === name)!
      const declared = Object.prototype.hasOwnProperty.call(OUTPUT_SCHEMAS, name)
      assert.equal(
        Boolean(tool.outputSchema),
        declared,
        `${name}: tools/list ${tool.outputSchema ? 'advertises' : 'does not advertise'} an outputSchema but toolOutputs.ts says ${declared ? 'it should' : 'text-only'}`,
      )
      if (declared) {
        assert.equal(tool.outputSchema?.type, 'object', `${name}: the declared schema must itself be an object schema`)
        assert.ok(Array.isArray(tool.outputSchema?.anyOf), `${name}: a structured result has a success shape and an {error} shape`)
      }
    }

    // The gap, measured rather than implied. Two ways this fails, both wanted:
    // a listed tool starting to advertise a schema (remove it from the list),
    // or a listed tool disappearing without the list being updated.
    for (const name of STRUCTURED_WITHOUT_SCHEMA) {
      const tool = s.tools.find((t) => t.name === name)
      assert.ok(tool, `${name}: listed as structured-without-schema but no longer advertised`)
      assert.equal(
        Boolean(tool?.outputSchema),
        false,
        `${name}: an outputSchema was added — remove it from STRUCTURED_WITHOUT_SCHEMA`,
      )
      assert.equal(
        Object.prototype.hasOwnProperty.call(OUTPUT_SCHEMAS, name),
        false,
        `${name}: toolOutputs.ts declares a schema for it — the list and the schemas disagree`,
      )
    }
  } finally {
    await s.close()
  }
})

test('scan_page returns a validated scan card', async () => {
  const s = await open()
  try {
    const r = await s.call('scan_page', { url: base, format: 'json' })
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300))
    const sc: any = r.structuredContent
    assert.equal(sc.kind, 'scan')
    assert.equal(sc.url, base)
    assert.ok(['A', 'AA', 'AAA'].includes(sc.level))
    assert.equal(typeof sc.summary.total, 'number')
    assert.ok(Array.isArray(sc.topIssues))
    assert.match(sc.reportUrl, /^https:\/\/app\.webability\.io\/scan\?url=/)
    assert.equal(typeof sc.at, 'string')
  } finally {
    await s.close()
  }
})

test('verify_fix returns a validated card on both verdicts (found and not found)', async () => {
  const s = await open()
  try {
    const unresolved = await s.call('verify_fix', { url: base, selector: 'img', wcag: '1.1.1' })
    assert.equal(unresolved.isError, undefined)
    assert.equal(unresolved.structuredContent.kind, 'verify')
    assert.equal(unresolved.structuredContent.verified, false)
    assert.ok(unresolved.structuredContent.remainingCount > 0, 'the fixture img has no alt, so 1.1.1 must still fail')

    // A refusal is still a card: nothing was checked, so the count is null.
    const missing = await s.call('verify_fix', { url: base, selector: '#does-not-exist' })
    assert.equal(missing.structuredContent.verified, false)
    assert.equal(missing.structuredContent.reason, 'not-found')
    assert.equal(missing.structuredContent.remainingCount, null)
  } finally {
    await s.close()
  }
})

test('diff_scan returns the payload it renders its verdict from', async () => {
  const s = await open()
  try {
    const r = await s.call('diff_scan', { baselineUrl: base, url: base, format: 'json' })
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300))
    const sc: any = r.structuredContent
    assert.equal(sc.baseline, base)
    assert.equal(sc.current, base)
    for (const k of ['baseline', 'current', 'fixed', 'new', 'remaining']) assert.equal(typeof sc.summary[k], 'number', `summary.${k}`)
    for (const k of ['fixed', 'new', 'remaining', 'unstable']) assert.ok(Array.isArray(sc[k]), `${k} must be an array`)
    assert.equal(typeof sc.unconfirmed, 'boolean')
    assert.equal(typeof sc.truncated, 'boolean')
  } finally {
    await s.close()
  }
})

test('flow_scan returns a journey payload, and a scan card when it delegates', async () => {
  const s = await open()
  try {
    const journey = await s.call('flow_scan', { startUrl: base, autoNavigate: [`${base}/b`], format: 'json' })
    assert.equal(journey.isError, undefined, JSON.stringify(journey).slice(0, 300))
    const flow: any = journey.structuredContent
    assert.equal(flow.kind, 'flow')
    assert.equal(flow.startUrl, base)
    assert.equal(flow.pagesRequested, 2)
    assert.equal(flow.pagesScanned, 2)
    assert.deepEqual(flow.pages.map((p: any) => [p.requested, p.status]), [[base, 'scanned'], [`${base}/b`, 'scanned']])
    assert.equal(typeof flow.summary.uniqueIssues, 'number')
    assert.ok(Array.isArray(flow.issues))

    // No journey given: the tool scans the start page as scan_page does, and the
    // schema's other union member is what it returns.
    const single = await s.call('flow_scan', { startUrl: base, format: 'json' })
    assert.equal(single.structuredContent.kind, 'scan')
  } finally {
    await s.close()
  }
})

test('start_audit and get_audit return the same audit status shape', async () => {
  stubAuditApi({ id: 77, status: 'running', includeAgent: false })
  const s = await open({ remote: true, authToken: 'test-token' })
  try {
    // An IP literal, so the hosted URL guard never reaches DNS.
    const started = await s.call('start_audit', { url: 'https://93.184.216.34/' })
    assert.equal(started.isError, undefined, JSON.stringify(started).slice(0, 300))
    assert.deepEqual(started.structuredContent, {
      id: 77,
      status: 'running',
      pollAfterSeconds: 15,
      next: { tool: 'get_audit', args: { id: 77 } },
      expiresAt: null,
    })

    const polled = await s.call('get_audit', { id: 77 })
    assert.equal(polled.structuredContent.id, 77)
    assert.equal(polled.structuredContent.status, 'running')
  } finally {
    await s.close()
  }
})

test('a complete audit stops asking to be polled', async () => {
  stubAuditApi({ id: 78, status: 'complete', summary: { total: 3, Critical: 0, High: 1 }, downloads: { report: 'https://api.test/r.json' }, expiresAt: '2026-12-01T00:00:00Z' })
  const s = await open({ remote: true, authToken: 'test-token' })
  try {
    const r = await s.call('get_audit', { id: 78 })
    assert.deepEqual(r.structuredContent, { id: 78, status: 'complete', pollAfterSeconds: null, next: null, expiresAt: '2026-12-01T00:00:00Z' })
  } finally {
    await s.close()
  }
})

test('search_docs returns the hits it matched and the total it found', async () => {
  const s = await open()
  try {
    const r = await s.call('search_docs', { query: 'minImpact', limit: 1 })
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300))
    const sc: any = r.structuredContent
    assert.equal(sc.query, 'minImpact')
    assert.equal(sc.hits.length, 1)
    assert.equal(sc.hits[0].id, 'output-controls')
    assert.equal(typeof sc.hits[0].title, 'string')
    // `total` is every section that scored, so it can exceed the capped hits.
    assert.equal(typeof sc.total, 'number')
    assert.ok(sc.total >= sc.hits.length)

    // No query is still a success — the section list is in the text — so the
    // object half has to say the same thing rather than be missing.
    const bare = await s.call('search_docs', {})
    assert.equal(bare.isError, undefined)
    assert.deepEqual(bare.structuredContent, { query: '', hits: [], total: 0 })
  } finally {
    await s.close()
  }
})

test('submit_feedback returns the id under which the report was recorded, and its sink', async () => {
  stubFeedbackCapture()
  const s = await open()
  try {
    const r = await s.call('submit_feedback', {
      task: 'scan a pricing page',
      kind: 'broken',
      impact: 'blocked',
      description: 'scan_page returned no issues for a page whose only h1 is empty.',
    })
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300))
    const sc: any = r.structuredContent
    assert.match(sc.feedbackId, /^fb_[0-9a-f]{12}$/)
    assert.equal(sc.sink, 'posthog')
  } finally {
    await s.close()
  }
})

test('check_install returns the state and the evidence it was decided on', async () => {
  // Hosted: the platform classifies, and its prose comes with the result.
  stubCheckInstall({ kind: 'script', scriptUrl: INSTALL_SCRIPT, httpStatus: 200 })
  const hosted = await open({ remote: true, authToken: 'test-token' })
  try {
    const r = await hosted.call('check_install', { url: INSTALL_TARGET })
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300))
    const sc: any = r.structuredContent
    // The API says `installed`; the server reports the shared `present`.
    assert.equal(sc.state, 'present')
    assert.equal(sc.url, INSTALL_TARGET)
    assert.equal(sc.finalUrl, INSTALL_TARGET)
    assert.deepEqual(sc.evidence, [{ kind: 'script', scriptUrl: INSTALL_SCRIPT, httpStatus: 200 }])
    assert.equal(typeof sc.sentence, 'string')
    assert.equal(typeof sc.nextStep, 'string')
  } finally {
    await hosted.close()
  }

  // Local: the classifier's own result. It has no sentence or nextStep to give,
  // which is why the schema does not promise them.
  const local = await open()
  try {
    const r = await local.call('check_install', { url: base })
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300))
    const sc: any = r.structuredContent
    assert.equal(sc.state, 'not_installed', 'the fixture page carries no embed script')
    assert.equal(sc.url, `${base}/`)
    assert.equal(typeof sc.finalUrl, 'string')
    assert.deepEqual(Object.keys(sc).sort(), ['evidence', 'finalUrl', 'state', 'url'])
    assert.equal(sc.evidence[0].kind, 'absence')
    assert.deepEqual(sc.evidence[0].inspectedScriptUrls, [])
    assert.equal(typeof sc.evidence[0].observationDurationMs, 'number')
  } finally {
    await local.close()
  }
})

test('the failure shape validates: a blocked scan and a missing audit both carry {error}', async () => {
  const blocked = await (async () => {
    const s = await open()
    try {
      return await s.call('scan_page', { url: `${base}/challenge` })
    } finally {
      await s.close()
    }
  })()
  assert.equal(blocked.isError, true, 'a challenge page is not a clean result')
  assert.equal(blocked.structuredContent.error.code, 'blocked')
  assert.equal(typeof blocked.structuredContent.error.retriable, 'boolean')
  assert.equal(typeof blocked.structuredContent.error.next.tool, 'string')

  stubAuditApi({ id: 1, status: 'running' })
  const s = await open({ remote: true, authToken: 'test-token' })
  try {
    const missing = await s.call('get_audit', { id: 999 })
    assert.equal(missing.isError, true)
    assert.equal(missing.structuredContent.error.code, 'audit_not_found')
  } finally {
    await s.close()
  }
})

test('an account tool with no account still answers with a machine-readable reason', async () => {
  const s = await open({ remote: true, anonymous: true })
  try {
    // Not isError on purpose (connector health counts an error as a fault),
    // so the machine half is the only thing a validating host can check.
    const r = await s.call('get_audit', { id: 5 })
    assert.equal(r.isError, undefined)
    assert.equal(r.structuredContent.error.code, 'auth_required')
    assert.equal(r.structuredContent.error.retriable, false)
  } finally {
    await s.close()
  }
})

test('start_audit coerces a numeric id, and refuses a reply with none', async () => {
  // The API has answered both ways; `get_audit` takes the id as a number, so the
  // card must carry one either way.
  stubAuditApi({ id: '91' as unknown as number, status: 'queued' })
  const ok = await open({ remote: true, authToken: 'test-token' })
  try {
    const r = await ok.call('start_audit', { url: 'https://93.184.216.34/' })
    assert.equal(r.isError, undefined, JSON.stringify(r).slice(0, 300))
    assert.equal(r.structuredContent.id, 91)
    assert.deepEqual(r.structuredContent.next, { tool: 'get_audit', args: { id: 91 } })
  } finally {
    await ok.close()
  }

  stubAuditApi({ status: 'queued' })
  const none = await open({ remote: true, authToken: 'test-token' })
  try {
    const r = await none.call('start_audit', { url: 'https://93.184.216.34/' })
    assert.equal(r.isError, true, 'an audit with no id cannot be polled, so the call failed')
    assert.match(r.content.map((c: any) => c.text).join(' '), /no audit id/)
    assert.equal(r.structuredContent.error.code, 'invalid_args')
  } finally {
    await none.close()
  }
})

/* ------------------------------------------------------------------ *
 * Red-first. One promised field is removed in transit, for every tool,
 * and the host's own validator has to reject the result. If any of these
 * passes silently, the schema is decoration.
 * ------------------------------------------------------------------ */

const RED_CASES: Array<{ tool: string; args: Record<string, unknown>; drop: string; opts?: Record<string, unknown>; stub?: () => void }> = [
  { tool: 'scan_page', args: { url: '' }, drop: 'summary' },
  { tool: 'verify_fix', args: { url: '', selector: 'img' }, drop: 'verified' },
  { tool: 'diff_scan', args: { baselineUrl: '', url: '', format: 'json' }, drop: 'summary' },
  { tool: 'flow_scan', args: { startUrl: '', autoNavigate: ['/b'], format: 'json' }, drop: 'pages' },
  { tool: 'start_audit', args: { url: 'https://93.184.216.34/' }, drop: 'status', opts: { remote: true, authToken: 'test-token' } },
  { tool: 'get_audit', args: { id: 77 }, drop: 'expiresAt', opts: { remote: true, authToken: 'test-token' } },
  { tool: 'search_docs', args: { query: 'minImpact' }, drop: 'total' },
  {
    tool: 'submit_feedback',
    args: { task: 'scan a pricing page', kind: 'broken', impact: 'blocked', description: 'scan_page returned no issues for a page with an empty h1.' },
    drop: 'feedbackId',
    stub: stubFeedbackCapture,
  },
  { tool: 'check_install', args: { url: INSTALL_TARGET }, drop: 'evidence', opts: { remote: true, authToken: 'test-token' }, stub: () => stubCheckInstall({ kind: 'script', scriptUrl: INSTALL_SCRIPT, httpStatus: 200 }) },
]

for (const c of RED_CASES) {
  test(`RED: ${c.tool} without \`${c.drop}\` is rejected by the client validator`, async () => {
    if (c.stub) c.stub()
    else if (c.opts) stubAuditApi({ id: 77, status: 'running' })
    const args = { ...c.args }
    // The fixture URL is only known at run time.
    for (const k of ['url', 'startUrl', 'baselineUrl']) if (args[k] === '') args[k] = base
    if (Array.isArray(args.autoNavigate)) args.autoNavigate = [`${base}/b`]

    let dropped = 0
    const s = await open(c.opts ?? {}, (msg: any) => {
      const sc = msg?.result?.structuredContent
      // Only the success shape carries the field; the {error} member does not.
      if (sc && typeof sc === 'object' && c.drop in sc) {
        delete sc[c.drop]
        dropped++
      }
    })
    try {
      await assert.rejects(
        () => s.call(c.tool, args),
        (err: any) => {
          assert.equal(err?.code, -32602, `expected InvalidParams from the client validator, got ${err?.code}: ${err?.message}`)
          assert.match(err.message, /does not match the tool's output schema|Failed to validate structured content/, err.message)
          return true
        },
        `${c.tool} returned a result with \`${c.drop}\` deleted and the client accepted it — the schema does not promise that field`,
      )
      assert.equal(dropped, 1, `the mutation never ran (${dropped} responses matched) — this test would pass on an unvalidated shape`)
    } finally {
      await s.close()
    }
  })
}
