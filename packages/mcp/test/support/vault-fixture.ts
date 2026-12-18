/**
 * Offline vault fixtures for `packages/mcp/test/**`.
 *
 * Every fixture is a throwaway Git repository under the OS temp directory, created and committed
 * entirely offline (inline `-c user.name` / `-c user.email`), so the MCP server's `git-ref` reads,
 * `D008` dirty-overlay reads, and `.wikiwiz/telemetry.sqlite` coverage writes are exercised against
 * a real repository instead of a mock.
 *
 * Deliberately self-contained rather than shared with `packages/runtime/test/support/`: each
 * package's `tsconfig.test.json` roots its test tree at its own `rootDir`, so cross-package test
 * imports would not compile.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

export interface VaultFixture {
  /** Absolute vault root. */
  readonly dir: string;
  /** Commit SHA recorded when the fixture was seeded. */
  readonly commitSha: string;
  /** Absolute path of one vault-relative path. */
  readonly resolve: (relativePath: string) => string;
}

export function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

export function initRepo(dir: string): void {
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
}

export function writeRepoFile(dir: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

export function commitRepo(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-90",
      "-c",
      "user.email=wos90@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { encoding: "utf8" },
  );
  return git(dir, ["rev-parse", "HEAD"]);
}

export function makeTempRoot(t: TestContext, prefix = "wos90-mcp-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

export interface ManifestOptions {
  readonly workspaceId?: string;
  readonly name?: string;
  readonly role?: "org-root" | "product-workspace" | "profile";
  readonly nodesDir?: string;
  readonly inheritsFrom?: string;
  readonly boundaryMode?: "walled-garden" | "inherits" | "peers" | "open-federation";
  readonly peers?: readonly string[];
}

/** Minimal dogfooded-schema manifest accepted by `parseWorkspaceManifest`. */
export function manifestYaml(options: ManifestOptions = {}): string {
  const workspaceId = options.workspaceId ?? "fixture-ws";
  const nodesDir = options.nodesDir ?? "wiki";
  return [
    "# Fixture manifest",
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${workspaceId}`,
    `  name: ${options.name ?? "Fixture Workspace"}`,
    `  role: ${options.role ?? "product-workspace"}`,
    ...(options.inheritsFrom !== undefined ? [`  inherits_from: ${options.inheritsFrom}`] : []),
    ...(options.boundaryMode !== undefined ? [`  boundary_mode: ${options.boundaryMode}`] : []),
    ...(options.peers !== undefined && options.peers.length > 0
      ? ["  peers:", ...options.peers.map((peer) => `    - ${peer}`)]
      : []),
    `  nodes_dir: ${nodesDir}`,
    "storage:",
    "  canonical_ref: refs/heads/main",
    "  derived_index: .wikiwiz/index.sqlite",
    "  staging_store: .wikiwiz/staging.sqlite",
    "  telemetry_store: .wikiwiz/telemetry.sqlite",
    "ontology:",
    "  packs:",
    "    - wizos-core-v1",
    "model_tiers:",
    "  frontier:",
    '    posture: "Ambiguity resolution, architecture"',
    "  economy:",
    '    posture: "Spec-locked execution, deterministic hygiene"',
    "",
  ].join("\n");
}

export interface NodeMarkdownOptions {
  readonly id: string;
  readonly title: string;
  readonly body?: string;
  readonly type?: string;
  readonly status?: string;
  readonly delivery?: string;
  readonly owners?: readonly string[];
  readonly scopes?: readonly string[];
  readonly invariants?: Readonly<Record<string, string | number | boolean>>;
  readonly links?: Readonly<Record<string, readonly string[]>>;
}

export function nodeMarkdown(options: NodeMarkdownOptions): string {
  const owners = options.owners ?? ["john"];
  const scopes = options.scopes ?? ["domain:test"];
  const lines = [
    "---",
    `id: ${options.id}`,
    `type: ${options.type ?? "decision"}`,
    `status: ${options.status ?? "active-truth"}`,
    ...(options.delivery !== undefined ? [`delivery: ${options.delivery}`] : []),
    `owners: [${owners.join(", ")}]`,
    "scopes:",
    ...scopes.map((scope) => `  - ${scope}`),
    ...(options.invariants !== undefined && Object.keys(options.invariants).length > 0
      ? [
          "invariants:",
          ...Object.entries(options.invariants).map(([key, value]) => `  ${key}: ${String(value)}`),
        ]
      : []),
    ...(options.links !== undefined
      ? [
          "links:",
          ...Object.entries(options.links).flatMap(([verb, targets]) => [
            `  ${verb}:`,
            ...targets.map((target) => `    - ${target}`),
          ]),
        ]
      : []),
    "---",
    "",
    `# ${options.title}`,
    "",
    options.body ?? `Body for ${options.id}.`,
    "",
  ];
  return lines.join("\n");
}

export interface SeedVaultOptions {
  readonly workspaceId?: string;
  readonly name?: string;
  readonly role?: ManifestOptions["role"];
  readonly nodesDir?: string;
  readonly inheritsFrom?: string;
  readonly boundaryMode?: ManifestOptions["boundaryMode"];
  readonly peers?: readonly string[];
  readonly files?: Readonly<Record<string, string>>;
  readonly nodes?: readonly NodeMarkdownOptions[];
  /** Omit `.wikiwiz/config.yaml` to model a brownfield (uninitialized) directory. */
  readonly manifest?: boolean;
}

/** Seeds one Git-backed vault and returns its root, seed commit, and path resolver. */
export function seedVault(t: TestContext, options: SeedVaultOptions = {}): VaultFixture {
  const dir = makeTempRoot(t);
  initRepo(dir);
  if (options.manifest !== false) {
    writeRepoFile(
      dir,
      ".wikiwiz/config.yaml",
      manifestYaml({
        ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.role !== undefined ? { role: options.role } : {}),
        ...(options.nodesDir !== undefined ? { nodesDir: options.nodesDir } : {}),
        ...(options.inheritsFrom !== undefined ? { inheritsFrom: options.inheritsFrom } : {}),
        ...(options.boundaryMode !== undefined ? { boundaryMode: options.boundaryMode } : {}),
        ...(options.peers !== undefined ? { peers: options.peers } : {}),
      }),
    );
  }
  const nodesDir = options.nodesDir ?? "wiki";
  for (const node of options.nodes ?? []) {
    writeRepoFile(dir, `${nodesDir}/${nodeSlug(node.id)}.md`, nodeMarkdown(node));
  }
  for (const [relativePath, contents] of Object.entries(options.files ?? {})) {
    writeRepoFile(dir, relativePath, contents);
  }
  // A WikiWiz vault always carries the nodes directory, even when it holds no nodes.
  fs.mkdirSync(path.join(dir, nodesDir), { recursive: true });
  const commitSha = commitRepo(dir, "fixture seed");
  return {
    dir,
    commitSha,
    resolve: (relativePath: string) => path.join(dir, ...relativePath.split("/")),
  };
}

/** Slugified file name the vault reader derives for one node id. */
export function nodeSlug(nodeId: string): string {
  return nodeId.replace(/[^a-z0-9-]/giu, "-").toLowerCase();
}

/** The workspace-relative path of one fixture node document. */
export function nodeRelativePath(nodeId: string, nodesDir = "wiki"): string {
  return `${nodesDir}/${nodeSlug(nodeId)}.md`;
}
