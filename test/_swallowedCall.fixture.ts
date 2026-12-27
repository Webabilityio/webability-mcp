import './setup.ts'
import { test } from 'node:test'

test('passes, although its call to production failed', async () => {
  await fetch('https://api.webability.io/api/judge-incomplete', { method: 'POST' }).catch(() => undefined)
})
