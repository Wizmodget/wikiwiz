# `context.compile` Design & Semantic Rulings (`WOS-11`)

This note records the deterministic semantics chosen for the 4-stage Scope-Bound Context
Compiler, especially where the locked contracts leave room for interpretation. It is
non-normative: the acceptance bar is `packages/core/src/contracts/compiler.ts` + the locked
`CUT1_COMPILER_GOLDEN_CASES`.

## Pipeline

`createContextCompiler({ workspaceRoot, vaultSource?, telemetryStore?, indexStore?, includeInherited?, embedQuery? })`

1. Read a `VaultSnapshot` from the Git-ref vault reader (`refs/heads/main` by default, or the
   request's `gitRef` override). Tests inject a fixture `vaultSource`.
2. Build the derived index from that snapshot (digests, edges, scopes, FTS5). By default this
   is a throwaway in-memory `index.sqlite` created and disposed per compile. A caller may
   instead pass a prepared `indexStore` (already rebuilt from the same snapshot) so Cut 2 can
   reuse a warm on-disk index and pre-seed `node_embeddings`; the compiler never closes a
   caller-owned store and never persists the throwaway one.
3. Run Stage 1 → 2 → 3 → 4, then a deterministic budget trim, sections, rendering, telemetry.
4. Close the temporary index store.

## Stage 1 — filtering & supersession pairs

- `archived` → `diagnostics.excludedArchivedIds`; never packed.
- `superseded` → `diagnostics.excludedSupersededIds`; body never packed. A pair
  `(superseded, activeSuccessor)` is remembered only when the successor passes Stage 1.
- Delivery policy:
  - `external-claims`: locked to `delivery === "shipped"`. "Delivery-bearing" =
    `node.delivery !== undefined` **or** type ∈ {`spec`, `strategic-bet`, `architecture`}.
    A spec/bet/architecture with **no** `delivery` is treated as unshippable and excluded.
    A delivery-less `decision` (no `delivery` field) is **not** delivery-bearing and stays.
  - explicit `allowedDeliveries`: only nodes that actually declare a `delivery` are filtered;
    the request override is ignored under `external-claims`.
- Unratified `exploratory` / `hypothesis` context is excluded when the posture is
  `external-claims` or `includeExploratory === false`.
- There is no dedicated posture-exclusion diagnostics array in the locked contract, so those
  IDs are reported through `excludedDeliveryIds` (audience/delivery policy exclusion).

## Bands & resolutions

| Source | `match.stage` | `priorityBand` | Preferred resolution |
| :-- | :-- | :-- | :-- |
| Scope join, ratified guardrail type¹ | `stage2-exact-scope` | 1 | `L2 → L1 → L0` |
| Scope join, other ratified node | `stage2-exact-scope` | 1 | `L1 → L0` |
| Scope join, exploratory/hypothesis | `stage2-exact-scope` | 1 | `L1 → L0` (never `L2`) |
| Causal neighborhood / scoped non-goal | `stage3-causal-neighborhood` | 2 | `L1 → L0` |
| Hybrid semantic fill | `stage4-semantic-margin` | 3 | `L1 → L0` |
| L0 workspace map | `stage4-semantic-margin` | 3 | `L0` |

¹ `landmine`, `killed-approach`, `env-fact`, `decision`, `spec`, `architecture` — exactly the
guardrail list named by the WOS-11 acceptance criteria and
`spec-context-compiler-and-metabolism` §1 Stage 2.

`priorityBand` is the producing pipeline stage (contract doc: bands 1/2/3 correspond to
Stages 2/3/4). `D003` isolation is enforced by **section + `epistemicWarning`**, not by band:
a scope-matched exploratory note is still a Stage 2/band 1 match, but always renders in the
dedicated `unratified-exploratory-notes` section and never at `L2`.

## Ordering

Locked `(authorityRank, postureTypeRank, inheritedRank, id)` comparator in `ranking.ts`:
`ratified-decision` < `active-truth` < `hypothesis` < `exploratory`; guardrail types before
ordinary prose; local before inherited `org-root`; UTF-16 code-unit ID tie-break.

## Stage 2 scope join

Caller selectors are parsed and matched **bidirectionally** per namespace with
`path.posix.matchesGlob` (either the node pattern matches the caller path or vice versa).
`path:` patterns are normalized (POSIX separators, stripped `./` and leading `/`).
`matchedScopes` are the caller selectors that joined, in caller order.
`path.posix.matchesGlob` requires Node.js >= 22.5.0; on an older runtime the compiler fails
loudly instead of silently turning every scope join into a context miss (the workspace already
requires Node.js >= 22.5.0 in practice for `node:sqlite`).

## Stage 3 causal expansion

- Seeds: Stage 2 ratified matches that were packed.
- Outbound `derives-from`, `constrains`, `addresses`; inbound `constrains` and `addresses`
  (an inbound edge means upstream lineage constrains/addresses the seed). Inbound
  `derives-from` (downstream dependents) is deliberately not traversed.
- BFS `1..maxCausalHops` (default 2), candidates ranked deterministically; only ratified
  nodes are expanded/packed; external work-ref URIs are skipped.
- Active `non-goal`s: those reached causally **plus** active ratified non-goals whose scopes
  match the caller's selectors. Not "every non-goal in the workspace".

## Stage 4 semantic margin fill

`IndexStore.searchFts` over `queryText` (limit 100), filtered to Stage-1-eligible nodes.
Optional cosine fusion only when `node_embeddings` rows exist for the candidates **and** the
caller supplied an `embedQuery` hook (Cut 1 is offline/deterministic; no embedding model is
assumed). Fusion is therefore reachable only when a caller injects a prepared `indexStore`
with seeded embeddings (or a warm index); the default throwaway index is lexical-only. Fused score = `0.5 · normalizedLexical + 0.5 · max(0, cosine)`; ordering is
score desc, then node ID. Without embeddings, pure lexical score.

## Workspace `L0` map ("adjacent active")

After the three bands, remaining **human-ratified** eligible nodes are packed at `L0`,
ordered adjacency-first (causal neighbors of packed entries) then by the standard rank
comparator. `D003`: unratified notes never appear as bare navigation rows; they only appear
through the isolated section.

## Tombstones

An exact `formatSupersessionTombstone(supersededId, supersedingId)` line is emitted **iff**
the active successor is present in `pack.entries` (a successor in the `L0` workspace map does
not trigger one). Tombstones are budgeted first; if a successor is later dropped for budget,
its tombstone disappears rather than overrunning. `sections` tombstone `nodeIds` is empty —
tombstones are not node entries.

## Budget accounting

- `tokensUsed = tombstoneTokens + band1Tokens + band2Tokens + band3Tokens`, where each band
  token count is the sum of its entries' content tokens and `band3Tokens` includes the `L0`
  workspace map. This equals `sum(tombstones) + sum(entries) + sum(workspaceMap)`.
- `tokensRemaining = tokenBudget - tokensUsed` (never negative).
- A deterministic framing reserve (all five section headings) is held back during packing so
  `estimateTokens(renderedMarkdown) <= tokenBudget` as well; the trimmer re-checks both.
- **Degrade before drop:** over-budget content is squashed `L2 → L1 → L0` (skipping
  non-reducing intermediate tiers, e.g. a short node whose `L1` digest is larger than its
  `L2` source) before any node is dropped. Lowest-priority content is trimmed first
  (`L0` map → band 3 → band 2 → band 1).
- `downgradedCount` = packed entries whose final resolution is below the preferred tier for
  their band. `droppedForBudgetIds` = every node ID dropped during packing or trimming,
  unique, in deterministic order.
- `tokenBudget: 0` (or negative, normalized to `0`) is legal and yields an empty pack.
  Telemetry's locked v1 DDL has `CHECK (token_budget > 0)`, so the receipt records
  `max(1, tokenBudget)` while `tokensUsed` stays accurate.

## Context Miss

`contextMiss = request.scopes.length > 0 && governingHitCount === 0`, where
`governingHitCount` counts **Stage 2 scope-matched human-ratified** nodes (after Stage 1
filtering, before budget trimming). Reason is `zero-governing-nodes`; the contract's
`unmatched-scope-selector` reason is used only when every caller selector is unparsable.
Context misses are recorded in `telemetry.sqlite` (linked to the compile event) exactly when
telemetry is enabled.

## Sections

Every packed entry appears in exactly one section:

- `supersession-tombstones` — tombstone lines (`nodeIds: []`).
- `ratified-guardrails-and-truth` — ratified Stage 2 entries and ratified Stage 4 semantic
  fill (e.g. a relevant `playbook`).
- `causal-lineage-context` — Stage 3 lineage entries.
- `unratified-exploratory-notes` — every `epistemicWarning: true` entry, always last before
  the navigation map so ratified authority always precedes unratified notes.
- `workspace-l0-map` — `L0` navigation rows.

Section `tokens` sum to `budget.tokensUsed`.

## Telemetry

When a `TelemetryStore` is attached and `recordTelemetry !== false`:
- one `compile_events` row per compile (`includedNodeIds` = packed entries **and** workspace
  map, deduped in pack order; `governingHitCount`, `tombstoneCount`, `durationMs`, …);
- one `context_misses` row only when `contextMiss`, linked via `compileEventId`.

Compilation never writes canonical state, SQLite sidecars, or the Git graph.
