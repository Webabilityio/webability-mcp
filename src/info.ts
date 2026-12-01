/**
 * Orientation document (DEV-1604).
 *
 * An agent that lands on this server gets 22 tool descriptions and no call
 * order. Nothing told it which tool starts a fix loop, or that the surface can
 * be scoped to a named preset — so it guessed from prose. Manufact's hosted
 * server answers this with a `manufact://info` resource; this is ours.
 *
 * Everything here is DERIVED from `toolset.ts`: the preset names, their
 * entries and their tools. A preset that is renamed, or an entry that is
 * removed from its own preset, fails the assertions in `test/toolset.test.ts`
 * instead of leaving this document describing a server that no longer exists.
 *
 * The document is EDITION-AWARE: stdio is Lite, where the audit and vision
 * tools are listed stubs that run on hosted Full, so the same paragraphs
 * cannot describe both. `infoMarkdown` takes the edition, and `server.ts`
 * passes the one it was created with.
 */
import { PUBLIC_URL } from './signIn.js'
import { TOOLSET_NAMES, TOOLSETS, type ToolsetName } from './toolset.js'

export const INFO_RESOURCE_URI = 'webability://info'
/** Served as text/plain by `http.ts` for clients that read a URL, not a resource. */
export const INFO_PATH = '/llms.txt'
/** Derived from MCP_PUBLIC_URL, so a self-hosted origin cites itself. */
export const INFO_URL = `${PUBLIC_URL}${INFO_PATH}`
const HOSTED_URL = 'https://mcp.webability.io/mcp'
/** The card path is `serverCard.ts`'s; a test pins this to SERVER_CARD_PATH. */
export const CARD_URL = `${PUBLIC_URL}/.well-known/mcp/server-card.json`

export interface InfoEdition {
  /** stdio server: no OAuth, and the audit/vision tools only run on Full. */
  lite?: boolean
}

const FIX_LOOP = [
  'scan_page — measure the page, read issues[].fix.op and issues[].fixability',
  'get_rules — the exact criterion behind an issue, when the message is not enough',
  'detect_framework — React/Vue/static, so the fix lands in the right file',
  'generate_ai_fix — a patch for one issue, with the reason it is safe',
  'edit the source, then verify_fix — re-scan that element and say whether the violation is gone',
]

const auditLoop = (lite: boolean) => [
  'scan_page — the automated pass',
  lite
    ? 'start_audit — the full-site audit; runs on hosted Full, not here (free with an account), then get_audit to poll it'
    : 'start_audit — the full-site audit (needs an account), then get_audit to poll it',
  lite
    ? 'visual_audit — focus visibility, target size, icon contrast; also hosted Full only'
    : 'visual_audit — the checks axe cannot make: focus visibility, target size, icon contrast',
  'generate_report_pdf — a report to send (local MCP only)',
]

const SETUP_LOOP = [
  'add_site — register the site on the account',
  'get_install_snippet — the widget embed for that site',
  'scan_page — confirm the widget did not introduce anything',
]

/**
 * One line per preset. `entry` is the tool to call first, and it is defined on
 * the preset itself so the two cannot disagree.
 */
function presetSection(name: ToolsetName): string {
  if (name === 'all') {
    const every = TOOLSETS
    return `### all\n\nThe full surface. Entry: \`scan_page\`. ${Object.keys(every).length} named presets exist (${TOOLSET_NAMES.filter((n) => n !== 'all').join(', ')}); ask for one with \`?tools=<preset>\` on the endpoint or \`WEBABILITY_MCP_TOOLSET\` on stdio.`
  }
  const preset = TOOLSETS[name]
  return `### ${name}\n\n${preset.summary}. Entry: \`${preset.entry}\`.\n\nTools: ${preset.tools.map((t) => `\`${t}\``).join(', ')}`
}

export function infoMarkdown(edition: InfoEdition = {}): string {
  const lite = edition.lite === true
  return [
    '# WebAbility MCP',
    '',
    lite
      ? `Web accessibility scanning and fixes: WCAG 2.2, ADA, Section 508 and EAA. This is Lite — local, free, no account, and no per-IP limiter (that is the hosted tier). Scan, fix, verify and the HTML checks run here with no sign-in. \`visual_audit\`, \`start_audit\` and \`get_audit\` are listed but run only on hosted Full (free with a WebAbility account): connecting ${HOSTED_URL} is the only way to run them. \`webability login\` signs this machine in for the account tools — \`add_site\`, \`list_sites\`, \`create_upgrade_link\`.`
      : 'Web accessibility scanning and fixes: WCAG 2.2, ADA, Section 508 and EAA. Anonymous access works for the scan and check tools under per-IP fair-use limits; OAuth sign-in with a free account unlocks the site, audit and vision tools.',
    '',
    '## Start here',
    '',
    '1. Pick a preset. The surface is scopeable, and a smaller surface makes a model more reliable:',
    '',
    ...TOOLSET_NAMES.map((n) => `   - \`?tools=${n}\` — ${n === 'all' ? 'the full surface' : TOOLSETS[n].summary}`),
    '',
    '2. Call the preset\'s entry tool. If a tool is outside your preset it is absent from `tools/list`, and calling it by name answers which preset hid it and how to switch.',
    '',
    '3. Read the result before acting: every issue carries `fix.op` (`add-attribute`, `set-attribute`, `remove-attribute`, `add-element`, `remove-element`, `add-text-content`, `suggest`) and a `fixability` tier. `mechanical` applies as written, `contextual` needs your judgement, `visual` needs rendered output.',
    '',
    '## Presets',
    '',
    ...TOOLSET_NAMES.map((n) => presetSection(n) + '\n'),
    'A preset is a surface declaration, not a permission. It cannot grant anything the transport or the account already refuses, and `all` is always safe.',
    '',
    '## The fix loop',
    '',
    ...FIX_LOOP.map((s, i) => `${i + 1}. ${s}`),
    '',
    'Every issue has a stable `selector`. Pass it, the page URL and the fix to `verify_fix` after editing; a fix is not done until that says so.',
    '',
    '## The audit loop',
    '',
    ...auditLoop(lite).map((s, i) => `${i + 1}. ${s}`),
    '',
    '## The setup loop',
    '',
    ...SETUP_LOOP.map((s, i) => `${i + 1}. ${s}`),
    '',
    '## Pages that are not ready when they load',
    '',
    'A consent wall, a sign-in form or a tab that has to be opened hides the page you meant to measure. Pass:',
    '',
    '- `cookies: [{name, value}]` — a session cookie. Set on that call\'s browser context only. Never stored, never echoed.',
    '- `interactions: [{click}, {fill}, {waitFor}, {wait}]` — up to 10 steps, run after load and before any detector.',
    '',
    'The result lists every step under `setup`, and a failed step is named. The scan then measures the page the step left behind, so read that line before trusting the findings.',
    '',
    '## Local-only tools',
    '',
    '`find_source`, `scan_history` and `generate_report_pdf` read your machine, so they exist on the stdio server and are absent on the hosted one. A hosted fix record carries the file instead.',
    '',
    '## Agent skills',
    '',
    '`npx @webability/cli mcp install` writes the coding-agent skills (`webability-fix`, `webability-audit`, `webability-setup`) beside your MCP config. Each skill names the tools its own preset keeps.',
    '',
    '## More',
    '',
    '- Setup and auth: https://www.webability.io/docs/mcp',
    `- Server card: ${CARD_URL}`,
    '- This document: ' + INFO_URL,
    '',
  ].join('\n')
}

export function infoResource() {
  return {
    uri: INFO_RESOURCE_URI,
    name: 'info',
    title: 'WebAbility MCP — start here',
    description: 'The catalog, the presets and the call order, so an agent does not have to infer them from 22 tool descriptions.',
    mimeType: 'text/markdown',
  }
}

export function infoResourceContents(edition: InfoEdition = {}) {
  return { contents: [{ uri: INFO_RESOURCE_URI, mimeType: 'text/markdown', text: infoMarkdown(edition) }] }
}
