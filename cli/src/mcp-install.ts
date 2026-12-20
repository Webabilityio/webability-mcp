import { execFileSync } from 'node:child_process'
import { BIN } from './bin-name.js'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * One-command registration of the hosted WebAbility MCP server.
 *
 * The hosted server does OAuth 2.1 with discovery and dynamic client
 * registration, and Claude Code and Cursor both speak it. So an entry here is a
 * URL and nothing else: the client signs in and refreshes by itself.
 *
 * Never write a token into a client config for these two. CLI tokens are 30-day
 * JWTs, and a fixed header expires silently, overrides OAuth in the client, and
 * then fails on every call until the server locks the IP out.
 *
 * The URL has to be /mcp/auth. /mcp answers anonymously with 200, so a client
 * that starts OAuth on a 401 connects with the free tools and never signs in.
 * Entries that older versions wrote at /mcp stay "ours", so a re-install clears
 * their header.
 *
 * Each installer here owns exactly one client's config format.
 */

export const MCP_SERVER_NAME = 'webability'
/** Challenges with a 401, which is what starts OAuth in the client. */
export const MCP_URL = 'https://mcp.webability.io/mcp/auth'
/** Anonymous-first URL. Older versions installed this one, with a fixed header. */
export const LEGACY_MCP_URL = 'https://mcp.webability.io/mcp'
export const MCP_TOKEN_HEADER = 'x-webability-token'
export const MCP_TOKEN_TTL_DAYS = 30

export type McpClient = 'claude' | 'cursor'

export interface McpInstallResult {
  client: McpClient
  ok: boolean
  /** Human-readable outcome. Never contains a token. */
  detail: string
  /** What the user does next to finish signing in. */
  next?: string
  /** Something we found and could not fix. */
  warning?: string
}

/**
 * Presets accepted by `--tools` (DEV-1599). Mirrors TOOLSET_NAMES in
 * mcp/src/toolset.ts; mcp/test/toolset.test.ts reads this file and fails if the
 * two lists drift apart.
 */
export const TOOLSET_PRESETS = ['all', 'scan', 'fix', 'audit', 'setup'] as const
export type ToolsetPreset = (typeof TOOLSET_PRESETS)[number]

/** `all` is the default surface, so it adds nothing to the URL. */
function urlWithToolset(toolset?: string): string {
  return !toolset || toolset === 'all' ? MCP_URL : `${MCP_URL}?tools=${toolset}`
}

/**
 * True for any entry of ours, with or without a `?tools=` scope.
 *
 * The query is ignored on purpose: an install with `--tools scan` must stay
 * "ours", or the next bare `mcp install` would call it a foreign server and
 * refuse to touch it.
 */
function isOurUrl(url: string | undefined): boolean {
  if (!url) return false
  if (url === MCP_URL || url === LEGACY_MCP_URL) return true
  try {
    const parsed = new URL(url)
    return [MCP_URL, LEGACY_MCP_URL].some((known) => {
      const ours = new URL(known)
      return parsed.origin === ours.origin && parsed.pathname === ours.pathname
    })
  } catch {
    return false
  }
}

/** Config block for clients that read a `mcpServers` map and do OAuth. */
export function mcpServerEntry(toolset?: string) {
  return { url: urlWithToolset(toolset) }
}

/**
 * Config block for a client with no OAuth. The token expires in
 * MCP_TOKEN_TTL_DAYS days and the client gets no warning. No installer uses
 * this: it exists for `mcp print --token` only.
 */
export function mcpServerEntryWithToken(token: string, toolset?: string) {
  // The token URL is the anonymous-first one, but the scope is the same
  // parameter: `--token --tools scan` must not silently emit an unscoped entry.
  const scoped = !toolset || toolset === 'all' ? LEGACY_MCP_URL : `${LEGACY_MCP_URL}?tools=${toolset}`
  return {
    url: scoped,
    headers: { [MCP_TOKEN_HEADER]: token },
  }
}

/**
 * Which binary name actually launches Claude Code here.
 *
 * On Windows an npm-installed Claude Code is `claude.cmd`, and since the
 * CVE-2024-27980 hardening in Node >=18.20 a shell-less execFile no longer
 * resolves `.cmd`/`.bat` — so probing bare `claude` reports "not found" on
 * every Windows npm install. Try the shim first there.
 */
function claudeBin(): string | null {
  const candidates = process.platform === 'win32' ? ['claude.cmd', 'claude'] : ['claude']
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' })
      return bin
    } catch {
      // try the next candidate
    }
  }
  return null
}

export function claudeCliAvailable(): boolean {
  return claudeBin() !== null
}

type ClaudeScope = 'local' | 'project' | 'user'

/**
 * The `webability` entry Claude Code resolves from here, or null.
 *
 * Used to tell OUR hosted entry apart from a user's own — `mcp/README.md`
 * documents registering the local stdio server under this same name, and
 * blindly replacing it would cost them `scan_history`/`find_source` with no
 * warning. `claude mcp get` prints the winning scope only (local, then project,
 * then user), and its output can hold a token, so keep only these two fields.
 */
function existingClaudeEntry(bin: string): { scope: ClaudeScope | null; url?: string } | null {
  try {
    const out = execFileSync(bin, ['mcp', 'get', MCP_SERVER_NAME], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const scope = out.match(/^\s*Scope:\s*(Local|Project|User)\b/m)?.[1].toLowerCase() as ClaudeScope | undefined
    return { scope: scope ?? null, url: out.match(/^\s*URL:\s*(\S+)/m)?.[1] }
  } catch {
    return null // not registered
  }
}

/**
 * Remove our entry at each scope that holds one, highest first. A local entry
 * left behind shadows the user entry, so its stale header would keep winning.
 * Always name the scope: a bare `claude mcp remove` with the name in several
 * scopes exits 0 and removes nothing.
 *
 * Stops at what is not ours to change: a foreign entry, or a project
 * `.mcp.json`, which is a shared file in the user's repo.
 */
function removeOurClaudeEntries(bin: string): { removed: number; stoppedAt: 'foreign' | 'project' | null } {
  let removed = 0
  // Bounded: a remove that exits 0 and changes nothing must not spin here.
  for (let tries = 0; tries < 3; tries++) {
    const entry = existingClaudeEntry(bin)
    if (!entry) break
    if (!isOurUrl(entry.url)) return { removed, stoppedAt: 'foreign' }
    if (entry.scope === 'project') return { removed, stoppedAt: 'project' }
    if (entry.scope === null) break
    execFileSync(bin, ['mcp', 'remove', '-s', entry.scope, MCP_SERVER_NAME], { stdio: 'ignore' })
    removed++
  }
  return { removed, stoppedAt: null }
}

const PROJECT_ENTRY_WARNING = `This project's .mcp.json also has "${MCP_SERVER_NAME}" and it wins over your user config. If it holds a token, delete that entry from the file.`

export function cursorInstalled(): boolean {
  return existsSync(join(homedir(), '.cursor'))
}

/** Register with Claude Code at user scope, so it works in every project. */
export function installForClaude(toolset?: string): McpInstallResult {
  const bin = claudeBin()
  if (!bin) {
    return { client: 'claude', ok: false, detail: 'Claude Code CLI not found on PATH' }
  }

  let warning: string | undefined
  try {
    // Never clobber a config we did not write. An entry that doesn't point at
    // our hosted URL is the user's own (the documented local stdio server, or
    // a self-hosted deploy) — leave it alone and say so.
    const { stoppedAt } = removeOurClaudeEntries(bin)
    if (stoppedAt === 'foreign') {
      return {
        client: 'claude',
        ok: false,
        detail: `Claude Code already has an MCP server named "${MCP_SERVER_NAME}" that isn't ours — left untouched. Remove it (claude mcp remove -s user ${MCP_SERVER_NAME}) and re-run \`${BIN} mcp install\` to switch to the hosted server.`,
      }
    }
    if (stoppedAt === 'project') warning = PROJECT_ENTRY_WARNING

    execFileSync(bin, ['mcp', 'add', '-s', 'user', '--transport', 'http', MCP_SERVER_NAME, urlWithToolset(toolset)], {
      stdio: 'ignore',
    })

    return {
      client: 'claude',
      ok: true,
      detail: 'Claude Code',
      next: `Claude Code: run \`claude mcp login ${MCP_SERVER_NAME}\` once. It signs in and refreshes by itself after that.`,
      warning,
    }
  } catch (err) {
    return { client: 'claude', ok: false, detail: `claude mcp add failed: ${(err as Error).message}`, warning }
  }
}

/** Merge into ~/.cursor/mcp.json, preserving any other servers already there. */
export function installForCursor(toolset?: string): McpInstallResult {
  const configPath = join(homedir(), '.cursor', 'mcp.json')

  try {
    let config: { mcpServers?: Record<string, unknown> } = {}
    if (existsSync(configPath)) {
      const raw = readFileSync(configPath, 'utf-8').trim()
      if (raw) config = JSON.parse(raw)
    }

    // Same non-clobber rule as Claude Code: an existing entry that isn't the
    // hosted URL belongs to the user (local stdio, or self-hosted).
    const prior = (config.mcpServers || {})[MCP_SERVER_NAME] as { url?: string } | undefined
    if (prior && !isOurUrl(prior.url)) {
      return {
        client: 'cursor',
        ok: false,
        detail: `~/.cursor/mcp.json already has an MCP server named "${MCP_SERVER_NAME}" that isn't ours — left untouched. Remove that entry and re-run \`${BIN} mcp install\` to switch to the hosted server.`,
      }
    }

    // Replaced whole, so a header from an older install goes with it.
    config.mcpServers = { ...(config.mcpServers || {}), [MCP_SERVER_NAME]: mcpServerEntry(toolset) }

    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
    // `mode` on writeFileSync only applies when the file is CREATED. We write
    // no token, but the user's other servers in this file can hold secrets.
    chmodSync(configPath, 0o600)

    return {
      client: 'cursor',
      ok: true,
      detail: 'Cursor (~/.cursor/mcp.json)',
      next: `Cursor: open Customize > MCPs and click Authenticate next to ${MCP_SERVER_NAME}. Older versions: Settings > Tools & MCP > Needs login.`,
    }
  } catch (err) {
    return { client: 'cursor', ok: false, detail: `could not write ${configPath}: ${(err as Error).message}` }
  }
}

/**
 * Remove the entries we installed — the logout half of `installMcp`.
 *
 * Clearing only the local `conf` store would leave the editor signed in and
 * calling the hosted server after the CLI reported the key was removed. Only
 * OUR entries are removed; a user's own `webability` server is left alone.
 */
export function uninstallMcp(): McpInstallResult[] {
  const results: McpInstallResult[] = []

  const bin = claudeBin()
  if (bin) {
    const existing = existingClaudeEntry(bin)
    if (existing && isOurUrl(existing.url)) {
      try {
        // Drops the OAuth tokens. Needs the entry, so it goes first, and a
        // header-only entry has none to clear.
        execFileSync(bin, ['mcp', 'logout', MCP_SERVER_NAME], { stdio: 'ignore' })
      } catch {
        // nothing stored
      }
    }
    try {
      const { removed, stoppedAt } = existing ? removeOurClaudeEntries(bin) : { removed: 0, stoppedAt: null }
      if (removed) results.push({ client: 'claude', ok: true, detail: 'Claude Code' })
      if (stoppedAt === 'foreign') {
        results.push({ client: 'claude', ok: false, detail: `left "${MCP_SERVER_NAME}" in Claude Code alone — it isn't ours` })
      }
      if (stoppedAt === 'project') {
        results.push({ client: 'claude', ok: false, detail: `left "${MCP_SERVER_NAME}" in this project's .mcp.json — delete it from that file` })
      }
    } catch (err) {
      results.push({ client: 'claude', ok: false, detail: `claude mcp remove failed: ${(err as Error).message}` })
    }
  }

  const configPath = join(homedir(), '.cursor', 'mcp.json')
  if (existsSync(configPath)) {
    try {
      const raw = readFileSync(configPath, 'utf-8').trim()
      const config: { mcpServers?: Record<string, { url?: string }> } = raw ? JSON.parse(raw) : {}
      const entry = config.mcpServers?.[MCP_SERVER_NAME]
      if (entry && isOurUrl(entry.url)) {
        delete config.mcpServers![MCP_SERVER_NAME]
        writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
        chmodSync(configPath, 0o600)
        results.push({ client: 'cursor', ok: true, detail: 'Cursor (~/.cursor/mcp.json)' })
      } else if (entry) {
        results.push({ client: 'cursor', ok: false, detail: `left "${MCP_SERVER_NAME}" in ~/.cursor/mcp.json alone — it isn't ours` })
      }
    } catch (err) {
      results.push({ client: 'cursor', ok: false, detail: `could not update ${configPath}: ${(err as Error).message}` })
    }
  }

  return results
}

/**
 * Install into every client we can detect. Callers that want a specific one
 * pass `only`.
 */
export function installMcp(only?: McpClient, toolset?: string): McpInstallResult[] {
  if (only === 'claude') return [installForClaude(toolset)]
  if (only === 'cursor') return [installForCursor(toolset)]

  const results: McpInstallResult[] = []
  if (claudeCliAvailable()) results.push(installForClaude(toolset))
  if (cursorInstalled()) results.push(installForCursor(toolset))
  return results
}

export type SetupHost = 'claude' | 'cursor' | 'vscode' | 'windsurf' | 'zed' | 'codex' | 'gemini'

export interface HostConfigSnippet {
  host: SetupHost
  configPath: string
  format: 'json' | 'toml'
  content: string
}

/** Generate ready-to-write MCP client configs for all supported IDE/agent hosts. */
export function buildHostConfigSnippet(host: SetupHost, toolset?: string): HostConfigSnippet {
  const url = urlWithToolset(toolset)
  switch (host) {
    case 'claude':
      return {
        host,
        configPath: '.mcp.json',
        format: 'json',
        content: JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url } } }, null, 2),
      }
    case 'gemini':
      return {
        host,
        configPath: '~/.gemini/settings.json',
        format: 'json',
        content: JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { httpUrl: url } } }, null, 2),
      }
    case 'cursor':
    case 'windsurf':
      return {
        host,
        configPath:
          host === 'cursor' ? '.cursor/mcp.json' : '~/.codeium/windsurf/mcp_config.json',
        format: 'json',
        content: JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { url } } }, null, 2),
      }
    case 'vscode':
      return {
        host,
        configPath: '.vscode/mcp.json',
        format: 'json',
        content: JSON.stringify({ servers: { [MCP_SERVER_NAME]: { type: 'http', url } } }, null, 2),
      }
    case 'zed':
      return {
        host,
        configPath: '~/.config/zed/settings.json',
        format: 'json',
        content: JSON.stringify({ context_servers: { [MCP_SERVER_NAME]: { source: 'custom', url } } }, null, 2),
      }
    case 'codex':
      return {
        host,
        configPath: '~/.codex/config.toml',
        format: 'toml',
        content: `[mcp_servers.${MCP_SERVER_NAME}]\nurl = "${url}"\n`,
      }
  }
}

export function listSupportedSetupHosts(): SetupHost[] {
  return ['claude', 'cursor', 'vscode', 'windsurf', 'zed', 'codex', 'gemini']
}
