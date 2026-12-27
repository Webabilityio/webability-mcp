/**
 * The hosted SSRF route's catch aborts the request. A page torn down under it
 * (scan deadline, HTTP/2 retry) makes Playwright reject that abort too, and a
 * rejection that escapes a route handler ends the whole process.
 *
 * The request here is handled before the real guard sees it, which is the same
 * Playwright rejection. It is aborted first, so nothing leaves the machine.
 * Needs Chromium, like the other mcp scan tests.
 */
import './setup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openSession } from '../src/browser'
import { scanPageOnEngine } from '../src/server'

test('remote: a request already handled does not leave the SSRF guard with an unhandled rejection', async () => {
  const unhandled: string[] = []
  const record = (err: unknown) => unhandled.push(String(err))
  process.on('unhandledRejection', record)
  let guarded = 0
  try {
    const open: typeof openSession = (o = {}) =>
      openSession({
        ...o,
        setupContext: async (context) => {
          const route = context.route.bind(context)
          context.route = (url: any, handler: any) =>
            route(url, typeof url !== 'string' ? handler : async (r: any) => {
              guarded++
              await r.abort()
              return handler(r)
            })
          await o.setupContext?.(context)
        },
      })
    await assert.rejects(scanPageOnEngine('https://93.184.216.34/', null, 'desktop', {} as any, true, undefined, open))
    await new Promise((r) => setTimeout(r, 200))
    assert.ok(guarded > 0, 'the guard never ran')
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', record)
  }
})
