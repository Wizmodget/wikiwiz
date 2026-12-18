/**
 * Unit tests for the Git object storage primitives (`WOS-9`, `WOS-15`, `D001`).
 *
 * Every fixture is a throwaway repository under the OS temp directory, created and
 * committed entirely offline with inline `-c user.name/-c user.email` identity, so
 * the suite never depends on (or mutates) the developer's Git configuration.
 *
 * `WOS-15`: because `execFileSync` echoes a failed child's `stderr` onto the *parent's*
 * `stderr` unless `stdio` is pinned, the stderr-suppression regressions run
 * `openGitObjectStore` in a child Node process and assert that process's `stderr` is
 * exactly empty while `VaultReadError` still carries Git's diagnostic text.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { VaultReadErrorCode } from "./git-objects.js";
import { openGitObjectStore, VaultReadError } from "./git-objects.js";

const OID_PATTERN = /^[0-9a-f]{40}$/;

/** Built module the child probe imports (`dist/git/git-objects.test.js` -> sibling module). */
const GIT_OBJECTS_MODULE_URL = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "git-objects.js"),
).href;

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

function commitRepo(dir: string, message: string): string {
  git(dir, ["add", "-A"]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-9",
      "-c",
      "user.email=wos9@example.invalid",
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

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos9-git-objects-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function assertVaultReadError(action: () => unknown, expectedCode: VaultReadErrorCode): VaultReadError {
  let captured: VaultReadError | null = null;
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof VaultReadError, `expected VaultReadError, got ${String(error)}`);
    assert.equal(error.code, expectedCode);
    captured = error;
    return true;
  });
  assert.ok(captured !== null);
  return captured;
}

/* -------------------------------------------------------------------------------------------- */
/* Child-process stderr probe (`WOS-15`)                                                        */
/* -------------------------------------------------------------------------------------------- */

/**
 * Runs inside a fresh Node process so the parent test observes exactly what a *parent*
 * process's `stderr` would receive: `execFileSync` re-echoes an un-pinned child `stderr`
 * there, which is precisely the leak this suite guards against.
 *
 * Emits one JSON document on stdout describing the thrown `VaultReadError` (if any).
 */
const CHILD_PROBE_SOURCE = `
const moduleUrl = process.argv[2];
const action = process.argv[3];
const workspaceRoot = process.argv[4];
const requestedRef = process.argv[5];

const { openGitObjectStore, VaultReadError } = await import(moduleUrl);

let outcome;
try {
  const store = openGitObjectStore(workspaceRoot, requestedRef);
  if (action === "list-tree") {
    store.listTree();
  }
  outcome = { threw: false, isVaultReadError: false, code: null, message: "", causeStderr: null };
} catch (error) {
  const cause = error && error.cause ? error.cause : undefined;
  const causeStderr = cause === undefined ? undefined : cause.stderr;
  outcome = {
    threw: true,
    isVaultReadError: error instanceof VaultReadError,
    code: typeof error.code === "string" ? error.code : null,
    message: error instanceof Error ? error.message : String(error),
    causeStderr: causeStderr === undefined || causeStderr === null ? null : String(causeStderr),
  };
}
process.stdout.write(JSON.stringify(outcome));
`;

interface ChildProbeOutcome {
  readonly threw: boolean;
  readonly isVaultReadError: boolean;
  readonly code: string | null;
  readonly message: string;
  readonly causeStderr: string | null;
}

interface ChildProbeRun {
  readonly outcome: ChildProbeOutcome;
  /** The child process's `stderr`; must be `""` when the Git stderr suppression holds. */
  readonly stderr: string;
}

/**
 * Invokes `openGitObjectStore(workspaceRoot, ref)` — optionally followed by `listTree()` —
 * in a child Node process and captures that process's `stderr` verbatim.
 */
function runChildProbe(
  t: { after: (fn: () => void) => void },
  action: "open" | "list-tree",
  workspaceRoot: string,
  ref: string,
): ChildProbeRun {
  assert.ok(
    fs.existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "git-objects.js")),
    "the built git-objects.js module is missing; build @wikiwiz/core before running this suite",
  );
  const probeDir = makeTempDir(t);
  const probePath = path.join(probeDir, "stderr-probe.mjs");
  fs.writeFileSync(probePath, CHILD_PROBE_SOURCE, "utf8");

  const result = spawnSync(
    process.execPath,
    [probePath, GIT_OBJECTS_MODULE_URL, action, workspaceRoot, ref],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
  );
  assert.equal(result.error, undefined, `failed to spawn the stderr probe: ${String(result.error)}`);
  assert.equal(
    result.status,
    0,
    `stderr probe exited ${String(result.status)}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  return { outcome: JSON.parse(result.stdout) as ChildProbeOutcome, stderr: result.stderr };
}

describe("openGitObjectStore", () => {
  it("resolves the requested ref to a 40-char commit OID", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "README.md", "# fixture\n");
    const headSha = commitRepo(dir, "initial");

    const store = openGitObjectStore(dir, "refs/heads/main");

    assert.equal(store.repoRoot, path.resolve(dir));
    assert.equal(store.requestedRef, "refs/heads/main");
    assert.match(store.commitSha, OID_PATTERN);
    assert.equal(store.commitSha, headSha);
  });

  it("lists blob entries sorted by path and excludes tree entries", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "z-last.md", "z\n");
    writeRepoFile(dir, "a-first.txt", "a\n");
    writeRepoFile(dir, "nested/b.md", "b\n");
    writeRepoFile(dir, "nested/deeper/c.txt", "c\n");
    commitRepo(dir, "tree fixture");

    const tree = openGitObjectStore(dir, "refs/heads/main").listTree();

    assert.deepEqual(
      tree.map((entry) => entry.path),
      ["a-first.txt", "nested/b.md", "nested/deeper/c.txt", "z-last.md"],
    );
    for (const entry of tree) {
      assert.equal(entry.type, "blob");
      assert.match(entry.oid, OID_PATTERN);
      assert.equal(entry.mode, "100644");
    }
  });

  it("batch-reads blobs with UTF-8 content in first-request order", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "one.md", "caf\u00e9 \u2014 unicode \u{1f680}\n");
    writeRepoFile(dir, "two.md", "second payload\n");
    commitRepo(dir, "blob fixture");

    const store = openGitObjectStore(dir, "refs/heads/main");
    const [one, two] = store.listTree();
    assert.ok(one !== undefined);
    assert.ok(two !== undefined);

    const contents = store.readBlobs([two.oid, one.oid]);

    assert.deepEqual([...contents.keys()], [two.oid, one.oid]);
    assert.equal(contents.get(two.oid), "second payload\n");
    assert.equal(contents.get(one.oid), "caf\u00e9 \u2014 unicode \u{1f680}\n");
    assert.equal(store.readBlobs([]).size, 0);
  });

  it("readFile/hasPath resolve vault-relative blob paths", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "wiki/decisions/D001.md", "---\nid: D001\n---\n");
    commitRepo(dir, "path fixture");

    const store = openGitObjectStore(dir, "refs/heads/main");

    assert.equal(store.hasPath("wiki/decisions/D001.md"), true);
    assert.equal(store.hasPath("./wiki/decisions/D001.md"), true);
    assert.equal(store.hasPath("wiki/decisions"), false);
    assert.equal(store.hasPath("wiki/missing.md"), false);
    assert.equal(store.readFile("wiki/decisions/D001.md"), "---\nid: D001\n---\n");
    assert.equal(store.readFile("./wiki/decisions/D001.md"), "---\nid: D001\n---\n");
  });

  it("throws NOT_A_GIT_REPO for a plain directory", (t) => {
    const dir = makeTempDir(t);

    const error = assertVaultReadError(() => openGitObjectStore(dir, "refs/heads/main"), "NOT_A_GIT_REPO");

    assert.equal(error.workspaceRoot, path.resolve(dir));
    assert.equal(error.ref, "refs/heads/main");
    assert.deepEqual(error.diagnostics, []);
    assert.match(error.message, /not a Git repository/);
  });

  it("throws UNRESOLVABLE_REF for a bogus ref", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "README.md", "# fixture\n");
    commitRepo(dir, "initial");

    const error = assertVaultReadError(
      () => openGitObjectStore(dir, "refs/heads/does-not-exist"),
      "UNRESOLVABLE_REF",
    );

    assert.equal(error.ref, "refs/heads/does-not-exist");
    assert.deepEqual(error.diagnostics, []);
  });

  it("throws GIT_OBJECT_READ_FAILED for missing paths and unreadable object ids", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "README.md", "# fixture\n");
    commitRepo(dir, "initial");
    const store = openGitObjectStore(dir, "refs/heads/main");

    const missingPathError = assertVaultReadError(
      () => store.readFile("wiki/does-not-exist.md"),
      "GIT_OBJECT_READ_FAILED",
    );
    assert.match(missingPathError.message, /does-not-exist\.md/);

    assertVaultReadError(
      () => store.readBlobs(["0000000000000000000000000000000000000000"]),
      "GIT_OBJECT_READ_FAILED",
    );
  });
});

/* -------------------------------------------------------------------------------------------- */
/* WOS-15 regression: no raw child `git` stderr on the parent process's stderr                  */
/* -------------------------------------------------------------------------------------------- */

describe("openGitObjectStore — suppresses raw child git stderr", () => {
  it("writes 0 bytes to stderr for a non-Git directory while preserving NOT_A_GIT_REPO diagnostics", (t) => {
    const dir = makeTempDir(t);

    const { outcome, stderr } = runChildProbe(t, "open", dir, "refs/heads/main");

    assert.equal(
      stderr,
      "",
      "a failing `git rev-parse` must not echo raw child stderr onto the parent process's stderr",
    );
    assert.equal(outcome.threw, true);
    assert.equal(outcome.isVaultReadError, true);
    assert.equal(outcome.code, "NOT_A_GIT_REPO");
    assert.match(outcome.message, /not a Git repository/);
    // `gitErrorText` must still fold Git's own stderr text into the thrown error message.
    assert.match(outcome.message, /fatal: not a git repository/);
    assert.ok(
      outcome.causeStderr !== null && outcome.causeStderr.includes("fatal: not a git repository"),
      `VaultReadError.cause must retain Git's captured stderr, got: ${JSON.stringify(outcome.causeStderr)}`,
    );
  });

  it("writes 0 bytes to stderr for an unresolvable ref while preserving UNRESOLVABLE_REF diagnostics", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "README.md", "# fixture\n");
    commitRepo(dir, "initial");

    const { outcome, stderr } = runChildProbe(t, "open", dir, "refs/heads/does-not-exist");

    assert.equal(stderr, "", "a failing `git rev-parse --verify` must not echo child stderr");
    assert.equal(outcome.threw, true);
    assert.equal(outcome.isVaultReadError, true);
    assert.equal(outcome.code, "UNRESOLVABLE_REF");
    assert.match(outcome.message, /refs\/heads\/does-not-exist/);
    // `--quiet` suppresses Git's own stderr, so `gitErrorText` falls back to the spawn error.
    assert.match(outcome.message, /Command failed: git/);
  });

  it("writes 0 bytes to stderr for a corrupt repository while preserving GIT_OBJECT_READ_FAILED diagnostics", (t) => {
    const dir = makeTempDir(t);
    initRepo(dir);
    writeRepoFile(dir, "README.md", "# fixture\n");
    commitRepo(dir, "initial");
    // The commit object still resolves, but its root tree is gone, so `git ls-tree`
    // (the `runGitBuffer` path) fails with a raw `fatal: not a tree object` on stderr.
    const treeSha = git(dir, ["rev-parse", "HEAD^{tree}"]);
    fs.rmSync(path.join(dir, ".git", "objects", treeSha.slice(0, 2), treeSha.slice(2)), {
      force: true,
    });

    const { outcome, stderr } = runChildProbe(t, "list-tree", dir, "refs/heads/main");

    assert.equal(stderr, "", "a failing `git ls-tree` must not echo raw child stderr");
    assert.equal(outcome.threw, true);
    assert.equal(outcome.isVaultReadError, true);
    assert.equal(outcome.code, "GIT_OBJECT_READ_FAILED");
    // `gitErrorText` must still fold Git's own stderr text into the thrown error message.
    assert.match(outcome.message, /not a tree object/);
    assert.ok(
      outcome.causeStderr !== null && outcome.causeStderr.includes("not a tree object"),
      `VaultReadError.cause must retain Git's captured stderr, got: ${JSON.stringify(outcome.causeStderr)}`,
    );
  });
});
