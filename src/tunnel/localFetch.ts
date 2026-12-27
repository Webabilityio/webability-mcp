/**
 * Serving one request from the local dev server.
 *
 * This is the security-critical half of the client — the part that decides what
 * leaves the developer's machine. It is kept free of the tunnel's WebSocket: the
 * only transport it speaks is HTTP, over `fetch`.
 */
import { LOOPBACK_DIAL_HOSTS, localTargetUrl } from './requestGuard'

/** Cap on what one local response may return, matching the relay's own limit. */
const MAX_LOCAL_BYTES = 10 * 1024 * 1024
const LOCAL_TIMEOUT_MS = 15_000

type LocalRequest = { path: string; method?: string; headers?: Record<string, string> }
type LocalResult = { status: number; headers: Record<string, string>; bodyBase64: string } | { error: string }

/**
 * Socket errors that mean the connection was never established: nothing is
 * listening on that address, or the host has no route to it (an IPv6-less
 * machine dialling ::1). Only these say "try the other loopback address".
 * Anything else — a reset, a malformed reply, a body cut short — means a
 * server on THIS address accepted the connection, and asking the other
 * address could return a different app that happens to share the port.
 */
const NOT_LISTENING_CODES = new Set(['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH'])

/** Thrown by `fetchFromLoopback` only when the address never accepted the connection. */
class NotListeningError extends Error {
  override name = 'NotListeningError'
}

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

/** True when undici's `fetch failed` wraps a connection that was never made. */
function isNotListening(err: unknown): boolean {
  const cause = (err as { cause?: unknown } | null)?.cause ?? err
  if (cause instanceof AggregateError) return cause.errors.length > 0 && cause.errors.every((e) => NOT_LISTENING_CODES.has(errorCode(e) ?? ''))
  return NOT_LISTENING_CODES.has(errorCode(cause) ?? '')
}

function describe(err: unknown): string {
  const code = errorCode((err as { cause?: unknown } | null)?.cause) ?? errorCode(err)
  return code ?? (err as Error)?.name ?? 'Error'
}

/**
 * One attempt, against ONE loopback address.
 *
 * Throws `NotListeningError` only when the connection was never established —
 * that is the caller's signal to try the other loopback address. An AbortError
 * (the deadline) is rethrown as-is. Every other failure happened after a
 * server on this address accepted the connection, so it comes back as a
 * result naming this address and is never retried elsewhere. An HTTP error
 * status is a real answer and also comes back as a result.
 */
async function fetchFromLoopback(host: (typeof LOOPBACK_DIAL_HOSTS)[number], port: number, msg: LocalRequest, fetchImpl: typeof fetch): Promise<LocalResult> {
  const target = localTargetUrl(port, msg.path, host)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOCAL_TIMEOUT_MS)
  const origin = `http://${host}:${port}`
  try {
    let res: Response
    try {
      res = await fetchImpl(target, {
        method: msg.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: msg.headers ?? {},
        redirect: 'manual',
        signal: controller.signal,
      })
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err
      if (isNotListening(err)) throw new NotListeningError(describe(err))
      return { error: `${origin} accepted the connection but did not send a valid response (${describe(err)})` }
    }
    // Streamed, with a running total. `arrayBuffer()` downloads and allocates
    // the WHOLE response before any cap could be applied, so an unbounded local
    // endpoint exhausts this process's memory no matter what the cap says —
    // and a leaked credential can fire several of those at once. The limit has
    // to stop the transfer, not describe it afterwards.
    const chunks: Buffer[] = []
    let total = 0
    let oversized = false
    if (res.body) {
      try {
        for await (const chunk of res.body as any) {
          const buf = Buffer.from(chunk)
          total += buf.length
          if (total > MAX_LOCAL_BYTES) {
            // Return FIRST, abort after. Aborting while the async iterator is
            // still active makes its close step reject with AbortError, which
            // the caller then reports as a timeout — a confusing wrong answer
            // for a response that was simply too big.
            oversized = true
            break
          }
          chunks.push(buf)
        }
      } catch (err) {
        // The deadline firing mid-body is still a timeout.
        if ((err as Error)?.name === 'AbortError') throw err
        // Headers arrived, then the stream broke. This address answered, so
        // the other one is never asked, and a truncated page never passes as
        // a whole one.
        return { error: `${origin} answered, then the response broke off mid-transfer (${describe(err)})` }
      }
    }
    if (oversized) {
      controller.abort()
      return { error: 'local response too large' }
    }
    const buffer = Buffer.concat(chunks)
    // Node's fetch transparently decodes gzip/br but leaves the original
    // content-encoding and content-length in place. Forwarded as-is, the
    // caller tries to gunzip plain bytes and the scan sees a broken page.
    // safeResponseHeaders drops both; this keeps the client honest too.
    const headers: Record<string, string> = {}
    res.headers.forEach((value, key) => {
      const name = key.toLowerCase()
      if (name === 'content-encoding' || name === 'content-length') return
      headers[name] = value
    })
    return { status: res.status, headers, bodyBase64: buffer.toString('base64') }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Serve ONE request from the local dev server.
 *
 * Exported for tests: the interesting cases here are a relay that misbehaves
 * and a dev server that is not running, and both should be provable without a
 * live socket.
 *
 * Both loopback addresses are tried. A dev server started with
 * `listen(0, 'localhost')` lands on ::1 alone, and dialling only 127.0.0.1
 * makes a running server look dead — the audit then tells the customer their
 * machine stopped answering. The host list is a constant, so this stays a
 * loopback-only fetch: the port is still the only thing that came from the
 * developer, and neither value comes from the relay.
 */
export async function serveLocalRequest(port: number, msg: LocalRequest, fetchImpl: typeof fetch = fetch): Promise<LocalResult> {
  // Validate BEFORE any attempt: a hostile path is the relay's fault, not the
  // dev server's, so it is reported as such and never retried.
  try {
    localTargetUrl(port, msg.path)
  } catch (err) {
    return { error: (err as Error).message }
  }

  let lastError: Error | undefined
  for (const host of LOOPBACK_DIAL_HOSTS) {
    try {
      return await fetchFromLoopback(host, port, msg, fetchImpl)
    } catch (err) {
      lastError = err as Error
      // A hang is not a closed port: one means the server is listening but
      // slow, deadlocked, or waiting on something, the other that it never
      // started. They have different fixes, so they get different sentences —
      // and only a CLOSED port is worth asking on the other loopback address.
      // Retrying a listening server would wait out the deadline twice and blame
      // the address that was never the problem.
      if (lastError.name === 'AbortError') {
        return { error: `http://${host}:${port} timed out after ${LOCAL_TIMEOUT_MS / 1000}s — the page is still loading or the dev server is stuck` }
      }
      // fetchFromLoopback turns every post-connect failure into a result, so
      // anything else thrown here is unexpected: report it, do not retry.
      if (!(lastError instanceof NotListeningError)) {
        return { error: `http://${host}:${port} failed (${describe(lastError)})` }
      }
    }
  }
  // Nothing answered on either loopback address — almost always "nothing is
  // listening on that port". Say so plainly, naming both addresses, rather than
  // leaking a stack to the relay.
  const targets = LOOPBACK_DIAL_HOSTS.map((host) => `http://${host}:${port}`).join(' or ')
  return { error: `could not reach ${targets} — is your dev server running? (${lastError?.message || lastError?.name || 'Error'})` }
}
