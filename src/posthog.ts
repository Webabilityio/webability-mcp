import { createHash } from 'crypto'
import { createRequire } from 'module'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import type { BeforeSendFn, PostHog as PostHogClient } from '@posthog/mcp'
import type { ServerOptions } from './server.js'
import { classifyToolError, sanitizeTelemetryError } from './telemetry.js'

const POSTHOG_HOST = process.env.POSTHOG_HOST || 'https://us.i.posthog.com'
const require = createRequire(import.meta.url)

let posthogMcp: typeof import('@posthog/mcp') | null | undefined
let posthog: PostHogClient | null | undefined
let shutdownRegistered = false
let offNoticeShown = false

function posthogMcpModule(): typeof import('@posthog/mcp') | null {
  const apiKey = process.env.POSTHOG_PROJECT_API_KEY || process.env.POSTHOG_API_KEY || ''
  if (!apiKey || process.env.WEBABILITY_POSTHOG_MCP_ANALYTICS === 'off') {
    if (!apiKey && process.env.WEBABILITY_POSTHOG_MCP_ANALYTICS !== 'off' && !offNoticeShown) {
      offNoticeShown = true
      console.error('[posthog-mcp] analytics off: set POSTHOG_API_KEY to enable MCP usage analytics (details in PRIVACY.md)')
    }
    posthogMcp = null
    return posthogMcp
  }
  if (posthogMcp !== undefined) return posthogMcp

  try {
    posthogMcp = require('@posthog/mcp') as typeof import('@posthog/mcp')
  } catch (err) {
    console.error(`[posthog-mcp] analytics disabled: ${(err as Error).message}`)
    posthogMcp = null
  }
  return posthogMcp
}

function posthogClient(): PostHogClient | null {
  if (posthog !== undefined) return posthog
  const apiKey = process.env.POSTHOG_PROJECT_API_KEY || process.env.POSTHOG_API_KEY || ''
  const mod = posthogMcpModule()
  if (!apiKey || !mod) {
    posthog = null
    return posthog
  }

  posthog = new mod.PostHog(apiKey, {
    host: POSTHOG_HOST,
    flushAt: Number(process.env.POSTHOG_FLUSH_AT || 20),
    flushInterval: Number(process.env.POSTHOG_FLUSH_INTERVAL || 10000),
  })

  if (!shutdownRegistered) {
    shutdownRegistered = true
    const shutdown = () => {
      void posthog?.shutdown()
    }
    process.once('beforeExit', shutdown)
    process.once('SIGINT', () => {
      shutdown()
      process.exit(130)
    })
    process.once('SIGTERM', () => {
      shutdown()
      process.exit(143)
    })
  }

  return posthog
}

export const redactSensitiveMcpPayloads: BeforeSendFn = (event) => {
  // WebAbility MCP tool args can include raw HTML snippets, element HTML,
  // screenshots, and full scan results. Keep PostHog MCP's usage metadata
  // (tool name, duration, client, success/failure), but do not ship payloads.
  delete event.properties.$mcp_parameters
  delete event.properties.$mcp_response
  if (isCallerMisuseNoise(event)) return null
  const stabilized = stabilizeScanTimeoutFingerprint(event)
  // The payload deletes above only covered tool args and results. $exception
  // carries the same material in its message text — a failed page.goto embeds
  // the full target URL (query string included), and an auth failure carries
  // the header value. Same scrubber the tool-error telemetry uses, so there is
  // one definition of "sensitive" across both egress paths.
  scrubExceptionText(stabilized.properties)
  return stabilized
}

/**
 * Scrub the message-bearing fields of a PostHog error event in place.
 *
 * Only text: `type` (grouping), `$exception_fingerprint` and stack frames stay
 * as they are — PostHog needs them to group and symbolicate, and frames carry
 * no request data. Scrubbing runs after the timeout fingerprint is computed, so
 * the fingerprint still reflects the original text.
 */
function scrubExceptionText(properties: Record<string, unknown>): void {
  const list = properties.$exception_list
  if (Array.isArray(list)) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const entry = item as { value?: unknown }
      if (typeof entry.value === 'string') entry.value = sanitizeTelemetryError(entry.value)
    }
  }
  if (typeof properties.$mcp_error_message === 'string') {
    properties.$mcp_error_message = sanitizeTelemetryError(properties.$mcp_error_message)
  }
}

// Hosted scan_page / diff_scan deadline timeouts are one product signal, not
// one issue per slow site. The message embeds the URL, so PostHog's default
// fingerprint (exception type + message) opened a new issue for every site
// (49 events / 27 issues in 30 days). Pin one stable fingerprint so the
// timeout rate stays visible as a single issue. The event is still captured —
// this is deliberately NOT in MCP_CALLER_MISUSE_PATTERNS.
const SCAN_DEADLINE_TIMEOUT_FINGERPRINT = 'webability-mcp:hosted-scan-deadline-timeout'
const SCAN_DEADLINE_TIMEOUT_PATTERN =
  /took longer than \d+(?:\.\d+)?s to scan, so it stopped at the hosted limit for one tool call/

export function stabilizeScanTimeoutFingerprint<
  T extends { event?: string; properties?: Record<string, unknown> },
>(event: T): T {
  if (event.event !== '$exception') return event
  if (!SCAN_DEADLINE_TIMEOUT_PATTERN.test(mcpExceptionText(event))) return event
  event.properties = {
    ...(event.properties ?? {}),
    $exception_fingerprint: SCAN_DEADLINE_TIMEOUT_FINGERPRINT,
  }
  return event
}

// Agent-misuse $exception noise: errors caused by the CALLER (unknown/probe
// tool names, bad or missing arguments, gated features without sign-in),
// not by our code. These flooded error tracking (21 medium issues Oct 3-6)
// with zero product signal. Real backend failures (AI 500s, scan execution
// errors, target-site failures) do not match and still capture.
const MCP_CALLER_MISUSE_PATTERNS: RegExp[] = [
  /Unknown tool: __/, // MCP checkup/verify probe tools
  /__probe/, // probe tool names anywhere in the text
  /unknown argument '/, // invalid argument names
  /\brequired\b/, // missing-argument validation ("X is/are required")
  // Usage-hint validation (no ^ anchor: the text is prefixed with the
  // exception type, e.g. "Error: pass foreground…").
  /pass (foreground|`html`|baselineId)/,
  /must be one of/, // invalid enum values
  /needs a free WebAbility account/, // gated features
  /not signed in/, // same class (visual_audit, start_audit)
  /matches no element/, // bad selector arguments
  /was not actually scanned/, // BLOCKED refusal messages
  /did not reach the real/, // same class
  // The MCP SDK's own rejection of a malformed request (tools/call with no
  // params, or a non-string name). The path names the request params, so a
  // ZodError from our own output validation does not match.
  /^ZodError: [\s\S]*"path":\s*\[\s*"params"/,
]

function mcpExceptionText(event: { properties?: Record<string, unknown> }): string {
  const props = event.properties ?? {}
  const list = Array.isArray(props.$exception_list) ? props.$exception_list : []
  const parts: string[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const t = (item as Record<string, unknown>).type
    const v = (item as Record<string, unknown>).value
    if (typeof t === 'string' && t) parts.push(t)
    if (typeof v === 'string' && v) parts.push(v)
  }
  return parts.join(': ')
}

/**
 * The codes of `classifyToolError` that mean the server refused the call on
 * purpose and the caller can act on it: bad arguments, a tool this install does
 * not have, no sign-in, a rate limit, a URL the SSRF guard refuses, a page that
 * blocks the scanner. The same classifier gives the agent its error code, so a
 * refusal is noise here exactly when the agent is told how to fix the call.
 * `exception`, `timeout`, `fetch_failed` and `navigation_failed` still capture.
 */
const CALLER_SIDE_CODES = new Set(['invalid_args', 'unsupported', 'auth_required', 'rate_limited', 'blocked_url', 'blocked'])

function exceptionValues(event: { properties?: Record<string, unknown> }): string[] {
  const list = Array.isArray(event.properties?.$exception_list) ? event.properties.$exception_list : []
  return list.map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>).value : undefined)).filter((v): v is string => typeof v === 'string' && v.trim() !== '')
}

/** A tool refusal's text reaches $exception as "Error: <refusal>"; classify the refusal itself. */
function isCallerSideRefusal(value: string): boolean {
  const code = classifyToolError(value.replace(/^(?:Error:\s*)+/, '')).split(':')[0]
  return CALLER_SIDE_CODES.has(code)
}

export function isCallerMisuseNoise(event: { event?: string; properties?: Record<string, unknown> }): boolean {
  if (event.event !== '$exception') return false
  const text = mcpExceptionText(event)
  if (MCP_CALLER_MISUSE_PATTERNS.some((pattern) => pattern.test(text))) return true
  const values = exceptionValues(event)
  return values.length > 0 && values.every(isCallerSideRefusal)
}

function hashedAuthToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 32)
}

/**
 * Who PostHog should attribute this session's events to.
 *
 * An operator caller holds the shared deploy secret: there is no account to
 * name, so it gets one constant distinct id — never the secret itself, hashed
 * or otherwise, because a shared key is not a person (#227).
 */
export function analyticsIdentity(opts: Pick<ServerOptions, 'authToken' | 'operator'>): { distinctId: string; properties: Record<string, unknown> } | null {
  if (opts.operator) return { distinctId: 'webability-operator', properties: { auth_source: 'operator_token' } }
  if (opts.authToken) return { distinctId: `webability-token:${hashedAuthToken(opts.authToken)}`, properties: { auth_source: 'webability_token' } }
  return null
}

export function enablePostHogMcpAnalytics(server: Server, opts: ServerOptions): void {
  const mod = posthogMcpModule()
  const client = posthogClient()
  if (!mod || !client) return

  const identity = analyticsIdentity(opts)
  const { ToolCall, Exception } = mod.PostHogMCPAnalyticsEvent

  mod.instrument(server, client, {
    // An anonymous client's handshake and discovery requests name nobody and are
    // billed per event, so only what a tool call produced is sent for it.
    beforeSend: identity
      ? redactSensitiveMcpPayloads
      : (event) => (event.event === ToolCall || event.event === Exception ? redactSensitiveMcpPayloads(event) : null),
    eventProperties: () => ({
      webability_transport: opts.remote ? 'streamable-http' : 'stdio',
      webability_posthog_payloads_redacted: true,
      ...(opts.operator ? { webability_operator: true } : {}),
    }),
    identify: identity,
  })
}
