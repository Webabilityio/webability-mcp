/**
 * One scan-history directory can serve several repositories on one runner
 * (DEV-1444). Every record therefore says which repository made it, ids carry
 * that repository so two jobs cannot mint the same id, and `scan_history` only
 * returns the caller's own scans.
 *
 * Rows written before the tagging carry no repo. They cannot be attributed to
 * anyone, so a caller that knows its repository does not see them.
 *
 * Repo slugs here are deliberately neutral (`acme/...`): this file ships in the
 * public mirror, where any `Webabilityio/<repo>` link that is not the mirror
 * itself is a leaked private name (scripts/mirror-scrub.mjs).
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { newScanId, readScanHistory, recordScan, scanLogBranch, scanLogRepo } from '../src/scanLog.ts'

function freshDir(): string {
  return join(mkdtempSync(join(tmpdir(), 'scanlog-repo-')), 'scans')
}

function asRepo<T>(repo: string | undefined, branch: string | undefined, fn: () => T): T {
  const prevRepo = process.env.WEBABILITY_SCAN_REPO
  const prevBranch = process.env.WEBABILITY_SCAN_BRANCH
  const prevGhRepo = process.env.GITHUB_REPOSITORY
  const prevGhRef = process.env.GITHUB_REF_NAME
  delete process.env.GITHUB_REPOSITORY
  delete process.env.GITHUB_REF_NAME
  if (repo) process.env.WEBABILITY_SCAN_REPO = repo
  else delete process.env.WEBABILITY_SCAN_REPO
  if (branch) process.env.WEBABILITY_SCAN_BRANCH = branch
  else delete process.env.WEBABILITY_SCAN_BRANCH
  try {
    return fn()
  } finally {
    for (const [key, value] of [
      ['WEBABILITY_SCAN_REPO', prevRepo],
      ['WEBABILITY_SCAN_BRANCH', prevBranch],
      ['GITHUB_REPOSITORY', prevGhRepo],
      ['GITHUB_REF_NAME', prevGhRef],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function scan(dir: string, target: string): string {
  process.env.WEBABILITY_SCAN_LOG_DIR = dir
  const id = newScanId('scan_page')
  recordScan(
    { id, timestamp: new Date().toISOString(), tool: 'scan_page', target, durationMs: 1, ok: true, summary: 'ok' },
    { content: [{ type: 'text', text: 'body' }] }
  )
  return id
}

test('the GitHub Actions variables supply the repo and branch when nothing else does', () => {
  asRepo(undefined, undefined, () => {
    process.env.GITHUB_REPOSITORY = 'acme/storefront'
    process.env.GITHUB_REF_NAME = 'fix/some-branch'
    try {
      assert.equal(scanLogRepo(), 'acme-storefront')
      assert.equal(scanLogBranch(), 'fix-some-branch')
    } finally {
      delete process.env.GITHUB_REPOSITORY
      delete process.env.GITHUB_REF_NAME
    }
  })
})

test('ids carry the repository, so two repos scanning in the same millisecond cannot collide', () => {
  const dir = freshDir()
  const first = asRepo('acme/storefront', 'main', () => scan(dir, 'https://example.test/same'))
  const second = asRepo('acme/backend', 'main', () => scan(dir, 'https://example.test/same'))
  assert.notEqual(first, second)
  assert.match(first, /acme-storefront-scan_page/)
  assert.match(second, /acme-backend-scan_page/)
})

test('a scan_history call returns only the caller repository scans', () => {
  const dir = freshDir()
  asRepo('acme/storefront', 'main', () => scan(dir, 'https://example.test/widget'))
  asRepo('acme/backend', 'main', () => scan(dir, 'https://example.test/platform'))

  const widget = asRepo('acme/storefront', 'main', () => readScanHistory(20))
  assert.deepEqual(
    widget.map((e) => e.target),
    ['https://example.test/widget']
  )
  assert.deepEqual(
    widget.map((e) => [e.repo, e.branch]),
    [['acme-storefront', 'main']]
  )

  const platform = asRepo('acme/backend', 'main', () => readScanHistory(20))
  assert.deepEqual(
    platform.map((e) => e.target),
    ['https://example.test/platform']
  )
})

test('without a repository the history is the whole directory (a laptop on one repo)', () => {
  const dir = freshDir()
  asRepo('acme/storefront', 'main', () => scan(dir, 'https://example.test/one'))
  asRepo('acme/backend', 'main', () => scan(dir, 'https://example.test/two'))
  const all = asRepo(undefined, undefined, () => readScanHistory(20))
  assert.deepEqual(all.map((e) => e.target).sort(), ['https://example.test/one', 'https://example.test/two'])
})

test('an index made world-readable by an older version is tightened on the next record', { skip: process.platform === 'win32' }, () => {
  const dir = freshDir()
  asRepo('acme/storefront', 'main', () => {
    scan(dir, 'https://example.test/first')
    const indexPath = join(dir, 'index.jsonl')
    chmodSync(indexPath, 0o644)
    scan(dir, 'https://example.test/second')
    assert.equal(statSync(indexPath).mode & 0o777, 0o600)
  })
})

test('an unattributed row from before the tagging is not claimed by any repository', () => {
  const dir = freshDir()
  asRepo('acme/storefront', 'main', () => scan(dir, 'https://example.test/mine'))
  appendFileSync(
    join(dir, 'index.jsonl'),
    JSON.stringify({ id: 'legacy-1', timestamp: new Date().toISOString(), tool: 'scan_page', target: 'https://example.test/legacy', durationMs: 1, ok: true, summary: 'ok' }) + '\n'
  )
  const mine = asRepo('acme/storefront', 'main', () => readScanHistory(20))
  assert.deepEqual(
    mine.map((e) => e.target),
    ['https://example.test/mine']
  )
  // …but it is still on disk, and visible to a caller with no repo of its own.
  assert.match(readFileSync(join(dir, 'index.jsonl'), 'utf8'), /example\.test\/legacy/)
  const unattributed = asRepo(undefined, undefined, () => readScanHistory(20))
  assert.equal(unattributed.length, 2)
})
