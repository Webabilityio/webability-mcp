/**
 * Scoped tool surfaces (DEV-1599).
 *
 * The gap: every client loaded all 22 tool descriptions, including tools its
 * session could not use — which is a worse tool-choice prior for a small model
 * and a cost on every request. Sentry hides the discovery tools its scoped URL
 * no longer needs; this is the same idea, as a named preset.
 *
 * What this pins:
 * 1. A preset is OMITTED from tools/list, not refused at call time.
 * 2. Each preset can finish the job it names, so nothing it needs is hidden.
 * 3. `instructions` says what was hidden and how to get it back.
 * 4. A stale call for a hidden tool gets a sentence, not "Unknown tool".
 * 5. The CLI's `--tools` list and this one cannot drift apart.
 */
import './setup.ts'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HOME = mkdtempSync(join(tmpdir(), 'wa-toolset-home-'))
process.env.HOME = HOME
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
delete process.env.WEBABILITY_API_KEY
delete process.env.ABILYO_API_KEY

import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createServer } from '../src/server.ts'
import { CARD_URL, INFO_PATH, INFO_URL, infoMarkdown } from '../src/info.ts'
import { PUBLIC_URL } from '../src/signIn.ts'
import { SERVER_CARD_PATH } from '../src/serverCard.ts'
import { TOOLSET_ENV, TOOLSET_NAMES, TOOLSET_PARAM, TOOLSETS, parseToolset, sameToolset, toolsetTools } from '../src/toolset.ts'

const MCP_SRC = dirname(dirname(fileURLToPath(import.meta.url)))
/**
 * The CLI source this file reads for the drift checks. In the monorepo it is
 * `../cli` from `mcp/`; the published mirror puts `mcp/` at its own root and
 * carries a copy at `cli/` (scripts/build-mirror.mjs), because a preset list
 * that drifts from the CLI is exactly what a published package must not ship.
 * Reading only the monorepo path made both checks ENOENT in the mirror build,
 * which failed Publish and left npm a release behind.
 */
const CLI_ROOT = [join(MCP_SRC, '..', 'cli'), join(MCP_SRC, 'cli')].find((p) => existsSync(p))
// generate_report_pdf writes its PDF into the working directory, and the audit
// preset keeps it. Run in the temp home so a test run never dirties the repo.
const ORIGINAL_CWD = process.cwd()
process.chdir(HOME)

after(() => {
  process.chdir(ORIGINAL_CWD)
  rmSync(HOME, { recursive: true, force: true })
})

async function connect(opts: Record<string, unknown> = {}) {
  const [c, s] = InMemoryTransport.createLinkedPair()
  const cl = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  await Promise.all([createServer(opts as any).connect(s), cl.connect(c)])
  return cl
}

async function listed(opts: Record<string, unknown> = {}) {
  const cl = await connect(opts)
  const names = (await cl.listTools()).tools.map((t) => t.name)
  const instructions = cl.getInstructions() ?? ''
  await cl.close()
  return { names, instructions }
}

async function call(name: string, args: Record<string, unknown>, opts: Record<string, unknown> = {}) {
  const cl = await connect(opts)
  const r: any = await cl.callTool({ name, arguments: args })
  await cl.close()
  return { isError: r.isError === true, text: r.content.map((x: any) => x.text).join('\n') }
}

const PRESETS = TOOLSET_NAMES.filter((n): n is Exclude<(typeof TOOLSET_NAMES)[number], 'all'> => n !== 'all')

test('the info resource describes the presets that actually exist', async () => {
  // DEV-1604: an agent arrives with 22 tool descriptions and no call order.
  // The document is DERIVED from toolset.ts, so a renamed preset or an entry
  // left out of its own preset must fail here, not read as a stale promise.
  const cl = await connect({})
  const { resources } = await cl.listResources()
  const info = resources.find((r) => r.uri === 'webability://info')
  assert.ok(info, `webability://info must be listed: ${resources.map((r) => r.uri).join(', ')}`)
  const read: any = await cl.readResource({ uri: 'webability://info' })
  await cl.close()
  const text = String(read.contents?.[0]?.text ?? '')
  assert.ok(text.length > 400, 'the info document must be more than a heading')

  for (const name of TOOLSET_NAMES) {
    assert.match(text, new RegExp(`\\?\?tools=${name}|### ${name}`), `info must name the "${name}" preset`)
  }
  for (const preset of PRESETS) {
    const entry = TOOLSETS[preset].entry
    assert.ok(TOOLSETS[preset].tools.includes(entry), `${preset}'s entry "${entry}" must be in its own tool list`)
    assert.ok(text.includes(`\`${entry}\``), `info must name ${preset}'s entry tool ${entry}`)
  }
  // The local-only tools are described as local-only, not advertised as hosted.
  assert.match(text, /find_source|scan_history|generate_report_pdf/)
})

test('the info document describes the edition that is serving it', async () => {
  // stdio is Lite: the audit and vision tools are listed stubs that run on
  // hosted Full, so the hosted sentence ("OAuth sign-in ... unlocks") is a
  // promise this transport cannot keep. The hosted copy keeps that wording.
  const lite = await connect({})
  const liteRead: any = await lite.readResource({ uri: 'webability://info' })
  await lite.close()
  const liteText = String(liteRead.contents?.[0]?.text ?? '')
  assert.match(liteText, /Lite/, 'the local document must say it is Lite')
  assert.match(liteText, /hosted Full/, 'and must say where the audit tools actually run')
  assert.match(liteText, /webability login/, 'and the command that signs in for account tools')
  // Two claims that were false on this transport: Lite has no per-IP limiter
  // (anonGate is wired into http.ts only), and `webability login` cannot make a
  // FULL_ONLY_TOOLS entry run — handleCallTool refuses those before it reads a
  // token, so connecting hosted Full is the only path.
  assert.doesNotMatch(liteText, /fair-use limits per IP/, 'stdio has no per-IP limiter')
  assert.match(liteText, /no per-IP limiter/)
  assert.match(liteText, /only way to run them/)

  const hosted = await connect({ remote: true, authToken: 'test-token' })
  const hostedRead: any = await hosted.readResource({ uri: 'webability://info' })
  await hosted.close()
  const hostedText = String(hostedRead.contents?.[0]?.text ?? '')
  assert.doesNotMatch(hostedText, /This is Lite/, 'the hosted document must not call itself Lite')
  assert.match(hostedText, /OAuth sign-in with a free account unlocks/)
  assert.doesNotMatch(hostedText, /runs on hosted Full, not here/)
})

test('the document cites the origin it is served from', () => {
  // MCP_PUBLIC_URL exists so a self-hosted deployment does not tell readers
  // that mcp.webability.io is "this document".
  assert.equal(INFO_URL, `${PUBLIC_URL}${INFO_PATH}`)
  assert.equal(CARD_URL, `${PUBLIC_URL}${SERVER_CARD_PATH}`)
  const text = infoMarkdown()
  assert.ok(text.includes(`- This document: ${INFO_URL}`), 'info must cite its own URL')
  assert.ok(text.includes(`- Server card: ${CARD_URL}`), 'and the card on the same origin')
})

test('a preset omits tools from tools/list instead of refusing them later', async () => {
  const all = await listed({})
  assert.ok(all.names.length >= 20, `the unscoped surface should be the full catalog, got ${all.names.length}`)

  for (const preset of PRESETS) {
    const scoped = await listed({ toolset: preset })
    assert.ok(scoped.names.length > 0, `${preset} must list something`)
    assert.ok(scoped.names.length < all.names.length, `${preset} must list fewer tools than the unscoped surface`)
    // Nothing outside the preset is advertised, and nothing inside it is missing.
    assert.deepEqual([...scoped.names].sort(), [...toolsetTools(preset)].sort(), `${preset} lists exactly its own tools`)
  }
})

test('every preset can finish the job it names', async () => {
  // The loop the docs promise: find → detect → fix → verify. A preset that
  // hid one of these would leave an agent mid-loop with no way forward.
  const fix = new Set(toolsetTools('fix'))
  for (const tool of ['scan_page', 'detect_framework', 'generate_ai_fix', 'verify_fix']) {
    assert.ok(fix.has(tool), `fix must keep ${tool}`)
  }
  const scan = new Set(toolsetTools('scan'))
  for (const tool of ['scan_page', 'flow_scan', 'get_rules', 'check_aria', 'check_color_contrast']) {
    assert.ok(scan.has(tool), `scan must keep ${tool}`)
  }
  const audit = new Set(toolsetTools('audit'))
  for (const tool of ['start_audit', 'get_audit', 'visual_audit', 'scan_page']) {
    assert.ok(audit.has(tool), `audit must keep ${tool}`)
  }
  const setup = new Set(toolsetTools('setup'))
  for (const tool of ['add_site', 'list_sites', 'get_install_snippet', 'scan_page', 'detect_framework']) {
    assert.ok(setup.has(tool), `setup must keep ${tool}`)
  }
  // Both meta tools are kept everywhere: an agent still has to look up a rule
  // and complain about a bad result.
  for (const preset of PRESETS) {
    for (const tool of ['search_docs', 'submit_feedback']) {
      assert.ok(toolsetTools(preset).includes(tool), `${preset} must keep ${tool}`)
    }
  }
})

test('every preset keeps the tools its own shipped skill tells the agent to call', async () => {
  // `mcp install --tools audit` still writes every skill, so a preset that
  // hides a tool its skill names hands the agent a refusal mid-task. Parse the
  // skills and compare, instead of trusting two lists to stay in step.
  assert.ok(CLI_ROOT, 'the cli source must be beside mcp/ or inside it')
  const catalog = new Set((await listed({})).names)
  const skills = join(CLI_ROOT, 'skills')
  const pairs: Array<[string, string]> = [
    ['webability-fix', 'fix'],
    ['webability-audit', 'audit'],
    ['webability-setup', 'setup'],
  ]
  for (const [skill, preset] of pairs) {
    const md = readFileSync(join(skills, skill, 'SKILL.md'), 'utf8')
    const named = new Set(
      [...md.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)].map((m) => m[1]!).filter((n) => catalog.has(n)),
    )
    assert.ok(named.size >= 3, `${skill} should name at least three tools, found ${[...named].join(', ')}`)
    const kept = new Set(toolsetTools(preset as any))
    const missing = [...named].filter((n) => !kept.has(n))
    assert.deepEqual(missing, [], `${preset} hides ${missing.join(', ')}, which ${skill} tells the agent to call`)
  }
})

test('every preset name is a real tool, and no two presets are the same set', async () => {
  const all = new Set((await listed({})).names)
  for (const preset of PRESETS) {
    for (const tool of toolsetTools(preset)) assert.ok(all.has(tool), `${preset} names ${tool}, which is not in the catalog`)
    for (const other of PRESETS) {
      if (other === preset) continue
      assert.equal(sameToolset(preset, other), false, `${preset} and ${other} are the same set`)
    }
  }
})

test('instructions name the surface, its size, and the switch back', async () => {
  const scoped = await listed({ toolset: 'scan' })
  assert.match(scoped.instructions, /This session's tool surface/)
  assert.match(scoped.instructions, /`scan` toolset/)
  assert.match(scoped.instructions, new RegExp(TOOLSET_ENV), 'a local caller must be told the env var')
  assert.match(scoped.instructions, /hidden, not broken/)

  const hosted = await listed({ remote: true, anonymous: true, toolset: 'fix' })
  assert.match(hosted.instructions, new RegExp(`${TOOLSET_PARAM}=all`), 'a hosted caller must be told the query param')

  const unscoped = await listed({})
  assert.doesNotMatch(unscoped.instructions, /This session's tool surface/, 'no section when nothing is hidden')
})

test('a call for a hidden tool says why, and how to get it back', async () => {
  const r = await call('find_source', { selector: '#a', url: 'https://example.com' }, { toolset: 'scan' })
  assert.equal(r.isError, true)
  assert.match(r.text, /not in this session's "scan" toolset/)
  assert.match(r.text, new RegExp(TOOLSET_ENV))
  // It is not "Unknown tool": the tool exists, this session asked for less.
  assert.doesNotMatch(r.text, /Unknown tool/)

  const kept = await call('get_rules', { query: 'contrast' }, { toolset: 'scan' })
  assert.equal(kept.isError, false, kept.text)
})

test('a hidden local-only tool is refused, not executed', async () => {
  // generate_report_pdf and scan_history are handled above the rest of the
  // dispatch and are in no scan/fix/setup preset: without a guard before their
  // handlers, a scoped session could still run them.
  const pdf = await call('generate_report_pdf', { url: 'https://example.com', issues: [{ type: 'missing_alt' }] }, { toolset: 'scan' })
  assert.equal(pdf.isError, true, pdf.text)
  assert.match(pdf.text, /not in this session's "scan" toolset/)

  const history = await call('scan_history', {}, { toolset: 'scan' })
  assert.equal(history.isError, true, history.text)
  assert.match(history.text, /not in this session's "scan" toolset/)

  // The audit preset keeps them, because its skill names them.
  const keptPdf = await call('generate_report_pdf', { url: 'https://example.com', issues: [{ type: 'missing_alt' }] }, { toolset: 'audit' })
  assert.doesNotMatch(keptPdf.text, /not in this session/)
})

test('an unknown preset fails loudly, naming the presets', async () => {
  await assert.rejects(
    async () => {
      const cl = await connect({ toolset: 'scann' })
      await cl.close()
    },
    /Unknown toolset "scann"\. Use one of: all, scan, fix, audit, setup/,
  )
})

test('parseToolset treats unset and "all" the same, and normalises case', () => {
  assert.deepEqual(parseToolset(undefined), { name: 'all', tools: null })
  assert.deepEqual(parseToolset(''), { name: 'all', tools: null })
  assert.deepEqual(parseToolset('ALL'), { name: 'all', tools: null })
  const scan = parseToolset(' Scan ')
  assert.equal(scan.name, 'scan')
  assert.ok('tools' in scan && scan.tools?.has('scan_page'))
  assert.equal(parseToolset(7 as unknown as string).name, undefined as unknown as string)
})

test('the hosted surface never offers a local-file tool, scoped or not', async () => {
  for (const preset of ['all', ...PRESETS]) {
    const { names } = await listed({ remote: true, anonymous: true, toolset: preset })
    for (const local of ['find_source', 'scan_history', 'generate_report_pdf']) {
      assert.ok(!names.includes(local), `${preset} on hosted must not list ${local}`)
    }
  }
})

test("the CLI's --tools list is the same list as this server's", () => {
  // Two packages, no shared dependency: mcp does not depend on cli. Read the
  // constant out of the source rather than trusting a comment.
  assert.ok(CLI_ROOT, 'the cli source must be beside mcp/ or inside it')
  const src = readFileSync(join(CLI_ROOT, 'src', 'mcp-install.ts'), 'utf8')
  const line = src.match(/export const TOOLSET_PRESETS = \[([^\]]*)\]/)?.[1]
  assert.ok(line, 'TOOLSET_PRESETS must exist in cli/src/mcp-install.ts')
  const cliNames = [...line.matchAll(/'([a-z]+)'/g)].map((m) => m[1])
  assert.deepEqual(cliNames, [...TOOLSET_NAMES], `${TOOLSET_ENV}/--tools presets drifted between cli and mcp`)
  for (const preset of PRESETS) assert.ok(TOOLSETS[preset].summary.length > 10, `${preset} needs a summary for instructions`)
})
