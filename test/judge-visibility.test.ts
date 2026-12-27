/**
 * A keyless local install scans with the AI judge off. Unsettled findings are
 * dropped from issues[] with no verdict, so a page with 0 issues looked clean:
 * the result had no judge-mode field and no unsettled count. scan_page and
 * flow_scan must say whether the judge was on or off and how many findings
 * stayed unsettled (red-team P3-17#26).
 */
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_JUDGE = 'off'

import './setup.ts'
import assert from 'node:assert/strict'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { after, before, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createServer } from '../src/server.ts'

const PAGE = `<!doctype html><html lang="en"><head><title>Acme Coffee</title>
<style>body{margin:0;font-family:system-ui,sans-serif;color:#222;background:#fffaf3}header{display:flex;align-items:center;gap:24px;padding:16px 32px;background:#3b2a20}.logo{height:32px}.hero{width:100%}</style></head><body>
<header><img src="/logo.svg" class="logo" alt="Acme Coffee"></header>
<main><h1>Fresh roasted, every Monday</h1><img src="/beans.svg" class="hero" alt="Freshly roasted coffee beans">
<p><a id="vague" href="/article">click here</a></p></main></body></html>`
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="32"><text x="0" y="24" font-size="22" fill="#fff" font-family="Georgia">Acme Coffee</text></svg>'
const BEANS = '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="300"><rect width="720" height="300" fill="#c9a46c"/><circle cx="360" cy="150" r="80" fill="#6b4a2e"/></svg>'

let site: HttpServer
let judge: HttpServer
let base = ''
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
  base = `http://127.0.0.1:${(site.address() as any).port}/`
})
after(() => {
  site?.close()
  judge?.close()
  delete process.env.WEBABILITY_JUDGE_API_KEY
  delete process.env.WEBABILITY_JUDGE_BASE_URL
  process.env.WEBABILITY_JUDGE = 'off'
})

function judgeOff() {
  process.env.WEBABILITY_JUDGE = 'off'
  delete process.env.WEBABILITY_JUDGE_API_KEY
  delete process.env.WEBABILITY_JUDGE_BASE_URL
}
function judgeDown() {
  delete process.env.WEBABILITY_JUDGE
  process.env.WEBABILITY_JUDGE_API_KEY = 'test-key-not-real'
  process.env.WEBABILITY_JUDGE_BASE_URL = `http://127.0.0.1:${(judge.address() as any).port}/v1`
}

async function call(name: string, args: Record<string, unknown>) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const cl = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([createServer({}).connect(s), cl.connect(c)])
  const r: any = await cl.callTool({ name, arguments: args }, undefined, { timeout: 180_000 })
  const text = (r.content as any[]).map((x) => String(x.text ?? '')).join('\n')
  const m = text.match(/```json\n([\s\S]*?)\n```/)
  return { isError: r.isError === true, text, json: m ? JSON.parse(m[1]!) : null, card: r.structuredContent as Record<string, any> | undefined }
}

test('scan_page with the judge off names judge off and counts the unsettled findings', async () => {
  judgeOff()
  const r = await call('scan_page', { url: base, format: 'json' })
  assert.equal(r.isError, false, r.text.slice(0, 300))
  assert.equal(r.json.judge, 'off')
  assert.ok(r.json.unsettled?.count > 0, `unsettled count missing or 0: ${JSON.stringify(r.json.unsettled)}`)
  assert.ok(r.json.unsettled.wcag.includes('2.4.4'), `unsettled wcag: ${JSON.stringify(r.json.unsettled.wcag)}`)
  assert.match(r.text, /AI judge: off/)
  assert.match(r.text, new RegExp(`${r.json.unsettled.count} finding${r.json.unsettled.count === 1 ? '' : 's'} stayed unsettled`))
  // The card a host renders carries the same fact; a 0-issue page is not called clean.
  assert.equal(r.card?.kind, 'scan')
  assert.equal(r.card?.judge, 'off')
  assert.deepEqual(r.card?.unsettled, r.json.unsettled)
})

test('flow_scan multi-page with the judge off aggregates unsettled findings across pages', async () => {
  judgeOff()
  const page = await call('scan_page', { url: base, format: 'json' })
  const perPage = page.json.unsettled.count
  assert.ok(perPage > 0, 'fixture must yield unsettled findings with the judge off')
  const r = await call('flow_scan', { startUrl: base, autoNavigate: [`${base}two`] })
  assert.equal(r.isError, false, r.text)
  assert.equal(r.json.kind, 'flow')
  assert.equal(r.json.judge, 'off')
  const expected = perPage * 2
  assert.equal(r.json.unsettled.count, expected, JSON.stringify(r.json.unsettled))
  assert.deepEqual(r.json.unsettled.wcag, page.json.unsettled.wcag)
  assert.match(r.text, /AI judge: off/)
  assert.match(r.text, new RegExp(`${expected} findings stayed unsettled`))
  assert.deepEqual(r.card?.unsettled, r.json.unsettled)
})

test('flow_scan single-page delegates to scan_page and keeps the judge fields', async () => {
  judgeOff()
  const r = await call('flow_scan', { startUrl: base })
  assert.equal(r.isError, false, r.text)
  assert.equal(r.json.judge, 'off')
  assert.ok(r.json.unsettled?.count > 0)
  assert.match(r.text, /AI judge: off/)
  assert.equal(r.card?.kind, 'scan')
})

test('scan_page with the judge configured but failing says judge on, never judge off', async () => {
  judgeDown()
  try {
    const before = judgeCalls
    const r = await call('scan_page', { url: base, format: 'json' })
    assert.equal(r.isError, false, r.text.slice(0, 300))
    assert.ok(judgeCalls > before, 'the judge endpoint was never called: fixture does not reach the failing-judge path')
    assert.equal(r.json.judge, 'on')
    assert.ok(r.json.unsettled?.count > 0, `unsettled count missing or 0: ${JSON.stringify(r.json.unsettled)}`)
    assert.match(r.text, /AI judge: on/)
    assert.doesNotMatch(r.text, /judge (?:is )?off/i, r.text)
  } finally {
    judgeOff()
  }
})
