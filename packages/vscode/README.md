# WikiWiz by Wizmodget for Code-OSS editors

**English** | [简体中文](https://github.com/Wizmodget/wikiwiz/blob/main/README.zh-CN.md) | [हिन्दी](https://github.com/Wizmodget/wikiwiz/blob/main/README.hi.md) | [Español](https://github.com/Wizmodget/wikiwiz/blob/main/README.es.md) | [Français](https://github.com/Wizmodget/wikiwiz/blob/main/README.fr.md) | [العربية](https://github.com/Wizmodget/wikiwiz/blob/main/README.ar.md) | [Deutsch](https://github.com/Wizmodget/wikiwiz/blob/main/README.de.md) | [日本語](https://github.com/Wizmodget/wikiwiz/blob/main/README.ja.md) | [한국어](https://github.com/Wizmodget/wikiwiz/blob/main/README.ko.md) | [Tiếng Việt](https://github.com/Wizmodget/wikiwiz/blob/main/README.vi.md)

**Zero cloud sync. Zero telemetry. 100% Free locally (Paid Tier: None).**

Shared organizational context graph, Inbox proposal review, and pull-first AI guardrails inside
**VS Code** (`D013`, `D014`).

> **Using Antigravity 2.0 (`/Applications/Antigravity.app`)?** Antigravity 2.0 is a standalone
> Electron desktop app rather than a Code-OSS editor, so it mounts WikiWiz in the left sidebar and
> `+` side pane via `SEP-1865` MCP Apps instead of `.vsix`. Install the CLI (`npm install -g wikiwiz`)
> and run `wikiwiz install antigravity`.

WikiWiz keeps one Git-tracked `wiki/` vault plus disposable `.wikiwiz/*.sqlite` sidecars on disk.
This extension is only the editor's transport: it mounts the same portable WikiWiz workspace shell
and talks to the same host-neutral local runtime. Nothing is synced to a server, no account is
required, and no runtime telemetry is ever sent.

## What you get

- **Activity Bar sidebar** (`wikiwiz.sidebarView`) — the compact reading shell, calibrated for a
  320–380px sidebar, with a one-click **Expand in Editor Tab** action.
- **Editor tab** (`wikiwiz.openWorkspace`) — the full-viewport workspace with `retainContextWhenHidden`,
  so switching tabs does not lose your place.
- **Inbox** (`wikiwiz.openInbox`) — review staged knowledge proposals with concise 1-pill, 2-part briefs, direct approve, or inline diffs inside each document.
- **Search** (`wikiwiz.search`) — the command palette (`/` or `Mod+Shift+K` inside the shell), including results from connected projects.
- **Sweeper** (`wikiwiz.runSweeper`) — stage today's Harvester proposals without leaving the editor.

## Models

When your editor exposes a chat model (`vscode.lm.selectChatModels` — Copilot Chat and friends), WikiWiz uses it to synthesize cited answers, simplify prose, and draft onboarding
proposals. When it does not, every synthesis degrades honestly to instant cited passages and a
one-click **Ask in chat →** handoff: WikiWiz never fabricates an answer or forces you to configure
an API key. If you prefer a direct background model, you can optionally configure a local Ollama
model or a personal API key (stored write-only in VS Code `SecretStorage` / your OS keychain) in
**Settings → Background AI** (`D023`).

## Support Tiers & Capability Matrix (`D016`)

This `.vsix` extension provides the native editor UI (`VS Code Extension (.vsix)`) for Code-OSS editors. Pair it with `wikiwiz install <harness>` from the `wikiwiz` CLI to wire MCP tools, Turn-1 context, and lifecycle guardrails. Classifications match `wikiwiz doctor` verbatim:

### Full Experience (UI + MCP + Hooks)

| Harness | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- |
| **VS Code (Copilot Agent Mode)** (`vscode`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Not exposed by host | VS Code Extension (`.vsix`) |
| **Google Antigravity 2.0** (`antigravity`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | MCP App UI |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | MCP App UI |
| **DeepSeek Harness (DSH)** (`dsh`) | In-process | Native Hook | Native Hook | Native Hook | Native Adapter | Native UI |

### Headless (MCP + Hooks, or MCP + In-Chat UI without Sidebar Pin)

| Harness | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | Not exposed by host |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | 6 MCP tools | MCP Fallback | Not exposed by host | MCP Fallback | Not exposed by host | MCP App UI (in-chat / side panel) |
| **Grok Build Desktop (formerly Cursor)** (`cursor`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | Not exposed by host |
| **Grok Build CLI** (`grok-build`) | 6 MCP tools | Native Hook | Native Hook | Skill Fallback | Not exposed by host | Not exposed by host |
| **AWS Kiro** (`kiro`) | 6 MCP tools | MCP Fallback | Native Hook | Native Hook | Not exposed by host | Not exposed by host |

## Privacy & Offline Guarantee (`D014`)

**Zero cloud sync. Zero telemetry.**

- **Strictly offline agent paths:** `wikiwiz mcp`, `wikiwiz hook`, and the Webview CSP itself make
  zero outbound network calls, zero silent telemetry pings, and zero `postinstall` beacons.
- **Privacy-respecting passive update checks (opt-out, `D014` §1a):** The WikiWiz human UI checks
  public npm release metadata (`GET https://registry.npmjs.org/wikiwiz/latest`) from the local
  extension host at most once every 4 hours (`~/.wikiwiz/update-check.json`) with zero user IDs,
  version parameters, or workspace data. Disable anytime in **Settings → Updates**
  or via `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, or `WIKIWIZ_NO_TELEMETRY=1`.
- **Zero data collection:** WikiWiz never collects PII, IP addresses, repository names, file paths,
  or source code.
- **Local-only sidecars:** `.wikiwiz/telemetry.sqlite` is a strictly local, gitignored file inside
  your own workspace and is never transmitted off your machine.
- **Full policy:** [`PRIVACY.md`](https://github.com/Wizmodget/wikiwiz/blob/main/PRIVACY.md).

The Webview is rendered with a strict per-render nonce Content-Security-Policy:

```
default-src 'none'; img-src ${cspSource} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';
```

It loads one locally bundled script, performs no network requests, and opens external `http(s)` links
only through `vscode.env.openExternal`. Theme tokens are bridged from your active `--vscode-*`
variables, so Dark, Light, and High Contrast all look native.

## Commands

| Command | Palette title |
| --- | --- |
| `wikiwiz.openWorkspace` | WikiWiz: Open Workspace |
| `wikiwiz.openInbox` | WikiWiz: Open Inbox |
| `wikiwiz.search` | WikiWiz: Search Knowledge |
| `wikiwiz.runSweeper` | WikiWiz: Run Sweeper |

## Requirements

- No folder required to open: WikiWiz shows a calm welcome screen listing folders open in your
  window plus an **Add project** button that opens the native folder picker. Existing vaults load
  automatically; new folders
  walk through storage-first onboarding (`managed-separate` or `in-repo`, `D018`, `D022`).
- Editor `^1.90.0`.
- On modern editors whose embedded Electron ships Node.js `>= 22.16.0` (built-in `node:sqlite` with
  FTS5), WikiWiz runs 100% in-process. On older Code-OSS `^1.90.0` builds (Node `< 22.16`), WikiWiz
  automatically delegates SQLite sidecar RPCs to your local [Node.js](https://nodejs.org/en/download)
  `>= 22.16.0` executable (discovered via `wikiwiz.nodePath`, `WIKIWIZ_NODE_BIN`, `PATH`, Homebrew,
  nvm, fnm, volta, or mise).

## Development

```sh
pnpm --filter @wikiwiz/vscode build   # tsc -b, then bundle extension.cjs + webview.js, then .vsix
pnpm --filter @wikiwiz/vscode test    # offline: rebuild artifacts, then node --test
```

The `.vsix` is produced 100% offline by `scripts/package-vsix.mjs` using `node:zlib` — no `vsce`
dependency, so builds and tests never touch the network.

## License

Licensed under the **Apache License, Version 2.0** (`LICENSE.txt` / `NOTICE.txt`).
