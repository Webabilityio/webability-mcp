/**
 * A test run must never reach WebAbility's production hosts: failed test calls
 * look like failed customer scans in the scan feed and the API log (DEV-2438).
 *
 * Importing this points the API at a closed local port, turns scan telemetry
 * off, and refuses every connection to a webability.io host. A refused call
 * must also fail the file (`assertNoProductionCalls`), because the judge and
 * telemetry calls swallow their network errors.
 *
 * It must be the first import: several modules read the address when they load.
 * The core and cli suites use it too. It lives here because the public mirror
 * ships this folder alone. Only this process is guarded. A server a test starts inherits the settings,
 * and Chromium opens its own connections.
 */
import net from 'node:net'

process.env.WEBABILITY_API_URL ??= 'http://127.0.0.1:9'
process.env.WEBABILITY_API_BASE ??= 'http://127.0.0.1:9'
process.env.WEBABILITY_SCAN_TELEMETRY ??= 'off'

const PRODUCTION = /(^|\.)webability\.io$/i
const refused: string[] = []

type ConnectOptions = { host?: string; servername?: string }
const realConnect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  // net.connect passes [options, callback] as one array, tls.connect the options, others (port, host).
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const { host, servername } = (typeof first === 'object' && first ? first : { host: args[1] }) as ConnectOptions
  const production = [host, servername].find((name) => typeof name === 'string' && PRODUCTION.test(name))
  if (!production) return realConnect.apply(this, args)
  refused.push(production)
  process.nextTick(() => this.destroy(new Error(`test tried to connect to production host ${production}`)))
  return this
} as typeof net.Socket.prototype.connect

export function assertNoProductionCalls(): void {
  if (refused.length) throw new Error(`tests tried to connect to production ${refused.length} time(s): ${[...new Set(refused)].join(', ')}. Use a local fake server.`)
}
