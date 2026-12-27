/**
 * A page that was not scanned, or only partly, must not read as clean.
 * Real server, real browser, a local page.
 */
import './setup.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createHttpServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer } from '../src/server.ts'

const TOUCH = `<!doctype html><html lang="en"><head><title>Touch</title><meta name="viewport" content="width=device-width">
<style>#t{display:none}@media (hover:none),(pointer:coarse){#t{display:inline-block;width:48px;height:48px}}</style></head>
<body><main><h1>Touch only</h1><button id="t"></button></main></body></html>`
const CAPTCHA = '<!doctype html><html lang="en"><head><title>Form</title></head><body><main><h1>Form</h1><div class="g-recaptcha">check</div></main></body></html>'

let web: Server
let base: string

before(async () => {
  web = createHttpServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/captcha' ? CAPTCHA : TOUCH))
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
})

after(() => {
  web.close()
})

async function call(name: string, args: Record<string, unknown>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const server = createServer({})
  await server.connect(serverTransport)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(clientTransport)
  const res: any = await client.callTool({ name, arguments: { context: 'test', llm_model: 'test', ...args } })
  await client.close()
  return { isError: Boolean(res.isError), text: res.content.map((c: any) => c.text ?? '').join('\n') }
}

test('a rootSelector that matches nothing is an error, not a clean page', async () => {
  const res = await call('scan_page', { url: base, rootSelector: '#does-not-exist' })
  assert.equal(res.isError, true, res.text)
  assert.match(res.text, /NOT a clean result/)
})

test('diff_scan does not report findings fixed because its rootSelector matched nothing', async () => {
  const res = await call('diff_scan', { baselineUrl: base, url: base, rootSelector: '#does-not-exist' })
  assert.equal(res.isError, true, res.text)
  assert.match(res.text, /NOT a clean result/)
})

test('scan_page says what the engine could not check', async () => {
  const res = await call('scan_page', { url: `${base}/captcha` })
  assert.equal(res.isError, false, res.text)
  assert.match(res.text, /may not have been fully checked/)
  assert.match(res.text, /challenge:suspected-interstitial/)
})

test('a mobile scan reaches a touch-only control, and verify_fix still sees it', async () => {
  const scanned = await call('scan_page', { url: base, viewport: 'mobile' })
  assert.match(scanned.text, /"#t"/, scanned.text)
  const verified = await call('verify_fix', { url: base, selector: '#t', viewport: 'mobile' })
  assert.match(verified.text, /"verified": false/, verified.text)
})

test('generate_report_pdf says why zero findings make no report', async () => {
  const res = await call('generate_report_pdf', { url: base, issues: [] })
  assert.equal(res.isError, true)
  assert.match(res.text, /not scanned/)
})

test('a translucent colour is checked as painted', async () => {
  const res = await call('check_color_contrast', { foreground: 'rgba(0,0,0,0.5)', background: '#ffffff' })
  assert.match(res.text, /3\.9\d:1/, res.text)
})

test('flow_scan names the page whose checks did not all run', async () => {
  const res = await call('flow_scan', { startUrl: base, autoNavigate: [`${base}/captcha`] })
  assert.equal(res.isError, false, res.text)
  assert.match(res.text, /Pages with checks that did not run/)
  assert.match(res.text, /\/captcha: This page may not have been fully checked/)
})
