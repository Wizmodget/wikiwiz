# Changelog

All notable changes to **WikiWiz by Wizmodget** are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and WikiWiz follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
