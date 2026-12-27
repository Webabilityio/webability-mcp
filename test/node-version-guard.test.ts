/**
 * DEV-2092: jsdom 29 (scan_html, check_aria html mode) pulls an ESM-only dependency that
 * require() loads only on Node ^20.19 / ^22.12; posthog-node needs ^20.20 / >=22.22. On an older
 * Node the server started fine and then crashed inside scan_html with
 * "require() of ES Module ... not supported". The server must refuse to start instead, with one
 * message that names the Node it needs, and package.json engines must say the same range.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { NODE_RANGE, nodeVersionProblem } from '../src/nodeGuard'

test('supported Node versions pass', () => {
  for (const v of ['20.20.0', '20.21.3', '22.22.0', '22.23.2', '24.0.0', '25.1.0']) assert.equal(nodeVersionProblem(v), null, v)
})

test('old Node versions are refused with one message naming the needed version', () => {
  for (const v of ['18.20.4', '20.18.1', '20.19.5', '21.7.3', '22.12.0', '22.21.9']) {
    const msg = nodeVersionProblem(v)
    assert.ok(msg, v)
    assert.match(msg!, new RegExp(`Node ${v.replace(/\./g, '\\.')}`))
    assert.match(msg!, /20\.20\.0/)
    assert.match(msg!, /22\.22\.0/)
  }
})

// jsdom is a runtime dependency of mcp only; in @webability/core it is a devDependency (tests),
// so core's engines stay as they are.
test('mcp package.json engines match the runtime check', () => {
  const mcp = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(mcp.engines.node, NODE_RANGE)
  assert.ok(mcp.dependencies.jsdom, 'jsdom is an mcp runtime dependency')
})

test('every server entry loads the guard before anything else', () => {
  for (const f of ['index.ts', 'http.ts']) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
    const firstImport = src.split('\n').find((l) => /^import\s/.test(l))
    assert.equal(firstImport, "import './nodeCheck.js'", f)
  }
})
