# `wikiwiz-dsh-plugin` — WikiWiz by Wizmodget

**English** | [简体中文](https://github.com/Wizmodget/wikiwiz/blob/main/packages/dsh-plugin/README.zh-CN.md)

**Zero cloud sync. Zero telemetry. 100% Free locally (Paid Tier: None).**

Compiled Git-backed organizational context graph (`wiki/`), Turn-1 pull-first skills, and native left-sidebar WikiWiz workspace UI for **DeepSeek Harness (DSH)** (`>=0.2.2-rc.1 <1.0.0`, [Node.js](https://nodejs.org/en/download) `>= 22.16.0` with built-in `node:sqlite` and FTS5).

Ships as a standalone, zero-runtime-dependency plugin bundle with zero `postinstall` scripts or network beacons.

## Support Tiers & Capability Matrix (`D016`)

**DeepSeek Harness (DSH)** is a **Full Experience** WikiWiz host running the shared runtime, guardrails, session distiller, and `WikiWebShell` UI completely in-process. Classifications match `wikiwiz doctor` verbatim:

### Full Experience (UI + MCP + Hooks)

| Harness | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- |
| **DeepSeek Harness (DSH)** (`dsh`) | In-process | Native Hook | Native Hook | Native Hook | Native Adapter | Native UI |
| **Google Antigravity 2.0** (`antigravity`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | MCP App UI |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | MCP App UI |
| **VS Code (Copilot Agent Mode)** (`vscode`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Not exposed by host | VS Code Extension (`.vsix`) |

### Headless (MCP + Hooks, or MCP + In-Chat UI without Sidebar Pin)

| Harness | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | Not exposed by host |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | 6 MCP tools | MCP Fallback | Not exposed by host | MCP Fallback | Not exposed by host | MCP App UI (in-chat / side panel) |
| **Grok Build Desktop (formerly Cursor)** (`cursor`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | Not exposed by host |
| **Grok Build CLI** (`grok-build`) | 6 MCP tools | Native Hook | Native Hook | Skill Fallback | Not exposed by host | Not exposed by host |
| **AWS Kiro** (`kiro`) | 6 MCP tools | MCP Fallback | Native Hook | Native Hook | Not exposed by host | Not exposed by host |

## Privacy & Offline Guarantee (`D014`)

- Runs 100% locally using Git-backed Markdown (either kept separate from project files or inside your repository's `wiki/` folder, `D018`) and disposable gitignored `.wikiwiz/*.sqlite` sidecars.
- Agent tool and guardrail paths make zero outbound network calls (`mcp_and_hook_outbound_network_calls: 0`), with zero silent telemetry pings or `postinstall` beacons.
- **Privacy-respecting passive update checks (opt-out, `D014` §1a):** The WikiWiz human UI checks public npm release metadata (`GET https://registry.npmjs.org/wikiwiz/latest`) at most once every 4 hours (`~/.wikiwiz/update-check.json`) with zero user IDs, version parameters, or workspace data. Disable anytime in **Settings → Updates** or via `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, or `WIKIWIZ_NO_TELEMETRY=1`.
- Collects zero PII, IP addresses, repository names, file paths, or source code.
- Full policy: [`PRIVACY.md`](https://github.com/Wizmodget/wikiwiz/blob/main/PRIVACY.md).

## Links

- Website: https://wizmodget.com/wikiwiz (short link: https://wikiwiz.ai)
- Source repository: https://github.com/Wizmodget/wikiwiz
- License: **Apache-2.0** (`LICENSE`, `NOTICE`)
