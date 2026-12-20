import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'

export interface McpPromptDef {
  name: string
  description: string
  arguments: Array<{ name: string; description: string; required?: boolean }>
}

export const BUILTIN_PROMPTS: McpPromptDef[] = [
  {
    name: 'scan',
    description: 'Scan a URL or local route for WCAG 2.2 AA accessibility issues and summarize prioritized findings.',
    arguments: [
      { name: 'target', description: 'URL or local route to scan (e.g. http://localhost:3000/checkout)', required: true },
      { name: 'selector', description: 'Optional CSS selector to scope the scan', required: false },
    ],
  },
  {
    name: 'fix',
    description: 'Map reported accessibility issues to source files and apply minimal WCAG-compliant patches.',
    arguments: [
      { name: 'rule', description: 'Optional rule ID to focus on (e.g. color-contrast, button-name)', required: false },
      { name: 'file', description: 'Optional source file path to limit edits', required: false },
    ],
  },
  {
    name: 'scan-and-fix',
    description: 'Run a full scan, triage critical and serious defects, apply fixes in source, and re-scan to verify.',
    arguments: [
      { name: 'target', description: 'URL or local route to scan and verify', required: true },
    ],
  },
]

export function listBuiltinPrompts(): { prompts: McpPromptDef[] } {
  return { prompts: BUILTIN_PROMPTS }
}

export function getBuiltinPrompt(name: string, args: Record<string, string | undefined> = {}) {
  const def = BUILTIN_PROMPTS.find((p) => p.name === name)
  if (!def) {
    throw new McpError(ErrorCode.InvalidParams, `Unknown prompt: ${name}`)
  }

  if (name === 'scan') {
    const target = args.target?.trim()
    if (!target) {
      throw new McpError(ErrorCode.InvalidParams, 'Missing required argument: target')
    }
    const scope = args.selector ? ` Scoped to selector \`${args.selector}\`.` : ''
    return {
      description: def.description,
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `Call \`scan_page\` on ${target}.${scope} Group findings by impact (critical, serious, moderate, minor), include exact selectors, and note which issues are safe to auto-fix.`,
          },
        },
      ],
    }
  }

  if (name === 'fix') {
    const rulePart = args.rule ? ` focusing on rule \`${args.rule}\`` : ''
    const filePart = args.file ? ` in \`${args.file}\`` : ''
    return {
      description: def.description,
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: `Fix the accessibility findings${rulePart}${filePart}. Preserve existing visual design where contrast already passes, avoid ARIA when native HTML solves it, and check the matching \`webability://guides/*\` resource if needed.`,
          },
        },
      ],
    }
  }

  const target = args.target?.trim()
  if (!target) {
    throw new McpError(ErrorCode.InvalidParams, 'Missing required argument: target')
  }
  return {
    description: def.description,
    messages: [
      {
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: `Run \`scan_page\` on ${target}. Fix critical and serious findings directly in source code, skipping unmappable third-party widgets or CMS-injected chrome. Re-run \`scan_page\` on ${target} after editing and report exact before/after counts.`,
        },
      },
    ],
  }
}
