---
name: wikiwiz
description: >-
  Turn-1 WikiWiz pull-first protocol: BEFORE proposing fixes, architectural
  recommendations, plans, or sprint tickets — and before editing governed
  files — run wikiwiz_check and search/read governing decisions (L0/L1/L2) so
  recommendations honor wider project context and ratified invariants; capture
  live human rulings and traps, stage Context Diff proposals, and keep
  canonical docs synced.
---

# WikiWiz Pull-First & Knowledge Sync Protocol

WikiWiz stores canonical project knowledge as atomic Markdown nodes under `wiki/` on `refs/heads/main` (`D001`), backed by disposable SQLite sidecars in `.wikiwiz/`. Tools read canonical Git truth plus the primary vault's live overlay.

## 1. Mandatory Pre-Proposal, Pre-Plan & Pre-Ticketing Context Audit

WikiWiz prevents narrow single-issue fixes that silently break wider architecture or UX rulings. **Before** recommending fixes, proposing product/architecture/UX changes, writing an implementation plan, or triaging, updating, commenting on, or filing sprint tickets (not only right before editing files):

1. **Run `wikiwiz_check`** with `paths` and/or `scopes` (`domain:*`, `surface:*`, `path:*`) and `plan_summary`, plus `wikiwiz_search` across affected domains/features when paths are not yet final. Pass the resolved `workspace_path` shown in the SessionStart Tripwire Map when calling a global MCP server (including `managed-separate` vaults).
2. **Read governing nodes first:** Load `node_read` at `L1`, escalating to `L2` for every overlapping `ratified-decision`, `spec`, `landmine`, or `killed-approach`.
3. **Audit every proposed change against wider context:**
   - Zero silent contradiction of `ratified-decision` rules or `invariants`.
   - Never revive a `killed-approach` or `TOMBSTONE` superseded ruling.
   - Evaluate cross-cutting interactions and net UX/architectural impact.
   - Explicitly flag any recommendation that amends a decision or invariant for human sign-off (staged via `proposals_submit`), never a silent override.
4. **Cite checked constraints** in recommendations, plans, and ticket Acceptance Criteria.

## 2. Pull on demand (zero bulk preloading)

1. `wikiwiz_search` — fast BM25 + scope discovery (~100 tokens/page).
2. `node_read` — read `L0` (~30 tokens) or `L1` (~200 tokens) first; load `L2` only to cite, audit, or update.
3. `wikiwiz_check` — run **before proposing fixes/plans/tickets** (`paths` and/or `scopes`; optional `include_context: true` for bounded causal context and `posture: "external-claims"` for shipped-only checks), before editing governed files, and again after the final edit (`changes_summary`) before `git commit`, `merge`, `push`, or finishing a milestone.
4. `wikiwiz_capture` — record live human rulings (`decision-hint`), runtime traps (`landmine-trap`), `design-research`, or `working-note` immediately.
5. `proposals_submit` — stage valid Markdown Context Diffs (`create-node`, `patch-node`, `supersede-node`, `flag-needs-review`, `archive-node`) into **Inbox**.
6. `graph_impact` — inspect lineage, staleness cascades, contradictions, and tombstones before refactors.

## 3. Verify guardrails and related docs (`wikiwiz_check`)

- `status: "review-constraints"` lists binding `active-truth` / `ratified-decision` landmines, killed approaches, decisions, specs, and tombstones (progressively compacted to keep all matched IDs, `relatedDocs`, and `tombstones` under `8,000` chars). Confirm every constraint honestly or escalate.
- `relatedDocs` surfaces non-blocking `architecture`, `playbook`, `vision`, `strategic-bet`, `principle`, and `home` docs affected by your paths, scopes, or `changes_summary`. Inspect them before closing work.
- `tombstones` mark superseded rulings (`TOMBSTONE: X is superseded by Y`). Never revive them.
- Re-run `wikiwiz_check` after your final edit with `changes_summary` populated.

## 4. Mandatory End-of-Task & Pre-Commit Knowledge Sync (`D015`)

Before finishing work that committed changes, altered architecture/infra/workflows, uncovered a trap, or received a human ruling:

1. Review `relatedDocs` (or run `wikiwiz_search`) for stale or contradicted `home`, `architecture-*`, `playbook-*`, `spec-*`, or `landmine-*` docs.
2. Call `proposals_submit` to stage clean `patch-node`, `supersede-node`, or `archive-node` diffs (valid YAML frontmatter, `nav_title <= 42` chars).
3. Call `wikiwiz_capture` for human rulings (`decision-hint`) or traps (`landmine-trap`). Both escalate to **Inbox** (`D015`); routine `working-note` / `design-research` notes save quietly as `exploratory`.
4. Never write `Captured live via wikiwiz_capture` into bodies (`D010`), and never mutate `active-truth` / `ratified-decision` files directly unless authorized (`D003`).
5. If a `Stop` hook asks for one bounded sync pass, inspect the named doc IDs, stage real diffs/captures, or conclude briefly.

## 5. Two-Horizon Routing (`D009`)

- Active sprint tickets and code/test/build defects belong in your companion issue tracker (GitHub Issues, Jira, Linear, etc.) — never in `wiki/`.
- Committed future initiatives belong in `wiki/strategic-bets/*.md` (`type: strategic-bet`, `delivery: planned`); early brainstorms belong in `wiki/notes/*.md` (`type: note`, `status: exploratory`).

## 6. Pruner & token hygiene

- Read `L0`/`L1` before `L2`, keep `wikiwiz_search` limits small (default 8), and narrow `graph_impact` with `focal_node_id` + `max_hops`.
- Report scopes checked and proposals/captures staged in your final summary.

## 7. DSH host specifics (`D008`, `D013`, `D015`)

- **Turn-1 map.** Starts with one static `<= 350`-token tripwire map of guardrail IDs, never document bodies.
- **Scopes** are `path:`, `domain:`, or `surface:`. Prefer 1–3 precise selectors.
- **Live overlay.** Reads `refs/heads/main` plus a **dirty overlay** of uncommitted primary-vault `wiki/` saves; linked `.worktrees/*` checkouts share the primary vault's `.wikiwiz/*.sqlite` sidecars (`D008`), visible immediately, before anyone commits.
- **`tools/pre-execute` gate.** The first `edit`/`write` of a governed file is denied once, naming the exact `wikiwiz_check({ paths })` call to run; later mutations pass. `git commit` / `merge` / `push` / `gh pr create` are denied while governed edits lack a post-edit `wikiwiz_check`, then allowed on retry. Coverage lives in one shared session ledger rehydrated on resume.
- **Pruner ceiling.** Keep tool/skill outputs under `8,192` chars (`<= 8,000` rendered).
- **Auto-capture & distillation (`D008`).** `Auto-capture from chats` (`ai.settings.update`) turns distillation off with zero `ctx.llm` calls; `Background AI model` pins the route. Each `turn/end` distils up to `4,000` chars/human turn and `1,600`/conclusion in `<= 12,000`-char batches via `@wikiwiz/runtime`.

### Scheduled metabolism

`src/metabolism` ships the `Sweeper` `DAILY_HARVESTER_SCHEDULE_TEMPLATE` (daily 06:00) and `WEEKLY_GARDENER_SCHEDULE_TEMPLATE` (Mon 07:00), inactive until enabled; run `validateScheduleTemplate()` before edits.
