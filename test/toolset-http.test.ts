/**
 * `?tools=` over HTTP: a typo must name the presets, not read as an outage.
 *
 * DEV-1599 validates the preset in `createServer` and throws. The request
 * handler catches every throw and answers a generic `500 Internal server
 * error`, so the preset list the error carried never reached the caller — the
 * documented behaviour was wrong, and a URL typo looked like our server was
 * down. The request layer now validates first and answers 400 with the message.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'

import { INFO_URL, infoMarkdown } from '../src/info.ts'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

let api: Server
let child: ChildProcess
let BASE = ''

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'toolset-http', version: '0' } },
}

const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }

before(async () => {
  api = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      res.statusCode = req.headers.authorization ? 200 : 401
      res.end('{}')
    })
  })
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
  const port = 23000 + Math.floor(Math.random() * 2000)
  BASE = `http://127.0.0.1:${port}`
  child = spawn(join(here, '..', 'node_modules', '.bin', 'tsx'), [join(here, '..', 'src', 'http.ts')], {
    env: {
      ...process.env,
      PORT: String(port),
      WEBABILITY_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      MCP_PUBLIC_URL: BASE,
      OAUTH_SIGNING_SECRET: 'toolset-http-secret-0123456789abcd',
      WEBABILITY_SCAN_TELEMETRY: 'off',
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

test('an unknown ?tools= is a 400 that names the presets', async () => {
  const res = await fetch(`${BASE}/mcp?tools=scann`, { method: 'POST', headers, body: JSON.stringify(INIT) })
  assert.equal(res.status, 400, 'a typo is the caller\'s request, not an outage')
  const body = (await res.json()) as { error?: string; message?: string }
  assert.equal(body.error, 'invalid_toolset')
  assert.match(String(body.message), /Unknown toolset "scann"/)
  assert.match(String(body.message), /all, scan, fix, audit, setup/, 'the caller is told what is valid')
})

test('a real preset is accepted and lists only its own tools', async () => {
  const res = await fetch(`${BASE}/mcp?tools=scan`, { method: 'POST', headers, body: JSON.stringify(INIT) })
  assert.equal(res.status, 200)
  // The transport is stateless (no session id), so tools/list is its own POST.
  const list = await fetch(`${BASE}/mcp?tools=scan`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  })
  assert.equal(list.status, 200)
  const text = await list.text()
  const names = [...text.matchAll(/"name":"([a-z_]+)"/g)].map((m) => m[1]!)
  assert.ok(names.includes('scan_page'), `scan keeps scan_page: ${text.slice(0, 200)}`)
  assert.ok(!names.includes('start_audit'), `scan hides start_audit: ${names.join(', ')}`)
})

test('GET /llms.txt serves the same catalog an agent would read as a resource', async () => {
  // DEV-1604: a client that has only a base URL, and no handshake, must still
  // learn the presets. Same text as webability://info, as plain text.
  const r = await fetch(`${BASE}/llms.txt`)
  assert.equal(r.status, 200, `llms.txt must exist: ${r.status}`)
  assert.match(String(r.headers.get('content-type') ?? ''), /text\/plain/)
  const body = await r.text()
  for (const preset of ['all', 'scan', 'fix', 'audit', 'setup']) {
    assert.ok(body.includes(`tools=${preset}`), `llms.txt must name the ${preset} preset`)
  }
  assert.ok(body.includes('# WebAbility MCP'), 'llms.txt must open as the catalog, not a stub')
  // Same document as the resource — the child is spawned with MCP_PUBLIC_URL
  // pointing at this test origin, so its self-references must use that origin
  // and not the hardcoded hosted host. Compare everything except those lines.
  const strip = (s: string) => s.replace(/^- (Server card|This document): .*$/gm, '')
  assert.equal(strip(body), strip(infoMarkdown()), 'llms.txt must be the resource text')
  assert.ok(body.includes(`- This document: ${BASE}/llms.txt`), `llms.txt must cite the origin it is served from: ${body.slice(-200)}`)
  assert.ok(body.includes(`- Server card: ${BASE}/.well-known/mcp/server-card.json`))
})

/** The status line for a request that `fetch` would refuse to send. */
function rawStatus(request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(Number(new URL(BASE).port), '127.0.0.1', () => socket.write(request))
    let reply = ''
    socket.on('data', (chunk) => (reply += chunk))
    socket.on('close', () => resolve(reply.split('\r\n')[0] ?? ''))
    socket.on('error', reject)
  })
}

test('a path or Host header that is not a URL is a 400, and the server stays up', async () => {
  // Both used to throw outside every catch, which ended the process.
  assert.equal(await rawStatus('GET // HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'), 'HTTP/1.1 400 Bad Request')
  assert.equal(await rawStatus('GET /health HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n'), 'HTTP/1.1 400 Bad Request')
  assert.equal((await fetch(`${BASE}/health`)).status, 200)
})
