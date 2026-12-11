# Installing WebAbility MCP (for AI agents)

WebAbility MCP is a hosted server. Nothing needs to be built or installed, and scans need no API key.

## Remote (recommended)

Add this server to the MCP settings file:

```json
{
  "mcpServers": {
    "webability": {
      "type": "streamableHttp",
      "url": "https://mcp.webability.io/mcp"
    }
  }
}
```

## Local (scans localhost on this machine)

Requires Node.js 20.20 or later on the 20 line, or 22.22 or later (`^20.20.0 || >=22.22.0`).

```json
{
  "mcpServers": {
    "webability": {
      "command": "npx",
      "args": ["-y", "-p", "@webability/mcp", "webability-mcp"]
    }
  }
}
```

## Check that it works

Call `scan_page` with `{"url": "https://example.com"}`. It returns an `issues` list and a `summary`.

`visual_audit`, `start_audit` and `get_audit` run only on the hosted server, with a free WebAbility account. On the hosted server they return the sign-in steps when called without one. The local server lists them but cannot run them.
