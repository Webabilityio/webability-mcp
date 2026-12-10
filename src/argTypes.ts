/**
 * Declared tool-argument types, enforced at the tool boundary (DEV-2096,
 * DEV-2101).
 *
 * An MCP caller passes whatever its model produced. A model that reads `url`
 * and sends `["https://example.com"]`, or `{"href": …}`, or a number is not
 * rare — PostHog shows `Scan failed: e.trim is not a function` eight times on
 * scan_page, twice on diff_scan, twice on detect_framework as
 * `e.split is not a function`, and five Buffer TypeErrors on scan_html's html.
 * Every one of those reached deep code and threw a raw TypeError, so the agent
 * got a stack-shaped string and could not see which argument was wrong.
 *
 * The schemas already declare the types. This reads them and refuses a
 * mismatched value before any handler, browser or network work, with the one
 * sentence an agent can act on. The message carries "must be", so
 * classifyToolError records it as `invalid_args` — a deliberate refusal, not
 * an `$exception` (see telemetry.ts).
 *
 * Deliberately narrow: string and array properties only. A number read as a
 * string or a boolean read as a number cannot throw; a string method called on
 * an array can, and an array argument silently ignored (a journey URL passed as
 * `autoNavigate: "https://…"`) hides a result the caller thinks it asked for.
 */

export interface SchemaProperty {
  type?: string | string[]
  items?: { type?: string }
}

export interface ToolArgSchema {
  properties?: Record<string, SchemaProperty>
  required?: readonly string[]
}

/** The value's shape, in the words the caller used. */
function got(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** What to send instead, for the arguments where an example removes all doubt. */
function fixFor(key: string): string {
  if (/^(url|startUrl|baselineUrl|pageUrl|page)$/.test(key)) return ' Pass one URL as a string, for example "https://example.com".'
  if (/^html$/.test(key)) return ' Pass the markup as one string, not an array of strings or a document object.'
  return ''
}

/**
 * The first wrong-typed declared argument, or null.
 *
 * `undefined` is absent — the handler's own "x is required" message is the
 * better answer there. `null` is a value the caller sent, so it is refused on
 * a required key and treated as absent on an optional one: `minImpact: null`
 * should read as "not set", while `url: null` is not a URL.
 */
export function argTypeError(tool: string, schema: ToolArgSchema | undefined, args: Record<string, unknown> | undefined): string | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  const props = schema?.properties
  if (!props) return null
  const required = schema?.required ?? []

  for (const [key, prop] of Object.entries(props)) {
    if (!(key in args)) continue
    const value = args[key]
    if (value === undefined) continue
    if (value === null && !required.includes(key)) continue

    const declared = Array.isArray(prop.type) ? prop.type : [prop.type]
    if (declared.includes('string') && declared.length === 1 && typeof value !== 'string') {
      return `Error: ${key} must be a string (got ${got(value)}).${fixFor(key)} [${tool}]`
    }
    if (declared.includes('array') && !Array.isArray(value)) {
      const ofStrings = prop.items?.type === 'string' ? ' of strings' : ''
      return `Error: ${key} must be an array${ofStrings} (got ${got(value)}).${fixFor(key)} [${tool}]`
    }
  }

  return null
}
