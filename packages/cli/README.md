# `wikiwiz` — WikiWiz by Wizmodget

**English** | [简体中文](https://github.com/Wizmodget/wikiwiz/blob/main/README.zh-CN.md) | [हिन्दी](https://github.com/Wizmodget/wikiwiz/blob/main/README.hi.md) | [Español](https://github.com/Wizmodget/wikiwiz/blob/main/README.es.md) | [Français](https://github.com/Wizmodget/wikiwiz/blob/main/README.fr.md) | [العربية](https://github.com/Wizmodget/wikiwiz/blob/main/README.ar.md) | [Deutsch](https://github.com/Wizmodget/wikiwiz/blob/main/README.de.md) | [日本語](https://github.com/Wizmodget/wikiwiz/blob/main/README.ja.md) | [한국어](https://github.com/Wizmodget/wikiwiz/blob/main/README.ko.md) | [Tiếng Việt](https://github.com/Wizmodget/wikiwiz/blob/main/README.vi.md)

**Zero cloud sync. Zero telemetry. 100% Free locally (Paid Tier: None).**

Local-first Git-backed organizational memory, stdio MCP server, `SEP-1865` MCP Apps UI, and pull-first lifecycle hooks for AI coding agents — shipped as a single zero-dependency [Node.js](https://nodejs.org/en/download) (`>= 22.16.0`, with built-in `node:sqlite` and FTS5) package.

## Install

```sh
npm install -g wikiwiz
```

Wire WikiWiz into your coding harness:

```sh
# Full Experience (UI + MCP + hooks)
wikiwiz install antigravity   # Google Antigravity 2.0 (MCP Apps UI + hooks + skill)
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI plugin (MCP Apps UI + hooks + skill)
wikiwiz install vscode        # VS Code (also install the wizmodget.wikiwiz-vscode .vsix)
# (For DeepSeek Harness / DSH, install wikiwiz-dsh-plugin.)

# Headless (MCP + hooks, or MCP + in-chat UI without sidebar pin)
wikiwiz install claude-code     # Claude Code CLI (hooks + MCP + skill)
wikiwiz install claude-desktop  # Claude Desktop Chat & Code (in-chat MCP App UI; not claude.ai)
wikiwiz install cursor          # Grok Build Desktop, formerly Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro
```

Verify your installation and inspect the live capability matrix offline:

```sh
wikiwiz doctor
wikiwiz sweep [--if-dirty | --all-registered] # Full Sweeper audit (transcripts, commits, drift)
wikiwiz distill --harness all   # Offline deterministic transcript distillation (0 API keys)
wikiwiz sync                    # Isolated-index wiki/-only Git commit
wikiwiz update [--check | --apply] # Check for updates or upgrade a global install
```

## Support Tiers & Capability Matrix (`D016`)

Matches the exact classifications emitted by `wikiwiz doctor` (`Native Hook` vs. `MCP Fallback` / `Skill Fallback` vs. `Not exposed by host`):

### Full Experience (UI + MCP + Hooks)

| Harness | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | MCP App UI |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | MCP App UI |
| **DSH** (`wikiwiz-dsh-plugin`) | In-process | Native Hook | Native Hook | Native Hook | Native Adapter | Native UI |
| **VS Code (Copilot Agent Mode)** (`vscode`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Not exposed by host | VS Code Extension (`.vsix`) |

> **ChatGPT / Codex Desktop tip:** Quit and reopen the desktop app after `wikiwiz install codex`. Open **More → WikiWiz** (or **Open → WikiWiz** inside any thread), and click **More → Customize sidebar** to pin WikiWiz to your left sidebar.

### Headless (MCP + Hooks, or MCP + In-Chat UI without Sidebar Pin)

| Harness | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | Not exposed by host |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | 6 MCP tools | MCP Fallback | Not exposed by host | MCP Fallback | Not exposed by host | MCP App UI (in-chat / side panel) |
| **Grok Build Desktop (formerly Cursor)** (`cursor`) | 6 MCP tools | Native Hook | Native Hook | Native Hook | Native Adapter | Not exposed by host |
| **Grok Build CLI** (`grok-build`) | 6 MCP tools | Native Hook | Native Hook | Skill Fallback | Not exposed by host | Not exposed by host |
| **AWS Kiro** (`kiro`) | 6 MCP tools | MCP Fallback | Native Hook | Native Hook | Not exposed by host | Not exposed by host |

> **Claude Desktop tip:** Quit and reopen Claude Desktop after `wikiwiz install claude-desktop`, then ask Claude **"Open WikiWiz"** (or use **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**) in any Chat or Code conversation. Tip: pin a chat with WikiWiz open (**`···` → Pin**) for 1-click access at the top of Claude's left sidebar. Run `wikiwiz install claude-code` as well for Claude Code lifecycle hooks and transcript distillation.
>
> **Unsupported & deprecated:** `claude.ai` and `chatgpt.com` web are unsupported in `v1.2.x`. Legacy CLI targets `windsurf` (**Devin**, formerly Windsurf) and `cline` (**Replit / Cline**, formerly Cline) remain installable with a deprecation warning for backwards compatibility only.

## Privacy & Offline Guarantee (`D014`)

- **`wikiwiz mcp` and `wikiwiz hook` make zero outbound network calls.**
- **Zero runtime npm dependencies and zero `postinstall` scripts/beacons.**
- **Privacy-respecting passive update checks (opt-out, `D014` §1a).** Interactive TTY invocations of `wikiwiz doctor`, `wikiwiz install`, and `wikiwiz update` (and the WikiWiz UI) check public npm release metadata (`GET https://registry.npmjs.org/wikiwiz/latest`) at most once every 4 hours (`~/.wikiwiz/update-check.json`) with zero user IDs, version parameters, or workspace data. Automatic checks skip in `--json`/non-TTY mode and can be disabled anytime in **Settings → Updates** or via `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, or `WIKIWIZ_NO_TELEMETRY=1`.
- **Zero collection of PII, IP addresses, repository names, file paths, or source code.**
- **`.wikiwiz/telemetry.sqlite` stays strictly local and gitignored on your disk** — never sent off-machine.
- Full policy: [`PRIVACY.md`](https://github.com/Wizmodget/wikiwiz/blob/main/PRIVACY.md).

## Links

- Website & install guides: https://wizmodget.com/wikiwiz (short link: https://wikiwiz.ai)
- Source repository: https://github.com/Wizmodget/wikiwiz
- License: **Apache-2.0** (`LICENSE`, `NOTICE`)
