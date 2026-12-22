/**
 * CLI integration tests for `@wikiwiz/cli` (`WOS-12`).
 *
 * Exercises the built executable exactly as callers do — `node packages/cli/dist/index.js ...` —
 * against both WikiWiz's own dogfooded `wiki/` graph and throwaway Git repositories created
 * entirely offline. Covers the locked contract:
 *
 * - exit codes: `0` valid, `1` error-severity diagnostics / runtime failure, `2` bad arguments
 * - `--json` schemas: `GraphVerificationReport`, `IndexRebuildSummary`, `ContextPack`
 * - `D001` isolation: `refs/heads/main` snapshots ignore uncommitted working-tree drift while
 *   `--worktree` sees it
 * - side-effect hygiene: `verify` writes no sidecars, `index` bootstraps all three stores, and
 *   `compile --no-telemetry` leaves the working tree clean
 * - sub-second `wikiwiz verify --worktree` latency (< 1000 ms)
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { ContextPack, GraphVerificationReport, IndexRebuildSummary } from "@wikiwiz/core";

const CLI_PATH = fileURLToPath(new URL("./index.js", import.meta.url));

/** Locates the workspace root by walking up until `.wikiwiz/config.yaml` or `pnpm-workspace.yaml` exists. */
function findRepoRoot(): string {
  let currentDirectory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (
      fs.existsSync(path.join(currentDirectory, ".wikiwiz", "config.yaml")) ||
      fs.existsSync(path.join(currentDirectory, "pnpm-workspace.yaml"))
    ) {
      return currentDirectory;
    }
    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      throw new Error("could not locate the WikiWiz repository root (pnpm-workspace.yaml)");
    }
    currentDirectory = parentDirectory;
  }
}

const REPO_ROOT = findRepoRoot();
const DOGFOOD_ROOT: string | null = (() => {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))) {
    return override;
  }
  if (fs.existsSync(path.join(REPO_ROOT, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(REPO_ROOT, "wiki"))) {
    return REPO_ROOT;
  }
  return null;
})();
const SUB_SECOND_LATENCY_MS = 1000;

interface CliRunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

function runCli(args: readonly string[], options: { readonly cwd?: string } = {}): CliRunResult {
  const startedAt = performance.now();
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1" },
  });
  const durationMs = performance.now() - startedAt;
  assert.equal(result.error, undefined, `failed to spawn CLI: ${String(result.error)}`);
  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs,
  };
}

function assertStatus(result: CliRunResult, expected: number, context: string): void {
  assert.equal(
    result.status,
    expected,
    `${context}: expected exit ${expected}, got ${result.status}\n` +
      `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
}

function parseJson<T>(result: CliRunResult, context: string): T {
  try {
    return JSON.parse(result.stdout) as T;
  } catch (error) {
    throw new Error(`${context}: stdout was not a single JSON document (${String(error)}): ${result.stdout}`);
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Throwaway Git repository helpers                                                              */
/* -------------------------------------------------------------------------------------------- */

function makeTempRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos12-cli-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function writeRepoFile(dir: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

function commitRepo(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-12",
      "-c",
      "user.email=wos12@example.invalid",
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

interface SeedRepoOptions {
  readonly files?: Readonly<Record<string, string>>;
  readonly gitignore?: boolean;
}

/** Creates a throwaway Git repo with the minimal dogfooded manifest and an initial commit. */
function seedRepo(t: TestContext, options: SeedRepoOptions = {}): { dir: string; commitSha: string } {
  const dir = makeTempRoot(t);
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  writeRepoFile(dir, ".wikiwiz/config.yaml", MANIFEST_YAML);
  if (options.gitignore !== false) {
    writeRepoFile(dir, ".gitignore", ".wikiwiz/*.sqlite\n.wikiwiz/*.sqlite-shm\n.wikiwiz/*.sqlite-wal\n");
  }
  for (const [relativePath, contents] of Object.entries(options.files ?? {})) {
    writeRepoFile(dir, relativePath, contents);
  }
  const commitSha = commitRepo(dir, "fixture seed");
  return { dir, commitSha };
}

const MANIFEST_YAML = [
  "# Throwaway WOS-12 CLI fixture",
  "schema_version: 0.1.0",
  "workspace:",
  "  id: cli-fixture",
  "  name: CLI Fixture Workspace",
  "  role: product-workspace",
  "  nodes_dir: wiki",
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

interface NodeMarkdownOptions {
  readonly id: string;
  readonly title?: string;
  readonly body?: string;
  readonly type?: string;
  readonly status?: string;
  readonly links?: Readonly<Record<string, readonly string[]>>;
}

function nodeMarkdown(options: NodeMarkdownOptions): string {
  const lines = [
    "---",
    `id: ${options.id}`,
    `type: ${options.type ?? "decision"}`,
    `status: ${options.status ?? "active-truth"}`,
    "owners: [john]",
    "scopes:",
    "  - domain:test",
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
    `# ${options.title ?? options.id}`,
    "",
    options.body ?? "Fixture decision body.",
    "",
  ];
  return lines.join("\n");
}

function sqliteFiles(dir: string): readonly string[] {
  const wikiwizDir = path.join(dir, ".wikiwiz");
  if (!fs.existsSync(wikiwizDir)) {
    return [];
  }
  return fs
    .readdirSync(wikiwizDir)
    .filter((entry) => entry.endsWith(".sqlite"))
    .sort();
}

/* -------------------------------------------------------------------------------------------- */
/* wikiwiz verify — dogfooded graph                                                              */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz verify — dogfooded wiki/ graph", { skip: DOGFOOD_ROOT === null ? "private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)" : false }, () => {
  const dogfoodCwd = DOGFOOD_ROOT ?? REPO_ROOT;

  it("verifies the current working tree and exits 0 with human-readable output", () => {
    const result = runCli(["verify", "--worktree"], { cwd: dogfoodCwd });
    assertStatus(result, 0, "verify --worktree");
    assert.match(result.stdout, /^wikiwiz verify: OK/);
    assert.match(result.stdout, /via worktree/);
    assert.match(result.stdout, /workspace "wikiwiz"/);
  });

  it("emits a schema-valid GraphVerificationReport under --json", () => {
    const result = runCli(["verify", "--worktree", "--json"], { cwd: dogfoodCwd });
    assertStatus(result, 0, "verify --worktree --json");
    const report = parseJson<GraphVerificationReport>(result, "verify --json");
    assert.equal(report.ok, true);
    assert.equal(report.workspaceId, "wikiwiz");
    assert.equal(report.sourceRef, "worktree");
    assert.equal(report.commitSha, null);
    assert.equal(typeof report.nodeCount, "number");
    assert.ok(report.nodeCount > 0, "expected at least one dogfooded node");
    assert.equal(typeof report.inheritedNodeCount, "number");
    assert.equal(typeof report.typedEdgeCount, "number");
    assert.equal(typeof report.wikilinkCount, "number");
    assert.equal(typeof report.durationMs, "number");
    assert.ok(report.durationMs >= 0);
    assert.ok(Array.isArray(report.diagnostics));
  });

  it("reads refs/heads/main by default with a real commit sha", () => {
    const result = runCli(["verify", "--json"], { cwd: dogfoodCwd });
    assertStatus(result, 0, "verify --json (default ref)");
    const report = parseJson<GraphVerificationReport>(result, "verify --json (default ref)");
    assert.equal(report.ok, true);
    assert.equal(report.sourceRef, "refs/heads/main");
    assert.match(report.commitSha ?? "", /^[0-9a-f]{40}$/);
  });

  it("honors an explicit --ref override", () => {
    const result = runCli(["verify", "--ref", "refs/heads/main", "--json"], { cwd: dogfoodCwd });
    assertStatus(result, 0, "verify --ref refs/heads/main");
    const report = parseJson<GraphVerificationReport>(result, "verify --ref");
    assert.equal(report.sourceRef, "refs/heads/main");
  });

  it("completes sub-second against the dogfooded graph (< 1000 ms wall clock)", () => {
    const result = runCli(["verify", "--worktree"], { cwd: dogfoodCwd });
    assertStatus(result, 0, "verify --worktree latency run");
    assert.ok(
      result.durationMs < SUB_SECOND_LATENCY_MS,
      `verify --worktree took ${result.durationMs.toFixed(1)}ms (>= ${SUB_SECOND_LATENCY_MS}ms budget)`,
    );
  });

  it("does not write any SQLite sidecar while verifying", () => {
    const before = sqliteFiles(dogfoodCwd);
    const result = runCli(["verify", "--worktree"], { cwd: dogfoodCwd });
    assertStatus(result, 0, "verify --worktree sidecar check");
    assert.deepEqual(sqliteFiles(dogfoodCwd), before, "verify must not create or mutate sidecars");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* wikiwiz verify — D001 isolation and diagnostics                                               */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz verify — refs/heads/main vs --worktree isolation", () => {
  it("reads committed truth for --ref while --worktree sees uncommitted drift", (t) => {
    const { dir } = seedRepo(t, {
      files: {
        "wiki/decisions/spec-a.md": nodeMarkdown({ id: "spec-a", title: "A" }),
      },
    });

    // Drift the working tree to reference a missing node WITHOUT committing.
    writeRepoFile(
      dir,
      "wiki/decisions/spec-a.md",
      nodeMarkdown({ id: "spec-a", title: "A", links: { "derives-from": ["missing-node"] } }),
    );

    const worktree = runCli(["verify", "--worktree", "--json"], { cwd: dir });
    assertStatus(worktree, 1, "verify --worktree on drifted tree");
    const worktreeReport = parseJson<GraphVerificationReport>(worktree, "drifted worktree report");
    assert.equal(worktreeReport.ok, false);
    assert.equal(worktreeReport.sourceRef, "worktree");
    assert.ok(
      worktreeReport.diagnostics.some(
        (diagnostic) => diagnostic.code === "BROKEN_TYPED_LINK" && diagnostic.severity === "error",
      ),
      `expected BROKEN_TYPED_LINK error, got ${JSON.stringify(worktreeReport.diagnostics)}`,
    );

    const canonical = runCli(["verify", "--json"], { cwd: dir });
    assertStatus(canonical, 0, "verify --ref on committed truth");
    const canonicalReport = parseJson<GraphVerificationReport>(canonical, "canonical report");
    assert.equal(canonicalReport.ok, true, "committed graph must not see working-tree drift");
    assert.equal(canonicalReport.sourceRef, "refs/heads/main");
    assert.match(canonicalReport.commitSha ?? "", /^[0-9a-f]{40}$/);

    // Verifying must never bootstrap derived sidecars in either mode.
    assert.deepEqual(sqliteFiles(dir), [], "verify must not write sidecars");
  });

  it("exits 1 with error diagnostics and prints them for humans", (t) => {
    const { dir } = seedRepo(t, {
      files: {
        "wiki/decisions/broken.md": nodeMarkdown({
          id: "broken",
          links: { constrains: ["does-not-exist"] },
        }),
      },
    });
    const result = runCli(["verify", "--worktree"], { cwd: dir });
    assertStatus(result, 1, "verify human output for broken graph");
    assert.match(result.stdout, /^wikiwiz verify: FAILED/);
    assert.match(result.stdout, /BROKEN_TYPED_LINK/);
    assert.match(result.stdout, /error/);
  });

  it("exits 0 when only warning-severity diagnostics exist", (t) => {
    const { dir } = seedRepo(t, {
      files: {
        "wiki/decisions/newer.md": nodeMarkdown({
          id: "newer",
          links: { supersedes: ["older"] },
        }),
        "wiki/decisions/older.md": nodeMarkdown({ id: "older", status: "active-truth" }),
      },
    });
    const result = runCli(["verify", "--worktree", "--json"], { cwd: dir });
    assertStatus(result, 0, "verify with warning-only diagnostics");
    const report = parseJson<GraphVerificationReport>(result, "warning-only report");
    assert.equal(report.ok, true);
    assert.ok(report.diagnostics.length > 0);
    assert.ok(report.diagnostics.every((diagnostic) => diagnostic.severity === "warning"));
    assert.ok(report.diagnostics.some((diagnostic) => diagnostic.code === "UNMARKED_SUPERSEDED_TARGET"));
  });

  it("returns a failed report (exit 1) for an unknown Git ref", () => {
    const result = runCli(["verify", "--ref", "refs/heads/definitely-not-a-branch", "--json"]);
    assertStatus(result, 1, "verify unknown ref");
    const report = parseJson<GraphVerificationReport>(result, "unknown ref report");
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some((diagnostic) => diagnostic.severity === "error"));
  });
});

/* -------------------------------------------------------------------------------------------- */
/* wikiwiz index                                                                                 */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz index — derived index + operational sidecars", () => {
  it("rebuilds index.sqlite and bootstraps staging + telemetry", (t) => {
    const { dir, commitSha } = seedRepo(t, {
      files: {
        "wiki/decisions/one.md": nodeMarkdown({ id: "one" }),
        "wiki/decisions/two.md": nodeMarkdown({ id: "two", links: { "derives-from": ["one"] } }),
      },
    });
    const result = runCli(["index", "--json"], { cwd: dir });
    assertStatus(result, 0, "index --json");
    const summary = parseJson<IndexRebuildSummary>(result, "index --json");
    assert.equal(summary.workspaceId, "cli-fixture");
    assert.equal(summary.sourceRef, "refs/heads/main");
    assert.equal(summary.commitSha, commitSha);
    assert.equal(summary.totalNodes, 2);
    assert.equal(summary.inheritedNodes, 0);
    assert.equal(summary.computedDigests, 2);
    assert.equal(summary.reusedDigests, 0);
    assert.equal(summary.edgeCount, 1);
    assert.equal(typeof summary.durationMs, "number");
    assert.deepEqual(sqliteFiles(dir), ["index.sqlite", "staging.sqlite", "telemetry.sqlite"]);
    assert.equal(git(dir, ["status", "--porcelain"]), "", "index must leave the tree clean");
  });

  it("reuses content-addressed digests on a second rebuild", (t) => {
    const { dir } = seedRepo(t, {
      files: { "wiki/decisions/one.md": nodeMarkdown({ id: "one" }) },
    });
    const first = parseJson<IndexRebuildSummary>(
      runCli(["index", "--json"], { cwd: dir }),
      "first index",
    );
    assert.equal(first.computedDigests, 1);
    assert.equal(first.reusedDigests, 0);

    const secondResult = runCli(["index", "--json"], { cwd: dir });
    assertStatus(secondResult, 0, "second index --json");
    const second = parseJson<IndexRebuildSummary>(secondResult, "second index");
    assert.equal(second.computedDigests, 0);
    assert.equal(second.reusedDigests, 1);
  });

  it("indexes the worktree snapshot under --worktree", (t) => {
    const { dir } = seedRepo(t, {
      files: { "wiki/decisions/one.md": nodeMarkdown({ id: "one" }) },
    });
    writeRepoFile(dir, "wiki/decisions/two.md", nodeMarkdown({ id: "two" }));
    const result = runCli(["index", "--worktree", "--json"], { cwd: dir });
    assertStatus(result, 0, "index --worktree");
    const summary = parseJson<IndexRebuildSummary>(result, "index worktree summary");
    assert.equal(summary.sourceRef, "worktree");
    assert.equal(summary.commitSha, null);
    assert.equal(summary.totalNodes, 2);
  });

  it("prints a human-readable summary by default", (t) => {
    const { dir } = seedRepo(t, {
      files: { "wiki/decisions/one.md": nodeMarkdown({ id: "one" }) },
    });
    const result = runCli(["index"], { cwd: dir });
    assertStatus(result, 0, "index human output");
    assert.match(result.stdout, /^wikiwiz index: rebuilt/);
    assert.match(result.stdout, /1 node/);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* wikiwiz compile                                                                               */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz compile — deterministic ContextPack", () => {
  const compileFixture = (t: TestContext): string => {
    const { dir } = seedRepo(t, {
      files: {
        "wiki/decisions/ad-sizing.md": nodeMarkdown({
          id: "ad-sizing",
          title: "Ad Sizing Decision",
          body: "Ad banners are 244pt tall. This is the canonical sizing decision.",
          links: { "derives-from": ["ad-spec"] },
        }),
        "wiki/specs/ad-spec.md": nodeMarkdown({
          id: "ad-spec",
          title: "Ad Rendering Spec",
          type: "spec",
          body: "Spec: ads render at 244pt with 12pt gutters.",
        }),
      },
    });
    return dir;
  };

  it("compiles a ContextPack and emits full JSON under --json", (t) => {
    const dir = compileFixture(t);
    const result = runCli(["compile", "--scope", "domain:test", "--json"], { cwd: dir });
    assertStatus(result, 0, "compile --json");
    const pack = parseJson<ContextPack>(result, "compile --json");
    assert.equal(pack.packVersion, "1.0");
    assert.equal(pack.workspaceId, "cli-fixture");
    assert.equal(pack.sourceRef, "refs/heads/main");
    assert.match(pack.commitSha ?? "", /^[0-9a-f]{40}$/);
    assert.equal(pack.audiencePosture, "builder");
    assert.deepEqual(pack.requestedScopes, ["domain:test"]);
    assert.equal(pack.budget.tokenEstimatorId, "utf8-byte-ceil4-v1");
    assert.equal(pack.budget.tokenBudget, 6000);
    assert.ok(pack.entries.length > 0, "expected at least one packed entry");
    assert.equal(typeof pack.renderedMarkdown, "string");
    assert.ok(pack.renderedMarkdown.length > 0);
    assert.ok(Array.isArray(pack.sections));
    assert.ok(Array.isArray(pack.tombstones));
    assert.ok(Array.isArray(pack.workspaceMap));
    assert.equal(pack.diagnostics.contextMiss, false);
  });

  it("prints only renderedMarkdown without --json", (t) => {
    const dir = compileFixture(t);
    const jsonResult = runCli(["compile", "--scope", "domain:test", "--json"], { cwd: dir });
    assertStatus(jsonResult, 0, "compile --json reference run");
    const pack = parseJson<ContextPack>(jsonResult, "compile reference pack");

    const humanResult = runCli(["compile", "--scope", "domain:test"], { cwd: dir });
    assertStatus(humanResult, 0, "compile human output");
    assert.equal(humanResult.stdout.trimEnd(), pack.renderedMarkdown.trimEnd());
    assert.doesNotMatch(humanResult.stdout, /^wikiwiz compile:/);
  });

  it("honors --posture, --budget, --query and repeated --scope", (t) => {
    const dir = compileFixture(t);
    const result = runCli(
      [
        "compile",
        "--scope",
        "domain:test",
        "--scope",
        "path:wiki/**",
        "--posture",
        "external-claims",
        "--budget",
        "250",
        "--query",
        "ad banner sizing",
        "--json",
      ],
      { cwd: dir },
    );
    assertStatus(result, 0, "compile with full flags");
    const pack = parseJson<ContextPack>(result, "compile full-flags pack");
    assert.equal(pack.audiencePosture, "external-claims");
    assert.equal(pack.budget.tokenBudget, 250);
    assert.deepEqual(pack.requestedScopes, ["domain:test", "path:wiki/**"]);
  });

  it("writes no telemetry with --no-telemetry and keeps the tree clean", (t) => {
    const dir = compileFixture(t);
    const result = runCli(["compile", "--scope", "domain:test", "--no-telemetry"], { cwd: dir });
    assertStatus(result, 0, "compile --no-telemetry");
    assert.equal(fs.existsSync(path.join(dir, ".wikiwiz", "telemetry.sqlite")), false);
    assert.equal(fs.existsSync(path.join(dir, ".wikiwiz", "index.sqlite")), true);
    assert.equal(git(dir, ["status", "--porcelain"]), "", "compile must leave the tree clean");
  });

  it("records telemetry by default", (t) => {
    const dir = compileFixture(t);
    const result = runCli(["compile", "--scope", "domain:test"], { cwd: dir });
    assertStatus(result, 0, "compile default telemetry");
    assert.equal(fs.existsSync(path.join(dir, ".wikiwiz", "telemetry.sqlite")), true);
    assert.equal(git(dir, ["status", "--porcelain"]), "", "compile must leave the tree clean");
  });

  it("compiles committed truth under --ref despite uncommitted worktree drift", (t) => {
    const dir = compileFixture(t);
    const committed = runCli(["compile", "--scope", "domain:test", "--json"], { cwd: dir });
    assertStatus(committed, 0, "compile committed truth");
    const committedPack = parseJson<ContextPack>(committed, "committed pack");
    assert.match(committedPack.renderedMarkdown, /canonical sizing decision/);

    // Drift the working tree body WITHOUT committing: compile resolves `refs/heads/main`.
    writeRepoFile(
      dir,
      "wiki/decisions/ad-sizing.md",
      nodeMarkdown({
        id: "ad-sizing",
        title: "Ad Sizing Decision",
        body: "DRIFTED worktree-only body that must never leak into canonical context.",
        links: { "derives-from": ["ad-spec"] },
      }),
    );
    const canonical = runCli(["compile", "--scope", "domain:test", "--json"], { cwd: dir });
    assertStatus(canonical, 0, "compile committed truth after drift");
    const canonicalPack = parseJson<ContextPack>(canonical, "canonical pack after drift");
    assert.equal(canonicalPack.commitSha, committedPack.commitSha);
    assert.match(canonicalPack.renderedMarkdown, /canonical sizing decision/);
    assert.doesNotMatch(canonicalPack.renderedMarkdown, /DRIFTED worktree-only body/);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Invalid arguments (exit 2) and runtime failures (exit 1)                                      */
/* -------------------------------------------------------------------------------------------- */

describe("wikiwiz — invalid CLI arguments exit 2", () => {
  const cases: readonly (readonly string[])[] = [
    [],
    ["bogus-command"],
    ["verify", "--not-a-flag"],
    ["verify", "--ref", "refs/heads/main", "--worktree"],
    ["verify", "stray-positional"],
    ["verify", "--workspace", ""],
    ["index", "--worktree", "--ref", "main"],
    ["compile"],
    ["compile", "--scope", "not-a-selector"],
    ["compile", "--scope", "unknown-namespace:value"],
    ["compile", "--scope", "domain:test", "--posture", "nonsense"],
    ["compile", "--scope", "domain:test", "--budget", "abc"],
    ["compile", "--scope", "domain:test", "--budget=-5"],
    ["compile", "--scope", "domain:test", "--worktree"],
  ];

  for (const args of cases) {
    it(`exits 2 for: wikiwiz ${args.map((arg) => (arg.length === 0 ? '""' : arg)).join(" ")}`, () => {
      const result = runCli(args);
      assertStatus(result, 2, `wikiwiz ${args.join(" ")}`);
      assert.ok(result.stderr.length > 0, "invalid arguments must explain themselves on stderr");
    });
  }
});

describe("wikiwiz — help & version exit 0", () => {
  for (const args of [["help"], ["--help"], ["-h"], ["verify", "--help"], ["index", "-h"], ["compile", "--help"]]) {
    it(`prints usage for: wikiwiz ${args.join(" ")}`, () => {
      const result = runCli(args);
      assertStatus(result, 0, `wikiwiz ${args.join(" ")}`);
      assert.match(result.stdout, /Usage: wikiwiz/);
    });
  }

  it("prints D017 brand header, workspace rename|remove, and zero internal wizos-core-v1 in --help", () => {
    const result = runCli(["--help"]);
    assertStatus(result, 0, "wikiwiz --help");
    assert.ok(result.stdout.startsWith("WikiWiz by Wizmodget\n"), "--help must start with compound brand");
    assert.ok(result.stdout.includes("subcommands: add, list, rename, remove"), "workspace usage must list rename and remove");
    assert.equal(result.stdout.includes("wizos-core-v1"), false, "--help must not leak internal wizos-core-v1");
  });

  for (const flag of ["--version", "-v"]) {
    it(`prints branded version for: wikiwiz ${flag}`, () => {
      const pkg = JSON.parse(
        fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ) as { version: string };
      const result = runCli([flag]);
      assertStatus(result, 0, `wikiwiz ${flag}`);
      assert.equal(result.stdout.trim(), `WikiWiz by Wizmodget v${pkg.version}`);
    });
  }
});

describe("wikiwiz — runtime failures exit 1", () => {
  it("index exits 1 for a missing workspace", (t) => {
    const missing = path.join(makeTempRoot(t), "does-not-exist");
    const result = runCli(["index", "--workspace", missing, "--json"]);
    assertStatus(result, 1, "index missing workspace");
    assert.ok(result.stderr.length > 0);
  });

  it("compile exits 1 for a missing workspace", (t) => {
    const missing = path.join(makeTempRoot(t), "does-not-exist");
    const result = runCli(["compile", "--scope", "domain:test", "--workspace", missing, "--json"]);
    assertStatus(result, 1, "compile missing workspace");
    assert.ok(result.stderr.length > 0);
  });

  it("verify exits 1 with a failed report for a missing workspace", (t) => {
    const missing = path.join(makeTempRoot(t), "does-not-exist");
    const result = runCli(["verify", "--workspace", missing, "--json"]);
    assertStatus(result, 1, "verify missing workspace");
    const report = parseJson<GraphVerificationReport>(result, "missing workspace report");
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some((diagnostic) => diagnostic.severity === "error"));
  });
});
