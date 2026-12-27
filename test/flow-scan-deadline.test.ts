/**
 * DEV-2186: hosted flow_scan is one tool call, so it has the same time budget
 * as scan_page and diff_scan. Pages it did not reach are reported as not
 * scanned, never as clean. Local installs keep no time limit.
 */
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_JUDGE = 'off'

import './setup.ts'
import assert from 'node:assert/strict'
import dnsPromises from 'node:dns/promises'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { after, before, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { openSession } from '../src/browser.ts'
import { createServer } from '../src/server.ts'

const BASE = 'http://flow-slow.test'
const requested: string[] = []
let http: HttpServer
let local = ''
const realLookup = dnsPromises.lookup
before(async () => {
  http = createHttpServer((req, res) => {
    requested.push(req.url!)
    if (req.url === '/hang') return // never answer
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><html lang="en"><head><title>P</title></head><body><main><h1>${req.url}</h1><img src="data:,"></main></body></html>`)
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  local = `http://127.0.0.1:${(http.address() as any).port}`
  ;(dnsPromises as any).lookup = async () => [{ address: '93.184.215.14', family: 4 }]
})
after(() => {
  ;(dnsPromises as any).lookup = realLookup
  http.closeAllConnections()
  http.close()
})

async function flow(paths: string[], opts: { remote: boolean; scanPageDeadlineMs: number }) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const server = createServer({
    ...opts,
    authToken: 'test-token',
    openSession: async (o) => {
      const session = await openSession({ ...o, remote: false, setupContext: undefined })
      await session.context.route(`${BASE}/**`, async (route: any) => {
        const res = await fetch(local + new URL(route.request().url()).pathname).catch(() => null)
        if (!res) return route.abort().catch(() => {})
        await route.fulfill({ status: res.status, contentType: 'text/html', body: await res.text() }).catch(() => {})
      })
      return session
    },
  })
  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([server.connect(s), client.connect(c)])
  await client.listTools() // validates structuredContent against the output schema
  requested.length = 0
  const [startUrl, ...autoNavigate] = paths.map((p) => BASE + p)
  const r: any = await client.callTool({ name: 'flow_scan', arguments: { startUrl, autoNavigate, format: 'json', context: 'Checking the hosted flow_scan time budget.' } }, undefined, { timeout: 120_000 })
  await client.close()
  return { r, text: (r.content as any[]).map((x) => x.text).join('\n'), pages: r.structuredContent?.pages as Array<{ requested: string; status: string; issueCount?: number }> }
}

// First: it also starts the browser, whose cold start on a loaded machine can
// be longer than the whole budget below.
test('local: no time limit', async () => {
  const { pages, text } = await flow(['/a', '/b'], { remote: false, scanPageDeadlineMs: 1 })
  assert.deepEqual(pages?.map((p) => p.status), ['scanned', 'scanned'], text)
})

test('hosted: the call stops at its budget and marks every page it did not scan', async () => {
  const { r, text, pages } = await flow(['/a', '/hang', '/c'], { remote: true, scanPageDeadlineMs: 15_000 })
  assert.notEqual(r.isError, true, text)
  assert.deepEqual(pages.map((p) => p.status), ['scanned', 'skipped_time', 'skipped_time'])
  assert.equal(r.structuredContent.pagesScanned, 1)
  assert.equal(r.structuredContent.summary.pagesDropped, 2)
  for (const p of pages.slice(1)) assert.equal(p.issueCount, undefined)
  assert.ok(!requested.includes('/c'), 'a page after the deadline is never loaded')
  assert.match(text, /2 page\(s\) were NOT scanned/)
})

test('hosted: when no page fits the budget the result is an error, not zero issues', async () => {
  const { r, text } = await flow(['/a', '/b'], { remote: true, scanPageDeadlineMs: 1 })
  assert.equal(r.isError, true, text)
  assert.match(text, /2 page\(s\) were NOT scanned/)
})
