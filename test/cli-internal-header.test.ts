/**
 * Every hosted customer reaches the platform's /cli routes from one address. The
 * api lifts its per-address bound only for calls that carry `x-mcp-internal`, so
 * the account tools must send it, and only from the hosted server to our api.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createServer } from '../src/server.js'

const SECRET = 'hosted-secret'
const TOOLS: Array<[tool: string, args: Record<string, unknown>, path: string]> = [
  ['start_audit', { url: 'https://example.com/' }, '/cli/audit'],
  ['get_audit', { id: 7 }, '/cli/audit/7'],
  ['generate_ai_fix', { issue: { id: 'image-alt', message: 'no alt' }, html: '<img src="a.png">' }, '/cli/ai-fix'],
]

const realFetch = globalThis.fetch
let calls: Array<{ url: URL; headers: Headers }> = []

beforeEach(() => {
  calls = []
  process.env.MCP_TRIAL_INTERNAL_SECRET = SECRET
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), headers: new Headers(init?.headers) })
    return Response.json({ id: 7, status: 'queued', alternatives: [] })
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.MCP_TRIAL_INTERNAL_SECRET
})

async function headersOf(tool: string, args: Record<string, unknown>, path: string, opts: Record<string, unknown>): Promise<Headers> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([createServer(opts as never).connect(serverSide), client.connect(clientSide)])
  await client.callTool({ name: tool, arguments: args })
  await client.close()
  const sent = calls.find((c) => c.url.pathname === path)
  assert.ok(sent, `${tool} called ${path}`)
  return sent.headers
}

for (const [tool, args, path] of TOOLS) {
  test(`${tool}: the hosted server sends its proof next to the caller's own token`, async () => {
    const headers = await headersOf(tool, args, path, { remote: true, authToken: 'user-tok' })
    assert.equal(headers.get('x-mcp-internal'), SECRET)
    assert.equal(headers.get('authorization'), 'Bearer user-tok')
  })

}

// The audit tools run on the hosted server only; this one also runs in a local install.
test('generate_ai_fix: a local install never sends it', async () => {
  const [tool, args, path] = TOOLS[2]
  const headers = await headersOf(tool, args, path, { authToken: 'user-tok' })
  assert.equal(headers.get('x-mcp-internal'), null)
})
