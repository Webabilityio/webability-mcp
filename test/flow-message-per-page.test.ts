/**
 * One finding key (`type::selector::wcag`) can appear on two flow pages with
 * different messages (here contrast ratios differ). The merged finding must
 * keep each page's message next to `foundOn`, not show the first page's
 * message for every page.
 *
 * Local server (127.0.0.1) + real browser.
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

async function call(name: string, args: Record<string, unknown>) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const cl = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([createServer({}).connect(s), cl.connect(c)])
  const r: any = await cl.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })
  const text = (r.content as any[]).map((x) => String(x.text ?? '')).join('\n')
  const m = text.match(/```json\n([\s\S]*?)\n```/)
  return { isError: r.isError === true, text, json: m ? JSON.parse(m[1]!) : null }
}

const page = (title: string, color: string) =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1><p id="low" style="color:${color};background:#ffffff">Low contrast</p></main></body></html>`
const A = page('A', '#bbbbbb')
const B = page('B', '#999999')

let http: HttpServer
let base = ''
before(async () => {
  http = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(req.url === '/b' ? B : A)
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(http.address() as any).port}/`
})
after(() => http?.close())

test('flow_scan keeps each page message for a finding merged across pages', { timeout: 180_000 }, async () => {
  const urlB = `${base}b`
  const r = await call('flow_scan', { startUrl: base, autoNavigate: [urlB] })
  assert.equal(r.isError, false, r.text)
  assert.equal(r.json.pages.filter((p: any) => p.status === 'scanned').length, 2)

  const found = (r.json.issues ?? []).filter((i: any) => i.selector === '#low')
  assert.equal(found.length, 1, 'the same type::selector::wcag is one merged finding')
  const issue = found[0]
  assert.deepEqual([...issue.foundOn].sort(), [base, urlB].sort())
  assert.match(issue.message, /contrast:/i)

  assert.ok(issue.messageByPage, 'per-page messages are kept alongside foundOn')
  assert.equal(issue.messageByPage[base], issue.message)
  assert.equal(typeof issue.messageByPage[urlB], 'string')
  assert.match(issue.messageByPage[urlB], /contrast:/i)
  assert.notEqual(issue.messageByPage[urlB], issue.message, 'the two pages have different contrast messages')

  assert.ok(r.text.includes(issue.messageByPage[urlB]), 'output names the second page message')
})
