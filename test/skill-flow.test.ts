/**
 * End-to-end proof for the `webability-fix` skill (DEV-1600): the exact order
 * the skill tells an agent to follow, against a real page with real violations,
 * through the real tool handlers. No model in the loop — this pins the tools
 * and the stop rule; the skill is what tells an agent to use them in this order.
 *
 * It also pins the negative: `verify_fix` must FAIL before the edit. The most
 * expensive failure a fix skill can cause is "done!" on an unfixed element, so
 * that case is asserted here rather than trusted to prose.
 */
import './setup.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'wa-skill-flow-'))
process.env.HOME = HOME
process.env.WEBABILITY_SCAN_LOG = 'off'
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_JUDGE = 'off'
delete process.env.WEBABILITY_API_KEY
delete process.env.ABILYO_API_KEY

import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { createServer } from '../src/server.ts'

after(() => rmSync(HOME, { recursive: true, force: true }))

test('the fix skill loop: scan, detect, verify(no), edit, verify(yes), re-scan clean', async () => {
  // One page, two versions. The edit is the one the skill asks for: a real alt
  // on the image, and text that clears 4.5:1.
  let fixed = false
  const html = () => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Skill flow</title></head>
<body><main><h1>Report</h1>
<img id="chart" src="/chart.png"${fixed ? ' alt="Revenue by quarter, 2024"' : ''}>
<p id="note" style="color:${fixed ? '#595959' : '#9e9e9e'}">Updated today</p>
</main></body></html>`

  const http = createHttpServer((req, res) => {
    if (req.url === '/chart.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '0' })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(html())
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(http.address() as { port: number }).port}/`

  const [c, s] = InMemoryTransport.createLinkedPair()
  const cl = new Client({ name: 'skill-flow', version: '1' }, { capabilities: {} })
  await Promise.all([createServer({ remote: false } as any).connect(s), cl.connect(c)])
  const call = async (name: string, args: Record<string, unknown>) => {
    const r: any = await cl.callTool({ name, arguments: args })
    const text = r.content.map((x: any) => x.text).join('\n')
    const json = text.match(/```json\n([\s\S]*?)\n```/)
    return { isError: r.isError === true, text, payload: json ? JSON.parse(json[1]!) : undefined }
  }

  try {
    // 1. find
    const scan = await call('scan_page', { url: base })
    assert.equal(scan.isError, false, scan.text)
    const issues = (scan.payload?.issues ?? []).filter((i: any) => /alt|contrast/i.test(`${i.type} ${i.message}`))
    assert.ok(issues.length >= 2, `expected an alt and a contrast violation, got ${JSON.stringify((scan.payload?.issues ?? []).map((i: any) => i.rule))}`)
    const target = issues.find((i: any) => /alt/i.test(`${i.type} ${i.message}`)) ?? issues[0]
    console.log(`found ${issues.length}: ${issues.map((i: any) => `${i.type} on ${i.selector} (${i.fixability})`).join(', ')}`)

    // 2. detect the dialect
    const fw = await call('detect_framework', { url: base })
    console.log(`framework: ${fw.payload?.framework ?? 'unknown'}`)

    // 3. the negative: nothing has been fixed yet
    const before = await call('verify_fix', { url: base, selector: target.selector, wcag: target.wcag })
    assert.equal(before.payload?.verified, false, 'verify_fix must not pass an unfixed element')
    console.log(`before the edit: verified=${before.payload?.verified}, remaining=${before.payload?.remainingCount}`)

    // 4. edit (the step a model does by hand)
    fixed = true

    // 5. the proof
    const after = await call('verify_fix', { url: base, selector: target.selector, wcag: target.wcag })
    assert.equal(after.payload?.verified, true, `after the edit verify_fix must pass: ${after.text.slice(0, 300)}`)
    console.log(`after the edit: verified=${after.payload?.verified}`)

    // 6. nothing of this kind may remain
    const rescan = await call('scan_page', { url: base })
    const left = (rescan.payload?.issues ?? []).filter((i: any) => /alt|contrast/i.test(`${i.type} ${i.message}`))
    assert.equal(left.length, 0, `still reported after the fix: ${left.map((i: any) => `${i.type} ${i.selector}`).join(', ')}`)
  } finally {
    await cl.close()
    await new Promise<void>((r) => http.close(() => r()))
  }
})
