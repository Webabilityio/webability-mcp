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
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
import { TOOLSET_ENV, TOOLSET_NAMES, TOOLSET_PARAM, TOOLSETS, parseToolset, sameToolset, toolsetTools } from '../src/toolset.ts'

const MCP_SRC = dirname(dirname(fileURLToPath(import.meta.url)))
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
  const catalog = new Set((await listed({})).names)
  const skills = join(MCP_SRC, '..', 'cli', 'skills')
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
  const src = readFileSync(join(MCP_SRC, '..', 'cli', 'src', 'mcp-install.ts'), 'utf8')
  const line = src.match(/export const TOOLSET_PRESETS = \[([^\]]*)\]/)?.[1]
  assert.ok(line, 'TOOLSET_PRESETS must exist in cli/src/mcp-install.ts')
  const cliNames = [...line.matchAll(/'([a-z]+)'/g)].map((m) => m[1])
  assert.deepEqual(cliNames, [...TOOLSET_NAMES], `${TOOLSET_ENV}/--tools presets drifted between cli and mcp`)
  for (const preset of PRESETS) assert.ok(TOOLSETS[preset].summary.length > 10, `${preset} needs a summary for instructions`)
})
