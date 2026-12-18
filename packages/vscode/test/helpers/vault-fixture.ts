/**
 * Offline WikiWiz Vault Fixtures (`WOS-5`, copied into `packages/vscode/test/helpers/`).
 *
 * Origin: `packages/dsh-plugin/test/host/helpers/vault-fixture.ts` (`WOS-5`). Copied rather than
 * cross-imported so `@wikiwiz/vscode` stays a file-disjoint write scope (WOS-91 parallel wave) while
 * still reusing the exact fixture grammar the Host suites already prove.
 *
 * Builds disposable, fully-valid `wizos-core-v1` workspaces in `os.tmpdir()` so Host tool, RPC,
 * compiler, and mutation suites run 100% offline without touching the real dogfooded vault:
 *
 * - `.wikiwiz/config.yaml` manifest pinned to `refs/heads/main`
 * - canonical `wiki/**\/*.md` nodes with strict frontmatter
 * - an optional real Git repository (`git init` + initial commit on `main`) so
 *   `mode: "git-ref"` / `refs/heads/main` reads (model-facing tools, `D001`) are exercised for real
 * - `.wikiwiz/*.sqlite` sidecars are created lazily by the Host runtime under test
 *
 * Every fixture exposes `cleanup()`; call it in `afterEach`/`t.after`.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type FixtureNodeType =
  | "note"
  | "vision"
  | "persona"
  | "problem"
  | "evidence"
  | "non-goal"
  | "strategic-bet"
  | "decision"
  | "metric"
  | "principle"
  | "spec"
  | "architecture"
  | "playbook"
  | "glossary"
  | "killed-approach"
  | "landmine"
  | "env-fact"
  | "work-ref";

export type FixtureEpistemicStatus =
  | "exploratory"
  | "hypothesis"
  | "active-truth"
  | "ratified-decision"
  | "superseded"
  | "archived";

export type FixtureDeliveryState = "planned" | "in-progress" | "shipped" | "retired";

export type FixtureInvariantValue = string | number | boolean | readonly (string | number | boolean)[];

export interface FixtureNode {
  readonly id: string;
  readonly type: FixtureNodeType;
  readonly status: FixtureEpistemicStatus;
  readonly delivery?: FixtureDeliveryState;
  readonly owners?: readonly string[];
  readonly scopes?: readonly string[];
  readonly invariants?: Readonly<Record<string, FixtureInvariantValue>>;
  readonly links?: Readonly<Record<string, readonly string[]>>;
  readonly needsReview?: boolean;
  /** Markdown body (without the `# Title` heading); defaults to a deterministic one-liner. */
  readonly body?: string;
  /** Optional `# Title` heading text; defaults to the node id. */
  readonly title?: string;
  /** Optional vault-root-relative path override (defaults to `wiki/<id>.md`). */
  readonly relativePath?: string;
}

export interface CreateVaultFixtureOptions {
  /** Absolute workspace root to create/use; defaults to a unique temp directory. */
  readonly root?: string;
  readonly workspaceId?: string;
  readonly name?: string;
  readonly role?: "org-root" | "product-workspace";
  /** Verbatim `workspace.inherits_from` value (e.g. `"../org-root"`). */
  readonly inheritsFrom?: string;
  /** Verbatim `workspace.boundary_mode` value (`D012`; omitted means "derive from inherits/peers"). */
  readonly boundaryMode?: "walled-garden" | "inherits" | "peers";
  /** Verbatim `workspace.silo_id` value (`D012` Life Silo membership). */
  readonly siloId?: string;
  /** Verbatim `workspace.collection_id` value (`D012` Organization/Collection membership). */
  readonly collectionId?: string;
  /** Verbatim `workspace.peers` list (`D012` opt-in 1-hop sibling vaults). */
  readonly peers?: readonly string[];
  readonly nodesDir?: string;
  readonly nodes?: readonly FixtureNode[];
  /** Initialize a real Git repo with one commit on `main` (defaults to `true`). */
  readonly initGit?: boolean;
}

export interface VaultFixture {
  /** Absolute workspace root. */
  readonly root: string;
  readonly nodesDir: string;
  /** Nodes written into the fixture (defaults to {@link DEFAULT_FIXTURE_NODES}). */
  readonly nodes: readonly FixtureNode[];
  /** Full 40-char commit OID of the fixture snapshot (`null` when `initGit: false`). */
  readonly commitSha: string | null;
  readonly gitEnabled: boolean;
  absolutePath(relativePath: string): string;
  read(relativePath: string): string;
  write(relativePath: string, content: string): void;
  /** Writes one canonical node and returns its vault-relative path. */
  writeNode(node: FixtureNode): string;
  /** `git add -A && git commit` for the fixture repo; returns the new commit OID. */
  gitCommitAll(message?: string): string;
  /** `git rev-parse --verify HEAD`. */
  gitHead(): string;
  cleanup(): void;
}

/** Deterministic baseline graph covering all four Context Compiler priority bands. */
export const DEFAULT_FIXTURE_NODES: readonly FixtureNode[] = [
  {
    id: "principle-context-first",
    type: "principle",
    status: "active-truth",
    scopes: ["domain:context", "domain:governance"],
    body: "Compiled context beats context dumping. Every agent turn starts from a scoped pack.",
  },
  {
    id: "decision-ratified-compiler",
    type: "decision",
    status: "ratified-decision",
    scopes: ["domain:context", "path:packages/core/**"],
    links: { "derives-from": ["principle-context-first"] },
    body: "The compiler is deterministic, offline, and budget-bounded.",
  },
  {
    id: "architecture-cut-two-host",
    type: "architecture",
    status: "active-truth",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    links: { "derives-from": ["decision-ratified-compiler"] },
    body: "Host tools read canonical refs/heads/main; the RPC surface serves the live working tree.",
  },
  {
    id: "landmine-tool-result-pruner",
    type: "landmine",
    status: "active-truth",
    scopes: ["path:packages/dsh-plugin/**", "domain:dsh-plugin"],
    links: { "derives-from": ["architecture-cut-two-host"] },
    body: "Tool output must stay below the 8,192-character pruner ceiling.",
  },
  {
    id: "spec-shipped-export-surface",
    type: "spec",
    status: "active-truth",
    delivery: "shipped",
    scopes: ["surface:dsh-web-gui", "path:packages/dsh-plugin/**"],
    links: { "derives-from": ["architecture-cut-two-host"] },
    body: "The plugin exports a Host face and a browser face.",
  },
  {
    id: "note-exploratory-scratch",
    type: "note",
    status: "exploratory",
    scopes: ["domain:context"],
    body: "Unratified scratch idea about semantic margin fill.",
  },
  {
    id: "problem-unaddressed-context",
    type: "problem",
    status: "active-truth",
    scopes: ["domain:context"],
    body: "Agents start turns without the organizational guardrails they need.",
  },
  {
    id: "needs-review-node",
    type: "spec",
    status: "active-truth",
    needsReview: true,
    scopes: ["domain:context"],
    links: { "derives-from": ["decision-ratified-compiler"] },
    body: "Freshly edited spec that awaits human re-reading.",
  },
];

const FIXTURE_MANIFEST_VERSION = "0.1.0";

function yamlScalar(value: string): string {
  const needsQuotes =
    value.length === 0 ||
    /^[-?:,[\]{}#&*!|>'"%@`]/.test(value) ||
    /: | #|\s$/.test(value) ||
    /^(?:true|false|null|yes|no|on|off|~)$/i.test(value) ||
    /^[-+]?\d/.test(value);
  return needsQuotes ? JSON.stringify(value) : value;
}

function renderInvariantValue(value: FixtureInvariantValue): string {
  if (typeof value === "string") {
    return yamlScalar(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return `[${value.map((item) => yamlScalar(String(item))).join(", ")}]`;
}

function renderNodeMarkdown(node: FixtureNode): string {
  const lines: string[] = ["---", `id: ${yamlScalar(node.id)}`, `type: ${node.type}`, `status: ${node.status}`];
  if (node.delivery !== undefined) {
    lines.push(`delivery: ${node.delivery}`);
  }
  lines.push(`owners: [${(node.owners ?? ["john"]).map((owner) => yamlScalar(owner)).join(", ")}]`);
  if (node.needsReview === true) {
    lines.push("needs_review: true");
  }
  if ((node.scopes ?? []).length > 0) {
    lines.push("scopes:");
    for (const scope of node.scopes ?? []) {
      lines.push(`  - ${yamlScalar(scope)}`);
    }
  }
  const invariantEntries = Object.entries(node.invariants ?? {});
  if (invariantEntries.length > 0) {
    lines.push("invariants:");
    for (const [key, value] of invariantEntries) {
      lines.push(`  ${key}: ${renderInvariantValue(value)}`);
    }
  }
  const linkEntries = Object.entries(node.links ?? {});
  if (linkEntries.length > 0) {
    lines.push("links:");
    for (const [verb, targets] of linkEntries) {
      lines.push(`  ${verb}:`);
      for (const target of targets) {
        lines.push(`    - ${yamlScalar(target)}`);
      }
    }
  }
  lines.push("---", "", `# ${node.title ?? node.id}`, "", node.body ?? `Fixture node ${node.id}.`, "");
  return lines.join("\n");
}

function renderManifest(options: CreateVaultFixtureOptions): string {
  const nodesDir = options.nodesDir ?? "wiki";
  const workspaceId = options.workspaceId ?? path.basename(options.root ?? "wikifixture");
  const lines = [
    "# WikiWiz fixture workspace manifest (WOS-5 offline tests)",
    `schema_version: ${FIXTURE_MANIFEST_VERSION}`,
    "workspace:",
    `  id: ${yamlScalar(workspaceId)}`,
    `  name: ${yamlScalar(options.name ?? "WikiWiz Fixture")}`,
    `  role: ${options.role ?? "product-workspace"}`,
  ];
  if (options.inheritsFrom !== undefined) {
    lines.push(`  inherits_from: ${yamlScalar(options.inheritsFrom)}`);
  }
  if (options.boundaryMode !== undefined) {
    lines.push(`  boundary_mode: ${yamlScalar(options.boundaryMode)}`);
  }
  if (options.siloId !== undefined) {
    lines.push(`  silo_id: ${yamlScalar(options.siloId)}`);
  }
  if (options.collectionId !== undefined) {
    lines.push(`  collection_id: ${yamlScalar(options.collectionId)}`);
  }
  const peers = options.peers ?? [];
  if (peers.length > 0) {
    lines.push("  peers:");
    for (const peer of peers) {
      lines.push(`    - ${yamlScalar(peer)}`);
    }
  }
  lines.push(
    `  nodes_dir: ${nodesDir}`,
    "storage:",
    '  canonical_ref: refs/heads/main',
    "  derived_index: .wikiwiz/index.sqlite",
    "  staging_store: .wikiwiz/staging.sqlite",
    "  telemetry_store: .wikiwiz/telemetry.sqlite",
    "ontology:",
    "  packs:",
    "    - wizos-core-v1",
    "model_tiers:",
    '  frontier:',
    '    posture: "Ambiguity resolution and architecture"',
    '  economy:',
    '    posture: "Spec-locked execution and deterministic hygiene"',
    "",
  );
  return lines.join("\n");
}

function runGit(root: string, args: readonly string[]): string {
  return execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=WikiWiz Fixture",
      "-c",
      "user.email=wikiwiz-fixture@example.com",
      ...args,
    ],
    { encoding: "utf8" },
  );
}

/**
 * Creates a disposable WikiWiz workspace fixture.
 *
 * @example
 * const fixture = createVaultFixture();
 * try {
 *   // fixture.root is a valid workspace; fixture.commitSha is `main`'s HEAD
 * } finally {
 *   fixture.cleanup();
 * }
 */
export function createVaultFixture(options: CreateVaultFixtureOptions = {}): VaultFixture {
  const root = path.resolve(options.root ?? fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-host-")));
  const nodesDir = options.nodesDir ?? "wiki";
  fs.mkdirSync(path.join(root, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(root, nodesDir), { recursive: true });
  fs.writeFileSync(path.join(root, ".wikiwiz", "config.yaml"), renderManifest(options), "utf8");

  let commitSha: string | null = null;
  let gitEnabled = false;

  const nodes = options.nodes ?? DEFAULT_FIXTURE_NODES;

  const fixture: VaultFixture = {
    root,
    nodesDir,
    nodes,
    get commitSha(): string | null {
      return commitSha;
    },
    get gitEnabled(): boolean {
      return gitEnabled;
    },
    absolutePath(relativePath: string): string {
      return path.join(root, ...relativePath.split("/"));
    },
    read(relativePath: string): string {
      return fs.readFileSync(fixture.absolutePath(relativePath), "utf8");
    },
    write(relativePath: string, content: string): void {
      const absolute = fixture.absolutePath(relativePath);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, content, "utf8");
    },
    writeNode(node: FixtureNode): string {
      const relativePath = node.relativePath ?? `${nodesDir}/${node.id}.md`;
      fixture.write(relativePath, renderNodeMarkdown(node));
      return relativePath;
    },
    gitCommitAll(message = "fixture update"): string {
      if (!gitEnabled) {
        throw new Error("createVaultFixture({ initGit: false }) repository cannot commit");
      }
      runGit(root, ["add", "-A"]);
      runGit(root, ["commit", "-q", "-m", message]);
      commitSha = fixture.gitHead();
      return commitSha;
    },
    gitHead(): string {
      return runGit(root, ["rev-parse", "HEAD"]).trim();
    },
    cleanup(): void {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };

  for (const node of nodes) {
    fixture.writeNode(node);
  }

  if (options.initGit ?? true) {
    runGit(root, ["init", "-q"]);
    gitEnabled = true;
    runGit(root, ["add", "-A"]);
    runGit(root, ["commit", "-q", "-m", "fixture snapshot"]);
    runGit(root, ["branch", "-M", "main"]);
    commitSha = fixture.gitHead();
  }

  return fixture;
}

/** POSIX relative path from one fixture root to another (for `inherits_from`). */
export function relativeVaultPath(fromRoot: string, toRoot: string): string {
  return path.relative(fromRoot, toRoot).split(path.sep).join("/");
}
