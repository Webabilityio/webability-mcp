/**
 * The public host names the suite passes to hosted tool calls. The hosted SSRF
 * guard resolves a name before anything is fetched, so without this a slow
 * resolver on the runner fails a release (DEV-2399). Each gets one fixed public
 * address; every other name goes to the real lookup. Loaded by the `test` script.
 */
import dnsPromises from 'node:dns/promises'

const OFFLINE_HOSTS = new Set(['www.webability.io', 'tunnel.webability.io', 'example.com', 'www.usa.gov'])
const realLookup = dnsPromises.lookup

;(dnsPromises as any).lookup = async (host: string, options?: { all?: boolean }) => {
  if (!OFFLINE_HOSTS.has(host)) return realLookup(host, options as any)
  const address = { address: '93.184.215.14', family: 4 }
  return options?.all ? [address] : address
}
