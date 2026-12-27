import './setup.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

test('a call to a production host fails the file, also when the code swallows the error', () => {
  // The runner sets this in its own children, and a nested run then reports nothing.
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined }
  const run = spawnSync(path('../node_modules/.bin/tsx'), ['--test', path('./_swallowedCall.fixture.ts')], { env, encoding: 'utf8' })
  assert.equal(run.status, 1, run.stdout + run.stderr)
  assert.match(run.stdout, /tests tried to connect to production 1 time\(s\): api\.webability\.io/)
})
