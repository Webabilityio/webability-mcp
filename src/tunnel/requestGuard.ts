/**
 * What the public side of the relay will accept.
 *
 * This is the file that decides whether we built a scan path or an open proxy
 * into people's private networks. Everything here is a refusal.
 */
export const TUNNEL_SECRET_HEADER = 'x-webability-tunnel-secret'

/** Only what a page scan needs. A tunnel is not a general-purpose proxy. */
export const ALLOWED_METHODS = new Set(['GET', 'HEAD'])

/**
 * Headers that describe ONE connection, not the message in it.
 *
 * Forwarded across our hop they tell the next server to close, upgrade, or
 * re-frame the connection it shares with us, so they are dropped in BOTH
 * directions from this one list. Two copies maintained side by side is how one
 * direction ends up stripping a header that the other forwards.
 */
export const HOP_BY_HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])

/**
 * Headers never forwarded to the developer's machine.
 *
 * Our own auth must not be replayed inward: a dev server that happens to read
 * Authorization would receive the caller's WebAbility token, and the tunnel
 * secret must never leave the relay at all.
 *
 * The proxy-trust headers are stripped too: a public caller could otherwise
 * forge them, and a dev server that trusts them for client IP or request
 * routing would act on an attacker-chosen value. The relay is the only hop the
 * dev machine should trust, so it does not pass any client-supplied forwarding
 * hints through — every way a caller can spell "the client address is X", not
 * only the x-forwarded-* family. A measured probe sending `forwarded` and
 * `x-client-ip` had the dev server report a client IP of 6.6.6.6.
 *
 * Method overrides are stripped for the same reason, one step further: the
 * relay forwards GET and HEAD only, but a dev server running
 * method-override middleware turns a forwarded GET into the verb this header
 * names. A measured probe reached a dev server and EXECUTED a DELETE, which
 * made the GET-only rule unenforceable from here.
 */
export const STRIPPED_REQUEST_HEADERS = new Set([
  // One connection's business, not the message's — dropped both ways.
  ...HOP_BY_HOP_HEADERS,
  'authorization',
  'cookie',
  TUNNEL_SECRET_HEADER,
  'x-webability-token',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'x-original-url',
  'forwarded',
  'cf-connecting-ip',
  'true-client-ip',
  'x-client-ip',
  'x-cluster-client-ip',
  'x-http-method-override',
  'x-method-override',
  'x-http-method',
])

export interface InboundRequest {
  method: string
  /** Path with query, as it arrived: "/t/<id>/dashboard?x=1". */
  url: string
  headers: Record<string, string | string[] | undefined>
}

export type GuardResult = { ok: true; tunnelId: string; secret: string; forwardPath: string } | { ok: false; status: number; reason: string }

/**
 * Parse and vet one inbound request.
 *
 * Refuses before any tunnel lookup, so a malformed or unauthenticated request
 * never reaches the registry and cannot be used to probe it.
 */
export function guardInbound(req: InboundRequest): GuardResult {
  if (!ALLOWED_METHODS.has(req.method.toUpperCase())) {
    return { ok: false, status: 405, reason: 'only GET and HEAD are forwarded' }
  }

  const match = /^\/t\/([0-9a-f]{32})(\/[^\s]*)?$/.exec(req.url.split('#')[0])
  if (!match) return { ok: false, status: 404, reason: 'not a tunnel path' }

  const secret = headerValue(req.headers, TUNNEL_SECRET_HEADER)
  // No secret, no lookup. The URL is not a credential — see tunnelRegistry.
  if (!secret) return { ok: false, status: 401, reason: `missing ${TUNNEL_SECRET_HEADER}` }

  const rest = match[2] ?? '/'
  // `req.url` is path?query. The traversal guard is about where a path
  // resolves on disk, so it vets the path only: a query may hold "..", a
  // backslash, or a literal percent sign ("100%25", "50% off") and is
  // forwarded verbatim to the tenant.
  const queryAt = rest.indexOf('?')
  const path = queryAt === -1 ? rest : rest.slice(0, queryAt)
  if (hasTraversal(path)) return { ok: false, status: 400, reason: 'path traversal' }

  return { ok: true, tunnelId: match[1], secret, forwardPath: rest }
}

function headerValue(headers: InboundRequest['headers'], name: string): string {
  const raw = headers[name] ?? headers[name.toLowerCase()]
  if (Array.isArray(raw)) return raw[0] ?? ''
  return typeof raw === 'string' ? raw : ''
}

/** Strip what must never cross into a developer's network. */
export function forwardableHeaders(headers: InboundRequest['headers']): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase()
    if (STRIPPED_REQUEST_HEADERS.has(name)) continue
    if (typeof value === 'string') out[key] = value
  }
  return out
}

/**
 * The addresses that mean "the developer's own machine".
 *
 * Both are loopback; neither is a value the relay can influence. IPv4 comes
 * first because that is what almost every dev server binds, and only a
 * connection failure moves on to the next. `[::1]` is bracketed because that is
 * the form Node's URL accepts for an IPv6 literal.
 *
 * A server bound to `localhost` is usually on ::1 (Node resolves it there), so
 * dialling only 127.0.0.1 reports a running server as down.
 */
export const LOOPBACK_DIAL_HOSTS = ['127.0.0.1', '[::1]'] as const

/**
 * The URL the CLIENT is allowed to fetch, given its registered port.
 *
 * Built on the client from its own registration, never from anything the relay
 * sends — that is what stops a compromised or malicious relay from turning a
 * tunnel into a request for 169.254.169.254 or a neighbouring service. The
 * host is loopback and the port is the one the developer typed, always.
 */
export function localTargetUrl(port: number, forwardPath: string, host: (typeof LOOPBACK_DIAL_HOSTS)[number] = LOOPBACK_DIAL_HOSTS[0]): string {
  // Checked even though the only caller passes a constant: this function is
  // where the SSRF promise is kept, and a future caller reaching for a
  // convenient hostname would otherwise turn the tunnel into a proxy.
  if (!LOOPBACK_DIAL_HOSTS.includes(host)) {
    throw new Error(`tunnel target host must be loopback, not ${host}`)
  }
  // Treat the path as a path, never as a URL. Without this, a relay that sent
  // "http://169.254.169.254/latest/meta-data/" would have the client fetch
  // cloud metadata from inside the developer's network and hand it back —
  // the relay becoming the SSRF vector it exists to avoid.
  const raw = String(forwardPath ?? '')
  if (/^[a-zA-Z][\w+.-]*:/.test(raw) || raw.startsWith('//')) {
    throw new Error('tunnel target must be a path, not a URL')
  }
  // Checked AGAIN here, not only at the relay's ingress. The relay is the
  // thing this client is supposed to distrust: a compromised or buggy one can
  // send any path it likes, and `/..%2f..%2fsecret` would otherwise be fetched
  // straight off the developer's machine. The ingress check protects against
  // outsiders; this one protects against the relay itself.
  // As at the relay ingress, only the path can traverse; the query is data
  // and may hold "..", a backslash, or a literal percent sign.
  const queryAt = raw.indexOf('?')
  const pathOnly = queryAt === -1 ? raw : raw.slice(0, queryAt)
  const path = raw.startsWith('/') ? raw : `/${raw}`
  const target = `http://${host}:${port}${path}`
  // Both forms: the URL parser resolves a literal "/../" away, and deletes tab,
  // CR and LF, which can join an encoded one that the raw string hides.
  if (hasTraversal(pathOnly) || hasTraversal(new URL(target).pathname)) {
    throw new Error('tunnel target must not traverse outside the served path')
  }
  return target
}

/**
 * Headers we refuse to copy from the developer's machine onto OUR origin.
 *
 * Hop-by-hop headers break the connection if forwarded, and the security
 * headers matter more: a tunnel client that could set `set-cookie` or
 * `access-control-allow-origin` would be scripting a response from
 * tunnel.webability.io, an origin the browser trusts more than its own.
 */
export const STRIPPED_RESPONSE_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS,
  'set-cookie',
  'set-cookie2',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'strict-transport-security',
  // Recomputed by us: the body was decoded and re-encoded on the way through.
  'content-encoding',
  'content-length',
  // Cache policy is set by us, never inherited from the developer's machine.
  // A `public, immutable` Vite/Next asset would otherwise be stored by the
  // zone's CDN under the tunnel URL, whose cache key cannot include the secret
  // header — so a leaked tunnel id reads the cached body with no credential.
  'cache-control',
  'cdn-cache-control',
  'cloudflare-cdn-cache-control',
  'surrogate-control',
  'surrogate-key',
  // Headers that describe the ORIGIN, which is ours and not the tenant's. The
  // page runs on tunnel.webability.io — a sibling of app.webability.io, where
  // the dashboard session cookie lives — so a policy written by a developer's
  // machine is a policy written for an origin it does not own. Kept out, and
  // no replacement policy is written either: a `sandbox` CSP gives the page an
  // opaque origin, which breaks the JS apps we scan — relative fetch() becomes
  // cross-origin with `Origin: null` and is refused, and localStorage throws.
  // Isolating tunnels from our origin is a separate registrable domain, an
  // infra change, not a header.
  'content-security-policy',
  'content-security-policy-report-only',
  // Replaced by ours below: a wrong value changes how the body is read.
  'x-content-type-options',
  // Navigates the visitor without a click, to any URL the tenant names.
  'refresh',
])

/**
 * The only caching policy a tunnel response may leave with.
 *
 * A tunnel is a private preview of somebody's laptop, served from our zone's
 * edge. Nothing about it is cacheable by a shared cache: the credential is a
 * header, and shared caches key on the URL.
 */
export const TUNNEL_RESPONSE_CACHE_CONTROL = 'private, no-store'

/** A final status code. Anything else, a 101 included, is the client misbehaving. */
export function safeStatus(raw: unknown): number {
  const status = Number(raw)
  return Number.isInteger(status) && status >= 200 && status <= 599 ? status : 502
}

/**
 * Sanitise headers coming back from a developer's machine.
 *
 * Header VALUES are the dangerous part: a value containing CR or LF splits the
 * response, letting an untrusted machine inject a whole second response on our
 * origin. Node throws on some of these, but not reliably enough to be the only
 * defence.
 *
 * The cache policy is ours, not theirs, and it is stamped here rather than at
 * a call site so no path through the relay can forget it. `nosniff` is stamped
 * for the same reason: a tenant must not choose how its body is sniffed.
 *
 * No Content-Security-Policy is written, ours or the tenant's. The page stays
 * on our origin — a known gap left to a registrable-domain change — and a
 * `sandbox` policy would only paper over it by breaking every SPA we scan.
 */
export function safeResponseHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {
    'cache-control': TUNNEL_RESPONSE_CACHE_CONTROL,
    'x-content-type-options': 'nosniff',
  }
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'string') continue
    const name = key.toLowerCase()
    if (STRIPPED_RESPONSE_HEADERS.has(name)) continue
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) continue
    if (/[\r\n\0]/.test(value)) continue
    out[name] = value
  }
  return out
}

/** Hostnames that mean "the developer's own machine". */
const LOOPBACK_HOSTS: Record<string, true> = { '127.0.0.1': true, localhost: true, '[::1]': true }

/**
 * Mount a tenant's `Location` under the tunnel path.
 *
 * A redirect is written against the origin the app thinks it is running on, so
 * `/dashboard` means "my root", not "the tunnel's root". Forwarded verbatim it
 * leaves the mount and the caller gets our zone root's 404 — which a scan
 * records as the customer's own page. Same story for an absolute redirect to
 * the dev server: it names `127.0.0.1:3000`, an address a browser outside the
 * developer's machine can never reach.
 *
 * Left alone, deliberately:
 * - protocol-relative (`//host/x`) and external absolute URLs — somebody
 *   else's origin, and rewriting them would forge a redirect on ours.
 * - other local ports — a different process on the developer's machine, which
 *   we never registered and never vetted.
 * - path-relative values — browsers resolve them against the request URL,
 *   which is already inside `/t/<id>/`.
 */
export function rewriteLocation(location: string, tunnelId: string, port: number): string {
  if (!location) return location
  // `//evil.example/x` is an absolute URL, not a path: two slashes, no scheme.
  if (location.startsWith('//')) return location

  const prefix = `/t/${tunnelId}`

  if (location.startsWith('/')) {
    // Already mounted: `/t/<id>`, `/t/<id>/…`, `/t/<id>?…`, `/t/<id>#…`.
    if (
      location === prefix ||
      location.startsWith(`${prefix}/`) ||
      location.startsWith(`${prefix}?`) ||
      location.startsWith(`${prefix}#`)
    )
      return location
    return `${prefix}${location}`
  }

  let url: URL
  try {
    url = new URL(location)
  } catch {
    // Not absolute, not root-relative: path-relative, and already inside the mount.
    return location
  }
  if (LOOPBACK_HOSTS[url.hostname] !== true) return location
  const namedPort = url.port ? Number(url.port) : url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80
  if (namedPort !== port) return location
  return `${prefix}${url.pathname}${url.search}${url.hash}`
}

/**
 * Does this path try to escape, in any encoding?
 *
 * A literal `..` check is not enough. `%2e%2e%2f` survives it, and any static
 * middleware that percent-decodes before resolving (sirv, serve-static) then
 * serves files from outside the project root — so a secret holder reads
 * arbitrary files off the developer's machine, which is the precise thing this
 * guard exists to stop.
 *
 * Decoding is done repeatedly because `%252e` decodes to `%2e` and then to `.`.
 * A path that will not decode at all is refused rather than guessed at.
 */
export function hasTraversal(path: string): boolean {
  let current = path
  // Decode to a fixed point rather than a fixed number of rounds: a path
  // encoded more times than the round cap (e.g. `%2525252e` = `..` at 4x)
  // would otherwise still be encoded when the final `..` check runs and slip
  // through. The cap only guards against a pathological input that never
  // stabilises — which we refuse rather than forward.
  for (let i = 0; i < 10; i++) {
    if (current.includes('..')) return true
    // Backslashes are separators on Windows dev machines.
    if (/\\/.test(current)) return true
    let decoded: string
    try {
      decoded = decodeURIComponent(current)
    } catch {
      // Malformed encoding: refuse rather than forward something we cannot read.
      return true
    }
    if (decoded === current) return false
    current = decoded
  }
  // Still decoding after the cap: too deeply nested to vet — refuse.
  return true
}
