---
name: webability-setup
description: Connect a project to WebAbility — check the MCP server, install the widget snippet, add the site to the account. Use when the user asks to "set up WebAbility", "install the accessibility widget", "why is the site not showing in the dashboard", or has just started a repo and wants scanning and the widget configured.
---

# Set up WebAbility for this project

Two separate things, and users mix them up. Ask which one they want if the
request is ambiguous:

- **Scanning** works through the MCP server, with no account and no snippet.
- **The widget** is a script tag on the site, and it needs the site on an
  account.

## 1. Check the server before anything else

Call `search_docs` with `query: "localhost"`. A working reply means the server is
connected. If it is not:

- Claude Code / Cursor, hosted: `webability mcp install`, then sign in once when
  the client asks (`claude mcp login webability`).
- Local stdio: `npx -y @webability/mcp` in the client config. Chromium downloads
  once on the first scan (~150 MB).
- Hosted cannot reach `localhost`: either run the server locally, or open
  `webability-tunnel --port 3000` and pass its URL with `tunnel_secret`.

## 2. Register and scan the site

1. `add_site` with the domain the site will run on. The widget matches on
   domain, so `www` and the apex are different hosts — add both if both serve.
2. `get_install_snippet` for the tag. It goes in the `<head>` (or before
   `</body>`) of every page, once.
3. `list_sites` to confirm the site shows up. A site that is not there will get
   a snippet that does nothing.
4. Deploy, load one page, then `scan_page` the deployed URL with
   `widgetView: "applied"` to confirm the widget finished applying patches.
   With `widgetView: "source"` (the default) the scan blocks the widget and
   measures the site's own markup — that is the right mode for fixing code, and
   the wrong mode for proving the widget works.

## 3. Choose what to install

- Framework app (Next, Nuxt, SvelteKit, Astro, Vite…): put the tag in the root
  layout or the document head component, not in a page. Check the framework with
  `detect_framework` and edit that file.
- WordPress: the plugin is the supported path. Say so instead of editing the
  theme by hand.
- Consent management: the widget must load after the consent banner decides, or
  it runs for visitors who refused analytics — but the widget is not analytics,
  so loading it early is usually correct. If the site gates all scripts, say
  which trade-off applies.

## 4. Report

Give the user: the snippet's location, the site registered, one page scanned
with the score, the dashboard site page, and what still needs a human (a
keyboard pass, a screen reader pass, a design decision).

## Rules

- Never add the snippet twice. Search the layout for the script id before you
  edit.
- Never paste a token into a file. The hosted server uses OAuth; a fixed header
  expires in 30 days and then fails silently.
- If the widget is on the site but the scan says otherwise, check the deploy,
  not the snippet.
