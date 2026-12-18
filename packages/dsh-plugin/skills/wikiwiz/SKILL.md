---
name: wikiwiz
description: >-
  Turn-1 WikiWiz pull-first protocol: search dense context hits, read nodes at
  L0/L1, verify active guardrails before mutating governed paths, capture live
  human rulings and traps, stage governance-safe Context Diff proposals before
  finishing architectural or infra work, and keep canonical docs synced.
---

# WikiWiz Pull-First & Knowledge Sync Protocol

WikiWiz stores canonical project knowledge as atomic Markdown nodes under `wiki/` on `refs/heads/main` (`D001`), backed by disposable SQLite sidecars in `.wikiwiz/`. Model-facing tools read canonical Git truth plus the primary vault's live overlay and are the sanctioned path to read, verify, and propose context changes.

## 1. Pull on demand (zero bulk preloading)

1. `wikiwiz_search` — fast BM25 + scope discovery (~100 tokens per page).
2. `node_read` — read `L0` (~30 tokens) or `L1` (~200 tokens) first; load `L2` only for nodes you will cite or update.
3. `wikiwiz_check` — run before editing governed files and again after your final edit (passing `changes_summary`) before `git commit`, `merge`, `push`, or finishing a milestone.
4. `wikiwiz_capture` — record live human rulings (`decision-hint`), reusable runtime traps (`landmine-trap`), design evidence (`design-research`), or working notes (`working-note`) immediately.
5. `proposals_submit` — stage complete, valid Markdown Context Diffs (`create-node`, `patch-node`, `supersede-node`, `flag-needs-review`, `archive-node`) into the human **Inbox**.
6. `graph_impact` — inspect lineage, staleness cascades, unresolved contradictions, and superseded tombstones before cross-cutting refactors.
7. `context_compile` — compile one bounded multi-node pack on demand when you need full causal neighborhood context.

## 2. Verify guardrails and related docs (`wikiwiz_check`)

- `status: "review-constraints"` lists binding `active-truth` / `ratified-decision` landmines, killed approaches, decisions, specs, and tombstones. Confirm every constraint honestly or escalate.
- `relatedDocs` surfaces non-blocking `architecture`, `playbook`, `vision`, `strategic-bet`, `principle`, and `home` docs affected by your paths or `changes_summary`. Inspect them before closing out work.
- `tombstones` mark superseded rulings (`TOMBSTONE: X is superseded by Y`). Never revive superseded guidance.
- Re-run `wikiwiz_check` after your final edit with `changes_summary` filled in.

## 3. Mandatory End-of-Task & Pre-Commit Knowledge Sync (`D015`)

Before finishing any session that committed changes, changed architecture/infrastructure/deployments/workflows, uncovered a non-obvious trap, or received a durable human decision:

1. Review `relatedDocs` from `wikiwiz_check` (or run `wikiwiz_search` across changed areas) to check whether `home`, `architecture-*`, `playbook-*`, `spec-*`, or `landmine-*` docs are now stale or contradicted.
2. Call `proposals_submit` to stage clean `patch-node`, `supersede-node`, or `archive-node` diffs for every invalidated canonical doc (include full valid YAML frontmatter and `nav_title <= 42` chars).
3. Call `wikiwiz_capture` for every new human ruling (`kind: "decision-hint"`) or runtime trap (`kind: "landmine-trap"`). Both escalate to **Inbox** for human certification (`D015`); routine `working-note` / `design-research` notes save quietly as `exploratory` files on disk.
4. Never write `Captured live via wikiwiz_capture` into Markdown bodies (`D010`), and never mutate `active-truth` or `ratified-decision` files directly unless your task explicitly authorizes editing `wiki/` (`D003`).
5. If a `Stop` hook asks for one bounded sync pass, inspect the named canonical doc IDs, stage any real diffs or captures, or conclude briefly if no canonical docs changed.

## 4. Two-Horizon Routing (`D009`)

- Active sprint tickets and mid-session code/test/build defects belong in your companion short-term issue tracker (GitHub Issues, Jira, Linear, Notion, etc.) — never in `wiki/`.
- Committed future initiatives belong in `wiki/strategic-bets/*.md` (`type: strategic-bet`, `delivery: planned`); early brainstorms belong in `wiki/notes/*.md` (`type: note`, `status: exploratory`).

## 5. Pruner & token hygiene

- Keep tool outputs compact: read `L0`/`L1` before `L2`, keep `wikiwiz_search` limits small (default 8), and narrow `graph_impact` with `focal_node_id` and `max_hops`.
- Report scopes checked and proposals/captures staged in your final summary.

## 6. DSH host specifics (`D008`, `D013`, `D015`)

- **Turn-1 map.** Your session starts with a single static `<= 350`-token tripwire map of guardrail IDs, never document bodies.
- **Scopes** are `path:` (files), `domain:` (subject), or `surface:` (UI). Prefer 1–3 precise selectors.
- **Live overlay.** Tools read `refs/heads/main` plus a **dirty overlay** of uncommitted primary-vault `wiki/` saves. A linked `.worktrees/*` checkout shares the primary vault's `.wikiwiz/*.sqlite` sidecars, so captures never fragment across worktrees (`D008`). Uncommitted saves are visible immediately, before anyone commits.
- **`tools/pre-execute` gate.** The first `edit`/`write` of a file governed by an active landmine, killed approach, or invariant-bearing spec/decision is denied once, naming the exact `wikiwiz_check({ paths })` call to run; later mutations in that scope pass. `git commit` / `merge` / `push` / `gh pr create` are denied while governed edits have not passed a post-edit `wikiwiz_check`, then allowed on retry. Coverage lives in one session ledger shared with the tools and rehydrated from the session log on resume.
- **Pruner ceiling.** Keep tool and skill outputs under `8,192` characters; WikiWiz renders at most `8,000`, so prefer `L0`/`L1` reads, small `wikiwiz_search` limits, and `graph_impact` with `focal_node_id` + `max_hops`.
- **Auto-capture gate.** `Auto-capture from chats` (`ai.settings.update`) turns distillation off with zero `ctx.llm` calls; `Background AI model` pins the route.
- **Full-fidelity distillation (`D008`).** Each `turn/end` distils up to `4,000` chars per human turn and `1,600` per conclusion in `<= 12,000`-char batches through `ctx.llm`; the host-neutral engine in `@wikiwiz/runtime` owns watermarking and `D003`-safe capture.

### Scheduled metabolism

`src/metabolism` ships the `Sweeper` `DAILY_HARVESTER_SCHEDULE_TEMPLATE` (daily 06:00) and `WEEKLY_GARDENER_SCHEDULE_TEMPLATE` (Monday 07:00); nothing runs until activated. Pass a template's `title` / `prompt` / `rrule` / `target` verbatim and run `validateScheduleTemplate()` before editing one.
