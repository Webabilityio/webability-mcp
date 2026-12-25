/**
 * A frame axe could not check must be named in the reply, through a real MCP
 * client and a real browser: without it, a page whose player never answered
 * reads as clean, and its findings read as fixed.
 */
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_JUDGE = 'off'

import assert from 'node:assert/strict'
import { createServer as createHttp } from 'node:http'
import { after, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

const { openSession } = await import('../src/browser.ts')
const { createServer } = await import('../src/server.ts')
const { skippedFramesNote } = await import('../src/scanShaping.ts')

const doc = (body: string) => `<!doctype html><html lang="en"><head><title>T</title></head><body><main><h1>T</h1>${body}</main></body></html>`
let frameLoads = 0
/** Hold axe in embedded frames once this many frames were served. */
let holdFrom = 1
const http = createHttp((req, res) => {
  if (req.url === '/frame') frameLoads++
  res.setHeader('content-type', 'text/html')
  res.end(req.url === '/frame' ? doc('<img id="inside" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">') : doc(req.url === '/empty' ? '' : '<iframe title="Player" src="/frame"></iframe>'))
})
await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
const base = `http://127.0.0.1:${(http.address() as any).port}`

// Every tool opens its own browser, so the frame is held at Playwright's own class.
const probe = await openSession({ width: 800, height: 600 } as any)
const frameClass = Object.getPrototypeOf((probe.page as any).mainFrame())
await probe.close()
const evaluate = frameClass.evaluate
frameClass.evaluate = function (this: any, ...a: any[]) {
  const loadsAxe = typeof a[0] === 'string' && a[0].length > 100_000
  return loadsAxe && this.parentFrame() && frameLoads >= holdFrom ? new Promise(() => {}) : evaluate.apply(this, a)
}
after(() => { frameClass.evaluate = evaluate; http.close() })

const [ct, st] = InMemoryTransport.createLinkedPair()
const client = new Client({ name: 'test', version: '1' }, { capabilities: {} })
await Promise.all([createServer({}).connect(st), client.connect(ct)])
await client.listTools() // compiles the output schemas, so every call below is validated against them
const call = async (name: string, args: Record<string, unknown>) => {
  const res: any = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 })
  assert.notEqual(res.isError, true, JSON.stringify(res.content))
  const texts: string[] = res.content.map((c: any) => String(c.text))
  const block = texts.find((t) => t.startsWith('```json'))
  assert.ok(block, `${name} sent no JSON: ${texts.join('\n').slice(0, 600)}`)
  return { card: res.structuredContent, text: texts[0]!, json: JSON.parse(block.replace(/^```json\n|\n```$/g, '')) }
}
const NAMED = [`the frame from ${base} was not checked by axe (no answer in 3s)`]
const from = (hold: number) => { frameLoads = 0; holdFrom = hold }

test('scan_page, check_aria, scan_html and flow_scan name a frame axe could not check', async () => {
  from(1)
  const [page, aria, html, flow] = await Promise.all([
    call('scan_page', { url: base }),
    call('check_aria', { url: base }),
    call('scan_html', { html: doc(`<iframe title="Player" src="${base}/frame"></iframe>`), engine: 'browser' }),
    call('flow_scan', { startUrl: base, autoNavigate: [`${base}/two`], format: 'json' }),
  ])
  for (const [name, r] of Object.entries({ page, aria, html })) {
    assert.deepEqual(r.json.skippedFrames, NAMED, name)
    assert.match(r.text, /NOT FULLY CHECKED: the frame from/, name)
  }
  assert.deepEqual(page.card.skippedFrames, NAMED)
  const single = await call('flow_scan', { startUrl: base })
  assert.deepEqual(single.card.skippedFrames, NAMED)
  assert.deepEqual(flow.json.pages.map((p: any) => p.skippedFrames), [NAMED, NAMED])
  assert.match(flow.text, /NOT FULLY CHECKED \(http/)
})

test('diff_scan says which side has an unchecked frame', async () => {
  from(1)
  const { text, json } = await call('diff_scan', { baselineUrl: base, url: base })
  assert.deepEqual(json.skippedFrames, { baseline: NAMED, current: NAMED })
  assert.match(text, /NOT FULLY CHECKED \(baseline\).+NOT FULLY CHECKED \(current\)/s)
})

test('diff_scan confirms nothing from a second pair that skipped a frame', async () => {
  from(2)
  const { json } = await call('diff_scan', { baselineUrl: `${base}/empty`, url: base })
  assert.equal(json.unconfirmed, true, JSON.stringify(json))
  assert.ok(json.new.some((i: any) => String(i.selector).includes('inside')), JSON.stringify(json))
  assert.deepEqual(json.unstable, [])
})

test('in-process scan_html says frames were not checked, only when there is one', async () => {
  assert.match((await call('scan_html', { html: '<iframe title="Player" src="/x"></iframe>' })).text, /embedded frames was NOT checked/)
  assert.doesNotMatch((await call('scan_html', { html: '<p>Hello</p>' })).text, /embedded frames/)
})

test('recheck claims nothing from a second load that skipped a frame', async () => {
  from(2)
  const { text, json } = await call('scan_page', { url: base, recheck: true })
  const inside = json.issues.find((i: any) => String(i.selector).includes('inside'))
  assert.ok(inside, `the first load checked the frame: ${JSON.stringify(json.issues)}`)
  assert.equal('skippedFrames' in json, false)
  assert.equal(inside.reproductionStatus, undefined)
  assert.match(text, /recheck did not finish/)
})

test('a fully checked page says nothing, and a long list is cut', async () => {
  assert.equal(skippedFramesNote([]), '')
  assert.match(skippedFramesNote(['a', 'b', 'c', 'd', 'e']), /: a; b; c; and 2 more\./)
})
