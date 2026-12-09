/**
 * The Node versions this server runs on (DEV-2092). Keep equal to package.json "engines".
 * - jsdom 29 (scan_html, check_aria on html) require()s an ESM-only dependency, which Node
 *   loads only from ^20.19.0 / ^22.12.0.
 * - posthog-node needs ^20.20.0 || >=22.22.0, the stricter of the two.
 */
export const NODE_RANGE = '^20.20.0 || >=22.22.0'

const parse = (v: string): [number, number, number] => {
  const [a = 0, b = 0, c = 0] = v.replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0)
  return [a, b, c]
}
const atLeast = (v: [number, number, number], min: [number, number, number]) =>
  v[0] !== min[0] ? v[0] > min[0] : v[1] !== min[1] ? v[1] > min[1] : v[2] >= min[2]

/** null when `version` is supported, else the one message to print before exiting. */
export function nodeVersionProblem(version: string = process.versions.node): string | null {
  const v = parse(version)
  const ok = (v[0] === 20 && atLeast(v, [20, 20, 0])) || atLeast(v, [22, 22, 0])
  if (ok) return null
  return `WebAbility MCP needs Node 20.20.0 or newer on Node 20, or Node 22.22.0 or newer (engines: ${NODE_RANGE}). ` +
    `This is Node ${version}. Upgrade Node (for example \`nvm install 22\`) and start the server again.`
}
