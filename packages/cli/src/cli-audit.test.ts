/**
 * Independent, adversarial audit suite for the `@wikiwiz/cli` executable (`WOS-12`).
 *
 * This suite is intentionally BLACK BOX: it never imports `@wikiwiz/core` or the CLI's
 * own modules. Every assertion runs the built executable
 * (`packages/cli/dist/index.js`) in a child process exactly the way `Scripts/verify.sh`,
 * CI, and users invoke it, and observes only (a) the process exit code, (b) stdout, and
 * (c) stderr / filesystem / Git side effects.
 *
 * Locked spec encoded here (WOS-12 acceptance criteria):
 * - executable: `node packages/cli/dist/index.js <command> [flags]`, `#!/usr/bin/env node`,
 *   zero external CLI dependencies beyond the `@wikiwiz/core` workspace package.
 * - `verify [--ref <ref> | --worktree] [--workspace <dir>] [--json]`:
 *   human summary line beginning `wikiwiz verify:` + one line per diagnostic;
 *   `--json` = full `GraphVerificationReport`; exit 0 when `ok`, 1 when an
 *   error-severity diagnostic exists, 2 for invalid CLI arguments.
 * - `index [--ref <ref> | --worktree] [--workspace <dir>] [--json]`:
 *   full `IndexRebuildSummary` JSON, creates the three `.wikiwiz/*.sqlite` sidecars.
 * - `compile --scope <ns:pattern> [--scope ...] [--posture ...] [--budget ...]
 *   [--query ...] [--ref ...] [--workspace ...] [--no-telemetry] [--json]`:
 *   full `ContextPack` JSON, else ONLY `renderedMarkdown`; ensures `index.sqlite`
 *   is current; `--no-telemetry` must not create `telemetry.sqlite` and must leave
 *   `git status --porcelain` clean.
 * - global: `--workspace` defaults to `process.cwd()`; `--ref`/`--worktree` are
 *   mutually exclusive per command; `-h`/`--help` exits 0; invalid args exit 2;
 *   runtime failures (missing manifest, non-Git workspace, unreadable workspace,
 *   unresolvable ref) exit 1; errors on stderr; `--json` is exactly one JSON
 *   document on stdout.
 * - `D001` isolation: canonical reads resolve `refs/heads/main` (immune to
 *   uncommitted working-tree drift); `--worktree` deliberately reads the drift.
 * - `verify` must never create sidecars or other files.
 * - sub-second `verify --worktree` (< 1000 ms) against WikiWiz's own dogfooded graph.
 *
 * Fixtures are throwaway offline Git repositories under the OS temp dir, matching the
 * fixture style used by `packages/core/src/git/vault-reader.test.ts` (the core test
 * helpers are not public, so the minimal manifest/node/YAML helpers are inlined here).
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

/** Built executable under test (`dist/cli-audit.test.js` -> sibling `dist/index.js`). */
const CLI_ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.js");
const CLI_PACKAGE_ROOT = path.dirname(path.dirname(CLI_ENTRY));

/** Locked JSON shapes (`GraphVerificationReport` / `IndexRebuildSummary` / `ContextPack`). */
const GRAPH_REPORT_KEYS = [
  "ok",
  "workspaceId",
  "sourceRef",
  "commitSha",
  "nodeCount",
  "inheritedNodeCount",
  "typedEdgeCount",
  "wikilinkCount",
  "durationMs",
  "diagnostics",
] as const;

const INDEX_SUMMARY_KEYS = [
  "workspaceId",
  "sourceRef",
  "commitSha",
  "totalNodes",
  "inheritedNodes",
  "reusedDigests",
  "computedDigests",
  "edgeCount",
  "wikilinkCount",
  // `D012` / `WOS-78` / `WOS-81`: the snapshot-digest skip gate.
  "skippedUnchanged",
  "snapshotDigest",
  "durationMs",
] as const;

const CONTEXT_PACK_REQUIRED_KEYS = [
  "packVersion",
  "workspaceId",
  "sourceRef",
  "commitSha",
  "audiencePosture",
  "requestedScopes",
  "tombstones",
  "entries",
  "workspaceMap",
  "sections",
  "renderedMarkdown",
  "budget",
  "diagnostics",
] as const;

const DIAGNOSTIC_ALLOWED_KEYS = [
  "code",
  "severity",
  "message",
  "relativePath",
  "nodeId",
  "line",
] as const;

const SIDECAR_FILENAMES = ["index.sqlite", "staging.sqlite", "telemetry.sqlite"] as const;

const OID_PATTERN = /^[0-9a-f]{40}$/;

type JsonObject = Record<string, unknown>;

/* -------------------------------------------------------------------------------------------- */
/* Child-process harness                                                                        */
/* -------------------------------------------------------------------------------------------- */

interface CliRun {
  readonly args: readonly string[];
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface CliRunOptions {
  readonly cwd?: string;
}

/** Runs the built CLI exactly as a user would: `node dist/index.js <args...>`. */
function runCli(args: readonly string[], options: CliRunOptions = {}): CliRun {
  assert.ok(
    fs.existsSync(CLI_ENTRY),
    `CLI entrypoint is missing: ${CLI_ENTRY} (build @wikiwiz/cli before running this audit)`,
  );
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd: options.cwd ?? process.cwd(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  if (result.error !== undefined) {
    assert.fail(`failed to spawn the CLI for [${args.join(" ")}]: ${result.error.message}`);
  }
  return {
    args,
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function clampText(text: string, limit = 4000): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n... [${text.length - limit} chars truncated]`;
}

function indentBlock(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") {
    return "    <empty>";
  }
  return clampText(trimmed)
    .split(/\r?\n/)
    .map((line) => `    ${line}`)
    .join("\n");
}

/** Full diagnostic context for assertion messages (command, exit, both streams). */
function describeRun(run: CliRun): string {
  const exit =
    run.status === null ? `null (signal ${run.signal === null ? "unknown" : run.signal})` : String(run.status);
  return [
    `command: ${JSON.stringify(process.execPath)} ${CLI_ENTRY} ${run.args.join(" ")}`,
    `exit: ${exit}`,
    `stdout:\n${indentBlock(run.stdout)}`,
    `stderr:\n${indentBlock(run.stderr)}`,
  ].join("\n");
}

function expectExit(run: CliRun, expected: number): void {
  assert.equal(run.status, expected, `expected exit code ${expected}\n${describeRun(run)}`);
}

/** Asserts stdout is exactly one JSON object document and returns it. */
function parseJsonObject(run: CliRun, context: string): JsonObject {
  const text = run.stdout.trim();
  assert.notEqual(text, "", `${context}: expected one JSON document on stdout, got empty stdout\n${describeRun(run)}`);
  let parsed: unknown = undefined;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    assert.fail(`${context}: stdout must be exactly one JSON document (${reason})\n${describeRun(run)}`);
  }
  assert.ok(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
    `${context}: expected a JSON object on stdout, got ${typeof parsed}\n${describeRun(run)}`,
  );
  return parsed as JsonObject;
}

function assertExactKeys(value: JsonObject, expectedKeys: readonly string[], context: string): void {
  assert.deepEqual(
    Object.keys(value).sort(),
    [...expectedKeys].sort(),
    `${context}: unexpected/incorrect JSON key set\nobserved document:\n${indentBlock(JSON.stringify(value, null, 2))}`,
  );
}

function assertHasKeys(value: JsonObject, requiredKeys: readonly string[], context: string): void {
  for (const key of requiredKeys) {
    assert.ok(
      Object.hasOwn(value, key),
      `${context}: missing required JSON key "${key}" (observed: ${Object.keys(value).sort().join(", ")})`,
    );
  }
}

function jsonNumber(value: JsonObject, key: string, context: string): number {
  const raw = value[key];
  assert.equal(typeof raw, "number", `${context}.${key}: expected a number, got ${JSON.stringify(raw)}`);
  return raw as number;
}

function jsonString(value: JsonObject, key: string, context: string): string {
  const raw = value[key];
  assert.equal(typeof raw, "string", `${context}.${key}: expected a string, got ${JSON.stringify(raw)}`);
  return raw as string;
}

function jsonBoolean(value: JsonObject, key: string, context: string): boolean {
  const raw = value[key];
  assert.equal(typeof raw, "boolean", `${context}.${key}: expected a boolean, got ${JSON.stringify(raw)}`);
  return raw as boolean;
}

function jsonArray(value: JsonObject, key: string, context: string): readonly unknown[] {
  const raw = value[key];
  assert.ok(
    Array.isArray(raw),
    `${context}.${key}: expected an array, got ${JSON.stringify(raw)}`,
  );
  return raw as readonly unknown[];
}

function jsonObjectField(value: JsonObject, key: string, context: string): JsonObject {
  const raw = value[key];
  assert.ok(
    typeof raw === "object" && raw !== null && !Array.isArray(raw),
    `${context}.${key}: expected an object, got ${JSON.stringify(raw)}`,
  );
  return raw as JsonObject;
}

/** Validates one `NodeDiagnostic`: required code/severity/message + allowed optional fields only. */
function assertDiagnosticShape(diagnostic: unknown, context: string): JsonObject {
  assert.ok(
    typeof diagnostic === "object" && diagnostic !== null && !Array.isArray(diagnostic),
    `${context}: diagnostic must be a JSON object, got ${JSON.stringify(diagnostic)}`,
  );
  const value = diagnostic as JsonObject;
  for (const key of Object.keys(value)) {
    assert.ok(
      (DIAGNOSTIC_ALLOWED_KEYS as readonly string[]).includes(key),
      `${context}: unexpected diagnostic key "${key}" (allowed: ${DIAGNOSTIC_ALLOWED_KEYS.join(", ")})`,
    );
  }
  jsonString(value, "code", context);
  const severity = jsonString(value, "severity", context);
  assert.ok(
    severity === "error" || severity === "warning",
    `${context}.severity: expected "error" | "warning", got ${JSON.stringify(severity)}`,
  );
  jsonString(value, "message", context);
  if (Object.hasOwn(value, "relativePath")) {
    jsonString(value, "relativePath", context);
  }
  if (Object.hasOwn(value, "nodeId")) {
    jsonString(value, "nodeId", context);
  }
  if (Object.hasOwn(value, "line")) {
    jsonNumber(value, "line", context);
  }
  return value;
}

function diagnosticsOf(report: JsonObject, context: string): readonly JsonObject[] {
  return jsonArray(report, "diagnostics", context).map((diagnostic, index) =>
    assertDiagnosticShape(diagnostic, `${context}.diagnostics[${index}]`),
  );
}

function nonEmptyLines(text: string): readonly string[] {
  return text.split(/\r?\n/).filter((line) => line.trim() !== "");
}

/* -------------------------------------------------------------------------------------------- */
/* Offline Git fixtures                                                                         */
/* -------------------------------------------------------------------------------------------- */

function makeTempRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wos12-cli-audit-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function initRepo(dir: string): void {
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
}

function writeRepoFile(dir: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

/** Offline commit (inline identity, no GPG signing, no network). Returns the full commit SHA. */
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

/** Minimal valid `wizos-core-v1` workspace manifest (mirrors the core vault-reader fixtures). */
function manifestYaml(workspaceId = "fixture-ws"): string {
  return [
    "# Fixture manifest",
    "schema_version: 0.1.0",
    "workspace:",
    `  id: ${workspaceId}`,
    "  name: Fixture Workspace",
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
}

interface NodeMarkdownSpec {
  readonly id: string;
  readonly title?: string;
  readonly body: string;
  readonly type?: string;
  readonly status?: string;
  readonly owners?: readonly string[];
  readonly delivery?: string;
  readonly scopes?: readonly string[];
  readonly links?: Readonly<Record<string, readonly string[]>>;
}

/** Minimal valid `wizos-core-v1` node frontmatter + prose body (mirrors core fixtures). */
function nodeMarkdown(spec: NodeMarkdownSpec): string {
  const owners = spec.owners ?? ["john"];
  const scopes = spec.scopes ?? ["domain:test"];
  const lines = [
    "---",
    `id: ${spec.id}`,
    `type: ${spec.type ?? "decision"}`,
    `status: ${spec.status ?? "active-truth"}`,
    `owners: [${owners.join(", ")}]`,
    "scopes:",
    ...scopes.map((scope) => `  - ${scope}`),
  ];
  if (spec.delivery !== undefined) {
    lines.push(`delivery: ${spec.delivery}`);
  }
  if (spec.links !== undefined) {
    lines.push("links:");
    for (const [verb, targets] of Object.entries(spec.links)) {
      lines.push(`  ${verb}:`);
      for (const target of targets) {
        lines.push(`    - ${target}`);
      }
    }
  }
  lines.push("---", "", `# ${spec.title ?? spec.id}`, "", spec.body, "");
  return lines.join("\n");
}

/** Gitignore mirroring the real repo's disposable-sidecar boundary (`D001`). */
const FIXTURE_GITIGNORE = [
  ".wikiwiz/*.sqlite",
  ".wikiwiz/*.sqlite-shm",
  ".wikiwiz/*.sqlite-wal",
  ".wikiwiz/cache/",
  ".wikiwiz/staging/",
  "node_modules/",
  "dist/",
  "",
].join("\n");

/**
 * Valid two-node graph: `alpha` (typed `derives-from` edge + one prose wikilink) and `beta`.
 * Expected verify/index counters: 2 nodes, 0 inherited, 1 typed edge, 1 wikilink, 0 diagnostics.
 */
const VALID_NODES: Readonly<Record<string, string>> = {
  "wiki/decisions/alpha.md": nodeMarkdown({
    id: "alpha",
    title: "Alpha Decision",
    body: "Alpha governs the test domain and references [[beta]].",
    scopes: ["domain:test", "path:wiki/**"],
    links: { "derives-from": ["beta"] },
  }),
  "wiki/decisions/beta.md": nodeMarkdown({
    id: "beta",
    title: "Beta Decision",
    body: "Beta is the baseline decision.",
    scopes: ["domain:test", "path:wiki/**"],
  }),
};

/** Same graph with two graph-level errors: a broken typed link and a broken prose wikilink. */
const INVALID_NODES: Readonly<Record<string, string>> = {
  "wiki/decisions/alpha.md": nodeMarkdown({
    id: "alpha",
    title: "Alpha Decision",
    body: "Alpha references the missing node [[missing-node]].",
    scopes: ["domain:test", "path:wiki/**"],
    links: { "derives-from": ["missing-node"] },
  }),
  "wiki/decisions/beta.md": nodeMarkdown({
    id: "beta",
    title: "Beta Decision",
    body: "Beta is the baseline decision.",
    scopes: ["domain:test", "path:wiki/**"],
  }),
};

/** Valid graph that carries exactly one warning (unmarked superseded target), so `ok === true`. */
const WARNING_NODES: Readonly<Record<string, string>> = {
  ...VALID_NODES,
  "wiki/decisions/gamma.md": nodeMarkdown({
    id: "gamma",
    title: "Gamma Decision",
    body: "Gamma supersedes beta without completing the lifecycle transition.",
    scopes: ["domain:test", "path:wiki/**"],
    links: { supersedes: ["beta"] },
  }),
};

interface SeedRepoOptions {
  readonly workspaceId?: string;
  readonly nodes?: Readonly<Record<string, string>>;
  readonly manifest?: boolean;
  readonly gitignore?: boolean;
}

interface SeededRepo {
  readonly dir: string;
  readonly commitSha: string;
}

/** Creates a committed throwaway repository (offline; nothing leaves the OS temp dir). */
function seedRepo(t: TestContext, options: SeedRepoOptions = {}): SeededRepo {
  const dir = makeTempRoot(t);
  initRepo(dir);
  if (options.manifest !== false) {
    writeRepoFile(dir, ".wikiwiz/config.yaml", manifestYaml(options.workspaceId ?? "fixture-ws"));
  }
  if (options.gitignore !== false) {
    writeRepoFile(dir, ".gitignore", FIXTURE_GITIGNORE);
  }
  for (const [relativePath, contents] of Object.entries(options.nodes ?? VALID_NODES)) {
    writeRepoFile(dir, relativePath, contents);
  }
  const commitSha = commitRepo(dir, "fixture seed");
  return { dir, commitSha };
}

function sidecarPath(workspaceRoot: string, sidecar: (typeof SIDECAR_FILENAMES)[number]): string {
  return path.join(workspaceRoot, ".wikiwiz", sidecar);
}

/** SQLite files physically present in `<root>/.wikiwiz` (sorted). */
function listSqliteFiles(workspaceRoot: string): readonly string[] {
  const sidecarDir = path.join(workspaceRoot, ".wikiwiz");
  if (!fs.existsSync(sidecarDir)) {
    return [];
  }
  return fs
    .readdirSync(sidecarDir)
    .filter((name) => name.endsWith(".sqlite"))
    .sort();
}

function assertSqliteFile(filePath: string, context: string): void {
  assert.ok(fs.existsSync(filePath), `${context}: expected sidecar file to exist at ${filePath}`);
  const header = fs.readFileSync(filePath).subarray(0, 16).toString("latin1");
  assert.equal(header, "SQLite format 3\u0000", `${context}: ${filePath} is not a SQLite database`);
}

/** Locates the WikiWiz checkout root by walking up from the built test file. */
function findRepoRoot(): string {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (
      fs.existsSync(path.join(directory, ".wikiwiz", "config.yaml")) ||
      fs.existsSync(path.join(directory, "pnpm-workspace.yaml"))
    ) {
      return directory;
    }
    const parent = path.dirname(directory);
    assert.notEqual(parent, directory, "could not locate the WikiWiz repository root from the CLI dist directory");
    directory = parent;
  }
}

/* -------------------------------------------------------------------------------------------- */
/* Packaging & dependency contract                                                              */
/* -------------------------------------------------------------------------------------------- */

describe("packaging contract", () => {
  it("ships an executable #!/usr/bin/env node shebang in dist/index.js", () => {
    assert.ok(fs.existsSync(CLI_ENTRY), `missing CLI entrypoint ${CLI_ENTRY}`);
    const firstLine = fs.readFileSync(CLI_ENTRY, "utf8").split(/\r?\n/)[0];
    assert.equal(firstLine, "#!/usr/bin/env node", "dist/index.js must start with the node shebang");
  });

  it("declares the locked node:test script and zero external runtime dependencies", () => {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(CLI_PACKAGE_ROOT, "package.json"), "utf8"),
    ) as {
      readonly scripts?: Readonly<Record<string, string>>;
      readonly dependencies?: Readonly<Record<string, string>>;
    };
    const testScript = packageJson.scripts?.test ?? "";
    assert.ok(
      testScript.includes("node --test"),
      `packages/cli must expose a node:test script, got ${JSON.stringify(testScript)}`,
    );
    assert.ok(
      testScript.includes("dist/**/*.test.js"),
      `packages/cli test script must run compiled dist tests, got ${JSON.stringify(testScript)}`,
    );
    const allowedWorkspaceDeps = new Set(["@wikiwiz/core", "@wikiwiz/runtime", "@wikiwiz/mcp"]);
    for (const [name, version] of Object.entries(packageJson.dependencies ?? {})) {
      assert.ok(
        allowedWorkspaceDeps.has(name),
        `unexpected external CLI dependency "${name}"; @wikiwiz/cli must depend only on zero-dep @wikiwiz/* workspace packages`,
      );
      assert.ok(
        version.startsWith("workspace:"),
        `CLI dependency "${name}" must resolve to the workspace package, got ${JSON.stringify(version)}`,
      );
    }
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Argument validation -> exit code 2                                                           */
/* -------------------------------------------------------------------------------------------- */

describe("argument validation (exit 2)", () => {
  it("rejects an unknown command with an error on stderr", () => {
    const run = runCli(["bogus-command"]);
    expectExit(run, 2);
    assert.notEqual(run.stderr.trim(), "", "invalid-argument errors must be reported on stderr");
  });

  it("rejects an unknown flag", () => {
    expectExit(runCli(["verify", "--definitely-not-a-flag"]), 2);
  });

  it("rejects --ref together with --worktree (mutually exclusive per command)", () => {
    expectExit(runCli(["verify", "--ref", "refs/heads/main", "--worktree"]), 2);
    expectExit(runCli(["index", "--ref", "refs/heads/main", "--worktree"]), 2);
  });

  it("rejects a missing flag value", () => {
    expectExit(runCli(["verify", "--ref"]), 2);
    expectExit(runCli(["compile", "--scope"]), 2);
  });

  it("rejects compile without the required --scope", () => {
    expectExit(runCli(["compile", "--json"]), 2);
  });

  it("rejects a bad --posture", () => {
    expectExit(runCli(["compile", "--scope", "domain:test", "--posture", "impostor"]), 2);
  });

  it("rejects a missing --worktree flag on compile (not in the locked flag set)", () => {
    // The locked compile signature accepts [--ref <git-ref>], --workspace, --json,
    // --posture, --budget, --query and --no-telemetry -- but not --worktree.
    expectExit(runCli(["compile", "--scope", "domain:test", "--worktree"]), 2);
  });

  for (const budget of ["abc", "1.5", "-5"]) {
    it(`rejects non-integer/negative --budget=${budget}`, () => {
      expectExit(runCli(["compile", "--scope", "domain:test", `--budget=${budget}`]), 2);
    });
  }

  for (const selector of ["bogus", "path:"]) {
    it(`rejects invalid --scope ${selector}`, () => {
      expectExit(runCli(["compile", `--scope=${selector}`]), 2);
    });
  }

  it("exits 0 for -h / --help", () => {
    for (const args of [["--help"], ["-h"], ["verify", "--help"]] as const) {
      const run = runCli(args);
      expectExit(run, 0);
      assert.notEqual(run.stdout.trim(), "", `help output must be printed for [${args.join(" ")}]`);
    }
  });
});

/* -------------------------------------------------------------------------------------------- */
/* verify                                                                                       */
/* -------------------------------------------------------------------------------------------- */

describe("verify — happy path, schemas, and exit codes", () => {
  it("human mode prints a `wikiwiz verify:` summary line and exits 0 for a valid graph", (t) => {
    const repo = seedRepo(t);
    const run = runCli(["verify", "--worktree", "--workspace", repo.dir]);
    expectExit(run, 0);
    assert.match(run.stdout, /^wikiwiz verify:/m, `expected a summary line beginning "wikiwiz verify:"\n${describeRun(run)}`);
    assert.equal(nonEmptyLines(run.stdout + run.stderr).length, 1, `a clean graph must print exactly the summary line\n${describeRun(run)}`);
  });

  it("--json prints exactly one full GraphVerificationReport document", (t) => {
    const repo = seedRepo(t);
    const run = runCli(["verify", "--worktree", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);
    const report = parseJsonObject(run, "verify --json");
    assertExactKeys(report, GRAPH_REPORT_KEYS, "verify --json");
    assert.equal(jsonBoolean(report, "ok", "verify --json"), true);
    assert.equal(jsonString(report, "workspaceId", "verify --json"), "fixture-ws");
    assert.equal(jsonString(report, "sourceRef", "verify --json"), "worktree");
    assert.equal(report.commitSha, null);
    assert.equal(jsonNumber(report, "nodeCount", "verify --json"), 2);
    assert.equal(jsonNumber(report, "inheritedNodeCount", "verify --json"), 0);
    assert.equal(jsonNumber(report, "typedEdgeCount", "verify --json"), 1);
    assert.equal(jsonNumber(report, "wikilinkCount", "verify --json"), 1);
    assert.ok(jsonNumber(report, "durationMs", "verify --json") >= 0);
    assert.deepEqual(diagnosticsOf(report, "verify --json"), []);
  });

  it("defaults to git-ref mode and resolves refs/heads/main provenance", (t) => {
    const repo = seedRepo(t);
    const run = runCli(["verify", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);
    const report = parseJsonObject(run, "verify --json (default ref)");
    assert.equal(jsonBoolean(report, "ok", "verify"), true);
    assert.equal(jsonString(report, "sourceRef", "verify"), "refs/heads/main");
    assert.match(jsonString(report, "commitSha", "verify"), OID_PATTERN);
    assert.equal(jsonString(report, "commitSha", "verify"), repo.commitSha);
    assert.equal(jsonNumber(report, "nodeCount", "verify"), 2);
  });

  it("honors an explicit --ref (branch and commit SHA) verbatim", (t) => {
    const repo = seedRepo(t);

    const branchRun = runCli(["verify", "--ref", "refs/heads/main", "--json", "--workspace", repo.dir]);
    expectExit(branchRun, 0);
    const branchReport = parseJsonObject(branchRun, "verify --ref branch");
    assert.equal(jsonString(branchReport, "sourceRef", "verify --ref branch"), "refs/heads/main");
    assert.equal(jsonString(branchReport, "commitSha", "verify --ref branch"), repo.commitSha);

    const shaRun = runCli(["verify", "--ref", repo.commitSha, "--json", "--workspace", repo.dir]);
    expectExit(shaRun, 0);
    const shaReport = parseJsonObject(shaRun, "verify --ref sha");
    assert.equal(jsonString(shaReport, "sourceRef", "verify --ref sha"), repo.commitSha);
    assert.equal(jsonString(shaReport, "commitSha", "verify --ref sha"), repo.commitSha);
    assert.equal(jsonBoolean(shaReport, "ok", "verify --ref sha"), true);
  });

  it("defaults --workspace to process.cwd() and honors an explicit override", (t) => {
    const cwdRepo = seedRepo(t, { workspaceId: "cwd-ws" });
    const defaultRun = runCli(["verify", "--worktree", "--json"], { cwd: cwdRepo.dir });
    expectExit(defaultRun, 0);
    assert.equal(jsonString(parseJsonObject(defaultRun, "verify default cwd"), "workspaceId", "verify"), "cwd-ws");

    const otherRepo = seedRepo(t, { workspaceId: "override-ws", nodes: INVALID_NODES });
    const overrideRun = runCli(["verify", "--worktree", "--json", "--workspace", otherRepo.dir], {
      cwd: cwdRepo.dir,
    });
    expectExit(overrideRun, 1);
    const overrideReport = parseJsonObject(overrideRun, "verify override");
    assert.equal(jsonString(overrideReport, "workspaceId", "verify override"), "override-ws");
    assert.equal(jsonBoolean(overrideReport, "ok", "verify override"), false);
  });

  it("exits 0 with warning-only diagnostics (ok is driven by error severity, not diagnostic count)", (t) => {
    const repo = seedRepo(t, { workspaceId: "warning-ws", nodes: WARNING_NODES });
    const jsonRun = runCli(["verify", "--worktree", "--json", "--workspace", repo.dir]);
    expectExit(jsonRun, 0);
    const report = parseJsonObject(jsonRun, "verify warning graph");
    assert.equal(jsonBoolean(report, "ok", "verify warning graph"), true);
    const diagnostics = diagnosticsOf(report, "verify warning graph");
    assert.ok(diagnostics.length > 0, "the fixture must emit at least one warning");
    assert.ok(
      diagnostics.every((diagnostic) => diagnostic.severity === "warning"),
      `warning-only graph must not contain error diagnostics (got ${JSON.stringify(diagnostics)})`,
    );

    const humanRun = runCli(["verify", "--worktree", "--workspace", repo.dir]);
    expectExit(humanRun, 0);
    const humanLines = nonEmptyLines(humanRun.stdout + humanRun.stderr);
    assert.equal(
      humanLines.length,
      1 + diagnostics.length,
      `expected one summary line plus one line per diagnostic\n${describeRun(humanRun)}`,
    );
  });

  it("human mode exits 1 and prints one line per diagnostic for an invalid graph", (t) => {
    const repo = seedRepo(t, { nodes: INVALID_NODES });
    const jsonRun = runCli(["verify", "--worktree", "--json", "--workspace", repo.dir]);
    expectExit(jsonRun, 1);
    const report = parseJsonObject(jsonRun, "verify invalid graph");
    const diagnostics = diagnosticsOf(report, "verify invalid graph");
    assert.equal(jsonBoolean(report, "ok", "verify invalid graph"), false);
    assert.ok(diagnostics.some((diagnostic) => diagnostic.severity === "error"));
    const codes = diagnostics.map((diagnostic) => diagnostic.code);
    assert.ok(codes.includes("BROKEN_WIKILINK"), `expected BROKEN_WIKILINK, got ${codes.join(", ")}`);
    assert.ok(codes.includes("BROKEN_TYPED_LINK"), `expected BROKEN_TYPED_LINK, got ${codes.join(", ")}`);

    const humanRun = runCli(["verify", "--worktree", "--workspace", repo.dir]);
    expectExit(humanRun, 1);
    const combined = `${humanRun.stdout}\n${humanRun.stderr}`;
    const lines = nonEmptyLines(combined);
    assert.match(combined, /^wikiwiz verify:/m, `expected a summary line beginning "wikiwiz verify:"\n${describeRun(humanRun)}`);
    assert.equal(
      lines.length,
      1 + diagnostics.length,
      `expected one summary line plus exactly one line per diagnostic\n${describeRun(humanRun)}`,
    );
    for (const diagnostic of diagnostics) {
      const message = jsonString(diagnostic, "message", "diagnostic");
      assert.ok(combined.includes(message), `human output must include diagnostic message ${JSON.stringify(message)}\n${describeRun(humanRun)}`);
    }
  });

  it("never creates .wikiwiz/*.sqlite sidecars or otherwise touches the worktree", (t) => {
    const repo = seedRepo(t);
    assert.deepEqual(listSqliteFiles(repo.dir), [], "fixture must start without sidecars");
    assert.equal(git(repo.dir, ["status", "--porcelain"]), "", "fixture must start clean");

    const run = runCli(["verify", "--worktree", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);

    assert.deepEqual(listSqliteFiles(repo.dir), [], "verify must never create sqlite sidecars");
    assert.deepEqual(
      fs.readdirSync(path.join(repo.dir, ".wikiwiz")).sort(),
      ["config.yaml"],
      "verify must leave the .wikiwiz directory untouched",
    );
    assert.equal(git(repo.dir, ["status", "--porcelain"]), "", "verify must not modify the worktree");
  });
});

describe("verify — D001 ref/worktree isolation", () => {
  it("--worktree sees uncommitted drift while --ref refs/heads/main stays isolated", (t) => {
    const repo = seedRepo(t, { workspaceId: "drift-ws" });

    // Drift the working tree WITHOUT committing: canonical alpha node now has broken links.
    writeRepoFile(
      repo.dir,
      "wiki/decisions/alpha.md",
      nodeMarkdown({
        id: "alpha",
        title: "Alpha Decision",
        body: "Drifted alpha references [[missing-node]].",
        scopes: ["domain:test", "path:wiki/**"],
        links: { "derives-from": ["missing-node"] },
      }),
    );

    const worktreeRun = runCli(["verify", "--worktree", "--json", "--workspace", repo.dir]);
    expectExit(worktreeRun, 1);
    const worktreeReport = parseJsonObject(worktreeRun, "verify --worktree (drifted)");
    assert.equal(jsonBoolean(worktreeReport, "ok", "drifted worktree"), false);
    assert.equal(jsonString(worktreeReport, "sourceRef", "drifted worktree"), "worktree");
    assert.equal(worktreeReport.commitSha, null);
    const driftCodes = diagnosticsOf(worktreeReport, "drifted worktree").map((diagnostic) => diagnostic.code);
    assert.ok(driftCodes.includes("BROKEN_WIKILINK"), `drifted worktree must report BROKEN_WIKILINK, got ${driftCodes.join(", ")}`);
    assert.ok(driftCodes.includes("BROKEN_TYPED_LINK"), `drifted worktree must report BROKEN_TYPED_LINK, got ${driftCodes.join(", ")}`);

    const mainRun = runCli(["verify", "--ref", "refs/heads/main", "--json", "--workspace", repo.dir]);
    expectExit(mainRun, 0);
    const mainReport = parseJsonObject(mainRun, "verify --ref refs/heads/main (drifted)");
    assert.equal(jsonBoolean(mainReport, "ok", "canonical ref"), true);
    assert.equal(jsonString(mainReport, "sourceRef", "canonical ref"), "refs/heads/main");
    assert.equal(jsonString(mainReport, "commitSha", "canonical ref"), repo.commitSha);
    assert.deepEqual(diagnosticsOf(mainReport, "canonical ref"), []);
  });

  it("default git-ref mode is also immune to working-tree drift", (t) => {
    const repo = seedRepo(t, { workspaceId: "drift-default-ws" });
    writeRepoFile(repo.dir, "wiki/decisions/alpha.md", "not even valid markdown frontmatter\n");
    const run = runCli(["verify", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);
    const report = parseJsonObject(run, "verify default ref (drifted)");
    assert.equal(jsonBoolean(report, "ok", "default ref"), true);
    assert.equal(jsonString(report, "sourceRef", "default ref"), "refs/heads/main");
  });
});

describe("verify — runtime failures (exit 1)", () => {
  it("reports a failed GraphVerificationReport for a missing manifest in --worktree mode", (t) => {
    const repo = seedRepo(t, { manifest: false });
    const run = runCli(["verify", "--worktree", "--json", "--workspace", repo.dir]);
    expectExit(run, 1);
    const report = parseJsonObject(run, "verify missing manifest");
    assertExactKeys(report, GRAPH_REPORT_KEYS, "verify missing manifest");
    assert.equal(jsonBoolean(report, "ok", "missing manifest"), false);
    assert.equal(jsonString(report, "sourceRef", "missing manifest"), "worktree");
    assert.equal(report.commitSha, null);
    assert.equal(jsonNumber(report, "nodeCount", "missing manifest"), 0);
    const diagnostics = diagnosticsOf(report, "missing manifest");
    assert.ok(
      diagnostics.some((diagnostic) => diagnostic.code === "MISSING_MANIFEST" && diagnostic.severity === "error"),
      `expected MISSING_MANIFEST error diagnostic, got ${diagnostics.map((diagnostic) => diagnostic.code).join(", ")}`,
    );
  });

  it("reports a failed GraphVerificationReport when the workspace is not a Git repository", (t) => {
    const root = makeTempRoot(t);
    writeRepoFile(root, ".wikiwiz/config.yaml", manifestYaml("not-a-git-ws"));
    writeRepoFile(root, "wiki/decisions/alpha.md", VALID_NODES["wiki/decisions/alpha.md"] as string);
    writeRepoFile(root, "wiki/decisions/beta.md", VALID_NODES["wiki/decisions/beta.md"] as string);

    const run = runCli(["verify", "--json", "--workspace", root]);
    expectExit(run, 1);
    // `WOS-15`: a failed child `git` call must never echo its raw stderr onto the CLI's
    // stderr; `--json` output contracts and quiet automation depend on an empty stderr.
    assert.equal(
      run.stderr,
      "",
      `a non-Git workspace must not leak raw child git stderr onto the CLI's stderr\n${describeRun(run)}`,
    );
    const report = parseJsonObject(run, "verify non-git workspace");
    assert.equal(jsonBoolean(report, "ok", "non-git workspace"), false);
    assert.ok(
      diagnosticsOf(report, "non-git workspace").length > 0,
      "a non-Git workspace must surface a failed-report diagnostic",
    );
  });

  it("reports a failed GraphVerificationReport for an unreadable workspace path", (t) => {
    const missingWorkspace = path.join(makeTempRoot(t), "does-not-exist");
    const run = runCli(["verify", "--worktree", "--json", "--workspace", missingWorkspace]);
    expectExit(run, 1);
    const report = parseJsonObject(run, "verify unreadable workspace");
    assert.equal(jsonBoolean(report, "ok", "unreadable workspace"), false);
    assert.equal(jsonString(report, "sourceRef", "unreadable workspace"), "worktree");
    assert.ok(diagnosticsOf(report, "unreadable workspace").length > 0);
  });

  it("reports a failed GraphVerificationReport for an unresolvable --ref", (t) => {
    const repo = seedRepo(t);
    const run = runCli(["verify", "--ref", "refs/heads/does-not-exist", "--json", "--workspace", repo.dir]);
    expectExit(run, 1);
    // `WOS-15`: an unresolvable `--ref` must not leak raw child git stderr either.
    assert.equal(
      run.stderr,
      "",
      `an unresolvable --ref must not leak raw child git stderr onto the CLI's stderr\n${describeRun(run)}`,
    );
    const report = parseJsonObject(run, "verify unresolvable ref");
    assert.equal(jsonBoolean(report, "ok", "unresolvable ref"), false);
    assert.equal(jsonString(report, "sourceRef", "unresolvable ref"), "refs/heads/does-not-exist");
    assert.ok(diagnosticsOf(report, "unresolvable ref").length > 0);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* index                                                                                        */
/* -------------------------------------------------------------------------------------------- */

describe("index — JSON summary and sidecar initialization", () => {
  it("--worktree creates all three sidecars and prints a full IndexRebuildSummary", (t) => {
    const repo = seedRepo(t);
    assert.deepEqual(listSqliteFiles(repo.dir), [], "fixture must start without sidecars");

    const run = runCli(["index", "--worktree", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);
    const summary = parseJsonObject(run, "index --json");
    assertExactKeys(summary, INDEX_SUMMARY_KEYS, "index --json");
    assert.equal(jsonString(summary, "workspaceId", "index"), "fixture-ws");
    assert.equal(jsonString(summary, "sourceRef", "index"), "worktree");
    assert.equal(summary.commitSha, null);
    assert.equal(jsonNumber(summary, "totalNodes", "index"), 2);
    assert.equal(jsonNumber(summary, "inheritedNodes", "index"), 0);
    assert.ok(jsonNumber(summary, "reusedDigests", "index") >= 0);
    assert.ok(jsonNumber(summary, "computedDigests", "index") > 0, "a cold rebuild must compute node digests");
    assert.equal(jsonNumber(summary, "edgeCount", "index"), 1);
    assert.equal(jsonNumber(summary, "wikilinkCount", "index"), 1);
    assert.ok(jsonNumber(summary, "durationMs", "index") >= 0);

    for (const sidecar of SIDECAR_FILENAMES) {
      assertSqliteFile(sidecarPath(repo.dir, sidecar), `index --worktree must initialize ${sidecar}`);
    }
    assert.equal(git(repo.dir, ["status", "--porcelain"]), "", "ignored sidecars must leave the tree clean");
  });

  it("git-ref mode resolves canonical ref provenance", (t) => {
    const repo = seedRepo(t);
    const run = runCli(["index", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);
    const summary = parseJsonObject(run, "index --json (default ref)");
    assertExactKeys(summary, INDEX_SUMMARY_KEYS, "index --json (default ref)");
    assert.equal(jsonString(summary, "sourceRef", "index default ref"), "refs/heads/main");
    assert.match(jsonString(summary, "commitSha", "index default ref"), OID_PATTERN);
    assert.equal(jsonString(summary, "commitSha", "index default ref"), repo.commitSha);
    assert.equal(jsonNumber(summary, "totalNodes", "index default ref"), 2);
    assert.equal(jsonNumber(summary, "edgeCount", "index default ref"), 1);
    assert.equal(jsonNumber(summary, "wikilinkCount", "index default ref"), 1);
  });

  it("exits 1 with a stderr error when the manifest is missing", (t) => {
    const repo = seedRepo(t, { manifest: false });
    const run = runCli(["index", "--workspace", repo.dir]);
    expectExit(run, 1);
    assert.notEqual(run.stderr.trim(), "", "index runtime failures must be reported on stderr");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* compile                                                                                      */
/* -------------------------------------------------------------------------------------------- */

describe("compile — ContextPack JSON contract and flags", () => {
  it("prints a full ContextPack with scopes, posture, budget, query and canonical provenance", (t) => {
    const repo = seedRepo(t);
    const run = runCli(
      [
        "compile",
        "--scope",
        "domain:test",
        "--scope",
        "path:wiki/**",
        "--posture",
        "critic",
        "--budget",
        "128",
        "--query",
        "alpha baseline",
        "--json",
        "--workspace",
        repo.dir,
      ],
      { cwd: repo.dir },
    );
    expectExit(run, 0);
    const pack = parseJsonObject(run, "compile --json");
    assertHasKeys(pack, CONTEXT_PACK_REQUIRED_KEYS, "compile --json");
    assert.equal(jsonString(pack, "packVersion", "compile"), "1.0");
    assert.equal(jsonString(pack, "workspaceId", "compile"), "fixture-ws");
    assert.equal(jsonString(pack, "sourceRef", "compile"), "refs/heads/main");
    assert.match(jsonString(pack, "commitSha", "compile"), OID_PATTERN);
    assert.equal(jsonString(pack, "commitSha", "compile"), repo.commitSha);
    assert.equal(jsonString(pack, "audiencePosture", "compile"), "critic");
    assert.deepEqual(pack.requestedScopes, ["domain:test", "path:wiki/**"]);
    assert.ok(jsonString(pack, "renderedMarkdown", "compile").length > 0, "renderedMarkdown must be non-empty");

    const budget = jsonObjectField(pack, "budget", "compile");
    assert.equal(jsonString(budget, "tokenEstimatorId", "compile.budget"), "utf8-byte-ceil4-v1");
    assert.equal(jsonNumber(budget, "tokenBudget", "compile.budget"), 128);
    const tokensUsed = jsonNumber(budget, "tokensUsed", "compile.budget");
    assert.ok(tokensUsed <= 128, `compile must respect the requested budget (used ${tokensUsed})`);
    assert.ok(jsonNumber(budget, "tokensRemaining", "compile.budget") >= 0);
    assert.ok(Array.isArray(budget.droppedForBudgetIds), "compile.budget.droppedForBudgetIds must be an array");

    const diagnostics = jsonObjectField(pack, "diagnostics", "compile");
    assert.ok(jsonNumber(diagnostics, "durationMs", "compile.diagnostics") >= 0);
    assert.equal(typeof diagnostics.contextMiss, "boolean");

    const entries = jsonArray(pack, "entries", "compile");
    assert.ok(entries.length > 0, "builder/critic compile of domain:test must pack fixture nodes");
    for (const entry of entries) {
      assert.ok(typeof entry === "object" && entry !== null && !Array.isArray(entry));
      const value = entry as JsonObject;
      jsonString(value, "nodeId", "compile.entries[]");
      jsonString(value, "renderedContent", "compile.entries[]");
      assert.equal(typeof value.epistemicWarning, "boolean");
    }
    for (const [index, section] of jsonArray(pack, "sections", "compile").entries()) {
      assert.ok(typeof section === "object" && section !== null && !Array.isArray(section));
      const value = section as JsonObject;
      jsonString(value, "id", `compile.sections[${index}]`);
      jsonString(value, "heading", `compile.sections[${index}]`);
      jsonNumber(value, "tokens", `compile.sections[${index}]`);
      jsonArray(value, "nodeIds", `compile.sections[${index}]`);
    }
    assert.ok(Array.isArray(pack.tombstones));
    assert.ok(Array.isArray(pack.workspaceMap));

    // compile must ensure the derived index is current for the resolved ref/snapshot.
    assertSqliteFile(sidecarPath(repo.dir, "index.sqlite"), "compile must ensure .wikiwiz/index.sqlite is current");
  });

  it("accepts a zero --budget (non-negative integer edge case)", (t) => {
    const repo = seedRepo(t);
    const run = runCli(["compile", "--scope", "domain:test", "--budget", "0", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);
    const pack = parseJsonObject(run, "compile --budget 0");
    const budget = jsonObjectField(pack, "budget", "compile --budget 0");
    assert.equal(jsonNumber(budget, "tokenBudget", "compile --budget 0"), 0);
    assert.equal(jsonNumber(budget, "tokensUsed", "compile --budget 0"), 0);
  });

  it("non-JSON mode prints only ContextPack.renderedMarkdown", (t) => {
    const repo = seedRepo(t);
    const jsonRun = runCli(["compile", "--scope", "domain:test", "--no-telemetry", "--json", "--workspace", repo.dir]);
    expectExit(jsonRun, 0);
    const pack = parseJsonObject(jsonRun, "compile --json (baseline)");
    assert.equal(jsonString(pack, "audiencePosture", "compile baseline"), "builder");
    const defaultBudget = jsonObjectField(pack, "budget", "compile baseline");
    assert.equal(jsonNumber(defaultBudget, "tokenBudget", "compile baseline"), 6000);
    const renderedMarkdown = jsonString(pack, "renderedMarkdown", "compile baseline");
    assert.ok(renderedMarkdown.length > 0, "renderedMarkdown must be non-empty");

    const humanRun = runCli(["compile", "--scope", "domain:test", "--no-telemetry", "--workspace", repo.dir]);
    expectExit(humanRun, 0);
    assert.equal(
      humanRun.stdout.trimEnd(),
      renderedMarkdown.trimEnd(),
      `non-JSON compile must print only ContextPack.renderedMarkdown\n${describeRun(humanRun)}`,
    );
  });

  it("--no-telemetry creates no telemetry.sqlite and leaves git status clean", (t) => {
    const repo = seedRepo(t);
    assert.equal(git(repo.dir, ["status", "--porcelain"]), "", "fixture must start clean");

    const run = runCli(["compile", "--scope", "domain:test", "--no-telemetry", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);

    assert.ok(
      fs.existsSync(sidecarPath(repo.dir, "index.sqlite")),
      "--no-telemetry must still ensure .wikiwiz/index.sqlite is current",
    );
    assert.equal(
      fs.existsSync(sidecarPath(repo.dir, "telemetry.sqlite")),
      false,
      "--no-telemetry must not create .wikiwiz/telemetry.sqlite",
    );
    assert.equal(git(repo.dir, ["status", "--porcelain"]), "", "--no-telemetry compile must leave git status clean");
  });

  it("records telemetry by default (initializes telemetry.sqlite)", (t) => {
    const repo = seedRepo(t);
    const run = runCli(["compile", "--scope", "domain:test", "--json", "--workspace", repo.dir]);
    expectExit(run, 0);
    assertSqliteFile(sidecarPath(repo.dir, "telemetry.sqlite"), "default compile must initialize telemetry.sqlite");
  });

  it("exits 1 with a stderr error for runtime failures (missing manifest)", (t) => {
    const repo = seedRepo(t, { manifest: false });
    const run = runCli(["compile", "--scope", "domain:test", "--workspace", repo.dir]);
    expectExit(run, 1);
    assert.notEqual(run.stderr.trim(), "", "compile runtime failures must be reported on stderr");
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Performance: sub-second verify against the dogfooded wiki/ graph                             */
/* -------------------------------------------------------------------------------------------- */

function findDogfoodRoot(): string | null {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))) {
    return override;
  }
  const repoRoot = findRepoRoot();
  if (fs.existsSync(path.join(repoRoot, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(repoRoot, "wiki"))) {
    return repoRoot;
  }
  return null;
}

describe("performance — dogfooded wiki/ graph", () => {
  it("verify --worktree completes in under 1000ms against WikiWiz's own workspace", (t) => {
    const repoRoot = findDogfoodRoot();
    if (repoRoot === null) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }
    const measurements: number[] = [];
    // Three samples: the acceptance bar is sub-second wall-clock. Using the fastest sample
    // isolates the CLI's own latency from transient scheduler noise on a shared machine,
    // while every sample still has to exit 0.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const startedAt = performance.now();
      const run = runCli(["verify", "--worktree", "--workspace", repoRoot], { cwd: repoRoot });
      const elapsedMs = performance.now() - startedAt;
      expectExit(run, 0);
      assert.match(run.stdout, /^wikiwiz verify:/m, `expected the human summary line\n${describeRun(run)}`);
      measurements.push(elapsedMs);
    }
    const fastest = Math.min(...measurements);
    assert.ok(
      fastest < 1000,
      `verify --worktree against the dogfooded graph must complete in <1000ms; measured samples: ${measurements
        .map((ms) => `${ms.toFixed(1)}ms`)
        .join(", ")}`,
    );
  });
});
