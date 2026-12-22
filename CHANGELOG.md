# Changelog

All notable changes to **WikiWiz by Wizmodget** are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and WikiWiz follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
