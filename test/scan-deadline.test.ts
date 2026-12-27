/**
 * A hosted browser call whose page never answers gives its scan slot back and
 * takes its Chromium with it. Only some tools had a deadline of their own, so a
 * looping page could hold a slot until the next restart.
 *
 * Needs Chromium, like the other mcp scan tests.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createScanSlots, opensBrowser } from '../src/scanAdmission'
import { createServer } from '../src/server'

/** The page parses, then its main thread never comes back. */
const HUNG = '<main></main><script>addEventListener("DOMContentLoaded", () => setTimeout(() => { for (;;) {} }, 0))</script>'

const browsers = () =>
  execFileSync('ps', ['-A', '-o', 'ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => Number(l.trim().split(/\s+/)[0]) === process.pid && /chrom|headless_shell/i.test(l)).length

test('remote: a page that never answers is cut off, its slot freed and its browser closed', { timeout: 40_000 }, async () => {
  const slots = createScanSlots({ total: 1, perCaller: 1 })
  const server = createServer({
    remote: true,
    scanPageDeadlineMs: 3000,
    admitToolCall: (call) => (opensBrowser(call) ? slots.acquire() : undefined),
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'scan-deadline-test', version: '0' })
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  try {
    const r: any = await client.callTool({ name: 'check_aria', arguments: { html: HUNG } }, undefined, { timeout: 20_000 })
    assert.equal(r.isError, true)
    assert.equal(r.structuredContent.error.code, 'timeout')
    assert.equal(slots.busy(), null, 'the slot is still held')
    for (let i = 0; i < 25 && browsers(); i++) await new Promise((done) => setTimeout(done, 200))
    assert.equal(browsers(), 0, 'the browser is still running')
  } finally {
    await client.close()
  }
})
