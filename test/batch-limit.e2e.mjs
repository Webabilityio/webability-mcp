#!/usr/bin/env node
/**
 * E2E for JSON-RPC batch cap and anonymous light-tool rate limit:
 * - A batch > 20 messages is rejected with HTTP 400 / -32600 before dispatch.
 * - A batch <= 20 messages succeeds with HTTP 200.
 * - Anonymous calls to tools returning null from anonLimitClass are bounded
 *   by ANON_LIGHT_PER_HOUR per IP.
 *
 * Fully offline. Run: node test/batch-limit.e2e.mjs
 */
import { createServer } from 'http'
import { spawn } from 'child_process'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const here = dirname(fileURLToPath(import.meta.url))
let failures = 0
function check(name, cond, detail = '') {
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${cond ? '' : '  ' + String(detail)}`)
  if (!cond) failures++
}

const mockApi = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    res.statusCode = 401
    res.end('{}')
  })
})
await new Promise((r) => mockApi.listen(0, '127.0.0.1', r))

const PORT = 22000 + Math.floor(Math.random() * 2000)
const BASE = `http://127.0.0.1:${PORT}`
const child = spawn(join(here, '..', 'node_modules', '.bin', 'tsx'), [join(here, '..', 'src', 'http.ts')], {
  env: {
    ...process.env,
    PORT: String(PORT),
    WEBABILITY_API_URL: `http://127.0.0.1:${mockApi.address().port}`,
    MCP_PUBLIC_URL: BASE,
    OAUTH_SIGNING_SECRET: 'batch-limit-test-secret-0123456789abcdef',
    ANON_LIGHT_PER_HOUR: '25',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
})
for (let i = 0; i < 50; i++) {
  try { await fetch(`${BASE}/health`); break } catch { await new Promise((r) => setTimeout(r, 200)) }
}

const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
const call = (name, id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })

try {
  // 21-item batch must be rejected before SDK dispatch
  const tooBig = Array.from({ length: 21 }, (_, i) => call('get_rules', i + 1))
  let res = await fetch(`${BASE}/mcp`, { method: 'POST', headers, body: JSON.stringify(tooBig) })
  let json = await res.json()
  check('21-item JSON-RPC batch -> 400 / -32600', res.status === 400 && json?.error?.code === -32600, `${res.status} ${JSON.stringify(json)}`)

  // 20-item batch is accepted (uses 20 of the 25 light budget)
  const okBatch = Array.from({ length: 20 }, (_, i) => call('get_rules', i + 1))
  res = await fetch(`${BASE}/mcp`, { method: 'POST', headers, body: JSON.stringify(okBatch) })
  check('20-item JSON-RPC batch -> 200', res.status === 200, `${res.status}`)

  // 6 more light calls exceed ANON_LIGHT_PER_HOUR=25 -> 429
  const overflow = Array.from({ length: 6 }, (_, i) => call('search_docs', 100 + i))
  res = await fetch(`${BASE}/mcp`, { method: 'POST', headers, body: JSON.stringify(overflow) })
  json = await res.json()
  check('anonymous light tool over ANON_LIGHT_PER_HOUR -> 429', res.status === 429 && json?.error?.code === -32001 && Boolean(res.headers.get('retry-after')), `${res.status} ${JSON.stringify(json)}`)
} finally {
  child.kill()
  mockApi.close()
}

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
