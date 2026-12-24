/**
 * `.webability-mcp.json`: findings a team has decided not to act on, kept in
 * the repo so the decision and its reason are reviewed like code.
 *
 *   { "suppress": [ { "rule": "color-contrast", "selector": ".legacy-badge", "url": "/pricing*", "reason": "Rebrand lands in Q1" } ] }
 *
 * Local (stdio) installs only: the hosted server has no repo to read and never
 * opens a file. A suppressed finding leaves `issues[]` but is always counted in
 * `suppressed`, and an entry that cannot be used is named, never skipped
 * quietly: a typo must not widen what is hidden.
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const SUPPRESSION_FILENAME = '.webability-mcp.json'
const MAX_BYTES = 256_000
const KEYS = new Set(['rule', 'selector', 'url', 'reason'])

export interface Suppression {
  rule: string
  /** The element itself, or any element that contains it. */
  selector?: string
  /** Page path or full URL; `*` matches anything. */
  url?: string
  reason: string
}

export interface Suppressions {
  file: string
  entries: Suppression[]
  /** Entries (or the whole file) that could not be used, in plain words. */
  problems: string[]
}

function readEntry(raw: unknown, n: number): Suppression | string {
  const at = `entry ${n + 1}`
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `${at} is not an object`
  const e = raw as Record<string, unknown>
  const unknown = Object.keys(e).filter((k) => !KEYS.has(k))
  if (unknown.length) return `${at} has unknown key(s) ${unknown.join(', ')}; use rule, selector, url, reason`
  for (const k of ['rule', 'reason']) if (typeof e[k] !== 'string' || !(e[k] as string).trim()) return `${at} needs a "${k}"`
  for (const k of ['selector', 'url']) if (e[k] !== undefined && (typeof e[k] !== 'string' || !(e[k] as string).trim())) return `${at} has an empty "${k}"`
  return e as unknown as Suppression
}

/** Undefined when the folder has no file. Never throws: a broken file hides nothing and says so. */
export function loadSuppressions(dir: string): Suppressions | undefined {
  const file = join(dir, SUPPRESSION_FILENAME)
  const broken = (why: string): Suppressions => ({ file, entries: [], problems: [why] })
  let text: string
  try {
    if (statSync(file).size > MAX_BYTES) return broken(`the file is over ${MAX_BYTES} bytes`)
    text = readFileSync(file, 'utf8')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? undefined : broken(`the file could not be read (${code ?? 'unknown error'})`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return broken('the file is not valid JSON')
  }
  const list = (parsed as { suppress?: unknown } | null)?.suppress
  if (!Array.isArray(list)) return broken('the file needs a "suppress" array')
  const read = list.map(readEntry)
  return {
    file,
    entries: read.filter((e): e is Suppression => typeof e !== 'string'),
    problems: read.filter((e): e is string => typeof e === 'string'),
  }
}

/** `*` is the only special character. Matched against the path and the full URL, without query or hash. */
export function urlMatches(pattern: string, url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
  return re.test(u.pathname) || re.test(u.origin + u.pathname)
}

/** `within`: which of `entries[]` have a selector that holds this element (read in the page). */
export function findSuppression(entries: readonly Suppression[], issue: { type?: string; rules?: string[] }, url: string, within: readonly number[]): Suppression | undefined {
  return entries.find(
    (e, n) =>
      (e.rule === issue.type || (issue.rules ?? []).includes(e.rule)) &&
      (e.url === undefined || urlMatches(e.url, url)) &&
      (e.selector === undefined || within.includes(n)),
  )
}

export interface SuppressedReport {
  file: string
  total: number
  /** One row per entry that hid something. */
  entries: { rule: string; reason: string; count: number }[]
  /** Entries for a scanned page that hid nothing: already fixed, or the rule id is wrong. */
  unused?: { rule: string; selector?: string }[]
  problems?: string[]
}

export function suppressedReport(s: Suppressions, hidden: readonly Suppression[], urls: readonly string[], badSelectors: readonly string[] = []): SuppressedReport {
  const counts = new Map<Suppression, number>()
  for (const e of hidden) counts.set(e, (counts.get(e) ?? 0) + 1)
  const unused = s.entries.filter((e) => !counts.has(e) && !badSelectors.includes(e.selector ?? '') && (e.url === undefined || urls.some((u) => urlMatches(e.url!, u))))
  const problems = [...s.problems, ...badSelectors.map((sel) => `"${sel}" is not a valid selector`)]
  return {
    file: s.file,
    total: hidden.length,
    entries: [...counts].map(([e, count]) => ({ rule: e.rule, reason: e.reason, count })),
    ...(unused.length ? { unused: unused.map((e) => ({ rule: e.rule, ...(e.selector ? { selector: e.selector } : {}) })) } : {}),
    ...(problems.length ? { problems } : {}),
  }
}

/** Said beside the counts, so a shorter list never reads as a cleaner page. */
export function suppressedNote(r: SuppressedReport | undefined): string {
  if (!r) return ''
  const hidden = r.total ? ` ${r.total} more ${r.total === 1 ? 'issue is' : 'issues are'} suppressed by ${SUPPRESSION_FILENAME} and not counted here; see \`suppressed\`.` : ''
  const bad = r.problems?.length ? ` ${SUPPRESSION_FILENAME} has entries that were ignored: ${r.problems.join('; ')}.` : ''
  const unused = r.unused?.length ? ` ${r.unused.length} ${r.unused.length === 1 ? 'entry' : 'entries'} in ${SUPPRESSION_FILENAME} matched nothing on the pages scanned; \`rule\` must be the issue's \`type\`.` : ''
  return hidden + unused + bad
}
