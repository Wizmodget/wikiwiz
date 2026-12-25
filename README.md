# WikiWiz by Wizmodget

**English** | [简体中文](README.zh-CN.md)

**Compiled, Git-backed organizational memory and pull-first AI guardrails for coding agents and editors.**

**100% Free locally · Paid Tier: None · Zero accounts · Zero cloud sync · Zero telemetry.**

WikiWiz runs directly inside your coding harness (native lifecycle hooks + compact zero-network stdio MCP server), plus a native embedded UI (Home overview, visual Markdown editor, Inbox Before/After diffs, and System flow map) on **Full Experience** hosts — and runs **Headless** (MCP tools + guardrails, no built-in UI) on CLI and agent-first harnesses. It stores durable decisions, specs, invariants, and landmines as plain Markdown (either kept separate from your project files or saved inside your repository's `wiki/` folder), compiles disposable local SQLite indexes (`.wikiwiz/*.sqlite`), and enforces pull-first guardrails from a single local codebase.

### Token Footprint & Pull-First Architecture

- **6 canonical pull-first MCP tools** (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`), plus the optional `wikiwiz_open` MCP App launcher (`7` model-facing tools with `--ui-apps`; `2` app-only UI RPC bridge tools hidden via `visibility: ["app"]`).
- **Zero bulk preloading:** `<= 250`-token Turn-1 map over MCP (`<= 350` in DSH), ~100-token search hits, and tiered reads (`L0` ~30 tokens, `L1` ~200 tokens) before loading full `L2` Markdown.

### How WikiWiz Compares

| Approach | Epistemic Status & Delivery | Tombstones & Supersession | `PreToolUse` Guardrails | Inbox Diffs & Sweeper Drift | Local-First / Pricing |
| --- | --- | --- | --- | --- | --- |
| **WikiWiz by Wizmodget** | Ratified vs. exploratory, delivery state | Built-in (`superseded-by`, tombstones) | Native hooks + MCP fallback | Before/After diffs + Sweeper commit-drift audits | **100% Free locally** (`Paid Tier: None`, Apache-2.0) |
| **Flat `AGENTS.md` / `CLAUDE.md`** | None (single flat file) | Manual edits only | None (prompt-only) | None | Free, but context bloats every turn |
| **Plain-Markdown MCPs** | Raw file dumps | None | None | None | Local, no governance or drift audits |
| **Local vector / dashboard MCPs** | Unstructured chunks | None | None | Separate browser tab | Local, high noise without graph invariants |
| **Hosted memory SaaS** | Vendor-managed | Varies | None in local harness | Cloud dashboard | Paid tiers, cloud sync, accounts required |
| **Confluence / Notion / Linear** | Human PM docs / tickets | Manual archiving | None in coding harness | External web UI | Paid SaaS, out-of-band from local Git |

---

## Privacy & Offline Guarantee

**Zero cloud sync. Zero telemetry.**

- **`wikiwiz mcp` and `wikiwiz hook` run 100% offline** with zero outbound network calls.
- **Zero telemetry and zero npm `postinstall` beacons.** Published packages ship with zero runtime npm dependencies and zero install-time network callbacks.
- **Privacy-respecting passive update checks (opt-out).** To let you know when a newer version is available, the WikiWiz UI and interactive CLI check public npm release metadata (`GET https://registry.npmjs.org/wikiwiz/latest`) at most once every 4 hours with zero user IDs, version parameters, or workspace data. You can disable this anytime in **Settings → Updates** or via `WIKIWIZ_NO_UPDATE_CHECK=1`, `DO_NOT_TRACK=1`, `CI=true`, or `WIKIWIZ_NO_TELEMETRY=1`.
- **Zero collection of sensitive data.** WikiWiz never collects PII, IP addresses, repository names, file paths, or source code.
- **Local `.wikiwiz/telemetry.sqlite` stays strictly on disk.** It is a gitignored local SQLite file inside your own workspace recording session guardrail coverage and local Sweeper runs — it is never transmitted off your machine.
- **Passive distribution metrics only.** Download and install counts come solely from public/maintainer registry counters (npm, VS Code Marketplace, Open VSX, GitHub Releases/Traffic) and cookieless website analytics on `wizmodget.com`.

Read the full policy in [`PRIVACY.md`](PRIVACY.md).

---

## Quick Start

Requires **[Node.js](https://nodejs.org/en/download) `>= 22.16.0`** (Node 24+ LTS recommended; uses Node's built-in `node:sqlite` with FTS5 — zero external runtime npm dependencies).

```sh
npm install -g wikiwiz

# Wire WikiWiz MCP tools, Turn-1 skill, and lifecycle hooks into your harness:
# Full Experience (UI + MCP + hooks):
wikiwiz install antigravity   # Google Antigravity 2.0
wikiwiz install vscode        # VS Code (also install the .vsix extension below)
# (For DeepSeek Harness / DSH, install wikiwiz-dsh-plugin.)

# Headless (MCP + hooks, no built-in UI):
wikiwiz install claude-code   # Claude Code CLI (not Claude Desktop or claude.ai)
wikiwiz install codex         # Codex CLI & Desktop (not ChatGPT)
wikiwiz install cursor        # Grok Build Desktop, formerly Cursor (~/.cursor)
wikiwiz install grok-build    # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro          # AWS Kiro

# Verify local config wiring, MCP tools, hooks, and capture coverage offline
# (then restart your target host so it loads WikiWiz):
wikiwiz doctor
```

> **Note:** Install `wikiwiz` globally (`npm install -g wikiwiz`) rather than invoking `wikiwiz install` through ephemeral `npx` / `pnpm dlx` caches so harness configs point to a stable executable path.

### VS Code Editor UI (`.vsix`)

Install **`wizmodget.wikiwiz-vscode`** from the VS Code Marketplace, Open VSX, or the `.vsix` attached to [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) for the native sidebar and full-tab reading workspace (`WikiWiz: Open Workspace` / book icon in the sidebar header), WYSIWYG editor, Inbox proposal review, and System flow graph in **VS Code**.

> **VS Code first-session note:** If your very first agent session right after install reports `MCP server "wikiwiz" is blocked by the managed policy`, reload the VS Code window and start a new session.

### Supported Harnesses & Capability Matrix

WikiWiz separates harnesses into two clear modes reported verbatim by `wikiwiz doctor`: **Full Experience** (embedded UI + MCP tools + hooks) and **Headless** (MCP tools + hooks, no built-in UI). Where a host does not expose a native lifecycle hook or local transcript format, WikiWiz falls back honestly via MCP tools and the canonical `SKILL.md` rather than claiming native coverage. If you use a **Headless** harness and want the visual reading/Inbox UI, open the same project in a Full Experience host (Antigravity, DSH, or VS Code) until the standalone `wikiwiz open` launcher ships.

#### Full Experience (UI + MCP + Hooks)

| Harness | Install / Wiring | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop`) | Native Adapter | MCP App UI (`SEP-1865`) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | In-process (6 tools) | Native Hook (in-process) | Native Hook (in-process) | Native Hook (`turn/end`) | Native Adapter | Native UI (left sidebar) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop`) | Not exposed by host | VS Code Extension (`.vsix`) |

#### Headless (MCP + Hooks, no built-in UI)

| Harness | Install / Wiring | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop` + `SessionEnd`) | Native Adapter | Not exposed by host |
| **Codex (CLI & Desktop)** (`codex`) | `wikiwiz install codex` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop` + `SessionEnd`) | Native Adapter | Not exposed by host |
| **Grok Build Desktop (formerly Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 MCP tools | Native Hook (`sessionStart`) | Native Hook (`preToolUse` + `beforeShellExecution`) | Native Hook (`stop` + `sessionEnd`) | Native Adapter (`CursorTranscriptAdapter`) | Not exposed by host |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Skill Fallback | Not exposed by host | Not exposed by host |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 MCP tools | MCP Fallback | Native Hook (`PreToolUse`) | Native Hook (`AgentStop`) | Not exposed by host | Not exposed by host |

#### Unsupported & Deprecated Targets

- **Unsupported in `v1.0.x`:** **Claude Desktop** and **`claude.ai`** web/cloud sessions *(planned for a future release)*, **ChatGPT** web/app *(use **Codex** CLI/Desktop for Headless)*, and cloud-only agents that cannot spawn local stdio MCP servers. Any unlisted local MCP client can still connect manually via `wikiwiz mcp` (unsupported — no installer, hooks, or UI).
- **Deprecated legacy CLI targets** *(kept for backwards compatibility with a deprecation warning; unsupported)*:
  - `windsurf` — **Devin** *(formerly Windsurf)*: writes legacy `~/.codeium/windsurf/` config; not verified against Devin Desktop's native local agent.
  - `cline` — **Replit / Cline** *(formerly Cline, acquired by Replit in Dec 2026)*: writes legacy Cline BYOK config only; does not configure Replit's hosted Agent.
- **Removed:** **Roo Code** (shut down May 2026).

> Run `wikiwiz doctor` (or `wikiwiz doctor --json`) anytime to audit your local config files and inspect the live `capabilityMatrix` offline (`networkCalls: 0`). Because `doctor` runs offline, always restart your target host to confirm it loaded WikiWiz.

---

## Core CLI Commands

```sh
wikiwiz verify [--worktree | --ref <git-ref>] [--json]   # Sub-second offline graph verification
wikiwiz index [--worktree | --ref <git-ref>] [--json]    # Rebuild disposable .wikiwiz/*.sqlite sidecars
wikiwiz compile --scope <selector> [--budget <tokens>]   # Deterministic scope-bound ContextPack
wikiwiz mcp [--ui-apps] [--workspace <path>]             # Zero-network stdio MCP JSON-RPC 2.0 server
wikiwiz hook <session-start|pre-tool-use|post-tool-use|stop> --harness <name>
wikiwiz install <harness> [--dry-run] [--json]           # Wire MCP, skills, and hooks into user scope
wikiwiz doctor [--json]                                  # Offline install & 7-pillar capture audit
wikiwiz sync                                             # Isolated-index wiki/-only Git commit
wikiwiz workspace add <path> [--name <label>]            # Register a workspace in ~/.wikiwiz/registry.json
wikiwiz workspace rename <path-or-id> --name <label>     # Rename a registered workspace display label
wikiwiz workspace remove <path>                          # Unregister a workspace (never deletes files)
wikiwiz update [--check | --apply]                       # Check for updates or apply a global upgrade
```

---

## Repository Layout

| Path | Role |
| --- | --- |
| `packages/cli/` | Standalone zero-dependency **`wikiwiz`** npm CLI (bundles core, runtime, UI, MCP, and `mcp-app.js`) |
| `packages/dsh-plugin/` | Standalone zero-dependency **`wikiwiz-dsh-plugin`** package for DeepSeek Harness |
| `packages/vscode/` | Universal Code-OSS extension packaged offline into **`wikiwiz-vscode-1.1.1.vsix`** |
| `packages/core/` | Headless graph parser, compiler, Git object reader, SQLite sidecars, Harvester & Gardener (`private`) |
| `packages/runtime/` | Host-neutral workspace runtime, RPC service, 6 pull-first tools, and cross-harness guardrails (`private`) |
| `packages/ui/` | Portable `WikiWebShell` UI shared by DSH, VS Code webview, and `SEP-1865` MCP Apps (`private`) |
| `packages/mcp/` | Zero-dependency JSON-RPC 2.0 stdio MCP server and `SEP-1865` MCP App bundler (`private`) |
| `PRIVACY.md` | Full zero-telemetry, offline, and passive-update-check policy |
| `CHANGELOG.md` | User-facing release history and patch notes |

---

## Development

Requires **Node.js `>= 22.16.0`** and **pnpm**:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Tests run 100% offline with zero network calls. To also package the VS Code `.vsix` locally:

```sh
pnpm --filter @wikiwiz/vscode build
```

---

## License

Licensed under the **Apache License, Version 2.0** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
