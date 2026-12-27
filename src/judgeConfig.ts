/**
 * AI-judge configuration for every scan the MCP server runs.
 *
 * WebAbility's judge runs on the platform (`/api/judge-incomplete`), which
 * routes every call to Morph first; no scan path here holds a model key of
 * ours. The hosted server posts the undecided set, and each rubric batch (by
 * rubric id and prompt hash, never the prompt text), with the caller's bearer
 * token or the hosted server's shared secret (`x-mcp-internal`), so anonymous
 * hosted scans are judged too. A local (stdio) install uses the same judge
 * when it is signed in (`webability login` or WEBABILITY_API_KEY): the
 * platform answers a verified account within its daily quota. Any platform
 * error fails closed (items stay dropped).
 *
 * A local operator may bring their own OpenAI-compatible endpoint instead.
 * Both variables are required; there is no default provider. OPENROUTER_API_KEY
 * is no longer read (DEV-2222): it silently turned the judge on with a key
 * nobody watched, and an account out of credit answered every call with an
 * error (DEV-2221).
 *
 *   MCP_TRIAL_INTERNAL_SECRET     hosted only: sent as x-mcp-internal (name is historical)
 *   WEBABILITY_JUDGE=off          disables it everywhere
 *   WEBABILITY_JUDGE_API_KEY      local only, with WEBABILITY_JUDGE_BASE_URL: your own endpoint
 *   WEBABILITY_JUDGE_BASE_URL     local only: OpenAI-compatible base URL for that key
 *   WEBABILITY_JUDGE_VISION_MODEL your endpoint's vision model id
 *   WEBABILITY_JUDGE_TEXT_MODEL   your endpoint's text model id
 *   WEBABILITY_JUDGE_TIMEOUT_MS   total budget per scan, default 20000
 */
import { createHash } from 'crypto'
import type { JudgeOptions } from '@webability/core'

export interface JudgeEnvContext {
  remote?: boolean
  anonymous?: boolean
  authToken?: string
  /** Local installs: the signed-in WebAbility token (resolveAuthToken), '' when signed out. */
  localToken?: string
  apiUrl: string
}

const tokenScope = (token: string) => `token:${createHash('sha256').update(token).digest('hex').slice(0, 16)}`

const hostedSecret = (env: NodeJS.ProcessEnv) => (env.MCP_TRIAL_INTERNAL_SECRET || '').trim()

/** Tells our api that a call comes from the hosted server, whose one address serves every customer. Send it to our api only. */
export function hostedProofHeader(remote: boolean | undefined, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const secret = remote ? hostedSecret(env) : ''
  return secret ? { 'x-mcp-internal': secret } : {}
}

export function judgeOptionsFromEnv(ctx: JudgeEnvContext, env: NodeJS.ProcessEnv = process.env): JudgeOptions | undefined {
  if ((env.WEBABILITY_JUDGE || '').toLowerCase() === 'off') return undefined
  const timeoutRaw = Number(env.WEBABILITY_JUDGE_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? Math.min(timeoutRaw, 120_000) : undefined
  if (ctx.remote) {
    const internalSecret = hostedSecret(env)
    return {
      apiUrl: ctx.apiUrl,
      ...(ctx.anonymous ? {} : ctx.authToken ? { apiToken: ctx.authToken } : {}),
      ...(internalSecret ? { internalSecret } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
      // One process serves every hosted caller, so the verdict cache is keyed
      // by account: without this, a second account scanning identical markup
      // read the first account's verdict and the fix text quoted from its page.
      // Anonymous scans get their own namespace (they have no account to leak
      // into). The token itself never goes in the key.
      cacheScope: ctx.anonymous || !ctx.authToken ? 'anonymous' : tokenScope(ctx.authToken),
    }
  }
  const ownKey = (env.WEBABILITY_JUDGE_API_KEY || '').trim()
  const ownBase = (env.WEBABILITY_JUDGE_BASE_URL || '').trim()
  if (ownKey && ownBase) {
    return {
      apiKey: ownKey,
      baseUrl: ownBase,
      ...(env.WEBABILITY_JUDGE_VISION_MODEL ? { visionModel: env.WEBABILITY_JUDGE_VISION_MODEL } : {}),
      ...(env.WEBABILITY_JUDGE_TEXT_MODEL ? { textModel: env.WEBABILITY_JUDGE_TEXT_MODEL } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    }
  }
  const token = (ctx.localToken || '').trim()
  if (!token) return undefined
  return { apiUrl: ctx.apiUrl, apiToken: token, cacheScope: tokenScope(token), ...(timeoutMs ? { timeoutMs } : {}) }
}
