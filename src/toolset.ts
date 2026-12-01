/**
 * Scoped tool surfaces (DEV-1599).
 *
 * Every connection used to get all 22 tool descriptions. That is the wrong
 * prior for a small model, and the descriptions are paid for on every request:
 * an agent asked to scan one page does not need `create_upgrade_link`, and an
 * anonymous session does not need `start_audit` until it signs in.
 *
 * A toolset is a NAMED SUBSET, chosen by the caller, that the server omits from
 * `tools/list` — the way Sentry hides the discovery tools its scoped URL no
 * longer needs. It is a surface declaration, not a permission: it cannot grant
 * anything the transport or the account would refuse, and README says so.
 *
 * Scope of the mechanism: presets only, no arbitrary lists. A preset is
 * reviewable and has a test that names every tool in it; `--tools
 * scan_page,check_aria` would be a second syntax to validate for no user.
 */
export const TOOLSET_NAMES = ['all', 'scan', 'fix', 'audit', 'setup'] as const
export type ToolsetName = (typeof TOOLSET_NAMES)[number]

/**
 * The meta tools every preset keeps. An agent in a scoped surface still has to
 * look up a rule and report a bad result; hiding these would be the kind of
 * saving that costs a turn later.
 */
const ALWAYS: readonly string[] = ['search_docs', 'submit_feedback']

const SCAN_TOOLS: readonly string[] = ['scan_page', 'flow_scan', 'scan_html', 'diff_scan', 'get_rules', 'check_color_contrast', 'check_aria']

export interface Toolset {
  /** One line for `instructions`, in the reader's words. */
  summary: string
  /**
   * The tool to call first. `info.ts` publishes it, so a preset whose entry is
   * not in its own tool list fails `test/toolset.test.ts`.
   */
  entry: string
  tools: readonly string[]
}

/**
 * Each preset must be able to finish the job it names without a tool it hides.
 * `fix` therefore keeps the scan tools (find the issue, re-scan to verify) but
 * drops `flow_scan`: a fix loop is about one page at a time.
 */
export const TOOLSETS: Record<Exclude<ToolsetName, 'all'>, Toolset> = {
  scan: {
    summary: 'scan a page or a journey and read the findings',
    entry: 'scan_page',
    tools: [...SCAN_TOOLS, ...ALWAYS],
  },
  fix: {
    summary: 'find a violation, generate a fix, edit the source, re-scan to verify',
    entry: 'scan_page',
    // find_source is the local source route webability-fix names; it is
    // dropped on hosted, where the fix record carries the file instead.
    tools: ['scan_page', 'scan_html', 'detect_framework', 'generate_ai_fix', 'verify_fix', 'diff_scan', 'get_rules', 'check_color_contrast', 'check_aria', 'find_source', ...ALWAYS],
  },
  audit: {
    summary: 'scan, run the visual and full-site audits, and poll them',
    entry: 'scan_page',
    // generate_report_pdf and scan_history are the two local-only steps the
    // webability-audit skill names; a scoped audit must not hide them.
    tools: ['scan_page', 'flow_scan', 'scan_html', 'diff_scan', 'visual_audit', 'start_audit', 'get_audit', 'get_rules', 'check_color_contrast', 'check_aria', 'generate_report_pdf', 'scan_history', ...ALWAYS],
  },
  setup: {
    summary: 'add a site, print the widget snippet, manage the account',
    entry: 'add_site',
    // webability-setup scans its own site with the widget applied and reads
    // the framework before writing the snippet, so both stay.
    tools: ['add_site', 'list_sites', 'get_install_snippet', 'create_upgrade_link', 'check_color_contrast', 'scan_page', 'detect_framework', ...ALWAYS],
  },
}

/** The env var a stdio client can set to narrow its own session. */
export const TOOLSET_ENV = 'WEBABILITY_MCP_TOOLSET'
/** The hosted query parameter that does the same: `/mcp?tools=scan`. */
export const TOOLSET_PARAM = 'tools'

export interface ResolvedToolset {
  name: ToolsetName
  /** null = every tool this transport offers. */
  tools: ReadonlySet<string> | null
}

export type ToolsetChoice = ResolvedToolset | { error: string }

/** Presets accepted by `mcp install --tools`, for the CLI's own error text. */
export const TOOLSET_LIST = TOOLSET_NAMES.join(', ')

/**
 * Resolve a caller's request. `undefined` and `all` both mean every tool the
 * transport has (the hosted server already drops its local-file tools).
 */
export function parseToolset(raw: unknown): ToolsetChoice {
  if (raw === undefined || raw === null || raw === '') return { name: 'all', tools: null }
  if (typeof raw !== 'string') return { error: `${TOOLSET_PARAM} must be one of: ${TOOLSET_LIST}` }
  const name = raw.trim().toLowerCase() as ToolsetName
  if (!TOOLSET_NAMES.includes(name)) {
    return { error: `Unknown toolset "${raw.trim()}". Use one of: ${TOOLSET_LIST}.` }
  }
  if (name === 'all') return { name, tools: null }
  return { name, tools: new Set(TOOLSETS[name].tools) }
}

/** True when the surface keeps this tool. Null (all) keeps everything. */
export function toolsetAllows(choice: ResolvedToolset, tool: string): boolean {
  return choice.tools === null || choice.tools.has(tool)
}

/** Tools this surface omits, so `instructions` can name the count, not the list. */
export function toolsetHiddenCount(choice: ResolvedToolset, listed: readonly string[]): number {
  return listed.filter((t) => !toolsetAllows(choice, t)).length
}

/**
 * The line `instructions` adds when a scope is active. It names the preset,
 * the size of the surface, and the exact switch back — the caller chose this,
 * so a missing tool must never read as "that feature does not exist".
 */
export function toolsetNote(choice: ResolvedToolset, hidden: number, remote: boolean): string {
  if (choice.name === 'all') return ''
  const how = remote
    ? `Reconnect to /mcp?${TOOLSET_PARAM}=all to get every tool.`
    : `Set ${TOOLSET_ENV}=all (or unset it) and reconnect to get every tool.`
  return `This session's surface is the \`${choice.name}\` toolset — ${choice.tools!.size} tools, for ${TOOLSETS[choice.name as Exclude<ToolsetName, 'all'>].summary}. ${hidden} other tool(s) this transport has are hidden, not broken. ${how}`
}

/**
 * A call for a tool the surface does not list. Answered with a sentence that
 * names the preset and the way back, because a client can hold a list from
 * before the reconnect and the bare "Unknown tool" reads as a server bug.
 */
export function toolsetRefusal(tool: string, choice: { name: ToolsetName }, remote: boolean): string {
  const how = remote
    ? `reconnect to /mcp?${TOOLSET_PARAM}=all`
    : `set ${TOOLSET_ENV}=all and reconnect`
  return `Tool "${tool}" is not in this session's "${choice.name}" toolset. It is available — ${how} — to use it.`
}

/** Test helper: the preset's own tools, in declaration order. */
export function toolsetTools(name: Exclude<ToolsetName, 'all'>): readonly string[] {
  return TOOLSETS[name].tools
}

/** True when two presets are the same set (used by the no-duplicate test). */
export function sameToolset(a: Exclude<ToolsetName, 'all'>, b: Exclude<ToolsetName, 'all'>): boolean {
  return [...toolsetTools(a)].sort().join('\n') === [...toolsetTools(b)].sort().join('\n')
}
