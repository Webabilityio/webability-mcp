/**
 * What an agent is told before it edits source (fixGates.ts), and the repo's
 * own suppression file (suppressions.ts), through a real MCP client and a real
 * browser. The rule under test: a field appears only when the scan measured it.
 */
process.env.WEBABILITY_SCAN_TELEMETRY = 'off'
process.env.WEBABILITY_JUDGE = 'off'

import './setup.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { promises as dnsPromises } from 'node:dns'
import { createServer as createHttp } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

process.env.WEBABILITY_SCAN_LOG_DIR = mkdtempSync(join(tmpdir(), 'wa-gates-'))
const { openSession } = await import('../src/browser.ts')
const { createServer, recheckPage, scanPageOnEngine } = await import('../src/server.ts')
const { readElementFacts, withGates } = await import('../src/fixGates.ts')
const { compactText } = await import('../src/outputControls.ts')
const { loadSuppressions, urlMatches } = await import('../src/suppressions.ts')

const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw='
const doc = (body: string, head = '') => `<!doctype html><html lang="en"><head><title>Fixture</title>${head}</head><body><main><h1>Fixture</h1>${body}</main></body></html>`
const SHADOW = `<div id="host"></div><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<img id="deep" src="${GIF}">'</script>`
const REACT = `
<img id="plain" src="${GIF}"><img id="server" src="${GIF}"><img id="cached" src="${GIF}"><img id="capped" src="${GIF}"><div id="cms"><img id="raw" src="${GIF}"></div>
<script>
  const put = (id, fiber) => { document.getElementById(id)['__reactFiber$x'] = fiber };
  put('server', { type: 'img', return: null, _debugStack: { stack: 'Error\\n    at Page (rsc://React/Server/file:///app/page.js?1:2:3)' } });
  put('cached', { type: 'img', return: null, _debugStack: { stack: 'Error\\n    at Card (about://React/Cache/file:///app/.next/server/chunk.js?4:5:6)' } });
  put('capped', { type: 'img', return: null, _debugStack: { stack: 'Error: react-stack-top-frame\\n    at UnknownOwner (http://x/react.js:1:1)' } });
  put('cms', { type: 'div', return: null, memoizedProps: { dangerouslySetInnerHTML: { __html: '' } } });
</script>`

let flaky = 0
let moved = 0
const pages: Record<string, () => string> = {
  '/shadow': () => doc(SHADOW),
  '/react': () => doc(REACT),
  '/wordpress': () => doc(`<img id="post" src="${GIF}">`, '<meta name="generator" content="WordPress 6.5">'),
  '/stable': () => doc(`<img id="hero" src="${GIF}">`),
  // Broken on the first load only.
  '/flaky': () => doc(`<img id="hero" src="${GIF}">${flaky++ === 0 ? `<button id="late"></button>` : ''}`),
  // The first load has one more button, so the one that stays needs a longer selector there.
  '/moved': () => doc(`<button></button>${moved++ === 0 ? '<button class="once"></button>' : ''}`),
  '/list': () => doc(`<div class="legacy"><img id="old" src="${GIF}"></div><img id="new" src="${GIF}">`),
  '/two': () => doc(`<div class="legacy"><img id="old" src="${GIF}"></div><button id="b2"></button>`),
  '/live': () => doc(`<img id="fixed" src="${GIF}"><img id="gone" src="${GIF}"><img id="still" src="${GIF}"><script src="https://widget.webability.io/widget.min.js"></script>`),
  '/frame': () => doc(`<img id="ad" src="${GIF}">`),
}
const http = createHttp((req, res) => {
  const body = pages[new URL(req.url!, 'http://x').pathname]
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' })
  res.end(body?.() ?? '')
})
await new Promise<void>((r) => http.listen(0, () => r()))
const port = (http.address() as any).port
const at = (path: string) => `http://127.0.0.1:${port}${path}`
after(() => http.close())

const [ct, st] = InMemoryTransport.createLinkedPair()
const client = new Client({ name: 'test', version: '1' }, { capabilities: {} })
await Promise.all([createServer({}).connect(st), client.connect(ct)])
await client.listTools() // compiles the output schemas, so every call below is validated against them
const call = async (name: string, args: Record<string, unknown>) => {
  const res: any = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 })
  assert.notEqual(res.isError, true, JSON.stringify(res.content))
  return res
}
const json = (res: any) => JSON.parse(String(res.content[1].text).replace(/^```json\n|\n```$/g, ''))
const on = (list: any[], id: string) => {
  const found = list.find((i) => String(i.selector).includes(id))
  assert.ok(found, `no issue on #${id}: ${JSON.stringify(list.map((i) => i.selector))}`)
  return found
}
const repo = (file?: unknown) => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-repo-'))
  if (file !== undefined) writeFileSync(join(dir, '.webability-mcp.json'), typeof file === 'string' ? file : JSON.stringify(file))
  return dir
}

test('a finding with no source file says why, and only when the page shows why', async () => {
  const react = json(await call('scan_page', { url: at('/react') })).issues
  assert.equal(on(react, 'server').unmappable, 'rsc')
  assert.equal(on(react, 'cached').unmappable, 'rsc')
  assert.equal(on(react, 'cached').source?.file, undefined, 'a compiled chunk is not the source')
  assert.equal(on(react, 'capped').unmappable, 'ownerStackCap')
  assert.equal(on(react, 'raw').unmappable, 'cmsRendered')
  assert.equal('unmappable' in on(react, 'plain'), false, 'plain markup has no measured reason, so none is claimed')
  assert.equal(on(json(await call('scan_page', { url: at('/shadow') })).issues, 'deep').unmappable, 'shadowDom')
  assert.equal(on(json(await call('scan_page', { url: at('/wordpress') })).issues, 'post').unmappable, 'cmsRendered')
})

test('another site\'s frame is third party; the same host is not', async () => {
  const session = await openSession({ width: 800, height: 600 } as any)
  try {
    await session.page.goto(at('/stable'))
    await session.page.setContent(doc(`<iframe id="far" src="http://localhost:${port}/frame"></iframe><iframe id="near" src="${at('/frame')}"></iframe>`))
    await session.page.waitForLoadState('load')
    const { facts } = await readElementFacts(session.page as any, ['#far >>> #ad', '#near >>> #ad'])
    const issue = (selector: string, id: string) => ({ id, type: 'image-alt', selector })
    const [far, near] = withGates([issue('#far >>> #ad', 'a'), issue('#near >>> #ad', 'b')], { facts, engines: new Map(), judged: new Set() })
    assert.equal(far!.unmappable, 'thirdPartyIframe')
    assert.equal(far!.doNotPropose, 'thirdPartyIframe')
    assert.equal(near!.unmappable, undefined)
    assert.equal(near!.doNotPropose, undefined)
    assert.match(compactText([far!]), /do not propose: thirdPartyIframe/)
  } finally {
    await session.close()
  }
})

test('nothing is said about reproduction or live fixes until a recheck ran', async () => {
  const hero = on(json(await call('scan_page', { url: at('/stable') })).issues, 'hero')
  for (const k of ['reproductionStatus', 'autoRemediated', 'doNotPropose']) assert.equal(k in hero, false, k)
})

test('recheck: a finding that comes back is reproduced, one that does not is not proposed', async () => {
  flaky = 0
  const res = await call('scan_page', { url: at('/flaky'), recheck: true })
  const { issues } = json(res)
  assert.equal(on(issues, 'hero').reproductionStatus, 'reproduced')
  const late = on(issues, 'late')
  assert.deepEqual([late.reproductionStatus, late.falsePositiveLikelihood, late.doNotPropose], ['intermittent', 'high', 'intermittent'])
  assert.match(String(res.content[0].text), /Rechecked on a second load/)
})

test('recheck: a finding whose selector changed between loads is not called intermittent', async () => {
  moved = 0
  const { issues } = json(await call('scan_page', { url: at('/moved'), recheck: true }))
  const stays = issues.find((i: any) => /^<button><\/button>$/.test(i.html))
  assert.match(stays.selector, /nth-of-type/, 'the second load has one button, which needs no position')
  assert.equal(stays.reproductionStatus, 'reproduced')
  assert.equal('doNotPropose' in stays, false)
  assert.equal(on(issues, 'once').reproductionStatus, 'intermittent')
  // Same rule, other selector, other markup: it may be the same element, so nothing is said.
  const row = (selector: string, html: string) => ({ id: selector, type: 'x', selector, html })
  const [unsure] = withGates([row('.a', '<b>1</b>')], { facts: {}, engines: new Map(), judged: new Set(), second: [row('b', '<b>2</b>')] })
  assert.deepEqual([unsure!.reproductionStatus, unsure!.falsePositiveLikelihood, unsure!.doNotPropose], [undefined, undefined, undefined])
})

test('likelihood follows the evidence: two engines low, judge only medium, one engine unclaimed', () => {
  const row = (id: string, also?: string[]) => ({ id, type: 'x', selector: `#${id}`, ...(also ? { alsoReportedAs: also } : {}) })
  const engines = new Map([['a', 'axe-core'], ['w', 'webability'], ['j', 'axe-core'], ['s', 'axe-core']])
  const out = withGates([row('a', ['w']), row('j'), row('s')], { facts: {}, engines, judged: new Set(['j']) })
  assert.deepEqual(out.map((i) => i.falsePositiveLikelihood), ['low', 'medium', undefined])
  const [again] = withGates([row('s')], { facts: {}, engines, judged: new Set(), second: [row('s')] })
  assert.deepEqual([again!.reproductionStatus, again!.falsePositiveLikelihood], ['reproduced', undefined], 'coming back is not a second opinion')
})

const LIVE = `document.getElementById('fixed').alt = 'Our team'; document.getElementById('gone').remove(); document.getElementById('still').title = ''; window.__aswFixesApplied = true`
const serving = (body: string): typeof openSession => (o) =>
  openSession({ ...o, setupContext: async (ctx: any) => { await o.setupContext?.(ctx); await ctx.route('**://widget.webability.io/**', (r: any) => r.fulfill({ status: 200, contentType: 'application/javascript', body })) } })

test('autoRemediated: only an element the live fixes changed, that is still there and now passes', async () => {
  const scan = (body: string) => (o: any = {}) => scanPageOnEngine(at('/live'), null, 'desktop', { level: 'AA', ...o }, false, undefined, serving(body))
  const first = await scan(LIVE)()
  const { remediated, note } = await recheckPage(first, scan(LIVE), true)
  const done = first.result.issues.filter((i) => remediated!.has(i.id)).map((i) => i.selector)
  assert.ok(done.length > 0 && done.every((s) => s.includes('fixed')), `removed and unfixed elements must not count: ${JSON.stringify(done)}`)
  assert.doesNotMatch(note, /could not be checked/)
  // Real rule results, with this criterion left undecided after the live fixes.
  const undecided = await recheckPage(first, (o: any) => {
    const onScanned = o.onScanned && ((p: any, r: any) => o.onScanned(p, { ...r, ruleResults: r.ruleResults.map((x: any) => (x.wcag.includes('1.1.1') ? { ...x, outcome: 'undecided' } : x)) }))
    return scan(LIVE)({ ...o, onScanned })
  }, true)
  assert.equal(undecided.remediated!.size, 0, 'an undecided check after the live fixes is not a pass')

  const silent = await recheckPage(first, (o) => scan('')({ ...o, widgetAppliedTimeoutMs: 300 }), true)
  assert.equal(silent.remediated, undefined, 'live fixes that never finish prove nothing')
  assert.match(silent.note, /Live fixes could not be checked/)
})

test('suppression file: hidden from the list, always counted, kept in the archive', async () => {
  const sourceRoot = repo({ suppress: [{ rule: 'image-alt', selector: '.legacy', reason: 'Page retires in March' }] })
  const all = json(await call('scan_page', { url: at('/list'), sourceRoot: repo() }))
  assert.equal('suppressed' in all, false)
  const rule = on(all.issues, 'old').type
  writeFileSync(join(sourceRoot, '.webability-mcp.json'), JSON.stringify({ suppress: [{ rule, selector: '.legacy', reason: 'Page retires in March' }] }))
  const res = await call('scan_page', { url: at('/list'), sourceRoot })
  const got = json(res)
  assert.ok(on(got.issues, 'new'))
  assert.equal(got.issues.some((i: any) => i.selector.includes('old')), false)
  assert.equal(got.suppressed.total, 1)
  assert.deepEqual(got.suppressed.entries, [{ rule, reason: 'Page retires in March', count: 1 }])
  assert.equal(got.issuesTotal, all.issuesTotal - 1)
  assert.equal(got.summary.total, all.summary.total - 1)
  assert.match(String(res.content[0].text), /1 more issue is suppressed by \.webability-mcp\.json/)
  assert.equal(res.structuredContent.suppressed.total, 1, 'the card says it too')
  const hist = await call('scan_history', { limit: 1 })
  const id = /id=(\S+)/.exec(String(hist.content[0].text))![1]
  const entry = JSON.parse(String((await call('scan_history', { id })).content[0].text).replace(/^```json\n|\n```$/g, ''))
  assert.equal(json(entry.response).issues.length, all.issuesTotal, 'the archive keeps every finding')
})

test('suppression by url applies to that page only in flow_scan', async () => {
  const rule = on(json(await call('scan_page', { url: at('/list'), sourceRoot: repo() })).issues, 'old').type
  const flow = (sourceRoot: string) => call('flow_scan', { startUrl: at('/list'), autoNavigate: [at('/two')], sourceRoot }).then(json)
  const partly = await flow(repo({ suppress: [{ rule, selector: '.legacy', url: '/two', reason: 'Only here' }] }))
  assert.ok(on(partly.issues, 'old'), 'the same element is still reported from the page the entry does not name')
  assert.equal(partly.suppressed.total, 1)
  const fully = await flow(repo({ suppress: [{ rule, selector: '.legacy', reason: 'Everywhere' }] }))
  assert.equal(fully.issues.some((i: any) => i.selector.includes('old')), false)
  assert.ok(on(fully.issues, 'b2'))
  const hist = await call('scan_history', { limit: 1 })
  const id = /id=(\S+)/.exec(String(hist.content[0].text))![1]
  const entry = JSON.parse(String((await call('scan_history', { id })).content[0].text).replace(/^```json\n|\n```$/g, ''))
  const stored = json(entry.response)
  assert.ok(on(stored.issues, 'old'), 'the flow archive keeps what the file hides')
  assert.equal(stored.summary.uniqueIssues, stored.issues.length)
  assert.equal(stored.issues.length, (await flow(repo())).issuesTotal)
})

test('flow_scan: a CMS reason belongs to the page it was read on', async () => {
  const { issues } = json(await call('flow_scan', { startUrl: at('/wordpress'), autoNavigate: [at('/stable')], sourceRoot: repo() }))
  assert.equal(on(issues, 'post').unmappable, 'cmsRendered')
  assert.equal('unmappable' in on(issues, 'hero'), false)
})

test('a broken file hides nothing and is named', async () => {
  for (const [file, why] of [
    ['{ nope', /not valid JSON/],
    [{ suppress: [{ rule: 'image-alt' }] }, /entry 1 needs a "reason"/],
    [{ suppress: [{ rule: 'image-alt', selecter: '.x', reason: 'r' }] }, /unknown key\(s\) selecter/],
    [{ suppress: [{ rule: 'image-alt', selector: '..bad', reason: 'r' }] }, /"\.\.bad" is not a valid selector/],
  ] as const) {
    const res = await call('scan_page', { url: at('/list'), sourceRoot: repo(file) })
    assert.ok(on(json(res).issues, 'old'))
    assert.match(String(res.content[0].text), why)
  }
  assert.equal(loadSuppressions(repo()), undefined)
})

test('an entry that matched nothing is listed, unless it names another page', async () => {
  const res = await call('scan_page', { url: at('/list'), sourceRoot: repo({ suppress: [{ rule: 'no-such-rule', reason: 'r' }, { rule: 'x', url: '/other', reason: 'r' }] }) })
  assert.deepEqual(json(res).suppressed.unused, [{ rule: 'no-such-rule' }])
  assert.match(String(res.content[0].text), /1 entry in \.webability-mcp\.json matched nothing/)
})

test('the hosted server scans without ever reading the file', async () => {
  const realLookup = dnsPromises.lookup
  ;(dnsPromises as any).lookup = async () => [{ address: '93.184.215.14', family: 4 }]
  const [a, b] = InMemoryTransport.createLinkedPair()
  const hosted = new Client({ name: 'test', version: '1' }, { capabilities: {} })
  const server = createServer({
    remote: true,
    authToken: 'test-token',
    openSession: async (o: any) => {
      const session = await openSession({ ...o, remote: false, setupContext: undefined })
      await session.context.route('http://hosted.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'text/html', body: pages['/list']!() }))
      return session
    },
  })
  await Promise.all([server.connect(b), hosted.connect(a)])
  const cwd = process.cwd()
  process.chdir(repo('{ nope'))
  try {
    const scan = async (c: Client, url: string) => (await c.callTool({ name: 'scan_page', arguments: { url, recheck: true, context: 'Checking the hosted server.' } }, undefined, { timeout: 180_000 })) as any
    assert.match(String((await scan(client, at('/list'))).content[0].text), /not valid JSON/, 'control: the local server does read this folder')
    const res = await scan(hosted, 'http://hosted.test/')
    assert.notEqual(res.isError, true, JSON.stringify(res.content))
    assert.match(String(res.content[0].text), /Rechecked on a second load/)
    assert.doesNotMatch(JSON.stringify(res), /webability-mcp\.json/)
  } finally {
    process.chdir(cwd)
    ;(dnsPromises as any).lookup = realLookup
    await hosted.close()
  }
})

test('url patterns: * is the only wildcard', () => {
  assert.equal(urlMatches('/pricing*', 'https://a.com/pricing/eu?x=1'), true)
  assert.equal(urlMatches('/pricing', 'https://a.com/pricing/eu'), false)
  assert.equal(urlMatches('https://a.com/*', 'https://a.com/x'), true)
  assert.equal(urlMatches('/a.c', 'https://a.com/abc'), false)
})
