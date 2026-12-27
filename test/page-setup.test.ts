/**
 * Page setup before a scan (DEV-1598): `cookies` and `interactions`.
 *
 * Why: the hosted MCP could not get past a consent wall or a sign-in screen.
 * `storageState` is a local file, so a hosted scan of an app measured the login
 * page and said so — honest, but not a scan. Deque's axe MCP clicks, fills and
 * injects cookies inside one call on its free plan, so this closes a real gap
 * in what a customer can point the tool at, not a cosmetic one.
 *
 * Two halves: the argument validation and the step runner (pure, fast), and
 * two real scans against a local server, because the thing that can break is
 * the ORDER — cookies on the context before the first navigation, steps after
 * the load and before any detector.
 */
import './setup.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'wa-setup-home-'))
process.env.HOME = HOME
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_JUDGE = 'off'
delete process.env.WEBABILITY_API_KEY
delete process.env.ABILYO_API_KEY

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createServer } from '../src/server.ts'
import {
  INTERACTIONS_PROPERTY,
  MAX_COOKIES,
  MAX_STEPS,
  describeStep,
  parseCookies,
  parseInteractions,
  runInteractions,
  setupNote,
  type InteractionPage,
} from '../src/pageSetup.ts'

let http: Server
let base = ''

before(async () => {
  http = createHttpServer((req, res) => {
    const signedIn = /(?:^|;\s*)sid=[^;]+/.test(String(req.headers.cookie ?? ''))
    // Two documents with one unmistakable marker each, so the scan itself says
    // which one the browser was on: #login on the sign-in screen, #app inside.
    if (req.url === '/gated' && !signedIn) {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<!doctype html><html lang="en"><head><title>Sign in</title></head><body><main id="login"><h1>Sign in</h1><img src="/x.png"></main></body></html>')
      return
    }
    if (req.url === '/gated') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<!doctype html><html lang="en"><head><title>App</title></head><body><main id="app"><h1>Dashboard</h1><img src="/x.png"></main></body></html>')
      return
    }
    if (req.url === '/consent') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(
        [
          '<!doctype html><html lang="en"><head><title>Consent</title></head><body>',
          // Deliberately named so core's own dismissModals() guesses nothing:
          // no "cookie"/"consent" id or class, no aria-label*="cookie", no
          // "modal" close button. Only the caller's step can open this panel.
          '<div id="wall" role="dialog" aria-label="Privacy choices"><p>We use cookies.</p>',
          '<button id="accept" onclick="document.getElementById(\'wall\').remove();const d=document.createElement(\'div\');d.innerHTML=\'<img id=inside src=/y.png>\';document.getElementById(\'main\').append(d)">Accept</button></div>',
          '<main id="main"><h1>Report</h1></main>',
          '</body></html>',
        ].join(''),
      )
      return
    }
    if (req.url === '/two') {
      // A second, healthy page: it forces the journey loop (a single-URL
      // flow_scan delegates to scan_page and would not test this path).
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<!doctype html><html lang="en"><head><title>Two</title></head><body><main id="two"><h1>Two</h1><p>Plain page.</p></main></body></html>')
      return
    }
    if (req.url === '/hop') {
      // A 200 page whose button navigates to a plain 404. The status of the
      // document the steps END on is the one that decides "blocked".
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<!doctype html><html lang="en"><head><title>Hop</title></head><body><main id="start"><h1>Start</h1><button id="go" onclick="location.href=\'/gone\'">Go</button></main></body></html>')
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/html' })
    res.end('<!doctype html><html lang="en"><head><title>Not found</title></head><body><h1 id="gone">Not found</h1></body></html>')
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  const addr = http.address() as { port: number }
  base = `http://127.0.0.1:${addr.port}`
})
after(async () => {
  await new Promise<void>((r) => http.close(() => r()))
  rmSync(HOME, { recursive: true, force: true })
})

async function connect(opts: Record<string, unknown> = {}) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const cl = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([createServer(opts as any).connect(s), cl.connect(c)])
  return cl
}

async function scan(args: Record<string, unknown>) {
  const cl = await connect({ remote: false })
  const r: any = await cl.callTool({ name: 'scan_page', arguments: args })
  await cl.close()
  const text = r.content.map((x: any) => x.text).join('\n')
  const json = r.content.map((x: any) => x.text).join('\n').match(/```json\n([\s\S]*?)\n```/)
  const payload = json ? JSON.parse(json[1]!) : undefined
  return { isError: r.isError === true, text, payload }
}

/** Any tool call, same shape as scan(). */
async function call(name: string, args: Record<string, unknown>) {
  const cl = await connect({ remote: false })
  const r: any = await cl.callTool({ name, arguments: args })
  await cl.close()
  const text = r.content.map((x: any) => x.text).join('\n')
  const json = text.match(/```json\n([\s\S]*?)\n```/)
  const payload = json ? JSON.parse(json[1]!) : undefined
  return { isError: r.isError === true, text, payload }
}

/** verify_fix, same shape as scan(). */
async function verify(args: Record<string, unknown>) {
  const cl = await connect({ remote: false })
  const r: any = await cl.callTool({ name: 'verify_fix', arguments: args })
  await cl.close()
  const text = r.content.map((x: any) => x.text).join('\n')
  const json = text.match(/```json\n([\s\S]*?)\n```/)
  const payload = json ? JSON.parse(json[1]!) : undefined
  return { isError: r.isError === true, text, payload }
}

/** Selectors the scan reported (trimmed message ids stripped by the caller). */
function selectors(payload: any): string[] {
  return (payload?.issues ?? []).map((i: any) => String(i.selector))
}
/** True when a reported selector names this element (the engine reports `#id > img`). */
function reportsElement(payload: any, id: string): boolean {
  return selectors(payload).some((s) => s === id || s.startsWith(`${id} `) || s.startsWith(`${id} >`))
}

test('a session cookie reaches the browser before the first navigation', async () => {
  const anon = await scan({ url: `${base}/gated` })
  assert.equal(anon.isError, false, anon.text)
  assert.ok(reportsElement(anon.payload, '#login'), `without the cookie the scan should see the sign-in page, got ${JSON.stringify(selectors(anon.payload))}`)

  const signedIn = await scan({ url: `${base}/gated`, cookies: [{ name: 'sid', value: 'ok' }] })
  assert.equal(signedIn.isError, false, signedIn.text)
  assert.ok(
    reportsElement(signedIn.payload, '#app'),
    `with the cookie the scan should see the app, got ${JSON.stringify(selectors(signedIn.payload))}`,
  )
  assert.ok(!reportsElement(signedIn.payload, '#login'), 'the sign-in marker must be gone once the cookie is applied')
  assert.equal(signedIn.payload.cookiesApplied, 1)
  // The value is a secret: it is counted, never printed.
  assert.ok(!signedIn.text.includes('sid=ok'), 'a cookie value must never be echoed')
})

test('an interaction step runs after the load and before the scan', async () => {
  const hidden = await scan({ url: `${base}/consent` })
  assert.equal(hidden.isError, false, hidden.text)
  // dismissModals() (on for every scan) guesses from element names and finds
  // nothing here, so the panel really is closed: this is the gap `interactions`
  // exists to close, not something the engine already did.
  assert.ok(!reportsElement(hidden.payload, '#inside'), 'the panel is not in the DOM yet, so it is not measured')
  assert.equal(hidden.payload.setup, undefined)

  const clicked = await scan({ url: `${base}/consent`, interactions: [{ click: '#accept' }] })
  assert.equal(clicked.isError, false, clicked.text)
  assert.deepEqual(clicked.payload.setup, [{ step: 'click "#accept"', ok: true }])
  assert.ok(
    reportsElement(clicked.payload, '#inside'),
    `after the click the panel is part of the page, got ${JSON.stringify(selectors(clicked.payload))}`,
  )
})

test('a failed step is reported, and the scan still measures what it got', async () => {
  const r = await scan({ url: `${base}/consent`, interactions: [{ click: '#does-not-exist' }] })
  assert.equal(r.isError, false, r.text)
  assert.equal(r.payload.setup[0].ok, false)
  assert.match(r.payload.setup[0].error, /timeout|waiting for|not found|Timeout/i)
  assert.match(r.text, /Setup: 0 of 1 step\(s\) ran, then click "#does-not-exist" failed/)
  assert.ok(!reportsElement(r.payload, '#inside'), 'the panel never opened, so it is not measured')
})

test('verify_fix takes the same page setup, because the fix loop ends there', async () => {
  // Nothing has been fixed here; the point is WHICH page was measured. Without
  // the cookie the element is on the sign-in screen and does not exist.
  const anon = await verify({ url: `${base}/gated`, selector: '#app > img' })
  assert.equal(anon.isError, false, anon.text)
  assert.equal(anon.payload.verified, false)
  assert.equal(anon.payload.reason, 'not-found', `without the cookie nothing should match, got ${anon.text.slice(0, 300)}`)

  const value = 's3cr3t-session-token'
  const signedIn = await verify({ url: `${base}/gated`, selector: '#app > img', cookies: [{ name: 'sid', value }] })
  assert.equal(signedIn.isError, false, signedIn.text)
  assert.notEqual(signedIn.payload.reason, 'not-found', 'the element exists once the cookie is applied')
  assert.equal(signedIn.payload.cookiesApplied, 1)
  assert.ok(!signedIn.text.includes(value), 'a cookie VALUE is a secret and must not appear in the reply')

  // Interactions reach verify_fix too: before the click the element is not in
  // the DOM at all.
  const closed = await verify({ url: `${base}/consent`, selector: '#inside' })
  assert.equal(closed.payload.reason, 'not-found')
  const opened = await verify({ url: `${base}/consent`, selector: '#inside', interactions: [{ click: '#accept' }] })
  assert.deepEqual(opened.payload.setup, [{ step: 'click "#accept"', ok: true }])
  assert.notEqual(opened.payload.reason, 'not-found', `after the click #inside exists: ${opened.text.slice(0, 300)}`)
})

test('verify_fix fails closed when a requested step failed', async () => {
  // #inside does not exist until the panel is opened. When the click fails the
  // element is absent and nothing is reported — which must not read as a pass.
  const r = await verify({ url: `${base}/consent`, selector: '#accept', interactions: [{ click: '#does-not-exist' }] })
  assert.equal(r.isError, false, r.text)
  assert.equal(r.payload.verified, false, `a failed step must not verify: ${r.text.slice(0, 300)}`)
  assert.equal(r.payload.reason, 'setup-failed')
  assert.match(r.text, /failed/, 'the reply names the step that failed')
})

test('a failed step outranks "the selector matched nothing"', async () => {
  // #inside only exists after the panel opens. With the click failing, the
  // selector matches nothing at all — so a not-found verdict would hide the
  // real cause, and the caller would chase the selector instead of the step.
  const r = await verify({ url: `${base}/consent`, selector: '#inside', interactions: [{ click: '#does-not-exist' }] })
  assert.equal(r.isError, false, r.text)
  assert.equal(r.payload.reason, 'setup-failed', `the step is the cause, not the selector: ${r.text.slice(0, 240)}`)
  assert.ok(Array.isArray(r.payload.setup) && r.payload.setup.length > 0, 'the failed step is in the payload, not only in prose')
})

test('a step that navigates updates the status the scan judges', async () => {
  // The page loads 200 and the click lands on a plain 404. Judging by the
  // first response would report the 404 document as a clean page.
  const r = await scan({ url: `${base}/hop`, interactions: [{ click: '#go' }] })
  // A blocked page is an error response, by design: never a quiet 0-issue pass.
  assert.equal(r.payload.blocked, true, `a 404 reached by a step must be blocked, got ${JSON.stringify(r.payload.summary ?? r.text.slice(0, 200))}`)
  assert.equal(r.isError, true, 'a blocked scan is reported as an error')
})

test('flow_scan judges the document its steps reached, not the one they started on', async () => {
  // Same 200-onto-404 hop, through the journey tool: the first navigation
  // returned 200, so the status captured before the steps would call the 404
  // page clean.
  // autoNavigate forces the multi-page loop; a single URL delegates to scan_page.
  const r = await call('flow_scan', { startUrl: `${base}/hop`, autoNavigate: [`${base}/two`], interactions: [{ click: '#go' }] })
  assert.ok(r.payload, r.text)
  const first = (r.payload.pages ?? [])[0]
  assert.equal(first?.status, 'blocked', `the journey's first page must be blocked, got ${JSON.stringify(first)}`)
  assert.match(String(first?.reason ?? ''), /404/, 'the reason names the status the steps reached')
  assert.deepEqual((r.payload.pages ?? []).map((p: any) => p.status), ['blocked', 'scanned'], 'the healthy page after it still scans')
})

test('diff_scan scopes a cookie to each side, not to one host', async () => {
  // 127.0.0.1 and localhost are different cookie hosts; a cookie resolved once
  // against one side would leave the other signed out.
  const other = base.replace('127.0.0.1', 'localhost')
  const r = await call('diff_scan', { baselineUrl: `${other}/gated`, url: `${base}/gated`, cookies: [{ name: 'sid', value: 'ok' }] })
  assert.equal(r.isError, false, r.text)
  assert.match(r.text, /#app/, `both sides must be signed in: ${r.text.slice(0, 400)}`)
  assert.doesNotMatch(r.text, /#login/, `the baseline was left signed out: ${r.text.slice(0, 400)}`)
})

test('diff_scan applies the setup to both live sides', async () => {
  // A regression check on a logged-in page must not compare the sign-in
  // screen with itself. The two documents carry distinct markers, so the
  // reply says which one was measured.
  const anon = await call('diff_scan', { baselineUrl: `${base}/gated`, url: `${base}/gated` })
  assert.equal(anon.isError, false, anon.text)
  assert.match(anon.text, /#login/, `without the cookie both sides are the sign-in screen: ${anon.text.slice(0, 300)}`)
  assert.doesNotMatch(anon.text, /#app/, 'the app marker must not appear when signed out')

  const signedIn = await call('diff_scan', { baselineUrl: `${base}/gated`, url: `${base}/gated`, cookies: [{ name: 'sid', value: 'ok' }] })
  assert.equal(signedIn.isError, false, signedIn.text)
  assert.match(signedIn.text, /#app/, `with the cookie both sides are the app: ${signedIn.text.slice(0, 300)}`)
  assert.doesNotMatch(signedIn.text, /#login/, 'the sign-in marker must be gone on both sides')
})

test('both tools advertise the arguments, and the schema matches the limits', async () => {
  const cl = await connect({ remote: true, anonymous: true })
  const tools = (await cl.listTools()).tools
  await cl.close()
  // verify_fix completes the loop the argument exists for: a fix inside a
  // login cannot be verified on the sign-in screen; diff_scan compares one.
  for (const name of ['scan_page', 'flow_scan', 'verify_fix', 'diff_scan']) {
    const t = tools.find((x) => x.name === name)!
    const props = (t.inputSchema as any).properties
    assert.ok(props.cookies, `${name} must take cookies`)
    assert.ok(props.interactions, `${name} must take interactions`)
    assert.equal(props.cookies.maxItems, MAX_COOKIES)
    // The hosted transport is the reason this exists: the description must not
    // read as a local-only feature.
    assert.match(t.description!, /consent wall|behind a login/)
  }
})

test('parseCookies defaults a cookie to the scan target origin', () => {
  const r = parseCookies([{ name: 'sid', value: 'ok' }], 'https://app.example.com/reports?x=1')
  assert.deepEqual(r, { cookies: [{ name: 'sid', value: 'ok', url: 'https://app.example.com' }] })

  const scoped = parseCookies([{ name: 'sid', value: 'ok', domain: '.example.com' }], 'https://app.example.com/')
  assert.deepEqual(scoped, { cookies: [{ name: 'sid', value: 'ok', domain: '.example.com', path: '/' }] })

  assert.deepEqual(parseCookies(undefined, 'https://a.test'), { cookies: [] })
})

test('diff_scan counts each side against the request, not the union', async () => {
  // The two live sides run the same steps, so the union of their outcomes can
  // hold twice the requested count: a one-step request that succeeds on the
  // baseline and fails on the current side used to render "1 of 2 step(s)",
  // a denominator the caller never sent, with "then" placing the failure
  // after a success that happened on the other page.
  const r = await call('diff_scan', {
    baselineUrl: `${base}/gated`,
    url: `${base}/two`,
    cookies: [{ name: 'sid', value: 'ok' }],
    interactions: [{ waitFor: '#app' }],
  })
  assert.equal(r.isError, false, r.text)
  assert.match(r.text, /Setup \(current\): 0 of 1 step\(s\) ran, then waitFor "#app" failed/, r.text.slice(0, 500))
  assert.doesNotMatch(r.text, /of 2 step\(s\)/, `a one-step request must never report two: ${r.text.slice(0, 500)}`)
})

test('parseCookies refuses what Playwright would refuse, by entry', () => {
  const cases: Array<[unknown, RegExp]> = [
    [[{ name: 'a', value: 'b', url: 'https://x.test', domain: '.x.test' }], /sets both url and domain/],
    [[{ name: 'a b', value: 'b' }], /cookies\[0\]\.name/],
    [[{ name: 'a' }], /cookies\[0\]\.value must be a string/],
    [[{ name: 'a', value: 'x'.repeat(4097) }], /over 4096 chars/],
    [[{ name: 'a', value: 'x\ny' }], /cannot contain a newline/],
    ['nope', /must be an array/],
  ]
  for (const [raw, expected] of cases) {
    const r = parseCookies(raw, 'https://a.test')
    assert.ok('error' in r, `expected an error for ${JSON.stringify(raw)}`)
    assert.match((r as { error: string }).error, expected)
  }
  const many = Array.from({ length: MAX_COOKIES + 1 }, (_, i) => ({ name: `c${i}`, value: 'v' }))
  assert.match((parseCookies(many, 'https://a.test') as { error: string }).error, /at most 20/)
})

test('parseInteractions takes one action per step, in the documented shape', () => {
  const ok = parseInteractions([{ click: ' #accept ' }, { fill: { selector: '#email', value: 'a@b.test' } }, { waitFor: '#panel' }, { wait: 500 }])
  assert.deepEqual(ok, {
    steps: [{ click: '#accept' }, { fill: { selector: '#email', value: 'a@b.test' } }, { waitFor: '#panel' }, { wait: 500 }],
  })
  const cases: Array<[unknown, RegExp]> = [
    [[{ click: '#a', wait: 10 }], /exactly one of click, fill, waitFor, wait/],
    [[{}], /exactly one of/],
    [[{ click: '' }], /must be a CSS selector/],
    [[{ wait: 99_999 }], /between 0 and 5000/],
    [[{ fill: { selector: '#a' } }], /fill\.value must be a string/],
    [[{ fill: { selector: '#a', value: 'x'.repeat(501) } }], /over 500 chars/],
    ['nope', /must be an array/],
  ]
  for (const [raw, expected] of cases) {
    const r = parseInteractions(raw)
    assert.ok('error' in r, `expected an error for ${JSON.stringify(raw)}`)
    assert.match((r as { error: string }).error, expected)
  }
  const many = Array.from({ length: MAX_STEPS + 1 }, () => ({ wait: 1 }))
  assert.match((parseInteractions(many) as { error: string }).error, /at most 10/)
})

test('runInteractions stops at the first failure and names it', async () => {
  const seen: string[] = []
  const page: InteractionPage = {
    click: async (sel) => {
      seen.push(`click:${sel}`)
      if (sel === '#missing') throw new Error('Timeout 5000ms exceeded.\nwaiting for locator')
    },
    fill: async (sel, value) => void seen.push(`fill:${sel}=${value}`),
    waitForSelector: async (sel) => void seen.push(`waitFor:${sel}`),
  }
  const out = await runInteractions(page, [{ click: '#ok' }, { click: '#missing' }, { fill: { selector: '#after', value: 'x' } }], {
    sleep: async () => {},
  })
  assert.deepEqual(seen, ['click:#ok', 'click:#missing'])
  assert.equal(out.length, 2)
  assert.equal(out[0]!.ok, true)
  assert.equal(out[1]!.ok, false)
  assert.match(out[1]!.error!, /Timeout 5000ms exceeded/)
  // One line only: a Playwright failure carries a stack of "waiting for" lines.
  assert.ok(!out[1]!.error!.includes('\n'))
})

test('runInteractions says when the driver cannot click at all', async () => {
  const out = await runInteractions({}, [{ click: '#a' }])
  assert.equal(out[0]!.ok, false)
  assert.match(out[0]!.error!, /cannot click/)
})

test('runInteractions stops when the setup budget is gone', async () => {
  let clock = 0
  const out = await runInteractions(
    { click: async () => {} },
    [{ wait: 10 }, { click: '#a' }, { click: '#b' }],
    { now: () => clock, sleep: async (ms) => void (clock += ms * 2), totalMs: 10 },
  )
  assert.equal(out.length, 2)
  assert.equal(out[1]!.ok, false)
  assert.match(out[1]!.error!, /budget ran out/)
})

test('setupNote counts the steps the caller sent, not just the ones it reached', () => {
  // Live 2026-12-01: a 2-step request whose first step failed reported
  // "0 of 1 step(s) ran", so the caller could not tell its second step was
  // never attempted. The denominator is the request, not the attempt.
  assert.equal(
    setupNote([{ step: 'waitFor "h1"', ok: false, error: 'Timeout 5000ms exceeded.' }], 0, 2),
    'Setup: 0 of 2 step(s) ran, then waitFor "h1" failed (Timeout 5000ms exceeded.). The scan measured the page as it was after that failure.',
  )
})

test('setupNote names the failing step, never a cookie value', () => {
  assert.equal(setupNote([], 0, 0), '')
  assert.equal(setupNote([{ step: 'click "#a"', ok: true }], 2, 1), 'Setup: 1 step(s) ran; 2 cookies applied.')
  assert.equal(
    setupNote([{ step: 'click "#a"', ok: true }, { step: 'fill "#b"', ok: false, error: 'Timeout' }], 0, 2),
    'Setup: 1 of 2 step(s) ran, then fill "#b" failed (Timeout). The scan measured the page as it was after that failure.',
  )
  for (const step of [{ click: '#a' }, { waitFor: '#b' }, { wait: 5 }, { fill: { selector: '#c', value: 'secret' } }]) {
    assert.ok(!describeStep(step).includes('secret'), 'describeStep must not echo a fill value')
  }
})

test('the schema descriptions stay inside the documented limits', () => {
  const cookies = INTERACTIONS_PROPERTY
  assert.ok(cookies.interactions.description.includes(`at most ${MAX_STEPS}`))
  assert.ok(cookies.interactions.description.includes('20s'))
})
