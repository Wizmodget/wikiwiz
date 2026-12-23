/**
 * Public Barrel for `@wikiwiz/ui` (`packages/ui/src/index.ts`, `D013`).
 *
 * ## Why this barrel is deliberately React-free
 *
 * `packages/runtime/test/contracts.test.ts` (`WOS-86`, locked) bundles a synthetic client entry that
 * imports `@wikiwiz/ui` and asserts `externalModules` is **empty**. The browser Lazy-CJS bundler
 * externalizes only `PLATFORM_MODULES`, so if this module graph reached any `.tsx` component the
 * build would report `["react", "react/jsx-runtime"]` and fail that gate.
 *
 * The root entry therefore stays renderer-free — contracts, identity, transports, and pure text
 * helpers — which is also the right shape for Host-plane and build-tool consumers that must never
 * pull a UI framework. The React surface is addressable through explicit subpaths instead:
 *
 * | Import                        | Contents                                              |
 * | ----------------------------- | ----------------------------------------------------- |
 * | `@wikiwiz/ui`                 | contracts, RPC clients, pure text helpers (no React)  |
 * | `@wikiwiz/ui/react-surface`   | `WikiWebShell`, views, design system (needs `react`)   |
 * | `@wikiwiz/ui/shell`           | shell chrome, locales, persistence, styles           |
 * | `@wikiwiz/ui/design-system`   | tokens, typography, markdown, typed cards            |
 * | `@wikiwiz/ui/views/<name>`    | a single view (`atlas`, `inbox`, `catchup`, …)        |
 * | `@wikiwiz/ui/standalone-dom`  | `mountStandaloneWikiWeb` + reconciler (needs `react`) |
 * | `@wikiwiz/ui/standalone/react`| React-compatible shim aliased in Webviews             |
 * | `@wikiwiz/ui/standalone/jsx-runtime` | JSX runtime shim aliased in Webviews            |
 *
 * Browser purity (`D013`): zero `node:*` imports and zero harness-owned package specifiers.
 */

export * from "./contracts.js";
export * from "./identity.js";
export {
  CAPTURE_PROVENANCE_LINE_RE,
  PROPOSAL_BRIEF_FIELD_MAX_CHARS,
  buildDeterministicProposalHumanBrief,
  resolveProposalEscalationKind,
  stripCaptureProvenanceFooter,
} from "@wikiwiz/runtime/proposal-brief";
export type {
  BuildProposalHumanBriefInput,
  ResolveProposalEscalationInput,
} from "@wikiwiz/runtime/proposal-brief";
export * from "./rpc-client.js";
export {
  copyTextToClipboard,
  selectElementText,
  type CopyTextToClipboardOptions,
  type HostCopyTextFn,
} from "./design-system/clipboard.js";
