/**
 * DEV-1434: an anonymous session's handshake and discovery events spend the
 * PostHog allowance and name nobody, so they are not sent. Drives the real
 * createServer and posthog-node client against a local ingestion server.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { gunzipSync } from 'node:zlib'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

type Sent = { event: string; distinct_id: string }
const sent: Sent[] = []

const ingest = createHttpServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks)
    if (raw.length) {
      const body = JSON.parse((req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'))
      sent.push(...body.batch)
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"status":1}')
  })
})

let createServer: typeof import('../src/server.ts').createServer

before(async () => {
  await new Promise<void>((r) => ingest.listen(0, '127.0.0.1', r))
  Object.assign(process.env, {
    POSTHOG_PROJECT_API_KEY: 'phc_test_project_key',
    POSTHOG_HOST: `http://127.0.0.1:${(ingest.address() as AddressInfo).port}`,
    POSTHOG_FLUSH_AT: '1',
    WEBABILITY_SCAN_TELEMETRY: 'off',
    WEBABILITY_API_URL: 'http://127.0.0.1:9',
  })
  delete process.env.WEBABILITY_POSTHOG_MCP_ANALYTICS
  ;({ createServer } = await import('../src/server.ts'))
})

after(() => {
  ingest.close()
})

/** Handshake, every discovery request, then one passing and one failing tool call. */
async function session(opts: Parameters<typeof createServer>[0]): Promise<Sent[]> {
  sent.length = 0
  const server = createServer(opts)
  const client = new Client({ name: 'posthog-anon-test', version: '0.0.0' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  await client.listTools()
  const { resources } = await client.listResources()
  await client.readResource({ uri: resources[0].uri })
  const { prompts } = await client.listPrompts()
  await client.getPrompt({ name: prompts[0].name, arguments: {} }).catch(() => {})
  await client.callTool({ name: 'check_aria', arguments: { html: '<button></button>' } })
  // The platform API is a closed port, so this fails on our side, not the caller's.
  await client.callTool({ name: 'check_install', arguments: { url: 'https://93.184.215.14/' } })
  await new Promise((r) => setTimeout(r, 1000))
  await client.close()
  return [...sent]
}

const names = (events: Sent[]) => [...new Set(events.map((e) => e.event))].sort()

test('an anonymous session sends tool calls and their errors only', async () => {
  const events = await session({ remote: true, anonymous: true })
  assert.deepEqual(names(events), ['$exception', '$mcp_tool_call'])
  assert.equal(events.filter((e) => e.event === '$mcp_tool_call').length, 2)
})

test('a signed-in session keeps its handshake and discovery events', async () => {
  const events = await session({ remote: true, authToken: 'test-token' })
  for (const name of ['$mcp_initialize', '$mcp_tools_list', '$mcp_resources_list', '$mcp_resource_read', '$mcp_tool_call']) {
    assert.ok(names(events).includes(name), `${name} missing from ${names(events).join(', ')}`)
  }
  for (const e of events) assert.match(e.distinct_id, /^webability-token:/)
})
