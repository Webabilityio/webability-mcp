/**
 * verify_fix called with only a selector, while the AI judge is configured but
 * fails (MCP demo recording 2026-12-11, acme-shop sample app): button.cart,
 * img.logo and img.hero came back `not-verifiable` with no criterion, no cause
 * and no next step in the card. Claude Code shows the card (structuredContent),
 * not the text, so the caller learned nothing it could act on. The undecided
 * criterion was 1.4.5 (rubric image-contains-no-text), never the 1.1.1 / 4.1.2
 * the agent had fixed, and the judge had answered HTTP 500.
 *
 * The verdict stays fail-closed (verified:false): a criterion nobody decided is
 * not a pass. The card must name the undecided criteria, say why they are
 * undecided, and tell the caller to pass `wcag` for the criterion it fixed.
 */
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_SCAN_LOG = 'off'
delete process.env.WEBABILITY_JUDGE

import './setup.ts'
import assert from 'node:assert/strict'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { after, before, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createServer } from '../src/server.ts'

// The recorded page after the agent's fixes, reduced to what the calls touched.
const PAGE = `<!doctype html><html lang="en"><head><title>Acme Coffee</title>
<style>body{margin:0;font-family:system-ui,sans-serif;color:#222;background:#fffaf3}header{display:flex;align-items:center;gap:24px;padding:16px 32px;background:#3b2a20}.logo{height:32px}.hero{width:100%}</style></head><body>
<header><img src="/logo.svg" class="logo" alt="Acme Coffee"></header>
<main><h1>Fresh roasted, every Monday</h1><img src="/beans.svg" class="hero" alt="Freshly roasted coffee beans">
<p><a id="vague" href="/article">click here</a></p></main></body></html>`
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="32"><text x="0" y="24" font-size="22" fill="#fff" font-family="Georgia">Acme Coffee</text></svg>'
const BEANS = '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="300"><rect width="720" height="300" fill="#c9a46c"/><circle cx="360" cy="150" r="80" fill="#6b4a2e"/></svg>'

let site: HttpServer
let judge: HttpServer
let url = ''
let judgeCalls = 0
before(async () => {
  site = createHttpServer((req, res) => {
    if (req.url === '/logo.svg' || req.url === '/beans.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      res.end(req.url === '/logo.svg' ? LOGO : BEANS)
      return
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(PAGE)
  })
  // A judge endpoint that is configured but down: every call answers 500.
  judge = createHttpServer((req, res) => {
    judgeCalls++
    req.resume()
    req.on('end', () => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"down"}}')
    })
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  await new Promise<void>((r) => judge.listen(0, '127.0.0.1', () => r()))
  url = `http://127.0.0.1:${(site.address() as any).port}/`
})
after(() => {
  site?.close()
  judge?.close()
  delete process.env.WEBABILITY_JUDGE_API_KEY
  delete process.env.WEBABILITY_JUDGE_BASE_URL
  delete process.env.WEBABILITY_JUDGE
})

function judgeDown() {
  delete process.env.WEBABILITY_JUDGE
  process.env.WEBABILITY_JUDGE_API_KEY = 'test-key-not-real'
  process.env.WEBABILITY_JUDGE_BASE_URL = `http://127.0.0.1:${(judge.address() as any).port}/v1`
}
function judgeOff() {
  process.env.WEBABILITY_JUDGE = 'off'
  delete process.env.WEBABILITY_JUDGE_API_KEY
  delete process.env.WEBABILITY_JUDGE_BASE_URL
}

async function verify(args: Record<string, unknown>) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const server = createServer({})
  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([server.connect(s), client.connect(c)])
  const r: any = await client.callTool({ name: 'verify_fix', arguments: { url, ...args } }, undefined, { timeout: 180_000 })
  const text = (r.content as any[]).map((x) => String(x.text ?? '')).join('\n')
  return { text, card: r.structuredContent as Record<string, any> }
}

test('judge configured but failing, selector only: the card names the undecided criterion, the judge error and the wcag retry', async () => {
  judgeDown()
  const before = judgeCalls
  const { text, card } = await verify({ selector: 'img.logo' })
  assert.ok(judgeCalls > before, 'the judge endpoint was never called: the fixture does not reach the failing-judge path')
  assert.equal(card.verified, false, text)
  assert.equal(card.reason, 'not-verifiable', text)
  assert.deepEqual(card.unsettled, ['1.4.5'], JSON.stringify(card))
  assert.match(String(card.reasonText), /judge/i)
  assert.match(String(card.reasonText), /HTTP 500/, 'the judge error must reach the caller')
  assert.match(String(card.next), /wcag/, 'the card must say how to verify the criterion that was fixed')
  // The text must not blame a missing key: the key was set and the judge answered 500.
  assert.doesNotMatch(text, /judge is off|judge off/i, text)
  assert.match(text, /1\.4\.5/)
  assert.match(text, /HTTP 500/)
})

test('judge configured but failing: a criterion the engines decide still verifies (the recorded retries)', async () => {
  judgeDown()
  for (const [selector, wcag] of [['img.logo', '1.1.1'], ['img.hero', '1.1.1']]) {
    const { text, card } = await verify({ selector, wcag })
    assert.equal(card.verified, true, text)
    assert.equal(card.unsettled, undefined)
  }
})

test('judge failing: a rule id is checked against its own criteria, so the fixed rule verifies (image-alt, missing_alt -> 1.1.1)', async () => {
  judgeDown()
  for (const wcag of ['image-alt', 'missing_alt']) {
    const { text, card } = await verify({ selector: 'img.logo', wcag })
    assert.equal(card.verified, true, text)
  }
  // A rule id that maps to the undecided criterion still refuses, naming it.
  const { text, card } = await verify({ selector: 'img.logo', wcag: 'image_of_text' })
  assert.equal(card.verified, false, text)
  assert.deepEqual(card.unsettled, ['1.4.5'])
})

test('judge off: a pre-scan refusal carries its own cause on the card, not "not checked by any WebAbility tool"', async () => {
  judgeOff()
  const { text, card } = await verify({ selector: 'h1', wcag: 'image_of_text' })
  assert.equal(card.reason, 'not-verifiable', text)
  assert.match(String(card.reasonText), /AI judge/)
})

test('an invalid selector carries reasonText in the card and the JSON block alike', async () => {
  judgeOff()
  const { text, card } = await verify({ selector: 'img[[bad', wcag: '1.1.1' })
  assert.equal(card.reason, 'invalid-selector', text)
  assert.equal(card.reasonText, 'not a valid CSS selector')
  assert.match(text, /"reasonText": "not a valid CSS selector"/)
})

test('judge off, selector only: the card names the undecided criterion and says the judge is off', async () => {
  judgeOff()
  const { text, card } = await verify({ selector: '#vague' })
  assert.equal(card.verified, false, text)
  assert.equal(card.reason, 'not-verifiable', text)
  assert.deepEqual(card.unsettled, ['2.4.4'], JSON.stringify(card))
  assert.match(String(card.reasonText), /judge is off/i)
  assert.match(String(card.next), /wcag/)
})

test('judge off: a clean, decided element carries no unsettled list', async () => {
  judgeOff()
  const { text, card } = await verify({ selector: 'h1' })
  assert.equal(card.verified, true, text)
  assert.equal(card.unsettled, undefined)
  assert.equal(card.next, undefined)
})
