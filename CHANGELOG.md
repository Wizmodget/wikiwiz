# Changelog

All notable changes to **WikiWiz by Wizmodget** are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and WikiWiz follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - 2027-01-01

This release brings the full interactive WikiWiz workspace to ChatGPT / Codex Desktop, interactive in-chat UI to Claude Desktop, native 10-language knowledge base support, and automated background Sweeper runs across harnesses. It also adds automatic supersession updates, downstream staleness flagging, one-click draft combining, and smoother Inbox review and project switching.

### Added
- **Full interactive UI for ChatGPT / Codex Desktop:** Running `wikiwiz install codex` installs a local Codex plugin alongside your hooks and skills so ChatGPT / Codex Desktop opens the full visual WikiWiz workspace directly inside the app under **More → WikiWiz** (pin permanently via **More → Customize sidebar**) and inside any thread's **Open** tab, while Codex CLI shares the same local MCP server and hooks seamlessly in the terminal. Existing Codex installs migrate automatically when you re-run `wikiwiz install codex`.
- **Interactive in-chat UI and installer for Claude Desktop (`wikiwiz install claude-desktop`):** Running `wikiwiz install claude-desktop` configures WikiWiz cleanly in Claude Desktop (Chat & Code) while preserving existing preferences and MCP servers. Ask Claude **"Open WikiWiz"** (or pick **`+` → Plugins → Open WikiWiz** / **Review WikiWiz Inbox**), expand the card into a side panel or fullscreen view, pin a dedicated WikiWiz chat (**`···` → Pin**) for 1-click access at the top of Claude's sidebar, and get proactive Inbox prompts when Claude stages drafts. Pair with `wikiwiz install claude-code` for Claude Code hooks and transcript distillation.
- **Native 10-language knowledge base support and localized README guides:** WikiWiz now supports repositories in English, Simplified Chinese, Hindi, Spanish, French, Arabic, German, Japanese, Korean, and Vietnamese, with native `README` guides in all 10 languages. Full-text search preserves Hindi (Devanagari) and Arabic combining marks, normalizes Arabic Alef/Teh Marbuta/tashkeel variants, matches unaccented Vietnamese and German `ß`/umlaut digraph queries with clean canonical snippets, measures Home word budgets across all Unicode scripts, handles multilingual sentence punctuation, and renders Arabic prose and editor blocks right-to-left while keeping code blocks and paths left-to-right. Existing local indexes refresh automatically with zero database migration.
- **Automated cross-harness Sweeper and `wikiwiz sweep` CLI:** WikiWiz now runs background Sweeper audits automatically across VS Code, DeepSeek Harness, MCP hosts, and finished coding sessions without installing OS background daemons. Clean vaults skip in milliseconds with zero AI or network calls, active runs coordinate cleanly so parallel sessions never collide, and **Settings → Auto-review finished chats** controls automatic sweeps with an accurate **Sweeper · Auto** or **Sweeper · Manual** footer indicator. Run `wikiwiz sweep` anytime from the terminal (including `wikiwiz sweep --all-registered` or `--dry-run`) to audit transcripts, commits, stale specs, and Home drift on demand.
- **Automatic supersession updates and downstream staleness flagging:** Approving or saving a document that supersedes an earlier ruling now automatically marks the older document as **Superseded** with clear tombstone guidance across search, guardrails, and impact checks. When a ratified decision, vision, or principle changes materially or is superseded, directly dependent local specs, architectures, and playbooks are automatically flagged **Needs review** (ignoring typos, whitespace, and cosmetic metadata edits), with every update recorded in **Recent changes** for 1-click Undo.
- **One-click draft combining and explicit prompt-copy trays:** Overlapping Inbox and inline drafts now support **Combine with AI** when Background AI is active or **Combine in chat** via your coding assistant, automatically retiring replaced draft cards with a **Restore earlier draft** option. On hosts that cannot open a chat directly, WikiWiz now opens an inline **Copy prompt** and **View prompt** tray instead of copying silently.

### Improved
- **Zero-overhead routine edits and complete guarded-area coverage:** Coding agents now skip redundant guardrail checks on small routine edits outside governed areas, while session-start guarded-area summaries include active specs and retired approaches alongside decisions and landmines so agents always see every protected area up front.
- **One-click Sweeper handoff from the sidebar footer:** Clicking **Run** in the Sweeper footer now sends the sweep straight to your coding assistant chat or copies the `/wikiwiz-sweep` prompt (showing **Sent to chat** or **Prompt copied** inline) when coding-agent handoff is active, while direct, host-agent, and rules-only modes continue running locally.
- **Consistent `WikiWiz` display name across coding harnesses:** Harness installers for Claude Desktop, Claude Code, ChatGPT / Codex, VS Code, Cursor / Grok Build, and AWS Kiro now register WikiWiz under the capitalized **WikiWiz** name (with full title, description, and icon metadata in Codex) and clean up any earlier lowercase `wikiwiz` entry on reinstall.
- **Background Sweeper CLI fallback in VS Code:** The VS Code extension now falls back automatically to locally installed `claude` or `codex` CLIs for background knowledge sweeps when GitHub Copilot is not active.
- **Cleaner single-harness health checks in `wikiwiz doctor`:** Running `wikiwiz doctor` now evaluates only the coding harnesses actually installed on your machine instead of flagging uninstalled or legacy tools, resolves separate-folder vaults and linked Git worktrees automatically, and removes stale diagnostic hints.
- **Cleaner MCP prompts, installer defaults, and CLI help:** Updated MCP prompts to reference the active 6-tool surface, restricted interactive UI app flags to hosts that render MCP Apps, wired VS Code hook matchers, increased the Codex session-end timeout so distillation finishes reliably, and updated CLI help text to match current update intervals and flags.

### Fixed
- **Smoother Inbox approvals and cleaner queue cards:** Approving or dismissing a draft in **Inbox** now updates the list cleanly in place without layout jumps, whole-feed dimming, or doubled bottom divider lines, while preserving open previews on remaining cards.
- **Complete project switcher list and preserved custom vault names:** The project switcher now displays every registered workspace even when multiple vaults share a display name, and picking an already-initialized folder through **+ Add project** or the welcome screen preserves its configured vault name instead of overwriting it with the folder name.
- **One-click updates in VS Code and nvm/GUI environments:** VS Code Marketplace installs now detect update support reliably and complete 1-click updates instead of falling back to manual instructions; global npm installs resolve Node and npm cleanly inside nvm and GUI PATH environments; and local source checkouts show the right banner instead of a broken update prompt.
- **Live Inbox updates, vault connections, and private backups for separate-folder vaults:** VS Code now watches separate-folder and multi-root vaults so new drafts appear in **Inbox** immediately; connecting separate-folder vaults under `~/.wikiwiz/vaults/` works without rejecting valid vault folders; connected-vault reads stay consistent across guardrails, document reads, and impact checks; session distillation resolves separate-folder vaults and honors global Background AI settings; and captured notes flush cleanly to private Git backups.
- **Inline conflict merging and accurate Help menu update states:** Conflicting drafts displayed inline inside a document now offer **Combine in chat** (or **Combine with AI**) just like the main **Inbox**, and the **?** Help menu now shows **Automatic checks off** and **Check failed** accurately instead of defaulting to **Up to date**.

## [1.1.1] - 2026-12-25

This patch release makes WikiWiz work smoothly in Chinese, Japanese, and Korean repositories while fixing multi-word glossary lookup and linked Git worktree guardrails, without requiring any database reset or configuration changes.

### Added
- **Simplified Chinese README and language switchers:** Added `README.zh-CN.md` and `packages/dsh-plugin/README.zh-CN.md` with quick English and 简体中文 links at the top so Chinese-speaking teams can explore, install, and set up WikiWiz in Simplified Chinese.

### Improved
- **Language-matching AI writing and CJK Home word budgets:** Cited search answers, prose rewrites, Home summaries, onboarding starter docs, session distillation, and Inbox review briefs now write in the language of your question, project docs, or editor locale instead of forcing English, while keeping structured fields, file paths, and code identifiers intact. Home length budgets now measure Chinese, Japanese, and Korean text accurately instead of undercounting unspaced paragraphs.
- **Multi-word and hyphenated glossary search expansion:** Searching for multi-word or hyphenated terms defined in your project glossary (such as `sign-in flow` or `login-flow`, including bilingual Chinese and English glossary aliases) now expands cleanly to the canonical term and finds matching documents automatically.

### Fixed
- **Full-text search for Chinese, Japanese, and Korean documents:** Searching unspaced Chinese, Japanese, or Korean documents (including substring queries, single-character lookups, and unspaced mixed terms like `SQLite连接池`) now returns accurate hits with clean prose snippets. Existing local search indexes refresh automatically on next use without deleting anything.
- **Safe Pinyin and CJK IME typing across the editor and Command Palette:** Pressing `Enter` or keyboard shortcuts to confirm a Chinese, Japanese, or Korean input candidate inside the visual Markdown editor, document properties scopes, Command Palette, Home setup, Inbox review forms, or project switcher no longer splits paragraphs, triggers shortcuts, or submits forms early.
- **Accurate guardrail checks for linked Git worktrees:** Checking file paths or scopes prefixed with `.worktrees/<name>/` now maps directly to canonical repository paths so project decisions and traps match reliably across parallel worktrees without losing coverage.

## [1.1.0] - 2026-12-23

This release makes WikiWiz simpler for coding agents to use, calmer to keep up to date, and safer in the background, bringing one-click updates, whole-sweep undo, inline secret scrubbing, and sharper search and Sweeper memory.

### Added
- **One-click updates across the UI and CLI:** When a new version is ready, global npm installs and VS Code Marketplace installs now show a one-click **Update** button in both the update bar and **Settings → Updates** (plus `wikiwiz update --apply` in the terminal). After updating in VS Code, click **Reload window** to apply right away; installs that cannot self-update (such as local checkouts, ephemeral `npx` runs, sideloaded extensions, or DeepSeek Harness plugins) automatically show the exact next step instead of a broken button.
- **One-click Whole-Sweep Undo in Recent changes:** Multi-document Sweeper runs now group into a single expandable **Sweeper** entry in **Recent changes** with a **View docs** toggle and an **Undo Sweep** button that reverses the entire batch in one click while protecting files you edited afterward.
- **Inline secret and credential scrubbing:** WikiWiz now scans captured notes, staged Inbox proposals, and distilled session findings offline and replaces detected API keys, access tokens, and private keys with `[REDACTED_SECRET]` before anything reaches disk.
- **Smarter Sweeper memory and continuity:** The background Sweeper now remembers prior runs and dismissed topics so it stops re-proposing changes you already rejected, waits for repeat evidence on passive ambient observations while still surfacing explicit rulings and verified bugs right away, and uses a single-flight lock so overlapping runs never collide.
- **Exact symbol staleness and Vault Entropy checks:** The Sweeper now flags specs and decisions that reference code symbols or files deleted or renamed in recent commits, checks overlapping drafts for implicit contradictions when Background AI is enabled, and `wikiwiz doctor` now reports Vault Entropy hints (clustered micro-landmines, long amendment chains, and repeated guardrail friction).
- **Broader onboarding discovery:** New-project onboarding now automatically detects `.cursor/rules` files, `.github/copilot-instructions.md`, and your repository's highest-churn directories alongside existing project docs.

### Improved
- **A simpler 6-tool surface for coding agents:** Coding agents now connect to 6 focused knowledge tools (`wikiwiz_search`, `node_read`, `graph_impact`, `wikiwiz_check`, `wikiwiz_capture`, and `proposals_submit`), retiring the redundant standalone context-compile tool while keeping `wikiwiz compile` in the CLI and adding an optional `include_context` flag and `external-claims` posture directly inside `wikiwiz_check`.
- **Full reading of long documents and crowded guardrails:** `node_read` now paginates long documents cleanly via `offset` (removing duplicated YAML headers and compacting large link lists) so long specs never truncate mid-sentence. `wikiwiz_check` ranks active constraints by relevance to your plan and compacts lower-priority tails so the highest-priority guardrails stay readable even in large vaults.
- **Sharper search with retired-doc filtering and glossary synonyms:** `wikiwiz_search` now hides archived and superseded documents by default (showing a clear tombstone pointing to the active replacement instead, with `include_retired: true` when you want history), weights authoritative decisions and key hub docs higher, expands terms from your project's glossary without needing an LLM, and includes `##` section outlines in summary reads.
- **Richer failure-to-fix capture from coding sessions:** Session distillation now extracts compact failure, fix, and recovery sequences across Antigravity, Claude Code, Codex, Cursor, and DeepSeek Harness transcripts, and advances progress chunk by chunk so an interrupted model call never drops earlier captures.
- **Faster passive update discovery and honest Settings status:** Update checks now run passively every 4 hours (still with zero user IDs or workspace data) and refresh quietly when you return to the window. **Settings → Updates** now reports accurate offline, disabled, or failed states instead of defaulting to "Up to date," and the update banner fits cleanly on narrow sidebars without repeating the install command.
- **Stronger Inbox guardrail protection:** Guardrails (`landmine` and `decision` drafts) extracted from unattended background transcripts now always route to your **Inbox** for review before taking effect, even under the Balanced approval preset.

### Fixed
- **Reliable clipboard copying in sandboxed editor panels:** Clicking **Copy** on upgrade commands, prompts, or links now falls back through native host clipboard bridges (VS Code, Antigravity, and DeepSeek Harness) and only shows **Copied** when text actually reached your clipboard.
- **Smooth guardrail unlocking for separate-folder vaults:** Calling `wikiwiz_check` with a code repository or linked Git worktree path now resolves straight to its paired separate-folder vault so pre-edit checks unlock immediately without manual vault paths.
- **Cleaner undone Sweeper batch cards:** Undoing a multi-document Sweeper run in **Recent changes** now displays **Ask next time** once per category on the batch card instead of repeating it on every restored file.

## [1.0.1] - 2026-12-21

This release makes everyday editing, reviewing, and switching projects feel calmer and faster, while removing friction when multiple drafts or Git worktrees are active at once.

### Added
- **Smarter draft merging and calm overlap resolution:** When a document changes while a draft is waiting in your Inbox, non-overlapping updates now merge smoothly so you can still approve them in one click. If two edits touch the same section, WikiWiz explains what changed in plain English and lets you **Keep both** (with a live preview), **Edit & combine** (preserving both versions side by side), **Draft combined**, or **Dismiss**.
- **Automatic context checks before creating or updating tickets:** Coding agents now check your project's decisions and guardrails once per session before filing or editing tracker issues, catching architectural conflicts early while keeping read-only lookups completely unblocked.
- **Streamlined two-step onboarding for new projects:** Setting up a new workspace now walks you through two clear steps (choosing where your docs live, then initializing or letting your coding agent draft starter docs) and automatically offers **Reconnect** when an existing backup is found.
- **Quiet "Undone" indicator in Inbox history:** When you undo an approved update from **Recent changes**, Inbox history now marks it with a subtle **Undone** label so your review record stays accurate at a glance.
- **Broader MCP protocol compatibility:** Added support for newer MCP protocol versions (`2025-11-25` and `2025-06-18` alongside `2025-03-26` and `2024-11-05`) so WikiWiz connects smoothly across the latest MCP hosts.

### Improved
- **A cleaner project switcher and Add Project flow:** The project switcher now focuses strictly on your active projects plus **+ Add project**. Opening **+ Add project** shows folders currently open in your editor in a clean, scannable list (**Open**, **Reconnect**, or **Set up**) alongside a **Choose another folder…** button backed by your system's native folder picker.
- **A calmer visual Markdown editor:** Document properties now tuck neatly behind a single-line summary (`Edit properties ▾`) so you can focus straight on writing. The formatting bar uses crisp monochrome icons on a single row even in narrow editor sidebars, and save controls sit cleanly at the bottom.
- **Faster sync and automatic Inbox updates:** Syncing your wiki no longer freezes the interface, switching projects refreshes the sidebar immediately, and new drafts from your coding agent appear in the Inbox as they arrive.
- **Zero-flash dark and light theming:** Opening WikiWiz in VS Code or Antigravity now respects your editor's color theme from the very first frame without a bright white flash.
- **Clearer Recent Changes and Inbox cards:** Recent Changes cards drop clashing status pills, show **Ask next time** only on auto-saved updates where it applies, and use cleaner active copy. Inbox and inline article drafts now put the proposed change first and actions at the bottom.
- **Tidier narrow sidebars:** The compact top bar stays cleanly on a single row in narrow editor sidebars, Command Palette descriptions stack neatly without cutting words off mid-line, and shipped strategic bets now live under **Foundations** (keeping **Future direction** focused on upcoming plans) with full, untruncated status labels.

### Fixed
- **Independent Git worktrees without cross-blocking:** Editing files in one Git worktree no longer blocks commits in another worktree, and linked worktrees no longer show up as duplicate entries when discovering projects.
- **Reliable separate-folder vault detection:** Workspaces stored outside your code repository are now detected consistently when a session starts, and already-initialized folders no longer show misleading **Backup found** prompts.
- **Smarter tracker and hook detection:** Guardrails now recognize modern Linear, GitHub, and Jira issue-creation tools, and `wikiwiz install` and `wikiwiz doctor` detect WikiWiz hooks accurately regardless of what your checkout folder is named.
- **Cleaner recent project history and Settings polish:** Invalid folder paths are no longer saved to recent workspaces, Settings labels and model-selection copy are clearer, and license files match verbatim Apache-2.0 text.

## [1.0.0] - 2026-12-18

Initial public Apache-2.0 release of **WikiWiz by Wizmodget**, bringing local-first Git-backed organizational memory and pull-first AI guardrails to your editor and coding agents with zero accounts, zero cloud sync, and zero telemetry.

### Added
- **Multi-harness distribution:** Standalone zero-dependency `wikiwiz` npm CLI (MCP server, lifecycle hooks, and `wikiwiz doctor`), `wikiwiz-dsh-plugin` for DeepSeek Harness, and the `wizmodget.wikiwiz-vscode` extension for VS Code and Code-OSS editors.
- **Git-backed Markdown knowledge base:** Stores decisions, specs, invariants, and landmines as plain Markdown (either in a separate managed folder or inside your repo's `wiki/` directory) with fast, disposable local SQLite search indexes and optional private Git backup.
- **Pull-first MCP tools and guardrails:** 7 compact MCP tools (`wikiwiz_search`, `node_read`, `wikiwiz_check`, `wikiwiz_capture`, `proposals_submit`, `graph_impact`, `context_compile`) plus native lifecycle hooks so agents pull only the rules relevant to the files they touch.
- **Shared calm reading and review UI:** Home overview, visual Markdown editor, Ratification Inbox with before-and-after diffs, Recent Changes with 1-click Restore, System Flow map, and unified Settings across Antigravity MCP Apps, DeepSeek Harness, and VS Code.
- **Offline-first privacy guarantee:** `wikiwiz mcp` and `wikiwiz hook` run 100% offline with zero outbound network calls, zero telemetry, and opt-out 24-hour passive release update checks.
