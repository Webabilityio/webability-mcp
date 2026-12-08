/**
 * Persistent scan history for the MCP scanner tools.
 *
 * Every scan-shaped tool call (scan_page, flow_scan, scan_html, visual_audit,
 * check_aria) is recorded so you can go back and see what was scanned, when,
 * and what it found:
 *
 *   ~/.webability/scans/index.jsonl       — one line per scan (the ledger)
 *   ~/.webability/scans/<id>.json         — the full tool response
 *
 * Browse it three ways: the `scan_history` MCP tool, `cat`/`jq` on the JSONL,
 * or opening an individual result file.
 *
 * Config:
 *   WEBABILITY_SCAN_LOG_DIR — override the directory
 *   WEBABILITY_SCAN_LOG=off — disable logging entirely
 *   WEBABILITY_SCAN_REPO / WEBABILITY_SCAN_BRANCH — who is scanning; defaults
 *     to GITHUB_REPOSITORY / GITHUB_REF_NAME inside Actions (DEV-1444)
 *
 * On a shared runner one log directory can serve several repositories, so
 * every record says which repository made it and `scan_history` only returns
 * the caller's own scans. Without that, "this page was verified" could not be
 * attributed to the repo (or branch) that verified it.
 *
 * Logging is strictly best-effort: a full disk or read-only home dir must
 * never break a scan. In remote/hosted mode the server may handle untrusted
 * multi-tenant traffic — callers decide whether to enable it there.
 */
import { verifyFixTargetUrl } from './verifyFixArgs.js'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export interface ScanLogEntry {
  id: string
  timestamp: string
  tool: string
  /** Repository that ran the scan (`owner-name/repo-name`), when known. */
  repo?: string
  /** Branch or tag being built, when known. */
  branch?: string
  /** URL / start URL, or a synthetic label like "inline-html (1.2 KB)". */
  target: string
  durationMs: number
  ok: boolean
  /** First human-readable line of the tool response. */
  summary: string
  /** Result filename inside the log dir (absent if the body could not be written). */
  file?: string
}

const MAX_STORED_RESULTS = 500

export function scanLogDir(): string {
  return process.env.WEBABILITY_SCAN_LOG_DIR || join(homedir(), '.webability', 'scans')
}

export function scanLogEnabled(): boolean {
  return process.env.WEBABILITY_SCAN_LOG !== 'off'
}

let counter = 0

/**
 * Who is scanning: `WEBABILITY_SCAN_REPO` / `WEBABILITY_SCAN_BRANCH`, falling
 * back to the GitHub Actions variables. Slugged to `[\w.-]` because the tag
 * becomes part of a filename and of the `scan_history` match.
 */
export function scanLogRepo(): string | undefined {
  const raw = process.env.WEBABILITY_SCAN_REPO || process.env.GITHUB_REPOSITORY
  if (!raw) return undefined
  const slug = raw.trim().toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || undefined
}

export function scanLogBranch(): string | undefined {
  const raw = process.env.WEBABILITY_SCAN_BRANCH || process.env.GITHUB_REF_NAME
  if (!raw) return undefined
  const slug = raw.trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || undefined
}

export function newScanId(tool: string): string {
  counter = (counter + 1) % 1000
  // The repo belongs in the id: two repositories on one runner can start in
  // the same millisecond with a counter at 0, and one body would overwrite the
  // other while both ledger lines pointed at the survivor.
  const repo = scanLogRepo()
  const scoped = repo ? `${repo}-${tool}` : tool
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${scoped}-${counter}`
}

/** Stamps the caller's repo and branch onto an entry when they are known. */
function attributed<T extends { repo?: string; branch?: string }>(entry: T): T {
  const repo = scanLogRepo()
  const branch = scanLogBranch()
  return {
    ...entry,
    ...(repo ? { repo } : {}),
    ...(branch ? { branch } : {}),
  }
}

/** Append one scan to the ledger and store its full response. Never throws. */
export function recordScan(entry: Omit<ScanLogEntry, 'file'>, fullResponse: unknown): void {
  if (!scanLogEnabled()) return
  try {
    const dir = scanLogDir()
    // Owner-only: responses and target URLs (query strings included) live
    // here. chmod too, so a directory an older version made 0755 is tightened.
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
      chmodSync(dir, 0o700)
    } catch {
      // A directory the user can write but does not own: still log.
    }

    const stamped = attributed(entry)
    let file: string | undefined
    try {
      file = `${stamped.id}.json`
      writeFileSync(join(dir, file), JSON.stringify({ ...stamped, response: fullResponse }, null, 2), { mode: 0o600 })
    } catch {
      file = undefined
    }

    const indexPath = join(dir, 'index.jsonl')
    appendFileSync(indexPath, JSON.stringify({ ...stamped, ...(file ? { file } : {}) }) + '\n', { mode: 0o600 })
    try {
      // `mode` on appendFileSync only applies when the file is created, so an
      // index made 0644 by an older version kept every scanned URL readable.
      chmodSync(indexPath, 0o600)
    } catch {
      // A file we can append to but not chmod: still log.
    }
    pruneOldResults(dir)
  } catch {
    // Best-effort by contract.
  }
}

/**
 * Newest-first history, optionally filtered by substring match on target/tool.
 *
 * When the caller's repository is known, only that repository's scans are
 * returned. Rows written before this tagging carry no repo and are therefore
 * skipped — an unattributed row cannot be claimed by anyone.
 */
export function readScanHistory(limit = 20, filter?: string): ScanLogEntry[] {
  try {
    const indexPath = join(scanLogDir(), 'index.jsonl')
    if (!existsSync(indexPath)) return []
    const lines = readFileSync(indexPath, 'utf8').trim().split('\n')
    const entries: ScanLogEntry[] = []
    for (let i = lines.length - 1; i >= 0 && entries.length < limit; i--) {
      try {
        const e = JSON.parse(lines[i]!) as ScanLogEntry
        const askedBy = scanLogRepo()
        if (askedBy && e.repo !== askedBy) continue
        if (filter && !`${e.target} ${e.tool}`.toLowerCase().includes(filter.toLowerCase())) continue
        entries.push(e)
      } catch {
        // Skip corrupt lines.
      }
    }
    return entries
  } catch {
    return []
  }
}

/** Full stored response for one scan id (or null if unknown/pruned). */
export function readScanResult(id: string): unknown | null {
  try {
    // Ids are generated from timestamps + tool names; guard against traversal anyway.
    if (!/^[\w.-]+$/.test(id)) return null
    const path = join(scanLogDir(), `${id}.json`)
    if (!existsSync(path)) return null
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** Keep the ledger forever (it's one line per scan) but cap stored bodies. */
function pruneOldResults(dir: string): void {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort() // ids start with an ISO timestamp, so lexicographic = chronological
    for (let i = 0; i < files.length - MAX_STORED_RESULTS; i++) {
      try {
        unlinkSync(join(dir, files[i]!))
      } catch {
        // Best-effort.
      }
    }
  } catch {
    // Best-effort.
  }
}

/** Human-readable label for what a scan tool was pointed at. */
export function describeScanTarget(tool: string, args: Record<string, unknown> | undefined): string {
  if (!args) return tool
  if (tool === 'verify_fix') return verifyFixTargetUrl(args) ?? tool
  if (typeof args.url === 'string') return args.url
  if (typeof args.startUrl === 'string') {
    const extra = Array.isArray(args.autoNavigate) ? ` (+${args.autoNavigate.length} pages)` : ''
    return args.startUrl + extra
  }
  if (typeof args.html === 'string') return `inline-html (${(args.html.length / 1024).toFixed(1)} KB)`
  return tool
}
