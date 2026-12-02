# WebAbility Accessibility plugin

This folder is the Claude plugin for WebAbility. It holds only the plugin manifest, the MCP server config and the icon. It connects Claude to the hosted WebAbility MCP server at `https://mcp.webability.io/mcp`.

## Install

In Claude Code:

```
/plugin install webability-accessibility --marketplace Webabilityio/webability-mcp
```

## Skills

The plugin ships three skills, so Claude knows what to do with the tools:

- `webability-fix` — find one WCAG issue in the repo, fix it in source, and prove it with a re-scan. Stops when the re-scan fails.
- `webability-audit` — audit a page or a journey and report what was measured, never calling a blocked page clean.
- `webability-setup` — connect a project: register the site, install the widget, verify it applied.

They load automatically when the request matches. The same files are what `webability mcp install` writes into `~/.claude/skills`.

## What you can do

- Scan a live page or a full user flow for WCAG 2.2 AA, ADA and Section 508 issues
- Check an HTML snippet before you ship it
- Check colour contrast and validate ARIA
- Verify a fix on one element after you change the code
- Run a full accessibility audit report (needs a free WebAbility account)

Scans and checks work with no account. A free WebAbility account unlocks full audits and visual audits.

## Links

- Website: https://www.webability.io
- Privacy policy: https://www.webability.io/privacy-policy
- Support: https://www.webability.io/contact
- Source of the MCP server package: https://github.com/Webabilityio/webability-mcp
