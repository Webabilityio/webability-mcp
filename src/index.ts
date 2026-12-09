#!/usr/bin/env node
/**
 * Default entry: stdio transport — for Claude Code / Cursor and other local MCP
 * clients (this is the `webability-mcp` / `abilyo-mcp` bin). The remote/HTTP
 * transport lives in http.ts. Shared tool logic is in server.ts.
 */
import './nodeCheck.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './server.js'
import { TOOLSET_ENV } from './toolset.js'

// DEV-1599: a client can narrow its own surface in the config it writes, e.g.
// env: { WEBABILITY_MCP_TOOLSET: "scan" }. Unset means every tool.
const server = createServer({ ...(process.env[TOOLSET_ENV] ? { toolset: process.env[TOOLSET_ENV] } : {}) })
const transport = new StdioServerTransport()
await server.connect(transport)
console.error('WebAbility MCP Lite running on stdio')
