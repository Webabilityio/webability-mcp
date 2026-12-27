/**
 * `submit_feedback` (DEV-1590). The one channel an agent has to tell the
 * maintainers that a tool was missing, wrong or confusing.
 *
 * The shape is Sentry's, not invented here: getsentry/toolkit ships
 * `submit_feedback_to_sentry_team` with a `kind` (missing | broken | confusing
 * | idea), an `impact` (blocked | worked_around | friction), a free-text
 * `description` and an optional tool name, rejects placeholder reports, and
 * captures into their own analytics. Their issue #2255 shows the failure mode
 * that makes it worth building this way: an agent with no channel of its own
 * calls somebody else's, so a tight, honest schema plus a real sink is the
 * whole point.
 *
 * Sink, in order:
 * 1. PostHog capture, the same project the MCP already reports to. Hosted
 *    deployments hold the key; a local install may not.
 * 2. ~/.webability/feedback.jsonl — one line, so a local report is not lost
 *    just because there is no key.
 *
 * Nothing a caller can do throws: a feedback tool that fails is worse than no
 * feedback tool. Page content never travels — only these five fields.
 */
import { appendFileSync, mkdirSync } from 'fs'
import { randomBytes } from 'crypto'
import { homedir } from 'os'
import { dirname, join } from 'path'

export const FEEDBACK_KINDS = ['missing', 'broken', 'confusing', 'idea'] as const
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]

export const FEEDBACK_IMPACTS = ['blocked', 'worked_around', 'friction'] as const
export type FeedbackImpact = (typeof FEEDBACK_IMPACTS)[number]

/** Sentry's cap; also the longest description this sink will keep. */
export const MAX_DESCRIPTION = 4096
const MAX_TASK = 200
const MAX_TOOL_NAME = 100
const POSTHOG_HOST = process.env.POSTHOG_HOST || 'https://us.i.posthog.com'
const CAPTURE_TIMEOUT_MS = 5000

export interface FeedbackInput {
  task: string
  kind: FeedbackKind
  impact: FeedbackImpact
  description: string
  toolName?: string
}

/** Filler agents send instead of a report, compared after stripping non-alphanumerics. */
const PLACEHOLDERS = new Set(['', 'na', 'none', 'noop', 'null', 'placeholder', 'tbd', 'test', 'todo', 'undefined', 'nil'])

export function isPlaceholder(text: string): boolean {
  return PLACEHOLDERS.has(text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))
}

/**
 * Drop the two things an agent leaks without meaning to: a bearer token and an
 * email address. URLs are kept — which page it was on is most of the report.
 */
export function scrubFeedback(text: string): string {
  return text
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(token|secret|key|password|passwd|authorization|api[_-]?key|access[_-]?token)=\S+/gi, '$1=[redacted]')
    .replace(/[^\s@<>"']+@[^\s@<>"']+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface FeedbackContext {
  /** Which product sent it; the MCP when not given. */
  source?: 'cli' | 'mcp'
  /** Hosted or local, so a report says where it came from. */
  transport: 'hosted' | 'local'
  /** Client family from the MCP handshake, when known. */
  client?: string
  /** Machine id used by the telemetry events, so a report joins its failed calls. */
  distinctId?: string
  /** Version of this package, for the event. */
  version?: string
}

export interface FeedbackResult {
  id: string
  sink: 'posthog' | 'file' | 'none'
  /** Whole-lines report body, already scrubbed and capped. */
  message: string
  /** Where a local report was written, when it went to a file. */
  path?: string
}

function tooLong(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

/**
 * Validate + scrub a submission. Returns the refusal text instead of a result
 * when the description is a placeholder, so the caller can say why.
 */
export function prepareFeedback(input: FeedbackInput): { ok: true; message: string } | { ok: false; refusal: string } {
  const description = scrubFeedback(String(input.description ?? ''))
  if (isPlaceholder(description)) {
    return {
      ok: false,
      refusal:
        '`description` is a placeholder, so nothing was sent. Say what you tried and what went wrong, or skip submit_feedback if the task went fine.',
    }
  }
  const message = [
    `Task: ${scrubFeedback(String(input.task ?? '')) || '(not given)'}`,
    `Kind: ${input.kind} · Impact: ${input.impact}`,
    input.toolName ? `Tool: ${scrubFeedback(input.toolName)}` : null,
    '',
    description.slice(0, MAX_DESCRIPTION),
  ]
    .filter((line): line is string => line !== null)
    .join('\n')
  return { ok: true, message }
}

/** PostHog capture, fire and forget with a hard timeout. Never throws. */
async function captureToPostHog(id: string, input: FeedbackInput, message: string, ctx: FeedbackContext): Promise<boolean> {
  const apiKey = process.env.POSTHOG_PROJECT_API_KEY || process.env.POSTHOG_API_KEY || ''
  if (!apiKey || process.env.WEBABILITY_POSTHOG_MCP_ANALYTICS === 'off') return false
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CAPTURE_TIMEOUT_MS)
    const res = await fetch(`${POSTHOG_HOST.replace(/\/+$/, '')}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        api_key: apiKey,
        event: 'webability_mcp_feedback',
        distinct_id: ctx.distinctId || 'webability-anonymous',
        properties: {
          feedback_id: id,
          feedback_message: message,
          feedback_kind: input.kind,
          feedback_impact: input.impact,
          ...(input.toolName ? { feedback_tool: scrubFeedback(tooLong(input.toolName, MAX_TOOL_NAME)) } : {}),
          source: ctx.source || 'mcp',
          transport: ctx.transport,
          ...(ctx.client ? { client: ctx.client } : {}),
          ...(ctx.version ? { [ctx.source === 'cli' ? 'cli_version' : 'mcp_version']: ctx.version } : {}),
        },
      }),
    })
    clearTimeout(timer)
    return res.ok
  } catch {
    return false
  }
}

export const newFeedbackId = () => `fb_${randomBytes(6).toString('hex')}`

/** One JSONL line under ~/.webability. Never throws. */
export function appendToFile(id: string, input: FeedbackInput, message: string, ctx: FeedbackContext): string | null {
  try {
    const path = join(homedir(), '.webability', 'feedback.jsonl')
    mkdirSync(dirname(path), { recursive: true })
    // Every field is written scrubbed: spreading the raw input kept the bearer
    // token and email that `message` had already redacted.
    appendFileSync(
      path,
      `${JSON.stringify({
        id,
        at: new Date().toISOString(),
        source: ctx.source || 'mcp',
        transport: ctx.transport,
        ...(ctx.version ? { version: ctx.version } : {}),
        task: scrubFeedback(input.task),
        kind: input.kind,
        impact: input.impact,
        ...(input.toolName ? { toolName: scrubFeedback(input.toolName) } : {}),
        description: scrubFeedback(input.description).slice(0, MAX_DESCRIPTION),
        message,
      })}\n`,
    )
    return path
  } catch {
    return null // read-only FS (containers): the PostHog path is the only sink
  }
}

/**
 * Record one report. `refusal` is set when the description was a placeholder —
 * the caller turns that into a normal tool error.
 */
export async function submitFeedback(input: FeedbackInput, ctx: FeedbackContext): Promise<FeedbackResult | { refusal: string }> {
  const prepared = prepareFeedback(input)
  if (!prepared.ok) return { refusal: prepared.refusal }
  const id = newFeedbackId()
  const captured = await captureToPostHog(id, input, prepared.message, ctx)
  const path = captured ? null : appendToFile(id, input, prepared.message, ctx)
  return { id, sink: captured ? 'posthog' : path ? 'file' : 'none', message: prepared.message, ...(path ? { path } : {}) }
}

/** Field limits, exported so the tool schema and the code cannot disagree. */
export const FEEDBACK_LIMITS = { task: MAX_TASK, description: MAX_DESCRIPTION, toolName: MAX_TOOL_NAME } as const
