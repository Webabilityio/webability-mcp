/**
 * The hosted server's cap on browser scans running at once, per signed-in
 * caller and for the whole process, over the real HTTP entry.
 *
 * check_aria with `html` is a real hosted browser call that needs no network;
 * the inline script holds its page open long enough to overlap the others.
 * Needs Chromium, like the other mcp scan tests.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

let api: Server
let child: ChildProcess
let BASE = ''
const OPERATOR = 'scan-admission-operator-token-0123456789'

before(async () => {
  api = createServer((req, res) => {
    req.resume()
    req.on('end', () => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'))
  })
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
  const port = 25000 + Math.floor(Math.random() * 2000)
  BASE = `http://127.0.0.1:${port}`
  child = spawn(join(here, '..', 'node_modules', '.bin', 'tsx'), [join(here, '..', 'src', 'http.ts')], {
    env: {
      ...process.env,
      PORT: String(port),
      WEBABILITY_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      MCP_PUBLIC_URL: BASE,
      OAUTH_SIGNING_SECRET: 'scan-admission-secret-0123456789ab',
      WEBABILITY_SCAN_TELEMETRY: 'off',
      MCP_AUTH_TOKEN: OPERATOR,
      ANON_HEAVY_PER_HOUR: '8',
      OPERATOR_HEAVY_PER_HOUR: '16',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('server did not start')
}, 60_000)

after(() => {
  child?.kill()
  api?.close()
})

const HOLD = '<main><button>Go</button></main><script>const t = Date.now(); while (Date.now() - t < 4000) {}</script>'
const call = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'check_aria', arguments: { html: HOLD } } })
const batch = (n: number) => Array.from({ length: n }, (_, i) => call(i + 1))
const post = (token: string, body: unknown, signal?: AbortSignal) =>
  fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal,
  })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function results(res: Response): Promise<any[]> {
  assert.equal(res.status, 200)
  return [await res.json()].flat().map((r: any) => r.result)
}
const busy = (rs: any[]) => rs.filter((r) => r.structuredContent?.error?.code === 'rate_limited')

test('one caller gets 4 browser scans at once; the rest are told when to retry', { timeout: 90_000 }, async () => {
  const res = await post('caller-a', batch(6))
  assert.ok(res.headers.get('retry-after'), 'no Retry-After')
  const rs = await results(res)
  assert.equal(busy(rs).length, 2)
  assert.equal(rs.filter((r) => !r.isError).length, 4)
  assert.match(busy(rs)[0].content[0].text, /retry in \d+ seconds/i)
  // Finished scans give their slots back.
  assert.equal(busy(await results(await post('caller-a', batch(4)))).length, 0)
})

test('a caller at its cap is refused with 503, even after it hangs up on the running scans', { timeout: 90_000 }, async () => {
  const hangUp = new AbortController()
  const held = post('caller-b', batch(4), hangUp.signal).catch(() => undefined)
  await wait(1000)
  hangUp.abort()
  await held
  const res = await post('caller-b', call(9))
  assert.equal(res.status, 503)
  assert.ok(Number(res.headers.get('retry-after')) > 0)
  assert.match(((await res.json()) as any).error.message, /retry in \d+ seconds/i)
  // A call that starts no browser is not held back.
  const rules = await post('caller-b', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_rules', arguments: { rule: 'image-alt' } } })
  assert.equal(rules.status, 200)
  // A contrast fix with a url and no brand colors opens that url in Chromium; the same fix with colors does not.
  const fix = (args: object) => post('caller-b', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'generate_ai_fix', arguments: { html: '<p>Hi</p>', url: 'http://127.0.0.1:9/', ...args } } })
  assert.equal((await fix({ issue: 'Text has insufficient color contrast' })).status, 503)
  assert.equal((await fix({ issue: { wcag: '1.4.3' } })).status, 503)
  assert.equal((await fix({ issue: 'Text has insufficient color contrast', brandColors: ['#0052CC'] })).status, 200)
  assert.equal((await fix({ issue: 'Image has no alt text' })).status, 200)
  await wait(12_000)
})

test('the whole server runs 12 browser scans at once, whoever asks', { timeout: 90_000 }, async () => {
  const running = [post('caller-c', batch(4)), post('caller-d', batch(4)), post('caller-e', batch(2))]
  await wait(1000)
  // Two slots left: a batch of 4 gets two scans and two busy answers.
  const overflow = post('caller-f', batch(4))
  await wait(1000)
  const full = await post('caller-g', call(1))
  assert.equal(full.status, 503)
  assert.match(((await full.json()) as any).error.message, /server is busy/i)
  const rs = await results(await overflow)
  assert.equal(busy(rs).length, 2)
  assert.equal(rs.filter((r) => !r.isError).length, 2)
  for (const held of running) assert.equal(busy(await results(await held)).length, 0)
})

/** No token: the caller is the address the proxy saw. */
const anon = (path: string, ip: string, body: unknown) =>
  fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  })

test('an anonymous caller has the same cap on /mcp/apps', { timeout: 90_000 }, async () => {
  const rs = await results(await anon('/mcp/apps', '203.0.113.1', batch(6)))
  assert.equal(busy(rs).length, 2)
  assert.equal(rs.filter((r) => !r.isError).length, 4)
})

// The hourly budget here is 8 calls.
test('a call refused as busy costs the anonymous budget nothing', { timeout: 90_000 }, async () => {
  const ip = '203.0.113.2'
  // 4 run and are charged; 2 are refused inside the batch.
  const running = anon('/mcp', ip, batch(6))
  await wait(1000)
  for (let i = 0; i < 6; i++) assert.equal((await anon('/mcp', ip, call(20 + i))).status, 503)
  assert.equal(busy(await results(await running)).length, 2)
  assert.equal(busy(await results(await anon('/mcp', ip, batch(4)))).length, 0)
  assert.equal((await anon('/mcp', ip, call(30))).status, 429)
})

// The hourly budget here is 16 calls.
test('a call refused as busy costs the operator budget nothing', { timeout: 90_000 }, async () => {
  assert.equal(busy(await results(await post(OPERATOR, batch(14)))).length, 2)
  assert.equal(busy(await results(await post(OPERATOR, batch(4)))).length, 0)
})
