/**
 * What the shipped tunnel client does with a request from the relay, against a
 * real dev server and a stub relay on loopback.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'

import { WebSocketServer } from 'ws'

import { openTunnel } from '../src/tunnel/client'
import { serveLocalRequest } from '../src/tunnel/localFetch'

const cleanup: Array<() => void> = []
after(() => cleanup.forEach((fn) => fn()))

async function devServer(host: string): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = []
  const server = createServer((req, res) => {
    seen.push(req.url ?? '')
    res.end('dev server')
  })
  cleanup.push(() => server.close())
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, host, () => resolve()))
  return { port: (server.address() as AddressInfo).port, seen }
}

test('a dev server bound to ::1 alone is reached', async (t) => {
  let dev: { port: number; seen: string[] }
  try {
    dev = await devServer('::1')
  } catch (err) {
    t.skip(`this host has no IPv6 loopback: ${(err as Error).message}`)
    return
  }
  const { port, seen } = dev
  const result = await serveLocalRequest(port, { path: '/page' })
  assert.ok('status' in result, JSON.stringify(result))
  assert.equal(result.status, 200)
  assert.deepEqual(seen, ['/page'])
})

test('a query holding "..", a percent sign or a backslash is forwarded verbatim', async () => {
  const { port, seen } = await devServer('127.0.0.1')
  const paths = ['/search?q=a..b', '/s?q=100%25', '/s?q=50%25+off', '/files?p=C%3A%5Csrc', '/s?p=/src/../lib/x']
  for (const path of paths) {
    const result = await serveLocalRequest(port, { path })
    assert.ok('status' in result, `${path}: ${JSON.stringify(result)}`)
  }
  assert.deepEqual(seen, paths)
})

test('a path that traverses is still refused, query or not', async () => {
  const { port, seen } = await devServer('127.0.0.1')
  for (const path of ['/a/../b', '/..%2fsecret', '/%252e%252e/secret?q=1', '/a%5Cb?x=1']) {
    const result = await serveLocalRequest(port, { path })
    assert.ok('error' in result, `${path} was forwarded`)
  }
  assert.deepEqual(seen, [])
})

test('a traversal split by characters the URL parser deletes is refused', async () => {
  const { port, seen } = await devServer('127.0.0.1')
  for (const gap of ['\t', '\r', '\n']) {
    const path = `/.${gap}.%2f.${gap}.%2fsecret`
    const result = await serveLocalRequest(port, { path })
    assert.ok('error' in result, `${JSON.stringify(path)} was forwarded`)
  }
  assert.deepEqual(seen, [])
})

async function stubRelay(onRegister: (socket: import('ws').WebSocket) => void): Promise<string> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  cleanup.push(() => wss.close())
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  wss.on('connection', (socket) => socket.once('message', () => onRegister(socket)))
  return `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`
}

test('a JSON null frame from the relay does not crash the client', async () => {
  const failures: unknown[] = []
  const onFailure = (err: unknown) => failures.push(err)
  process.on('uncaughtException', onFailure)
  process.on('unhandledRejection', onFailure)
  try {
    const relayUrl = await stubRelay((socket) => {
      socket.send('null')
      socket.send(JSON.stringify({ type: 'registered', url: 'http://127.0.0.1/t/stub/', secret: 's', secretHeader: 'x' }))
    })
    const tunnel = await openTunnel({ relayUrl, token: 'test-token', port: 5173 })
    tunnel.close()
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(failures, [])
  } finally {
    process.off('uncaughtException', onFailure)
    process.off('unhandledRejection', onFailure)
  }
})

test('a handshake the relay gave up on does not blame the token or the tunnel', async () => {
  for (const [code, expected] of [
    [4408, /idle handshake/],
    [4429, /too many handshakes from your network/],
  ] as const) {
    const relayUrl = await stubRelay((socket) => socket.close(code))
    await assert.rejects(openTunnel({ relayUrl, token: 'test-token', port: 5173 }), expected)
  }
})
