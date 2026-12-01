/**
 * Page setup before a scan (DEV-1598): cookies, and a short list of steps to
 * click, fill or wait for.
 *
 * Why this exists: a hosted scan sees what an anonymous visitor sees. A cookie
 * consent wall then covers the page and the scan measures the dialog. A page
 * behind a login returns the sign-in screen, and the server correctly calls it
 * blocked — honest, but not a scan. Deque's axe MCP solves both inside one
 * call (`analyze` clicks/fills before scanning and injects session cookies), so
 * a competitor's free tier can scan an app and ours could not.
 *
 * Deliberately small and bounded: at most 20 cookies and 10 steps, one action
 * per step, every step under a hard timeout, and a total budget. Each step's
 * result is reported, so a half-prepared page is visible in the output instead
 * of silently producing findings for the wrong DOM.
 *
 * Cookie VALUES are secrets. They travel with the call and never appear in the
 * result text — only names and counts are echoed (PRIVACY.md).
 */

/** Playwright's cookie shape, narrowed to what a tool argument can carry. */
export interface SetupCookie {
  name: string
  value: string
  url?: string
  domain?: string
  path?: string
}

export type SetupInteraction =
  | { click: string }
  | { fill: { selector: string; value: string } }
  | { waitFor: string }
  | { wait: number }

export interface InteractionOutcome {
  /** Human line for the result, e.g. `click "#consent"`. Never contains a cookie value. */
  step: string
  ok: boolean
  /** Why it failed, one short line. */
  error?: string
}

export const MAX_COOKIES = 20
export const MAX_STEPS = 10
export const MAX_COOKIE_VALUE = 4096
export const MAX_FILL_VALUE = 500
export const MAX_SELECTOR = 500
export const STEP_TIMEOUT_MS = 5000
export const TOTAL_SETUP_MS = 20_000

const SELECTOR_FORBIDDEN = /[\n\r]/

/**
 * The `cookies` argument, shared by every tool that opens a browser for the
 * caller's site. Present on the hosted transport too: the values travel with
 * the call and are put on that one context — no server-side session, nothing
 * kept after the scan.
 */
export const COOKIES_PROPERTY = {
  cookies: {
    type: 'array',
    maxItems: MAX_COOKIES,
    description:
      `Session cookies to load before the page opens, for pages behind a login or a consent gate (at most ${MAX_COOKIES}). Each entry is {name, value} and optionally {url} or {domain} (default: the scanned site) plus {path}. The server sets them on the browser context for this call only and never echoes a value: results name cookies by count, never by content. Nothing is stored after the scan.`,
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Cookie name, e.g. session_id' },
        value: { type: 'string', description: 'Cookie value. Never echoed in the result.' },
        url: { type: 'string', description: 'Scope this cookie to a URL (e.g. https://app.example.com). Default: the scanned site. Do not combine with domain.' },
        domain: { type: 'string', description: 'Scope this cookie to a domain (e.g. .example.com). Do not combine with url.' },
        path: { type: 'string', description: 'Cookie path (default /)' },
      },
      required: ['name', 'value'],
    },
  },
} as const

/**
 * The `interactions` argument: what to do to the page between loading it and
 * scanning it. One action per step, in order, bounded in time and count.
 */
export const INTERACTIONS_PROPERTY = {
  interactions: {
    type: 'array',
    maxItems: MAX_STEPS,
    description:
      `Steps to run on the page after it loads and before the scan, in order (at most ${MAX_STEPS}, ${TOTAL_SETUP_MS / 1000}s total). Use this to get past a cookie banner, submit a sign-in, or open the panel you want measured. Each step is exactly one of {click: "css selector"}, {fill: {selector, value}}, {waitFor: "css selector"} or {wait: milliseconds}. The scan then measures the page those steps left behind and reports every step in "setup" (a failed step stops the list; the scan still runs and says so). Unlike dismissModals this is deterministic and yours, not a guess.`,
    items: {
      type: 'object',
      properties: {
        click: { type: 'string', description: 'CSS selector to click, e.g. #onetrust-accept-btn-handler' },
        fill: {
          type: 'object',
          description: 'Type into a field, e.g. {selector: "#email", value: "qa@example.com"}',
          properties: { selector: { type: 'string' }, value: { type: 'string' } },
          required: ['selector', 'value'],
        },
        waitFor: { type: 'string', description: 'CSS selector to wait for, visible, before the next step' },
        wait: { type: 'number', description: `Milliseconds to wait (0-${STEP_TIMEOUT_MS})` },
      },
    },
  },
} as const

/** One line naming the step, for the report. */
export function describeStep(step: SetupInteraction): string {
  if ('click' in step) return `click ${JSON.stringify(step.click)}`
  if ('waitFor' in step) return `waitFor ${JSON.stringify(step.waitFor)}`
  if ('wait' in step) return `wait ${step.wait}ms`
  return `fill ${JSON.stringify(step.fill.selector)}`
}

/**
 * Validate `cookies` into Playwright's shape.
 *
 * A cookie with no `url` and no `domain` is scoped to the scan target's own
 * origin — which is what a caller means by "the session cookie for this site",
 * and avoids Playwright's hard rejection of a cookie that names no scope.
 */
export function parseCookies(raw: unknown, targetUrl: string): { cookies: SetupCookie[] } | { error: string } {
  if (raw === undefined || raw === null) return { cookies: [] }
  if (!Array.isArray(raw)) return { error: 'cookies must be an array of {name, value} objects' }
  if (raw.length > MAX_COOKIES) return { error: `cookies takes at most ${MAX_COOKIES} entries (got ${raw.length})` }
  let origin: string | undefined
  try {
    origin = new URL(targetUrl).origin
  } catch {
    origin = undefined
  }
  const cookies: SetupCookie[] = []
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] as Record<string, unknown> | null
    if (!c || typeof c !== 'object') return { error: `cookies[${i}] must be an object with name and value` }
    const name = typeof c.name === 'string' ? c.name : ''
    const value = typeof c.value === 'string' ? c.value : undefined
    if (!name || /[\s=;,]/.test(name)) return { error: `cookies[${i}].name is required and cannot contain spaces, "=", ";" or ","` }
    if (value === undefined) return { error: `cookies[${i}].value must be a string` }
    if (value.length > MAX_COOKIE_VALUE) return { error: `cookies[${i}].value is over ${MAX_COOKIE_VALUE} chars` }
    if (/[\n\r]/.test(value)) return { error: `cookies[${i}].value cannot contain a newline` }
    const url = typeof c.url === 'string' && c.url ? c.url : undefined
    const domain = typeof c.domain === 'string' && c.domain ? c.domain : undefined
    const path = typeof c.path === 'string' && c.path ? c.path : undefined
    if (url && domain) return { error: `cookies[${i}] sets both url and domain — pass one` }
    if (domain) {
      cookies.push({ name, value, domain, ...(path ? { path } : { path: '/' }) })
    } else if (url) {
      cookies.push({ name, value, url })
    } else if (origin) {
      cookies.push({ name, value, url: origin })
    } else {
      return { error: `cookies[${i}] needs a url or domain (the scan target is not a URL)` }
    }
  }
  return { cookies }
}

/** Validate `interactions`: one action per step, bounded. */
export function parseInteractions(raw: unknown): { steps: SetupInteraction[] } | { error: string } {
  if (raw === undefined || raw === null) return { steps: [] }
  if (!Array.isArray(raw)) return { error: 'interactions must be an array of {click}, {fill}, {waitFor} or {wait}' }
  if (raw.length > MAX_STEPS) return { error: `interactions takes at most ${MAX_STEPS} steps (got ${raw.length})` }
  const steps: SetupInteraction[] = []
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i] as Record<string, unknown> | null
    if (!s || typeof s !== 'object') return { error: `interactions[${i}] must be {click}, {fill}, {waitFor} or {wait}` }
    const keys = ['click', 'fill', 'waitFor', 'wait'].filter((k) => s[k] !== undefined)
    if (keys.length !== 1) return { error: `interactions[${i}] must set exactly one of click, fill, waitFor, wait (got ${keys.length ? keys.join(', ') : 'none'})` }
    const key = keys[0]!
    if (key === 'click' || key === 'waitFor') {
      const sel = s[key]
      if (typeof sel !== 'string' || !sel.trim()) return { error: `interactions[${i}].${key} must be a CSS selector` }
      if (sel.length > MAX_SELECTOR || SELECTOR_FORBIDDEN.test(sel)) return { error: `interactions[${i}].${key} must be one line, under ${MAX_SELECTOR} chars` }
      steps.push(key === 'click' ? { click: sel.trim() } : { waitFor: sel.trim() })
      continue
    }
    if (key === 'wait') {
      const ms = s.wait
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > STEP_TIMEOUT_MS) {
        return { error: `interactions[${i}].wait must be milliseconds between 0 and ${STEP_TIMEOUT_MS}` }
      }
      steps.push({ wait: Math.trunc(ms) })
      continue
    }
    const f = s.fill as Record<string, unknown> | null
    if (!f || typeof f !== 'object') return { error: `interactions[${i}].fill must be {selector, value}` }
    const sel = typeof f.selector === 'string' ? f.selector.trim() : ''
    if (!sel) return { error: `interactions[${i}].fill.selector is required` }
    if (sel.length > MAX_SELECTOR || SELECTOR_FORBIDDEN.test(sel)) return { error: `interactions[${i}].fill.selector must be one line, under ${MAX_SELECTOR} chars` }
    if (typeof f.value !== 'string') return { error: `interactions[${i}].fill.value must be a string` }
    if (f.value.length > MAX_FILL_VALUE) return { error: `interactions[${i}].fill.value is over ${MAX_FILL_VALUE} chars` }
    steps.push({ fill: { selector: sel, value: f.value } })
  }
  return { steps }
}

/** The page methods used, so a test can pass a stub. Absent = the driver cannot do it. */
export interface InteractionPage {
  click?: (selector: string, opts?: { timeout?: number }) => Promise<unknown>
  fill?: (selector: string, value: string, opts?: { timeout?: number }) => Promise<unknown>
  waitForSelector?: (selector: string, opts?: { timeout?: number; state?: string }) => Promise<unknown>
}

/**
 * The HTTP status of the document the page ends up on.
 *
 * A step can navigate (a sign-in form, a consent redirect). The status the
 * driver captured for the first navigation then describes a page that is
 * gone: a click from a 200 page to a plain 404 would scan as a clean page, and
 * a 401 form submit that lands on 200 would stay blocked. Watching responses
 * gives the status of whatever document the steps left behind.
 *
 * Absent when the driver cannot subscribe to events (a stub in a unit test):
 * the caller then keeps the status it already had.
 */
export interface DocumentStatusWatch {
  /** Status of the last main-frame navigation, or undefined if none completed. */
  status(): number | undefined
  stop(): void
}

export function watchDocumentStatus(page: unknown): DocumentStatusWatch | undefined {
  const p = page as {
    on?: (event: 'response', cb: (r: any) => void) => void
    off?: (event: 'response', cb: (r: any) => void) => void
    removeListener?: (event: 'response', cb: (r: any) => void) => void
    mainFrame?: () => unknown
  }
  if (typeof p?.on !== 'function') return undefined
  let last: number | undefined
  const onResponse = (r: any) => {
    try {
      const request = r?.request?.()
      if (!request?.isNavigationRequest?.()) return
      // A subframe's navigation is not this document.
      const frame = request.frame?.()
      if (typeof p.mainFrame === 'function' && frame && frame !== p.mainFrame()) return
      const status = r?.status?.()
      if (typeof status === 'number') last = status
    } catch {
      // A response that cannot be read is not a status we can trust.
    }
  }
  try {
    p.on('response', onResponse)
  } catch {
    return undefined
  }
  return {
    status: () => last,
    stop: () => {
      try {
        if (typeof p.off === 'function') p.off('response', onResponse)
        else p.removeListener?.('response', onResponse)
      } catch {
        // Removing a listener that is already gone is not an error.
      }
    },
  }
}

/**
 * Run the steps in order. Stops at the first failure: a later fill usually
 * needs the click that failed, and running it would only produce a second
 * confusing error line. The caller scans what the page became, and reports
 * which step failed — never claims the page was prepared.
 */
export async function runInteractions(
  page: InteractionPage,
  steps: SetupInteraction[],
  opts: { perStepMs?: number; totalMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<InteractionOutcome[]> {
  const perStepMs = opts.perStepMs ?? STEP_TIMEOUT_MS
  const totalMs = opts.totalMs ?? TOTAL_SETUP_MS
  const now = opts.now ?? (() => Date.now())
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const started = now()
  const out: InteractionOutcome[] = []
  for (const step of steps) {
    const label = describeStep(step)
    if (now() - started > totalMs) {
      out.push({ step: label, ok: false, error: `skipped: the ${Math.round(totalMs / 1000)}s setup budget ran out` })
      break
    }
    try {
      if ('wait' in step) {
        await sleep(Math.min(step.wait, Math.max(0, totalMs - (now() - started))))
      } else if ('click' in step) {
        if (!page.click) throw new Error(noMethod('click'))
        await page.click(step.click, { timeout: perStepMs })
      } else if ('waitFor' in step) {
        if (!page.waitForSelector) throw new Error(noMethod('waitForSelector'))
        await page.waitForSelector(step.waitFor, { timeout: perStepMs, state: 'visible' })
      } else {
        if (!page.fill) throw new Error(noMethod('fill'))
        await page.fill(step.fill.selector, step.fill.value, { timeout: perStepMs })
      }
      out.push({ step: label, ok: true })
    } catch (err) {
      out.push({ step: label, ok: false, error: firstLine((err as Error)?.message ?? String(err)) })
      break
    }
  }
  return out
}

function firstLine(text: string): string {
  return String(text).split('\n')[0]!.trim().slice(0, 200)
}

function noMethod(name: string): string {
  return `this page cannot ${name} (the driver has no ${name} method)`
}

/**
 * One line for a tool result. Empty when every step worked (the caller does
 * not need to be told that a click it asked for happened).
 *
 * `requested` is the number of steps the caller sent, and it is the only
 * honest denominator: `runInteractions` stops at the first failure and records
 * only what it reached, and one request can produce several outcome arrays
 * (diff_scan re-loads each side to detect instability), so counting what was
 * recorded reports "0 of 1" for a two-step request and "2 of 4" for a one-step
 * one. `side` names which page the note is about when a tool measures two.
 */
export function setupNote(outcomes: InteractionOutcome[], cookieCount: number, requested: number, side?: string): string {
  const failed = outcomes.find((o) => !o.ok)
  const total = requested > 0 ? requested : outcomes.length
  const done = Math.min(outcomes.filter((o) => o.ok).length, total)
  const tag = side ? `Setup (${side})` : 'Setup'
  const cookieNote = cookieCount ? `${cookieCount} cookie${cookieCount === 1 ? '' : 's'} applied` : ''
  if (failed) {
    return `${tag}: ${done} of ${total} step(s) ran, then ${failed.step} failed (${failed.error}). The scan measured the page as it was after that failure${cookieNote ? `; ${cookieNote}` : ''}.`
  }
  if (!outcomes.length) return cookieNote ? `${tag}: ${cookieNote}.` : ''
  return cookieNote ? `${tag}: ${done} step(s) ran; ${cookieNote}.` : ''
}
