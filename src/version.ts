import { version } from '../package.json'

/**
 * MCP server version stamped into the MCP handshake (`createServer`), for the
 * same reason as CORE_VERSION in @webability/core. package.json is the only
 * place to bump; the build inlines the value.
 */
export const MCP_VERSION: string = version
