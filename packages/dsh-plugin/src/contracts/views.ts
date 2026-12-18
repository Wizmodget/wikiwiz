/**
 * Typed WikiWiz Client RPC & View Mount Contracts (`D004`, `D005`, `D013`, `WOS-89`).
 *
 * The portable view props, canvas modes, spine targets, inline-proposal slots, and dual
 * `fetch`/`postMessage` transport contracts now live once in `@wikiwiz/ui/contracts` (`WOS-88`),
 * which re-exports `@wikiwiz/runtime/contracts` on top. This module keeps the
 * `wikiwiz-dsh-plugin/contracts` path stable for DSH-side callers and tests.
 *
 * Browser-purity invariant: `@wikiwiz/ui/contracts` has zero `node:*` imports and zero
 * host-specific globals, so nothing host-bound leaks into `dist/client.js`.
 */

export * from "@wikiwiz/ui/contracts";

import type { NodeDetail, NodeSummary } from "@wikiwiz/ui/contracts";

/** Sprint 9 (`D012`, `WOS-84`): the paired node summary/detail payloads a view renders together. */
export type Sprint9NodeViewTypes = {
  readonly summary: NodeSummary;
  readonly detail: NodeDetail;
};
