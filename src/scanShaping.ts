/**
 * Response shaping for scan_page / flow_scan / diff_scan (wave 4).
 *
 * 1. mergeSameElement — two engines (WebAbility, axe-core)
 *    report the same "no accessible name" problem on one element under
 *    different rule ids and criteria. demo.vercel.store's search input came
 *    back as wa-missing_label (1.3.1 serious, add aria-label) AND
 *    h91_inputtext_name (4.1.2 moderate, suggest): one fix, two issues. The
 *    merge keeps the richest fix and the higher severity, unions the criteria,
 *    and lists every rule id in `rules[]` and the folded finding ids in
 *    `alsoReportedAs[]`. Idempotent, so it can run on archived scans too.
 *
 * 2. collapseRepeats — vite.dev/guide/ returned 36 new_window_link entries
 *    with the same fix out of 64, and the 50 cap cut the list. A rule that
 *    repeats >= 4 times with the same fix op + attribute becomes one entry
 *    with `count`, up to 10 example selectors, and a hint to list them all.
 *
 * 3. truncationNote — the hosted server keeps no scan history, so its note
 *    must point at the narrowing controls, never at scan_history.
 */
import { IMPACT_RANK as RANK, type IssueRow, type OutputControls } from './outputControls.js'

/** Rule ids that all mean "this element has no accessible name", across engines. */
const NAME_RULES = new Set([
  // form controls
  // f68 / h37 / h91_*_name are legacy HTML_CodeSniffer types (engine removed);
  // kept so archived scans still merge and diff_scan baselines still line up.
  'missing_label', 'label', 'select-name', 'aria-input-field-name', 'f68',
  // links
  'empty_link', 'link-name',
  // images
  'missing_alt', 'image-alt', 'h37',
  // buttons and named graphics — svg_missing_name reports the enclosing
  // control's selector when the svg sits in one, so an icon button came back
  // as svg_missing_name AND unlabeled_button (allbirds.com, MCP dogfood
  // 2026-10-03): one missing name, one fix.
  'unlabeled_button', 'button-name', 'input-button-name', 'svg_missing_name', 'svg-img-alt', 'role-img-alt',
])
const isNameRule = (type: string | undefined) => !!type && (NAME_RULES.has(type) || /^h91_[a-z0-9]+_name$/.test(type))

/**
 * Match key for a finding in the accessible-name family: one key per element,
 * whichever engine reported it and whether or not it was merged. diff_scan
 * uses it so a merged baseline and a partly fixed current scan line up.
 */
export function nameFamilyKey(i: { type?: string; rules?: string[]; selector?: string }): string | undefined {
  if (!i.selector) return undefined
  if (!isNameRule(i.type) && !(i.rules ?? []).some(isNameRule)) return undefined
  return `name|${i.selector}`
}

// Ids a framework mints per load (Google Sign-In `gsi_<n>_<n>`, Radix /
// Headless UI / MUI counters, React `:r1:`), wildcarded so the same element on
// two loads has one key.
const GENERATED_ID = /(#|\bid=["']?)(?:gsi|radix|headlessui|mui|react-aria|rc|chakra|mantine|downshift|floating-ui)[_-][^\s.>#\[\]:"']*|#[^\s.>#\[]*\d{3,}[^\s.>#\[]*|:r[0-9a-z]+:/g

/**
 * Match key for one finding across two scans (diff_scan, scan_page `recheck`).
 *
 * WebAbility/axe ids are `<engine>-<rule>-<selector hash>` and stable. Two
 * things make an id useless as a key: legacy htmlcs / deep ids carry the
 * result INDEX, which shifts when any earlier finding changes, and any
 * engine's hash covers the selector, which changes every load when it holds a
 * generated id. Both fall back to engine|rule|criterion|selector.
 *
 * Accessible-name findings are merged across engines, and the merged id is
 * whichever engine had the richest fix, so those are keyed by element.
 */
export function findingKey(i: IssueRow): string {
  const nameKey = nameFamilyKey(i)
  if (nameKey) return nameKey.replace(GENERATED_ID, '#*')
  const id = String(i.id ?? '')
  const sel = String(i.selector ?? '')
  const stable = sel.replace(GENERATED_ID, '#*')
  return /^(htmlcs|deep)-\d+-/.test(id) || stable !== sel ? `${id.split('-')[0]}|${i.type}|${i.wcag}|${stable}` : id
}

/** Findings per key; two equivalent elements share one key, so this is a multiset. */
export function countFindings(list: readonly IssueRow[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const i of list) m.set(findingKey(i), (m.get(findingKey(i)) ?? 0) + 1)
  return m
}

/** Use up one finding with this key; false when none is left. */
export function takeFinding(m: Map<string, number>, key: string): boolean {
  const n = m.get(key) ?? 0
  if (n > 0) m.set(key, n - 1)
  return n > 0
}

export type Shaped = IssueRow & {
  rules?: string[]
  alsoReportedAs?: string[]
  count?: number
  examples?: string[]
  expand?: string
}

/** 0 no fix, 1 suggest only, 2 a concrete op, +1 when the value is known. */
function fixRichness(i: IssueRow): number {
  const op = i.fix?.op
  if (!op) return 0
  const base = op === 'suggest' ? 1 : 2
  const v = i.fix?.value
  return base + (v !== undefined && v !== null && String(v) !== '' ? 1 : 0)
}

function compareCriteria(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let k = 0; k < Math.max(pa.length, pb.length); k++) {
    const d = (pa[k] ?? 0) - (pb[k] ?? 0)
    if (d !== 0 && !Number.isNaN(d)) return d
  }
  return a.localeCompare(b)
}

const unique = <T>(xs: T[]) => [...new Set(xs)]

/** Per-URL message map across merged findings, only when the messages differ. On one page the first finding speaks, so pass the primary first. */
function perPageMessages<T extends Shaped>(list: readonly T[]): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const x of list) {
    for (const url of x.foundOn ?? []) {
      const m = x.messageByPage?.[url] ?? x.message
      if (m !== undefined) out[url] ??= m
    }
    for (const [url, m] of Object.entries(x.messageByPage ?? {})) out[url] ??= m
  }
  return new Set(Object.values(out)).size > 1 ? out : undefined
}

/**
 * Merge findings on the same element that are the same accessible-name
 * problem. Findings outside the family, and family members alone on their
 * element, pass through unchanged. Order follows each group's first member.
 */
export function mergeSameElement<T extends Shaped>(list: readonly T[]): T[] {
  const groups = new Map<string, T[]>()
  for (const i of list) {
    if (!isNameRule(i.type) || !i.selector) continue
    const g = groups.get(i.selector)
    if (g) g.push(i)
    else groups.set(i.selector, [i])
  }
  const out: T[] = []
  const emitted = new Set<string>()
  for (const i of list) {
    const g = isNameRule(i.type) && i.selector ? groups.get(i.selector) : undefined
    // Two findings of ONE rule on a shared (non-unique) selector are two
    // elements, not one problem — merge only when every rule id in the group
    // appears exactly once.
    if (!g || g.length < 2 || new Set(g.map((x) => x.type)).size !== g.length) {
      out.push(i)
      continue
    }
    if (emitted.has(i.selector!)) continue
    emitted.add(i.selector!)
    // Richest fix first; on a tie the higher severity; then input order.
    const primary = [...g].sort((a, b) => fixRichness(b) - fixRichness(a) || (RANK[b.impact ?? ''] ?? 0) - (RANK[a.impact ?? ''] ?? 0))[0]!
    const others = g.filter((x) => x !== primary)
    const impact = g.reduce((best, x) => ((RANK[x.impact ?? ''] ?? 0) > (RANK[best] ?? 0) ? x.impact! : best), primary.impact ?? '')
    const wcag = unique(g.flatMap((x) => String(x.wcag ?? '').split(/[,\s]+/).filter(Boolean))).sort(compareCriteria).join(',')
    const rules = unique([...(primary.rules ?? [String(primary.type)]), ...others.flatMap((x) => x.rules ?? [String(x.type)])])
    const alsoReportedAs = unique([...(primary.alsoReportedAs ?? []), ...others.flatMap((x) => [...(x.id ? [x.id] : []), ...(x.alsoReportedAs ?? [])])])
    const foundOn = g.some((x) => x.foundOn) ? unique(g.flatMap((x) => x.foundOn ?? [])) : undefined
    const messageByPage = perPageMessages([primary, ...others])
    out.push({ ...primary, impact, wcag, rules, alsoReportedAs, ...(foundOn ? { foundOn } : {}), ...(messageByPage ? { messageByPage } : {}) })
  }
  return out
}

/** Severity counts for a (merged) result — the summary must match the list. */
export function recountSummary(issues: readonly Shaped[]) {
  const s = { total: 0, critical: 0, serious: 0, moderate: 0, minor: 0 }
  for (const i of issues) {
    const n = i.count ?? 1
    s.total += n
    if (i.impact === 'critical' || i.impact === 'serious' || i.impact === 'moderate' || i.impact === 'minor') s[i.impact] += n
  }
  return s
}

const COLLAPSE_MIN = 4
const COLLAPSE_EXAMPLES = 10

/**
 * Collapse a rule that repeats >= COLLAPSE_MIN times with the same fix op +
 * attribute into one entry. Skipped for a rule the caller named in rules[] —
 * that is how the caller asks for every instance.
 */
export function collapseRepeats<T extends Shaped>(list: readonly T[], controls: OutputControls): { list: T[]; collapsedGroups: number } {
  // The gates are part of the key: one entry must not lend its "do not
  // propose" (or its lack of one) to elements that differ.
  const keyOf = (i: T) =>
    [i.type, i.fix?.op, i.fix?.attribute, i.unmappable, i.reproductionStatus, i.falsePositiveLikelihood, i.autoRemediated, i.doNotPropose].map((v) => v ?? '').join('\u0000')
  const members = new Map<string, T[]>()
  for (const i of list) {
    const k = keyOf(i)
    const m = members.get(k)
    if (m) m.push(i)
    else members.set(k, [i])
  }
  const out: T[] = []
  const done = new Set<string>()
  let collapsedGroups = 0
  for (const i of list) {
    const k = keyOf(i)
    const m = members.get(k)!
    const type = String(i.type ?? '')
    // Never collapse: a rule the caller named (directly or through a merged
    // rules[] entry), or a visual-tier finding — each carries its own
    // measured value (contrast ratio, colours) that a summary entry would hide.
    const named = controls.rules && (controls.rules.has(type) || (i.rules ?? []).some((r) => controls.rules!.has(r)))
    if (m.length < COLLAPSE_MIN || !type || named || i.fixability === 'visual') {
      out.push(i)
      continue
    }
    if (done.has(k)) continue
    done.add(k)
    collapsedGroups++
    const count = m.reduce((n, x) => n + (x.count ?? 1), 0)
    const examples = unique(m.flatMap((x) => x.examples ?? (x.selector ? [x.selector] : []))).slice(0, COLLAPSE_EXAMPLES)
    const foundOn = m.some((x) => x.foundOn) ? unique(m.flatMap((x) => x.foundOn ?? [])) : undefined
    const messageByPage = perPageMessages(m)
    // One entry speaks for every member, so it may only carry a value and a
    // tier they all share. Per-element values (labels, alt text) differ.
    const values = new Set(m.map((x) => String(x.fix?.value ?? '')))
    const tiers = new Set(m.map((x) => x.fixability))
    const sameValue = values.size === 1
    const fix = i.fix && !sameValue ? (({ value: _v, ...rest }) => rest)(i.fix) : i.fix
    const fixability = sameValue && tiers.size === 1 ? i.fixability : i.fixability === undefined ? undefined : 'contextual'
    out.push({
      ...i,
      count,
      examples,
      ...(fix ? { fix } : {}),
      ...(fixability !== undefined ? { fixability } : {}),
      expand: sameValue
        ? `${count} elements share this rule and fix; ${examples.length} shown. Pass rules: ["${type}"] to list every one.`
        : `${count} elements share this rule and fix op, but the value differs per element; ${examples.length} shown. Pass rules: ["${type}"] to get each element's own value.`,
      ...(foundOn ? { foundOn } : {}),
      ...(messageByPage ? { messageByPage } : {}),
    })
  }
  return { list: out, collapsedGroups }
}

export function truncationNote(o: { remote: boolean; cap: number; returned: number; total: number; stratified: boolean }): string {
  const head =
    ` NOTE: each list is capped at ${o.cap} entries, highest severity first (criticals are never dropped${o.stratified ? '; every issue type keeps at least one entry' : ''})` +
    ` — showing ${o.returned}/${o.total} issue entries.`
  return o.remote
    ? head + ' To see the rest, narrow the scan: minImpact (e.g. "serious"), rules [...] or wcag [...], rootSelector for one region of the page, and format: "compact" for fewer tokens per finding. For a full report of the whole site, use start_audit.'
    : head + ' Retrieve the FULL untruncated set via `scan_history` (pass this scan\'s id), or narrow with minImpact / rules / wcag / rootSelector, or use format: "compact".'
}

const onlyParsing = (wcag: string | undefined) => {
  const c = String(wcag ?? '').split(/[,\s]+/).filter(Boolean)
  return c.length > 0 && c.every((x) => x === '4.1.1')
}

/**
 * Drop findings whose only criterion is 4.1.1 (duplicate_id, legacy
 * HTML_CodeSniffer f77 in archived scans, axe duplicate-id / duplicate-id-active). WCAG 4.1.1 Parsing is obsolete
 * in WCAG 2.2 and always satisfied for HTML; a duplicate id only harms users
 * when a label/aria reference resolves to the wrong element, and those cases
 * are reported under 1.3.1 / 4.1.2. axe duplicate-id-aria is tagged 4.1.2 and
 * stays an issue.
 */
export function dropObsoleteParsing<T extends Shaped>(issues: readonly T[]): { issues: T[]; dropped: number } {
  const keep = issues.filter((i) => !onlyParsing(i.wcag))
  return { issues: keep, dropped: issues.length - keep.length }
}

export type SeveritySummary = ReturnType<typeof recountSummary>

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The widget view a scan measured (core's EngineWidgetView, structurally). */
export interface WidgetViewNoteInput {
  view: 'source' | 'applied' | 'unknown'
  mode: 'blocked' | 'applied' | 'none'
  blocked: number
  handshake?: 'applied' | 'timeout'
  visitorVerified: boolean
}

/**
 * One line naming which DOM was measured. A page that embeds our own widget
 * exists in two states — the site's markup and the visitor's patched view —
 * and a caller that does not know which one it got can report a difference
 * that is only our own widget. 'unknown' is never softened into 'source':
 * the scan could not establish it, so the reply says so.
 */
export function widgetViewNote(w: WidgetViewNoteInput): string {
  if (w.mode === 'none') return ''
  // 'applied' is only ever set together with visitorVerified (run.ts sets both
  // from the same handshake), so an unverified 'applied' is a contradiction:
  // it falls through to UNKNOWN rather than claiming a view nobody confirmed.
  if (w.view === 'applied' && w.visitorVerified) {
    return " DOM measured: the visitor's view — our own widget finished applying before the scan."
  }
  if (w.view === 'source') {
    return ` DOM measured: the site's own markup — our own widget was blocked (${plural(w.blocked, 'request', 'requests')} refused).`
  }
  return (
    ' DOM measured: UNKNOWN — our own widget could be neither blocked nor confirmed as applied, so findings here may mix' +
    ' the site\'s markup with our widget\'s patches. Do not compare them with a source-view scan.'
  )
}

/** scan() lists its warnings at the top; the engine (scan_page, diff_scan) keeps them in its stats. */
interface WithWarnings {
  engineWarnings?: string[]
  stats?: { deterministic: { engineWarnings: string[] } }
}
const warningsOf = (result: WithWarnings): string[] => result.engineWarnings ?? result.stats?.deterministic.engineWarnings ?? []

/** A rootSelector that matched nothing left nothing to scan: the message, or null. */
export function rootMissNote(result: WithWarnings, rootSelector: string | undefined, url: string): string | null {
  const miss = warningsOf(result).find((w) => w.startsWith('scope:root-miss') || w.startsWith('scope:invalid-selector'))
  if (!miss) return null
  const why = miss.startsWith('scope:root-miss') ? `matches no element at ${url}` : 'is not a valid CSS selector'
  return `NOT SCANNED: rootSelector \`${rootSelector}\` ${why}, so nothing was checked. This is NOT a clean result. Correct the selector, or leave it out to scan the whole page.`
}

/** What the engine could not check. `tooling:` is about our own scripts and is in internal_bugs; frames are in skippedFrames. */
export function coverageGaps(result: WithWarnings): string[] {
  return warningsOf(result).filter((w) => !w.startsWith('tooling:') && skippedFrames([w]).length === 0)
}

const GAPS_SHOWN = 3
export function coverageGapsNote(gaps: string[]): string {
  if (gaps.length === 0) return ''
  const more = gaps.length > GAPS_SHOWN ? ` (${gaps.length - GAPS_SHOWN} more in engineWarnings)` : ''
  return ` This page may not have been fully checked: ${gaps.slice(0, GAPS_SHOWN).join('; ')}${more}.`
}

/**
 * Judge state and dropped undecided findings. With the judge off, a finding
 * that got no verdict is dropped from issues[], so a page can show 0 issues
 * and still have open questions. Say the judge state and how many stayed
 * unsettled, so "0 issues" is never read as a clean page.
 */
export function judgeUnsettledNote(judge: 'on' | 'off', unsettled?: { count: number; wcag: string[] }): string {
  const count = unsettled?.count ?? 0
  const wcag = unsettled?.wcag ?? []
  const head = `AI judge: ${judge}. `
  if (count === 0) return head + '0 findings stayed unsettled.'
  const criteria = wcag.length ? ` (WCAG ${wcag.join(', ')})` : ''
  return head + `${plural(count, 'finding', 'findings')} stayed unsettled${criteria}: no verdict was reached, so their absence from issues[] is not a pass.`
}

/**
 * The lead sentence of a scan_page response. Persona round 4: 24/80 runs read
 * "Found 67 issue(s) … issues[] has 34 entries for 67 issue(s)" as two
 * competing counts, and 21/80 saw a page-wide "Found 67" above a filtered
 * list of 1. One number is the issue count (one per affected element and
 * problem); entries are only how the list groups them. With filters active
 * (`page` set) the filtered set leads and the page-wide total is a secondary
 * clause.
 */
export function scanHeadline(o: {
  url: string
  /** Severity counts of the set being returned (the filtered set when filters are on). */
  shown: SeveritySummary
  /** Page-wide counts — set only when filters narrowed the result. */
  page?: SeveritySummary
  /** Filter description, e.g. "rules=[missing_alt]". */
  filters?: string
  issueEntries: number
  collapsedGroups: number
}): string {
  const s = o.shown
  const matching = o.page ? ` matching the filters${o.filters ? ` (${o.filters})` : ''}` : ''
  let text =
    `Found ${plural(s.total, 'high-confidence issue', 'high-confidence issues')}${matching} on ${o.url}: ` +
    `${s.critical} critical, ${s.serious} serious, ${s.moderate} moderate, ${s.minor} minor.`
  if (o.page) {
    text +=
      ` Whole page, before filters: ${plural(o.page.total, 'issue', 'issues')} — that is the total to report.` +
      ' `summary` counts the filtered set; `pageSummary` counts the whole page.'
  } else {
    text += ` Total to report: ${plural(s.total, 'issue', 'issues')} (one per affected element and problem).`
  }
  const issuesGrouped = o.issueEntries < s.total
  if (o.collapsedGroups > 0 && issuesGrouped) {
    const parts: string[] = []
    if (issuesGrouped) parts.push(`the ${plural(s.total, 'issue is', 'issues are')} grouped into ${o.issueEntries} entries in issues[]`)
    const joined = parts.join('; ')
    text +=
      ` Listing: ${joined} — ${o.collapsedGroups} rule(s) repeat with the same fix and are listed once with \`count\`.` +
      ' Pass rules: ["<rule id>"] to list every element of a rule.'
  }
  return text
}

/** The embedded frames the scan could not check, one sentence each, from the engine's warnings. */
export function skippedFrames(warnings: readonly string[] | undefined): string[] {
  return (warnings ?? []).flatMap((w) => /^axe:frames?-skipped: (.+)$/s.exec(w)?.[1] ?? [])
}

/** Goes beside the counts: a page with an unchecked frame is not a clean page. */
export function skippedFramesNote(skipped: readonly string[], where = ''): string {
  if (skipped.length === 0) return ''
  const more = skipped.length > 3 ? `; and ${skipped.length - 3} more` : ''
  return ` NOT FULLY CHECKED${where}: ${skipped.slice(0, 3).join('; ')}${more}. Problems inside may be missing here. Scan again, or scan the frame's own URL.`
}
