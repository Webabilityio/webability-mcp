import './setup.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { getBuiltinPrompt, listBuiltinPrompts } from '../src/prompts.js'
import { listRemediationGuideResources, readRemediationGuide } from '../src/remediationGuides.js'

test('built-in MCP prompts expose scan, fix, and scan-and-fix and validate required target', () => {
  const { prompts } = listBuiltinPrompts()
  assert.deepEqual(
    prompts.map((p) => p.name),
    ['scan', 'fix', 'scan-and-fix'],
  )
  const scan = getBuiltinPrompt('scan', { target: 'http://localhost:3000/cart', selector: '#main' })
  assert.equal(scan.messages[0].role, 'user')
  assert.match(scan.messages[0].content.text, /#main/)
  assert.throws(
    () => getBuiltinPrompt('scan', {}),
    (err: unknown) => err instanceof McpError && err.code === ErrorCode.InvalidParams,
  )
  assert.throws(
    () => getBuiltinPrompt('scan-and-fix', {}),
    (err: unknown) => err instanceof McpError && err.code === ErrorCode.InvalidParams,
  )
  assert.throws(
    () => getBuiltinPrompt('nonexistent'),
    (err: unknown) => err instanceof McpError && err.code === ErrorCode.InvalidParams,
  )
})

test('remediation guides expose 8 readable markdown resources', () => {
  const list = listRemediationGuideResources()
  assert.equal(list.length, 8)
  for (const item of list) {
    const read = readRemediationGuide(item.uri)
    assert.ok(read && read.contents[0].text.length > 40, `missing body for ${item.uri}`)
  }
  assert.equal(readRemediationGuide('webability://guides/nope'), null)
})
