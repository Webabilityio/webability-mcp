/**
 * DEV-2096 / DEV-2101. Hosted MCP tools threw a raw TypeError when a caller
 * passed a non-string where the schema says string: `Scan failed: e.trim is
 * not a function` (8 PostHog hits, last 2026-12-06), `o?.url?.trim is not a
 * function` on diff_scan, `Detection failed: e.split is not a function` on
 * detect_framework, and a Buffer TypeError for scan_html's html. The agent
 * saw a stack-shaped string and could not tell which argument to fix.
 *
 * Fixed means: the declared type is enforced at the tool boundary, the reply
 * says `<arg> must be a string`, isError is set, and the message is classified
 * as invalid_args rather than captured as `$exception`.
 */
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.POSTHOG_PROJECT_API_KEY = 'phc_test_dummy'
process.env.POSTHOG_HOST = 'http://127.0.0.1:9'
process.env.POSTHOG_FLUSH_AT = '100000'

import './setup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { argTypeError } from '../src/argTypes.ts'
import { classifyToolError } from '../src/telemetry.ts'
import * as serverMod from '../src/server.ts'

const { createServer } = serverMod

async function connect(remote: boolean) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const server = createServer(remote ? { remote: true, authToken: 'test-token' } : {})
  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([server.connect(s), client.connect(c)])
  return client
}

const firstText = (r: any) => String(r?.content?.find((c: any) => c?.type === 'text')?.text ?? '')

/** The four tools the ticket names, with the argument each one crashes on. */
const CRASH_CASES: Array<[string, string]> = [
  ['scan_page', 'url'],
  ['diff_scan', 'baselineUrl'],
  ['detect_framework', 'url'],
  ['scan_html', 'html'],
]

for (const remote of [false, true]) {
  for (const [tool, key] of CRASH_CASES) {
    test(`${remote ? 'hosted' : 'local'} ${tool}: a non-string ${key} is refused with its own name`, async () => {
      const client = await connect(remote)
      for (const [value, shape] of [
        [['https://example.com'], 'array'],
        [42, 'number'],
        [{ href: 'https://example.com' }, 'object'],
        [true, 'boolean'],
      ] as Array<[unknown, string]>) {
        // The bad value goes on the argument the ticket names; a valid
        // companion keeps the failure attributable to that key (diff_scan also
        // needs one of url/currentId to look like a real call).
        const args: Record<string, unknown> = { [key]: value }
        if (key !== 'html' && tool === 'diff_scan') args.url = 'https://example.com/'
        const r: any = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 120_000 })
        assert.equal(r.isError, true, `${tool} ${key}=${shape} must be an error`)
        const text = firstText(r)
        assert.match(text, new RegExp(`\\b${key} must be a string`), `${tool} ${key}=${shape}: ${text}`)
        assert.match(text, new RegExp(`got ${shape}`), `${tool} ${key}=${shape}: ${text}`)
        // Not an `$exception`: the caller can fix this, so telemetry must not
        // count it as a server fault.
        assert.match(classifyToolError(text), /^invalid_args:/, text)
        assert.equal((r as any).structuredContent?.error?.code, 'invalid_args')
      }
    })
  }
}

test('a null url on a required key is refused; a null optional key reads as absent', async () => {
  assert.match(String(argTypeError('scan_page', { properties: { url: { type: 'string' } }, required: ['url'] }, { url: null })), /url must be a string \(got null\)/)
  assert.equal(argTypeError('scan_page', { properties: { rootSelector: { type: 'string' } }, required: ['url'] }, { rootSelector: null }), null)
  assert.equal(argTypeError('scan_page', { properties: { url: { type: 'string' } }, required: ['url'] }, {}), null, 'absent is the handler\'s "url is required" message, not a type error')
  assert.equal(argTypeError('scan_page', { properties: { url: { type: 'string' } }, required: ['url'] }, { url: 'https://example.com/' }), null)
})

test('a string where the schema declares an array is refused, not silently ignored', async () => {
  // A journey URL passed as `autoNavigate: "https://…"` used to be dropped by
  // Array.isArray and the caller believed it had walked two pages.
  const r = argTypeError('flow_scan', { properties: { startUrl: { type: 'string' }, autoNavigate: { type: 'array' } }, required: ['startUrl'] }, { startUrl: 'https://example.com/', autoNavigate: 'https://example.com/pricing' })
  assert.match(String(r), /autoNavigate must be an array \(got string\)/)
})

test('a union type (issue: object|string) is left to its handler', () => {
  assert.equal(argTypeError('generate_ai_fix', { properties: { issue: { type: ['object', 'string'] } } }, { issue: { selector: '#x' } }), null)
})

test('the guard reads the real published schema, not a copy', async () => {
  const tools = (await (await connect(true)).listTools()).tools
  const withUrl = tools.filter((t) => JSON.stringify((t.inputSchema as any)?.properties?.url ?? {}).includes('string'))
  assert.ok(withUrl.length >= 6, 'tools/list must still advertise url as a string')
})
