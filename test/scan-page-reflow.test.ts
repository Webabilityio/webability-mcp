/** WCAG 1.4.10 reaches scan_page / diff_scan, whose engine page is built by sessionPage(). */
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_JUDGE = 'off'

import './setup.ts'
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { test } from 'node:test'

import { scanPageOnEngine } from '../src/server.ts'

const PAGE = '<!doctype html><html lang="en"><head><title>Plants</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Plants</h1><div style="width:960px"><p id="wide">Our spring catalogue lists every plant we grow, with the sowing month, the soil it likes and the height it reaches.</p></div></main></body></html>'

test('scan_page reports a line wider than a 320px window', { timeout: 120_000 }, async () => {
  const http = createHttpServer((_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE))
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  try {
    const { result } = await scanPageOnEngine(`http://127.0.0.1:${(http.address() as any).port}/`, null, 'desktop', { level: 'AA' }, false)
    assert.deepEqual(result.issues.filter((i) => i.type === 'reflow_overflow').map((i) => i.selector), ['#wide'])
  } finally {
    http.close()
  }
})
