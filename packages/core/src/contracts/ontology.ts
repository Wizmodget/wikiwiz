/**
 * Canonical Ontology, Lifecycle, Scope, Link, and Node Anatomy Contracts (`wizos-core-v1`).
 *
 * Derived from:
 * - `wiki/decisions/D001-hybrid-git-markdown-storage.md`
 * - `wiki/decisions/D002-kernel-plus-domain-ontology.md`
 * - `wiki/decisions/D003-tiered-epistemic-governance.md`
 * - `wiki/specs/spec-node-anatomy-and-ontology.md`
 */

export const ONTOLOGY_PACK_IDS = ["wizos-core-v1"] as const;
export type OntologyPackId = (typeof ONTOLOGY_PACK_IDS)[number];

/**
 * The 18 canonical node types across the 6 layers of `wizos-core-v1`.
 * Defaults to `"note"` when omitted in YAML frontmatter (`D002`).
 */
export const NODE_TYPES = [
  // Layer 0: Raw Entry
  "note",
  // Layer 1: Why (Market & Intent)
  "vision",
  "persona",
  "problem",
  "evidence",
  "non-goal",
  // Layer 2: Choices (Strategy)
  "strategic-bet",
  "decision",
  "metric",
  "principle",
  // Layer 3: What & How
  "spec",
  "architecture",
  "playbook",
  "glossary",
  // Layer 4: Empirical Guardrails
  "killed-approach",
  "landmine",
  "env-fact",
  // Layer 5: Execution Seam
  "work-ref",
] as const;

export type NodeType = (typeof NODE_TYPES)[number];

export const NODE_LAYERS = [
  "raw-entry",
  "why",
  "choices",
  "what-and-how",
  "empirical-guardrails",
  "execution-seam",
] as const;

export type NodeLayer = (typeof NODE_LAYERS)[number];

export const NODE_TYPE_LAYER: Readonly<Record<NodeType, NodeLayer>> = {
  note: "raw-entry",
  vision: "why",
  persona: "why",
  problem: "why",
  evidence: "why",
  "non-goal": "why",
  "strategic-bet": "choices",
  decision: "choices",
  metric: "choices",
  principle: "choices",
  spec: "what-and-how",
  architecture: "what-and-how",
  playbook: "what-and-how",
  glossary: "what-and-how",
  "killed-approach": "empirical-guardrails",
  landmine: "empirical-guardrails",
  "env-fact": "empirical-guardrails",
  "work-ref": "execution-seam",
};

/**
 * Axis A: Epistemic Authority (`status`).
 * Required conceptually on every node; defaults to `"exploratory"` when omitted (`D002`).
 */
export const EPISTEMIC_STATUSES = [
  "exploratory",
  "hypothesis",
  "active-truth",
  "ratified-decision",
  "superseded",
  "archived",
] as const;

export type EpistemicStatus = (typeof EPISTEMIC_STATUSES)[number];

/**
 * Epistemic statuses that represent human-ratified authoritative context (`D003`).
 */
export const HUMAN_RATIFIED_STATUSES = [
  "active-truth",
  "ratified-decision",
] as const satisfies readonly EpistemicStatus[];

/**
 * Node types in the Human-Ratified Governance Zone (`D003` §2).
 * Autonomous agents stage proposals rather than mutating locked instances directly.
 */
export const HUMAN_GOVERNED_NODE_TYPES = [
  "vision",
  "strategic-bet",
  "decision",
  "principle",
  "non-goal",
  "spec",
] as const satisfies readonly NodeType[];

export type GovernanceZone = "autonomous-agent" | "human-ratified";

/**
 * Axis B: Implementation Reality (`delivery`).
 * Optional field primarily used on `spec`, `architecture`, and `strategic-bet` nodes.
 * External-claims / GTM compilers filter strictly to `delivery === "shipped"`.
 */
export const DELIVERY_STATES = [
  "planned",
  "in-progress",
  "shipped",
  "retired",
] as const;

export type DeliveryState = (typeof DELIVERY_STATES)[number];

/**
 * Namespaced scope selector prefixes (`spec-node-anatomy-and-ontology` §3).
 */
export const SCOPE_NAMESPACES = [
  "path",
  "gate",
  "domain",
  "surface",
  "channel",
  "persona",
] as const;

export type ScopeNamespace = (typeof SCOPE_NAMESPACES)[number];

/**
 * Canonical `<namespace>:<pattern>` scope selector string (e.g., `"path:packages/core/**"`).
 */
export type ScopeSelector = `${ScopeNamespace}:${string}`;

export interface ParsedScopeSelector {
  readonly raw: ScopeSelector;
  readonly namespace: ScopeNamespace;
  readonly pattern: string;
}

/**
 * Directional typed link verbs (`spec-node-anatomy-and-ontology` §5).
 * Note: Conceptual verb group #4 (`supports` / `challenges`) is represented as two distinct
 * polarity keys in YAML frontmatter and SQLite edge rows, matching `Scripts/check-wiki-graph.sh`.
 */
export const LINK_VERBS = [
  "derives-from",
  "addresses",
  "constrains",
  "supports",
  "challenges",
  "supersedes",
  "contradicts",
  "tracked-by",
] as const;

export type LinkVerb = (typeof LINK_VERBS)[number];

/**
 * Causal edges traversed during Stage 3 neighborhood expansion (`spec-context-compiler-and-metabolism` §1).
 */
export const CAUSAL_EXPANSION_VERBS = [
  "derives-from",
  "constrains",
  "addresses",
] as const satisfies readonly LinkVerb[];

/**
 * Multi-resolution progressive disclosure tiers (`spec-node-anatomy-and-ontology` §6).
 */
export const RESOLUTION_TIERS = ["L0", "L1", "L2"] as const;
export type ResolutionTier = (typeof RESOLUTION_TIERS)[number];

/**
 * Vendor-neutral cognitive routing postures (`principles-core-philosophy` §5).
 */
export const MODEL_TIERS = ["frontier", "economy"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

/**
 * Vault role in layered `WizOS` -> Product Workspace federation (`arch-federated-context-and-execution-seam` §1).
 */
export const VAULT_ROLES = ["org-root", "product-workspace"] as const;
export type VaultRole = (typeof VAULT_ROLES)[number];

/**
 * Explicit on-disk workspace boundary modes (`D012`, `WOS-78` / `WOS-80`):
 * - `"walled-garden"`: strictly local `wiki/` nodes (`0` cross-workspace bleed; default when neither `inherits_from` nor `peers` is set).
 * - `"inherits"`: local `wiki/` nodes merged with read-only parent `inherits_from` vault nodes (`originKind: "inherited-parent"`).
 * - `"peers"`: local `wiki/` nodes, optional `inherits_from` parent nodes, and opt-in non-transitive sibling `peers` vault nodes (`originKind: "peer-workspace"`).
 */
export const WORKSPACE_BOUNDARY_MODES = [
  "walled-garden",
  "inherits",
  "peers",
] as const;

export type WorkspaceBoundaryMode = (typeof WORKSPACE_BOUNDARY_MODES)[number];

/**
 * Provenance origin classification for every loaded `WikiNode` (`D012`, `WOS-78` / `WOS-80` / `WOS-82` / `WOS-83`).
 */
export const NODE_ORIGIN_KINDS = [
  "local",
  "inherited-parent",
  "peer-workspace",
] as const;

export type NodeOriginKind = (typeof NODE_ORIGIN_KINDS)[number];

/**
 * Ratification commit policies configurable via `storage.ratification_commit_mode` in
 * `.wikiwiz/config.yaml` (`D015`).
 * - `"manual"` (default): ratifying in Inbox writes Markdown to the primary vault and surfaces a
 *   calm uncommitted-`wiki/` indicator with 1-click isolated-index sync (`workspace.commitWiki` /
 *   `wikiwiz sync`).
 * - `"commit-on-ratify"`: automatically creates an isolated `wiki/`-only commit after each
 *   accepted proposal without touching unrelated code changes.
 * - `"wiki-branch"`: commits ratified `wiki/` updates onto a dedicated `wikiwiz/knowledge` branch
 *   for protected-`main` repositories.
 */
export const RATIFICATION_COMMIT_MODES = [
  "manual",
  "commit-on-ratify",
  "wiki-branch",
] as const;

export type RatificationCommitMode = (typeof RATIFICATION_COMMIT_MODES)[number];
export const DEFAULT_RATIFICATION_COMMIT_MODE: RatificationCommitMode = "manual";

/**
 * Decoupled vault storage locations configurable in `.wikiwiz/config.yaml` (`D018`, `WOS-132`).
 * - `"managed-separate"`: WikiWiz-managed plain Markdown + private Git history outside the project folder.
 * - `"in-repo"`: `<project>/wiki/` versioned inside the project folder (original `D001` default for legacy vaults).
 */
export const STORAGE_MODES = ["managed-separate", "in-repo"] as const;
export type StorageMode = (typeof STORAGE_MODES)[number];

/**
 * In-repo Git history saving policy when `storage.mode === "in-repo"` on a Git repository (`D018` §2).
 * - `"with-project"`: writes Markdown to `wiki/` without creating separate background commits.
 * - `"auto-background"`: runs isolated-index `wiki/`-only background commits after the quiet undo window.
 */
export const IN_REPO_HISTORY_MODES = ["with-project", "auto-background"] as const;
export type InRepoHistoryMode = (typeof IN_REPO_HISTORY_MODES)[number];

/**
 * Zero-footprint backup & sharing layouts for `managed-separate` vaults (`D018` §3).
 * - `"unified"`: one private backup repository shared across all separate projects (flipped-pointer matching).
 * - `"dedicated"`: a dedicated private backup repository for one project.
 */
export const BACKUP_SCOPES = ["unified", "dedicated"] as const;
export type BackupScope = (typeof BACKUP_SCOPES)[number];

/**
 * Background save/sync health surfaced in `Settings -> Storage & backup` and the conditional
 * muted amber header `"Sync paused"` pill (`D018` §4–§5).
 */
export const SYNC_HEALTH_STATES = ["idle", "syncing", "synced", "paused", "conflict"] as const;
export type SyncHealthState = (typeof SYNC_HEALTH_STATES)[number];

/** Quiet batching & instant-Undo window before flushing background snapshot commits (`D018`). */
export const TWO_TIER_UNDO_QUIET_WINDOW_MS = 7000 as const;

export interface WorkspaceBackupConfig {
  readonly enabled: boolean;
  readonly scope: BackupScope;
  readonly remoteUrl?: string;
  readonly branch?: string;
  readonly vaultSlug?: string;
}

/**
 * Optional `D018` storage, history-saving, and zero-footprint backup fields persisted under
 * `storage` in `.wikiwiz/config.yaml` (and mirrored on `WorkspaceSummary` / `storage.*` RPCs).
 */
export interface WorkspaceStorageConfig {
  readonly mode?: StorageMode;
  readonly inRepoHistoryMode?: InRepoHistoryMode;
  readonly managedVaultPath?: string;
  readonly backup?: WorkspaceBackupConfig;
  /** `true` when a plain folder initialized `in-repo` later ran `git init` and awaits a history-mode choice. */
  readonly pendingGitInitChoice?: boolean;
}

export interface WorkspaceManifestStorage extends WorkspaceStorageConfig {
  readonly canonicalRef: string;
  readonly derivedIndex: string;
  readonly stagingStore: string;
  readonly telemetryStore: string;
  readonly ratificationCommitMode?: RatificationCommitMode;
}

/**
 * Three-tier governance routing presets configurable per project (`D019` §2, `WOS-132`).
 */
export const APPROVAL_PRESETS = ["strict", "balanced", "hands-off"] as const;
export type ApprovalPreset = (typeof APPROVAL_PRESETS)[number];
export const DEFAULT_APPROVAL_PRESET: ApprovalPreset = "balanced";

/**
 * The five overridable per-category approval rows exposed under `Customize by category` (`D019` §2).
 * - `"housekeeping"`: archiving promoted/duplicate exploratory notes, fixing broken wikilinks, metadata repairs.
 * - `"factual-operational"`: `env-fact`, `glossary`, `evidence`, and routine non-destructive `playbook`/`architecture`/`home` edits.
 * - `"verified-runtime-traps"`: net-new `landmine` traps with empirical provenance and narrow governed scopes.
 * - `"user-directed-chat"`: updates explicitly requested by the user in chat (with verbatim `user_directed_quote`).
 * - `"core-governance"`: AI-initiated changes to `vision`, `principle`, `non-goal`, `decision`, `strategic-bet`, and `spec`.
 */
export const APPROVAL_CATEGORIES = [
  "housekeeping",
  "factual-operational",
  "verified-runtime-traps",
  "user-directed-chat",
  "core-governance",
] as const;
export type ApprovalCategory = (typeof APPROVAL_CATEGORIES)[number];

export const APPROVAL_CATEGORY_ACTIONS = ["auto-save", "inbox"] as const;
export type ApprovalCategoryAction = (typeof APPROVAL_CATEGORY_ACTIONS)[number];

/**
 * Immutable Always-Inbox hard-floor conditions across all presets (`D019` §2).
 */
export const ALWAYS_INBOX_HARD_FLOOR_REASONS = [
  "ratified-deletion-or-archive",
  "contradiction",
  "multi-author-sync-conflict",
] as const;
export type AlwaysInboxHardFloorReason = (typeof ALWAYS_INBOX_HARD_FLOOR_REASONS)[number];

/** Maximum deleted-line ratio allowed for autonomous Tier 2 operational doc auto-save (`D019` §4). */
export const AUTO_SAVE_OPERATIONAL_MAX_LINE_DELETION_RATIO = 0.3 as const;

/**
 * Foundational core-law node types that fall back to Inbox under `balanced` on hosts without live
 * session transcript verification (`D019` §3).
 */
export const CORE_LAW_NODE_TYPES = [
  "vision",
  "principle",
  "non-goal",
  "decision",
] as const satisfies readonly NodeType[];

/**
 * Background transcript/harvester producers whose candidate guardrails originate from untrusted
 * session transcripts rather than direct live human authoring (`D019` Sprint 19 Tripwire Fence,
 * `WOS-201` / `WOS-206`).
 *
 * Proposals from these producers targeting `TRIPWIRE_GUARDRAIL_NODE_TYPES` or carrying
 * `candidateEpistemicStatus === "ratified-decision"` MUST route to human Inbox (Tier 3) even under
 * `balanced` or `hands-off` presets so indirect prompt injection inside a scraped transcript can
 * never self-install an active `PreToolUse` / `wikiwiz_check` guardrail.
 */
export const UNTRUSTED_TRANSCRIPT_PRODUCERS = [
  "daily-harvester",
  "host-session-distiller",
  "wikiwiz-sweeper",
] as const;

export type UntrustedTranscriptProducer = (typeof UNTRUSTED_TRANSCRIPT_PRODUCERS)[number];

export function isUntrustedTranscriptProducer(
  value: unknown,
): value is UntrustedTranscriptProducer {
  return (
    typeof value === "string" &&
    (UNTRUSTED_TRANSCRIPT_PRODUCERS as readonly string[]).includes(value)
  );
}

/**
 * Node types whose activation changes live agent enforcement (`PreToolUse` / `wikiwiz_check`)
 * and therefore require human Inbox sign-off whenever emitted by an untrusted transcript producer
 * (`D019` Sprint 19 Tripwire Fence). Also applies whenever
 * `candidateEpistemicStatus === "ratified-decision"` regardless of `candidateNodeType`.
 */
export const TRIPWIRE_GUARDRAIL_NODE_TYPES = [
  "landmine",
  "decision",
] as const satisfies readonly NodeType[];

export type TripwireGuardrailNodeType = (typeof TRIPWIRE_GUARDRAIL_NODE_TYPES)[number];

export function isTripwireGuardrailNodeType(
  value: unknown,
): value is TripwireGuardrailNodeType {
  return (
    typeof value === "string" &&
    (TRIPWIRE_GUARDRAIL_NODE_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Returns `true` when the `D019` Sprint 19 untrusted-transcript Tripwire Fence requires routing a
 * proposal to human Inbox (Tier 3) regardless of approval preset (`strict` / `balanced` / `hands-off`).
 */
export function requiresUntrustedTranscriptTripwireInbox(input: {
  readonly producerId: string;
  readonly candidateNodeType: NodeType;
  readonly candidateEpistemicStatus: EpistemicStatus;
}): boolean {
  if (!isUntrustedTranscriptProducer(input.producerId)) {
    return false;
  }
  return (
    isTripwireGuardrailNodeType(input.candidateNodeType) ||
    input.candidateEpistemicStatus === "ratified-decision"
  );
}

/**
 * Default per-category approval actions for each `ApprovalPreset` (`D019` §2).
 */
export const APPROVAL_PRESET_CATEGORY_DEFAULTS: Readonly<
  Record<ApprovalPreset, Readonly<Record<ApprovalCategory, ApprovalCategoryAction>>>
> = {
  strict: {
    housekeeping: "inbox",
    "factual-operational": "inbox",
    "verified-runtime-traps": "inbox",
    "user-directed-chat": "inbox",
    "core-governance": "inbox",
  },
  balanced: {
    housekeeping: "auto-save",
    "factual-operational": "auto-save",
    "verified-runtime-traps": "auto-save",
    "user-directed-chat": "auto-save",
    "core-governance": "inbox",
  },
  "hands-off": {
    housekeeping: "auto-save",
    "factual-operational": "auto-save",
    "verified-runtime-traps": "auto-save",
    "user-directed-chat": "auto-save",
    "core-governance": "auto-save",
  },
} as const;

/**
 * Optional `approvals` section persisted in `.wikiwiz/config.yaml` (`D019` §2).
 */
export interface ApprovalSettingsConfig {
  readonly preset: ApprovalPreset;
  readonly categoryOverrides?: Readonly<Partial<Record<ApprovalCategory, ApprovalCategoryAction>>>;
}

/**
 * Three-tier governance routing destination (`D019` §1).
 * - `"scratch"`: Tier 1 autonomous working notes saved quietly on disk.
 * - `"auto-saved"`: Tier 2 written directly with notice, zero sidebar badge, and persisted `before_markdown` Undo receipt.
 * - `"inbox"`: Tier 3 staged in `.wikiwiz/staging.sqlite` awaiting human sign-off.
 */
export const ROUTING_TIERS = ["scratch", "auto-saved", "inbox"] as const;
export type RoutingTier = (typeof ROUTING_TIERS)[number];

/**
 * Explicit directional 1-hop read-only vault connection pair (`D021` + `D024` §2).
 * Each boolean controls one directed read edge (`reader -> target`); edits always stay local to the owning vault.
 */
export interface WorkspaceConnectionEdge {
  readonly targetWorkspaceId: string;
  /** Optional absolute path to the peer workspace root for direct 1-hop resolution/jump (`D021`). */
  readonly targetWorkspacePath?: string;
  /** Optional human display name of the peer workspace (`D021` / `D024`). */
  readonly targetWorkspaceName?: string;
  /** `true` when the active workspace reads `targetWorkspaceId` (strictly 1-hop, read-only). */
  readonly activeReadsPeer: boolean;
  /** `true` when `targetWorkspaceId` reads the active workspace (strictly 1-hop, read-only). */
  readonly peerReadsActive: boolean;
}

/**
 * Optional cross-vault provenance metadata attached to compiled entries and search hits (`D021` §3).
 */
export interface CrossVaultProvenance {
  readonly owningWorkspaceId?: string;
  readonly owningWorkspaceName?: string;
  readonly owningWorkspacePath?: string;
  readonly isLocal?: boolean;
}

/**
 * Companion short-term planning modes configurable via `planning.mode` in `.wikiwiz/config.yaml`
 * (`D016`, `bet-planner-agnostic-execution-and-onboarding`).
 * - `"external-tracker"`: pairs WikiWiz with an external companion short-term planner (Linear,
 *   GitHub Issues, Jira, Notion, ClickUp, custom MCP/plugin, or future `wizwork://`).
 * - `"knowledge-only"`: standalone knowledge base with zero tracker warnings or tracker-gate nags.
 */
export const WORKSPACE_PLANNING_MODES = ["external-tracker", "knowledge-only"] as const;
export type WorkspacePlanningMode = (typeof WORKSPACE_PLANNING_MODES)[number];
export const DEFAULT_WORKSPACE_PLANNING_MODE: WorkspacePlanningMode = "external-tracker";

export const WORKSPACE_PLANNING_PRESETS = [
  "linear",
  "github-issues",
  "jira",
  "notion",
  "clickup",
  "custom",
  "none",
] as const;
export type WorkspacePlanningPreset = (typeof WORKSPACE_PLANNING_PRESETS)[number];

export const WORKSPACE_PLANNING_ADAPTERS = ["none", "linear"] as const;
export type WorkspacePlanningAdapter =
  | (typeof WORKSPACE_PLANNING_ADAPTERS)[number]
  | (string & {});

/**
 * Optional `planning` section persisted in `.wikiwiz/config.yaml` (`D016`, `WOS-110` / `WOS-111`).
 * Round-tripped cleanly with full backward compatibility when omitted.
 */
export interface WorkspacePlanningConfig {
  readonly mode: WorkspacePlanningMode;
  readonly preset?: WorkspacePlanningPreset;
  /** Human-readable display label (e.g. `"Linear"`, `"GitHub Issues"`, `"Jira"`). */
  readonly trackerLabel?: string;
  /** Accepted `tracked-by` URI schemes (e.g. `["linear", "github", "jira"]`). */
  readonly uriSchemes?: readonly string[];
  /** Optional issue-key prefixes (e.g. `["WOS", "ENG"]`) replacing hardcoded `WOS` defaults. */
  readonly issueKeyPrefixes?: readonly string[];
  /** Optional tracker team key when an opt-in live receipt adapter is active. */
  readonly teamKey?: string;
  /** Optional MCP issue-create tool names/globs that trigger the Two-Horizon reminder. */
  readonly mcpCreateTools?: readonly string[];
  /** Opt-in live receipt-harvesting adapter (`"none"` by default for strict `D014` offline privacy). */
  readonly adapter?: WorkspacePlanningAdapter;
}

export type InvariantScalar = string | number | boolean | null;
export type InvariantValue = InvariantScalar | readonly InvariantScalar[];
export type NodeInvariants = Readonly<Record<string, InvariantValue>>;

export type NodeLinks = Readonly<Partial<Record<LinkVerb, readonly string[]>>>;

/**
 * Git and vault provenance attached to every parsed `WikiNode` (`D001`).
 */
export interface NodeProvenance {
  readonly workspaceId: string;
  readonly vaultRole: VaultRole;
  /** True when inherited from the parent `inherits_from` vault or a linked `peers` vault (read-only locally per `D003` / `D012`). */
  readonly inherited: boolean;
  /** Explicit multi-workspace origin kind (`"local"` | `"inherited-parent"` | `"peer-workspace"` — `D012`). */
  readonly originKind?: NodeOriginKind;
  /** Owning upstream/local workspace ID (`D012`). */
  readonly originWorkspaceId?: string;
  /** Human-readable owning upstream/local workspace display name (`D012`). */
  readonly originWorkspaceName?: string;
  /** Canonical ref or source descriptor (e.g. `"refs/heads/main"`, `"HEAD"`, `"worktree"`). */
  readonly sourceRef: string;
  /** 40-char Git commit OID when resolved from a Git commit/ref; `null` for raw fixture/fs trees. */
  readonly commitSha: string | null;
  /** 40-char Git blob OID when resolved from a Git tree; `null` for raw fixture/fs trees. */
  readonly blobSha: string | null;
  /** Lowercase 64-char hex SHA-256 of the raw UTF-8 Markdown file bytes (sidecar cache key). */
  readonly contentSha256: string;
  /** Normalized POSIX path relative to the owning vault root (e.g. `"wiki/decisions/D001-hybrid-git-markdown-storage.md"`). */
  readonly relativePath: string;
}

/**
 * Maximum character length enforced on optional `nav_title` frontmatter (`WOS-33`).
 * Playbook editorial target (`playbook-human-writing-and-new-hire-clarity`) is `<= 34` chars.
 */
export const MAX_NAV_TITLE_CHARS = 42 as const;
export const RECOMMENDED_NAV_TITLE_CHARS = 34 as const;
export const MAX_TOPIC_CHARS = 64 as const;

/**
 * Normalized YAML frontmatter of a canonical WikiWiz Markdown node.
 */
export interface WikiNodeFrontmatter {
  readonly id: string;
  readonly type: NodeType;
  readonly status: EpistemicStatus;
  readonly delivery?: DeliveryState;
  /** Optional concise sidebar/card navigation title (`<= 42` chars; target `<= 34` chars). */
  readonly navTitle?: string;
  /** Optional concise nested folder/topic group label inside spine chapters (e.g. `"Core engine"`). */
  readonly topic?: string;
  readonly owners: readonly string[];
  readonly scopes: readonly ScopeSelector[];
  readonly invariants: NodeInvariants;
  readonly links: NodeLinks;
  readonly needsReview?: boolean;
}

/**
 * Complete parsed representation of an atomic `<id>.md` WikiWiz node.
 */
export interface WikiNode extends WikiNodeFrontmatter {
  /** Human-readable node title (extracted from leading `# Heading` or falling back to `id`). */
  readonly title: string;
  /** Markdown body content below the closing `---` frontmatter fence. */
  readonly body: string;
  /** Complete original UTF-8 Markdown document (frontmatter + body). */
  readonly rawMarkdown: string;
  /** Deduplicated inline `[[target-id]]` prose wikilinks found outside code spans/fences. */
  readonly wikilinks: readonly string[];
  /** Git ref, SHA-256 content hash, and federated vault provenance. */
  readonly provenance: NodeProvenance;
}

/**
 * Parsed representation of `.wikiwiz/config.yaml`.
 */
export interface WorkspaceManifest {
  readonly schemaVersion: string;
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly role: VaultRole;
    readonly boundaryMode?: WorkspaceBoundaryMode;
    readonly siloId?: string;
    readonly collectionId?: string;
    readonly inheritsFrom?: string;
    readonly peers?: readonly string[];
    readonly nodesDir: string;
  };
  readonly storage: WorkspaceManifestStorage;
  readonly ontology: {
    readonly packs: readonly OntologyPackId[];
  };
  readonly planning?: WorkspacePlanningConfig;
  /** Optional `D019` tiered approval preset & per-category overrides. */
  readonly approvals?: ApprovalSettingsConfig;
  /** Optional `D021` / `D024` explicit directional 1-hop read-only vault connections. */
  readonly connections?: readonly WorkspaceConnectionEdge[];
  readonly modelTiers: Readonly<Record<ModelTier, { readonly posture: string }>>;
}

const NODE_TYPE_SET: ReadonlySet<string> = new Set(NODE_TYPES);
const EPISTEMIC_STATUS_SET: ReadonlySet<string> = new Set(EPISTEMIC_STATUSES);
const DELIVERY_STATE_SET: ReadonlySet<string> = new Set(DELIVERY_STATES);
const SCOPE_NAMESPACE_SET: ReadonlySet<string> = new Set(SCOPE_NAMESPACES);
const LINK_VERB_SET: ReadonlySet<string> = new Set(LINK_VERBS);
const RESOLUTION_TIER_SET: ReadonlySet<string> = new Set(RESOLUTION_TIERS);
const MODEL_TIER_SET: ReadonlySet<string> = new Set(MODEL_TIERS);
const WORKSPACE_BOUNDARY_MODE_SET: ReadonlySet<string> = new Set(WORKSPACE_BOUNDARY_MODES);
const NODE_ORIGIN_KIND_SET: ReadonlySet<string> = new Set(NODE_ORIGIN_KINDS);
const RATIFICATION_COMMIT_MODE_SET: ReadonlySet<string> = new Set(RATIFICATION_COMMIT_MODES);
const STORAGE_MODE_SET: ReadonlySet<string> = new Set(STORAGE_MODES);
const IN_REPO_HISTORY_MODE_SET: ReadonlySet<string> = new Set(IN_REPO_HISTORY_MODES);
const BACKUP_SCOPE_SET: ReadonlySet<string> = new Set(BACKUP_SCOPES);
const SYNC_HEALTH_STATE_SET: ReadonlySet<string> = new Set(SYNC_HEALTH_STATES);
const APPROVAL_PRESET_SET: ReadonlySet<string> = new Set(APPROVAL_PRESETS);
const APPROVAL_CATEGORY_SET: ReadonlySet<string> = new Set(APPROVAL_CATEGORIES);
const APPROVAL_CATEGORY_ACTION_SET: ReadonlySet<string> = new Set(APPROVAL_CATEGORY_ACTIONS);
const ROUTING_TIER_SET: ReadonlySet<string> = new Set(ROUTING_TIERS);
const WORKSPACE_PLANNING_MODE_SET: ReadonlySet<string> = new Set(WORKSPACE_PLANNING_MODES);
const WORKSPACE_PLANNING_PRESET_SET: ReadonlySet<string> = new Set(WORKSPACE_PLANNING_PRESETS);
const HUMAN_RATIFIED_STATUS_SET: ReadonlySet<string> = new Set(HUMAN_RATIFIED_STATUSES);
const HUMAN_GOVERNED_TYPE_SET: ReadonlySet<string> = new Set(HUMAN_GOVERNED_NODE_TYPES);

const EXTERNAL_URI_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/\S+$/;

export function isNodeType(value: string): value is NodeType {
  return NODE_TYPE_SET.has(value);
}

export function isEpistemicStatus(value: string): value is EpistemicStatus {
  return EPISTEMIC_STATUS_SET.has(value);
}

export function isDeliveryState(value: string): value is DeliveryState {
  return DELIVERY_STATE_SET.has(value);
}

export function isScopeNamespace(value: string): value is ScopeNamespace {
  return SCOPE_NAMESPACE_SET.has(value);
}

export function isLinkVerb(value: string): value is LinkVerb {
  return LINK_VERB_SET.has(value);
}

export function isResolutionTier(value: string): value is ResolutionTier {
  return RESOLUTION_TIER_SET.has(value);
}

export function isModelTier(value: string): value is ModelTier {
  return MODEL_TIER_SET.has(value);
}

export function isWorkspaceBoundaryMode(value: unknown): value is WorkspaceBoundaryMode {
  return typeof value === "string" && WORKSPACE_BOUNDARY_MODE_SET.has(value);
}

export function isNodeOriginKind(value: unknown): value is NodeOriginKind {
  return typeof value === "string" && NODE_ORIGIN_KIND_SET.has(value);
}

export function isRatificationCommitMode(value: unknown): value is RatificationCommitMode {
  return typeof value === "string" && RATIFICATION_COMMIT_MODE_SET.has(value);
}

export function isStorageMode(value: unknown): value is StorageMode {
  return typeof value === "string" && STORAGE_MODE_SET.has(value);
}

export function isInRepoHistoryMode(value: unknown): value is InRepoHistoryMode {
  return typeof value === "string" && IN_REPO_HISTORY_MODE_SET.has(value);
}

export function isBackupScope(value: unknown): value is BackupScope {
  return typeof value === "string" && BACKUP_SCOPE_SET.has(value);
}

export function isSyncHealthState(value: unknown): value is SyncHealthState {
  return typeof value === "string" && SYNC_HEALTH_STATE_SET.has(value);
}

export function isApprovalPreset(value: unknown): value is ApprovalPreset {
  return typeof value === "string" && APPROVAL_PRESET_SET.has(value);
}

export function isApprovalCategory(value: unknown): value is ApprovalCategory {
  return typeof value === "string" && APPROVAL_CATEGORY_SET.has(value);
}

export function isApprovalCategoryAction(value: unknown): value is ApprovalCategoryAction {
  return typeof value === "string" && APPROVAL_CATEGORY_ACTION_SET.has(value);
}

export function isRoutingTier(value: unknown): value is RoutingTier {
  return typeof value === "string" && ROUTING_TIER_SET.has(value);
}

/**
 * Resolves the effective approval action (`"auto-save"` | `"inbox"`) for one `ApprovalCategory`
 * by layering any valid per-category override on top of the active `ApprovalPreset` (`D019` §2).
 */
export function resolveEffectiveApprovalCategoryAction(
  settings: ApprovalSettingsConfig | undefined | null,
  category: ApprovalCategory,
): ApprovalCategoryAction {
  const override = settings?.categoryOverrides?.[category];
  if (isApprovalCategoryAction(override)) {
    return override;
  }
  const preset = isApprovalPreset(settings?.preset) ? settings.preset : DEFAULT_APPROVAL_PRESET;
  return APPROVAL_PRESET_CATEGORY_DEFAULTS[preset][category];
}

/**
 * Returns the full effective action map across all five `ApprovalCategory` keys (`D019` §2).
 */
export function resolveEffectiveApprovalMap(
  settings: ApprovalSettingsConfig | undefined | null,
): Readonly<Record<ApprovalCategory, ApprovalCategoryAction>> {
  return {
    housekeeping: resolveEffectiveApprovalCategoryAction(settings, "housekeeping"),
    "factual-operational": resolveEffectiveApprovalCategoryAction(settings, "factual-operational"),
    "verified-runtime-traps": resolveEffectiveApprovalCategoryAction(settings, "verified-runtime-traps"),
    "user-directed-chat": resolveEffectiveApprovalCategoryAction(settings, "user-directed-chat"),
    "core-governance": resolveEffectiveApprovalCategoryAction(settings, "core-governance"),
  };
}

export function isWorkspacePlanningMode(value: unknown): value is WorkspacePlanningMode {
  return typeof value === "string" && WORKSPACE_PLANNING_MODE_SET.has(value);
}

export function isWorkspacePlanningPreset(value: unknown): value is WorkspacePlanningPreset {
  return typeof value === "string" && WORKSPACE_PLANNING_PRESET_SET.has(value);
}

/**
 * Resolves the effective workspace boundary mode (`D012`, `WOS-78` / `WOS-80`):
 * 1. Explicit `workspace.boundaryMode` when valid (`"walled-garden" | "inherits" | "peers"`).
 * 2. `"peers"` when `workspace.peers` contains at least one non-empty path.
 * 3. `"inherits"` when `workspace.inheritsFrom` is a non-empty string.
 * 4. `"walled-garden"` otherwise (preserving backward compatibility with pre-`D012` manifests).
 */
export function resolveEffectiveBoundaryMode(workspace: {
  readonly boundaryMode?: WorkspaceBoundaryMode | null;
  readonly inheritsFrom?: string | null;
  readonly peers?: readonly string[] | null;
}): WorkspaceBoundaryMode {
  if (isWorkspaceBoundaryMode(workspace.boundaryMode)) {
    return workspace.boundaryMode;
  }
  if (
    Array.isArray(workspace.peers) &&
    workspace.peers.some((entry) => typeof entry === "string" && entry.trim().length > 0)
  ) {
    return "peers";
  }
  if (typeof workspace.inheritsFrom === "string" && workspace.inheritsFrom.trim().length > 0) {
    return "inherits";
  }
  return "walled-garden";
}

/**
 * Parses and validates a `<namespace>:<pattern>` scope selector.
 * Returns `null` when the namespace is unknown or the pattern segment is empty.
 */
export function parseScopeSelector(raw: string): ParsedScopeSelector | null {
  const trimmed = raw.trim();
  const colonIndex = trimmed.indexOf(":");
  if (colonIndex <= 0) {
    return null;
  }
  const namespace = trimmed.slice(0, colonIndex);
  const pattern = trimmed.slice(colonIndex + 1).trim();
  if (!isScopeNamespace(namespace) || pattern.length === 0) {
    return null;
  }
  const normalized = `${namespace}:${pattern}` as ScopeSelector;
  return {
    raw: normalized,
    namespace,
    pattern,
  };
}

export function isScopeSelector(value: string): value is ScopeSelector {
  return parseScopeSelector(value) !== null;
}

/**
 * Returns `true` for external `work-ref` URIs such as `linear://WOS-2` or `wizwork://wave/1`.
 */
export function isExternalWorkRefUri(target: string): boolean {
  return EXTERNAL_URI_PATTERN.test(target);
}

/**
 * Determines the `D003` governance zone for mutating or promoting a node.
 */
export function getGovernanceZone(type: NodeType, status: EpistemicStatus): GovernanceZone {
  if (HUMAN_RATIFIED_STATUS_SET.has(status) || HUMAN_GOVERNED_TYPE_SET.has(type)) {
    return "human-ratified";
  }
  return "autonomous-agent";
}
