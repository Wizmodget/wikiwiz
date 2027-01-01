# WikiWiz by Wizmodget

**English** | [简体中文](README.zh-CN.md) | [हिन्दी](README.hi.md) | [Español](README.es.md) | [Français](README.fr.md) | [العربية](README.ar.md) | [Deutsch](README.de.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Tiếng Việt](README.vi.md)

**Compiled, Git-backed organizational memory and pull-first AI guardrails for coding agents and editors.**

**100% Free locally · Paid Tier: None · Zero accounts · Zero cloud sync · Zero telemetry.**

WikiWiz runs directly inside your coding harness (native lifecycle hooks + compact zero-network stdio MCP server), plus a native embedded UI (Home overview, visual Markdown editor, Inbox Before/After diffs, and System flow map) on **Full Experience** hosts — and runs **Headless** (MCP tools + guardrails, no built-in UI) on CLI and agent-first harnesses. It stores durable decisions, specs, invariants, and landmines as plain Markdown (either kept separate from your project files or saved inside your repository's `wiki/` folder), compiles disposable local SQLite indexes (`.wikiwiz/*.sqlite`), and enforces pull-first guardrails from a single local codebase.

### Token Footprint & Pull-First Architecture

- **6 canonical pull-first MCP tools** (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`), plus the optional `wikiwiz_open` MCP App launcher (`7` model-facing tools with `--ui-apps`; app-only entrypoint and UI RPC bridge tools hidden via `visibility: ["app"]`).
- **Zero bulk preloading:** `<= 250`-token Turn-1 map over MCP (`<= 350` in DSH), ~100-token search hits, and tiered reads (`L0` ~30 tokens, `L1` ~200 tokens) before loading full `L2` Markdown.

### Native 10-Language Knowledge Base Support

WikiWiz works natively for repositories written in **English, Simplified Chinese (`zh-CN`), Hindi (`hi`), Spanish (`es`), French (`fr`), Arabic (`ar`), German (`de`), Japanese (`ja`), Korean (`ko`), and Vietnamese (`vi`)** with zero external tokenizer dependencies or database migrations:

- **Zero-DDL multilingual full-text search:** Built-in SQLite FTS5 projection handles unspaced Chinese/Japanese/Korean bigrams and mixed-script terms (`SQLite连接池`), preserves Hindi (Devanagari) and Arabic combining marks, normalizes Arabic Alef/Teh Marbuta/tashkeel variants, matches unaccented Vietnamese (`dinh nghia du lieu` → `định nghĩa dữ liệu`), German `ß`/umlaut digraphs (`Groesse`/`Uebersicht`/`Strasse`), and French ligatures (`coeur` → `cœur`), with clean canonical prose snippets.
- **IME safety, RTL reading & language-matching AI:** Pinyin/CJK/IME `isComposing` guards prevent accidental splits or early submissions across the visual editor and Command Palette; Arabic prose renders right-to-left (`dir="auto"`) while code blocks and file paths stay left-to-right (`dir="ltr"`); cited answers, Home summaries, onboarding drafts, and review briefs automatically match your project's language and measure Home word budgets accurately across all Unicode scripts.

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
wikiwiz install codex         # ChatGPT / Codex Desktop & CLI (not chatgpt.com)
wikiwiz install vscode        # VS Code (also install the .vsix extension below)
# (For DeepSeek Harness / DSH, install wikiwiz-dsh-plugin.)

# Headless (MCP + hooks, or MCP + in-chat UI without sidebar pin):
wikiwiz install claude-code     # Claude Code CLI (hooks + MCP + skill)
wikiwiz install claude-desktop  # Claude Desktop Chat & Code (in-chat MCP App UI; not claude.ai)
wikiwiz install cursor          # Grok Build Desktop, formerly Cursor (~/.cursor)
wikiwiz install grok-build      # Grok Build CLI/TUI (~/.grok)
wikiwiz install kiro            # AWS Kiro

# Verify local config wiring, MCP tools, hooks, and capture coverage offline
# (then restart your target host so it loads WikiWiz):
wikiwiz doctor
```

> **Note:** Install `wikiwiz` globally (`npm install -g wikiwiz`) rather than invoking `wikiwiz install` through ephemeral `npx` / `pnpm dlx` caches so harness configs point to a stable executable path.

### ChatGPT / Codex Desktop (`wikiwiz install codex`)

`wikiwiz install codex` installs the local WikiWiz plugin (`wikiwiz@wikiwiz-local`) into `~/.codex` along with lifecycle hooks and skills (Codex CLI automatically shares the same plugin MCP server and hooks headlessly in the terminal).

1. **Quit and reopen** the ChatGPT / Codex desktop app (`⌘Q` on macOS).
2. Open **More → WikiWiz** in the left sidebar (or open **WikiWiz** from any thread's **Open** tab).
3. **Pin to your left sidebar:** click **More → Customize sidebar** and enable **WikiWiz** so it stays pinned at top level.

### Claude Desktop (`wikiwiz install claude-desktop`)

`wikiwiz install claude-desktop` adds WikiWiz to `claude_desktop_config.json` (preserving your existing preferences and MCP servers) with the interactive in-chat / side-panel MCP App UI and plain-English `+` menu shortcuts.

1. **Quit and reopen** Claude Desktop (`⌘Q` on macOS).
2. In any **Chat** or **Code** conversation, ask Claude **"Open WikiWiz"** (or use **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**), and expand the card for a side panel or fullscreen view. Tip: pin a chat with WikiWiz open (**`···` → Pin**) to keep it 1-click away at the top of Claude's sidebar.
3. *(Optional for Claude Code hooks & transcripts)* Run `wikiwiz install claude-code` alongside it to add `SessionStart` / `PreToolUse` / `PostToolUse` / `Stop` / `SessionEnd` hooks for Claude Code.

> **Note:** Claude Desktop does not currently allow local stdio MCP servers to pin to its left sidebar, so it stays outside **Full Experience** even though it renders the interactive WikiWiz UI inside conversations.

### VS Code Editor UI (`.vsix`)

Install **`wizmodget.wikiwiz-vscode`** from the VS Code Marketplace, Open VSX, or the `.vsix` attached to [GitHub Releases](https://github.com/wizmodget/wikiwiz/releases) for the native sidebar and full-tab reading workspace (`WikiWiz: Open Workspace` / book icon in the sidebar header), WYSIWYG editor, Inbox proposal review, and System flow graph in **VS Code**.

> **VS Code first-session note:** If your very first agent session right after install reports `MCP server "WikiWiz" is blocked by the managed policy`, reload the VS Code window and start a new session.

### Supported Harnesses & Capability Matrix

WikiWiz separates harnesses into two clear modes reported verbatim by `wikiwiz doctor`: **Full Experience** (embedded UI + MCP tools + hooks) and **Headless** (MCP tools + hooks, no built-in UI). Where a host does not expose a native lifecycle hook or local transcript format, WikiWiz falls back honestly via MCP tools and the canonical `SKILL.md` rather than claiming native coverage. If you use a **Headless** harness and want the visual reading/Inbox UI, open the same project in a Full Experience host (Antigravity, ChatGPT / Codex Desktop, DSH, or VS Code) until the standalone `wikiwiz open` launcher ships.

#### Full Experience (UI + MCP + Hooks)

| Harness | Install / Wiring | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Google Antigravity 2.0** (`antigravity`) | `wikiwiz install antigravity` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop`) | Native Adapter | MCP App UI (`SEP-1865`) |
| **ChatGPT / Codex (Desktop & CLI)** (`codex`) | `wikiwiz install codex` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop` + `SessionEnd`) | Native Adapter | MCP App UI (`SEP-1865` + OpenAI Extensions) |
| **DeepSeek Harness (DSH)** (`dsh`) | `wikiwiz-dsh-plugin` | In-process (6 tools) | Native Hook (in-process) | Native Hook (in-process) | Native Hook (`turn/end`) | Native Adapter | Native UI (left sidebar) |
| **VS Code (Copilot Agent Mode)** (`vscode`) | `wikiwiz install vscode` + `.vsix` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop`) | Not exposed by host | VS Code Extension (`.vsix`) |

#### Headless (MCP + Hooks, or MCP + In-Chat UI without Sidebar Pin)

| Harness | Install / Wiring | MCP Tools | Turn-1 Context | Pre-Edit Guardrails | Auto-Capture / Stop | Transcript Distill | Native UI |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Claude Code (CLI)** (`claude-code`) | `wikiwiz install claude-code` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Native Hook (`Stop` + `SessionEnd`) | Native Adapter | Not exposed by host |
| **Claude Desktop (Chat & Code)** (`claude-desktop`) | `wikiwiz install claude-desktop` | 6 MCP tools | MCP Fallback | Not exposed by host | MCP Fallback | Not exposed by host | MCP App UI (in-chat / side panel; no sidebar pin) |
| **Grok Build Desktop (formerly Cursor)** (`cursor`) | `wikiwiz install cursor` | 6 MCP tools | Native Hook (`sessionStart`) | Native Hook (`preToolUse` + `beforeShellExecution`) | Native Hook (`stop` + `sessionEnd`) | Native Adapter (`CursorTranscriptAdapter`) | Not exposed by host |
| **Grok Build CLI** (`grok-build`) | `wikiwiz install grok-build` | 6 MCP tools | Native Hook (`SessionStart`) | Native Hook (`PreToolUse`) | Skill Fallback | Not exposed by host | Not exposed by host |
| **AWS Kiro** (`kiro`) | `wikiwiz install kiro` | 6 MCP tools | MCP Fallback | Native Hook (`PreToolUse`) | Native Hook (`AgentStop`) | Not exposed by host | Not exposed by host |

#### Unsupported & Deprecated Targets

- **Unsupported in `v1.2.x`:** **`claude.ai`** web/cloud sessions *(use **Claude Desktop** via `wikiwiz install claude-desktop` or **Claude Code CLI** via `wikiwiz install claude-code` locally)*, **`chatgpt.com`** web *(use **ChatGPT / Codex Desktop** via `wikiwiz install codex` for Full Experience)*, and cloud-only agents that cannot spawn local stdio MCP servers. Any unlisted local MCP client can still connect manually via `wikiwiz mcp` (unsupported — no installer, hooks, or UI).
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
wikiwiz sweep [--if-dirty | --all-registered] [--json]   # Full Sweeper audit (transcripts, commits, drift)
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

## Uninstall

```sh
npm uninstall -g wikiwiz
```

- **Editor & DSH plugins:** Uninstall **`wizmodget.wikiwiz-vscode`** from VS Code Extensions or remove **`wikiwiz-dsh-plugin`** in DeepSeek Harness if installed.
- **Harness config wiring:** Remove the `wikiwiz` MCP server, hook, and skill entries written by `wikiwiz install` in your harness config directory (e.g. `~/.gemini/config/plugins/wikiwiz`, `~/.claude.json` & `~/.claude/settings.json`, `~/.codex/`, `~/.cursor/`, `~/.grok/`, `~/.kiro/`, or VS Code user `mcp.json` & `~/.copilot/`), then restart the host.
- **Local files stay safe:** Uninstalling never deletes your plain Markdown docs (`wiki/` or `~/.wikiwiz/vaults/`). Disposable local indexes (`.wikiwiz/*.sqlite`) and `~/.wikiwiz/` can be deleted anytime if you no longer need them.

---

## Repository Layout

| Path | Role |
| --- | --- |
| `packages/cli/` | Standalone zero-dependency **`wikiwiz`** npm CLI (bundles core, runtime, UI, MCP, and `mcp-app.js`) |
| `packages/dsh-plugin/` | Standalone zero-dependency **`wikiwiz-dsh-plugin`** package for DeepSeek Harness |
| `packages/vscode/` | Universal Code-OSS extension packaged offline into **`wikiwiz-vscode-1.2.0.vsix`** |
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
