/**
 * The tunnel client here must stay byte-identical to the relay's copy.
 *
 * These three files decide what leaves a developer's machine. They live in two
 * repos — the relay on the platform side, the client shipped to customers
 * here — and a silent divergence in `localTargetUrl` or `hasTraversal` is the
 * difference between a scan path and a hole into someone's network.
 *
 * Same approach as authWall: pin the hash, and make a well-meant local edit
 * fail loudly instead of drifting. When you change one side, change both and
 * update the hash in the same commit.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

/** sha256 of each file as it exists in the relay's source tree (tunnel-relay/src). */
const PINNED: Record<string, string> = {
  'client.ts': 'f99cf0c46f0efb38c73cf9f77ddb235e4684262c27e159db96066bda354461eb',
  'localFetch.ts': '7e68ab275206829ca1698c41ba7e68e9dccba4371349c4aaf6d9c877393532f3',
  'requestGuard.ts': '3de48156b41e623ae469a3419fa1cded85233c260074c9e198a0904fbbaf54d3',
}

for (const [name, expected] of Object.entries(PINNED)) {
  test(`tunnel/${name} matches the relay copy`, () => {
    const body = readFileSync(fileURLToPath(new URL(`../src/tunnel/${name}`, import.meta.url)), 'utf8')
    const actual = createHash('sha256').update(body).digest('hex')
    assert.equal(actual, expected, `src/tunnel/${name} has drifted from tunnel-relay/src/${name} in the relay repo. Change both, then update the hash here.`)
  })
}
