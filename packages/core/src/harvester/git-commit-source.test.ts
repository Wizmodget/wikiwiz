/**
 * Offline tests for the canonical Git commit & defensive-comment source (`WOS-18`, `WOS-15`).
 *
 * Every fixture is a throwaway repository under the OS temp directory, initialized and
 * committed entirely offline with explicit `GIT_AUTHOR_DATE` / `GIT_COMMITTER_DATE` values
 * and inline `-c user.name/-c user.email` identity, so the suite never depends on (or mutates)
 * the developer's Git configuration and `--since` / `--until` windows are reproducible.
 *
 * `WOS-15`: because `execFileSync` echoes a failed child's `stderr` onto the *parent's*
 * `stderr` unless `stdio` is pinned, the stderr-suppression regression runs `scanCommits` in
 * a child Node process and asserts that process's `stderr` is exactly empty while
 * `GitCommitScanError` still carries Git's diagnostic text.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { GitCommitScanErrorCode } from "./git-commit-source.js";
import { GitCommitHarvestSource, GitCommitScanError } from "./git-commit-source.js";

const OID_PATTERN = /^[0-9a-f]{40}$/u;

/** Built module the child probe imports (`dist/harvester/git-commit-source.test.js` sibling). */
const GIT_COMMIT_SOURCE_MODULE_URL = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "git-commit-source.js"),
).href;

/* -------------------------------------------------------------------------------------------- */
/* Throwaway repository helpers                                                                 */
/* -------------------------------------------------------------------------------------------- */

function git(dir: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
  }).trim();
}

function initRepo(dir: string): void {
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
}

interface CommitSpec {
  readonly subject: string;
  readonly body?: string;
  /** ISO-8601 timestamp used for BOTH author and committer dates (reproducible windows). */
  readonly dateIso: string;
}

function writeRepoFile(dir: string, relativePath: string, contents: string): void {
  const absolutePath = path.join(dir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, "utf8");
}

function removeRepoFile(dir: string, relativePath: string): void {
  fs.rmSync(path.join(dir, ...relativePath.split("/")), { force: true });
}

/** Stages everything and creates one commit with a pinned identity + pinned dates. */
function commitRepo(dir: string, spec: CommitSpec, extraArguments: readonly string[] = []): string {
  git(dir, ["add", "-A"]);
  const messageArguments = ["-m", spec.subject];
  if (spec.body !== undefined) {
    messageArguments.push("-m", spec.body);
  }
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-18 Fixture",
      "-c",
      "user.email=wos18@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      ...messageArguments,
      ...extraArguments,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: spec.dateIso,
        GIT_COMMITTER_DATE: spec.dateIso,
      },
    },
  );
  return git(dir, ["rev-parse", "HEAD"]);
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos18-git-commit-source-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Creates an init'd repo inside a fresh temp dir and returns its path. */
function makeRepo(t: { after: (fn: () => void) => void }): string {
  const dir = makeTempDir(t);
  initRepo(dir);
  return dir;
}

const COMMIT_DATES = {
  first: "2026-01-01T00:00:00+00:00",
  second: "2026-01-02T00:00:00+00:00",
  third: "2026-01-03T00:00:00+00:00",
} as const;

/** Three commits on `main`: `first` -> `second` -> `third` (designated dates). */
function seedThreeCommits(t: { after: (fn: () => void) => void }): {
  dir: string;
  first: string;
  second: string;
  third: string;
} {
  const dir = makeRepo(t);
  writeRepoFile(dir, "a.txt", "one\n");
  const first = commitRepo(dir, { subject: "first", dateIso: COMMIT_DATES.first });
  writeRepoFile(dir, "b.txt", "two\n");
  const second = commitRepo(dir, { subject: "second", dateIso: COMMIT_DATES.second });
  writeRepoFile(dir, "c.txt", "three\n");
  const third = commitRepo(dir, { subject: "third", dateIso: COMMIT_DATES.third });
  return { dir, first, second, third };
}

function source(): GitCommitHarvestSource {
  return new GitCommitHarvestSource();
}

/* -------------------------------------------------------------------------------------------- */
/* Commit metadata & changed paths                                                              */
/* -------------------------------------------------------------------------------------------- */

describe("GitCommitHarvestSource — commit metadata & changed paths", () => {
  it("returns head SHA, full/short SHA, subject, body, author, ISO date, and changed paths", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "src/greeting.ts", "export const greeting = 'hello';\n");
    writeRepoFile(dir, "docs/readme.md", "# docs\n");
    const headSha = commitRepo(dir, {
      subject: "feat: add greeting (WOS-42)",
      body: "Explains the shape of the greeting. Mentions WOS-42 again.",
      dateIso: COMMIT_DATES.first,
    });

    const result = await source().scanCommits({ workspaceRoot: dir });

    assert.equal(result.headCommitSha, headSha);
    assert.equal(result.commits.length, 1);
    const [commit] = result.commits;
    assert.ok(commit !== undefined);
    assert.match(commit.commitSha, OID_PATTERN);
    assert.equal(commit.commitSha, headSha);
    assert.ok(commit.shortSha.length >= 7, `short SHA too short: "${commit.shortSha}"`);
    assert.ok(commit.commitSha.startsWith(commit.shortSha));
    assert.equal(commit.subject, "feat: add greeting (WOS-42)");
    assert.equal(
      commit.body,
      "Explains the shape of the greeting. Mentions WOS-42 again.",
    );
    assert.equal(commit.authorName, "WOS-18 Fixture");
    assert.equal(commit.committedAtIso, "2026-01-01T00:00:00Z");
    assert.deepEqual(commit.changedPaths, ["docs/readme.md", "src/greeting.ts"]);
    assert.deepEqual(commit.defensiveComments, []);
  });

  it("scans multiple commits newest-first and attributes changed paths per commit", async (t) => {
    const { dir, first, second, third } = seedThreeCommits(t);

    const result = await source().scanCommits({ workspaceRoot: dir });

    assert.equal(result.headCommitSha, third);
    assert.deepEqual(
      result.commits.map((commit) => commit.subject),
      ["third", "second", "first"],
    );
    assert.deepEqual(
      result.commits.map((commit) => commit.commitSha),
      [third, second, first],
    );
    assert.deepEqual(result.commits[0]?.changedPaths, ["c.txt"]);
    assert.deepEqual(result.commits[1]?.changedPaths, ["b.txt"]);
    assert.deepEqual(result.commits[2]?.changedPaths, ["a.txt"]);
    // Empty bodies are always a string, never `undefined`.
    for (const commit of result.commits) {
      assert.equal(commit.body, "");
      assert.deepEqual(commit.referencedWorkRefs, []);
    }
  });

  it("reports deletions under the old path and handles commits without patches", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "obsolete.ts", "export const obsolete = true;\n");
    commitRepo(dir, { subject: "add obsolete", dateIso: COMMIT_DATES.first });
    removeRepoFile(dir, "obsolete.ts");
    commitRepo(dir, { subject: "delete obsolete", dateIso: COMMIT_DATES.second });

    const result = await source().scanCommits({ workspaceRoot: dir });

    assert.deepEqual(result.commits[0]?.changedPaths, ["obsolete.ts"]);
    assert.deepEqual(result.commits[0]?.defensiveComments, []);

    // An empty commit yields metadata but no patch, and must not be dropped from the window.
    commitRepo(dir, { subject: "empty commit", dateIso: COMMIT_DATES.third }, ["--allow-empty"]);
    const withEmpty = await source().scanCommits({ workspaceRoot: dir });
    assert.deepEqual(
      withEmpty.commits.map((commit) => commit.subject),
      ["empty commit", "delete obsolete", "add obsolete"],
    );
    assert.deepEqual(withEmpty.commits[0]?.changedPaths, []);
    assert.deepEqual(withEmpty.commits[0]?.defensiveComments, []);
  });

  it("parses paths containing spaces and non-ASCII characters", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "my file.txt", "space\n");
    writeRepoFile(dir, "üñí.txt", "unicode\n");
    commitRepo(dir, { subject: "odd paths", dateIso: COMMIT_DATES.first });
    writeRepoFile(dir, "my file.txt", "space changed\n");
    removeRepoFile(dir, "üñí.txt");
    commitRepo(dir, { subject: "odd paths 2", dateIso: COMMIT_DATES.second });

    const result = await source().scanCommits({ workspaceRoot: dir });

    assert.deepEqual(result.commits[0]?.changedPaths, ["my file.txt", "üñí.txt"]);
    assert.deepEqual(result.commits[1]?.changedPaths, ["my file.txt", "üñí.txt"]);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Range selection                                                                              */
/* -------------------------------------------------------------------------------------------- */

describe("GitCommitHarvestSource — range selection", () => {
  it("scans (sinceCommitSha..head] and honors limit", async (t) => {
    const { dir, first, second, third } = seedThreeCommits(t);

    const window = await source().scanCommits({ workspaceRoot: dir, sinceCommitSha: first });

    assert.equal(window.headCommitSha, third);
    assert.deepEqual(
      window.commits.map((commit) => commit.commitSha),
      [third, second],
    );

    const limited = await source().scanCommits({
      workspaceRoot: dir,
      sinceCommitSha: first,
      limit: 1,
    });
    assert.deepEqual(
      limited.commits.map((commit) => commit.commitSha),
      [third],
    );
  });

  it("resolves an empty range when sinceCommitSha equals head", async (t) => {
    const { dir, third } = seedThreeCommits(t);

    const result = await source().scanCommits({ workspaceRoot: dir, sinceCommitSha: third });

    assert.equal(result.headCommitSha, third);
    assert.deepEqual(result.commits, []);
  });

  it("falls back to sinceIso when sinceCommitSha is a fabricated 40-hex SHA", async (t) => {
    const { dir, third } = seedThreeCommits(t);
    const fabricated = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef";

    const result = await source().scanCommits({
      workspaceRoot: dir,
      sinceCommitSha: fabricated,
      sinceIso: "2026-01-01T12:00:00+00:00",
    });

    assert.equal(result.headCommitSha, third);
    assert.deepEqual(
      result.commits.map((commit) => commit.subject),
      ["third", "second"],
    );
  });

  it("falls back to sinceIso for a SHA from a foreign repository", async (t) => {
    const foreignRepo = makeRepo(t);
    writeRepoFile(foreignRepo, "foreign.txt", "foreign\n");
    const foreignSha = commitRepo(foreignRepo, {
      subject: "foreign",
      dateIso: COMMIT_DATES.first,
    });

    const { dir } = seedThreeCommits(t);
    const result = await source().scanCommits({
      workspaceRoot: dir,
      sinceCommitSha: foreignSha,
      sinceIso: "2026-01-01T12:00:00+00:00",
    });

    assert.deepEqual(
      result.commits.map((commit) => commit.subject),
      ["third", "second"],
    );
  });

  it("honors untilIso as an upper bound and default limit when no lower bound is given", async (t) => {
    const { dir } = seedThreeCommits(t);

    const bounded = await source().scanCommits({
      workspaceRoot: dir,
      untilIso: "2026-01-02T12:00:00+00:00",
    });
    assert.deepEqual(
      bounded.commits.map((commit) => commit.subject),
      ["second", "first"],
    );

    // No bounds at all: a bounded `--max-count` scan of the canonical ref (never unbounded).
    const unboundedArgs = await source().scanCommits({ workspaceRoot: dir });
    assert.deepEqual(
      unboundedArgs.commits.map((commit) => commit.subject),
      ["third", "second", "first"],
    );
  });

  it("scans the canonical ref override instead of refs/heads/main", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "main.txt", "main\n");
    const mainHead = commitRepo(dir, { subject: "main commit", dateIso: COMMIT_DATES.first });
    git(dir, ["checkout", "-q", "-b", "feature"]);
    writeRepoFile(dir, "feature.txt", "feature\n");
    const featureHead = commitRepo(dir, {
      subject: "feature commit",
      dateIso: COMMIT_DATES.second,
    });

    const defaultScan = await source().scanCommits({ workspaceRoot: dir });
    assert.equal(defaultScan.headCommitSha, mainHead);
    assert.deepEqual(
      defaultScan.commits.map((commit) => commit.commitSha),
      [mainHead],
    );

    const featureScan = await source().scanCommits({
      workspaceRoot: dir,
      canonicalRef: "refs/heads/feature",
    });
    assert.equal(featureScan.headCommitSha, featureHead);
    assert.deepEqual(
      featureScan.commits.map((commit) => commit.commitSha),
      [featureHead, mainHead],
    );
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Defensive comment excerpts                                                                   */
/* -------------------------------------------------------------------------------------------- */

const GUARD_FILE_SOURCE = [
  "// invariant: callers must hold the exclusive landing lock before mutating canonical refs so parallel worker sessions never clobber shared repository branch pointers during atomic updates across isolated worktrees",
  "export function guard(): void {}",
  "# workaround for upstream parser bug when streaming concatenated archives across child process pipes without framing boundaries during background session scans on large repositories with binary blobs",
  "/*",
  " * caveat: only safe during early process bootstrap before worker threads attach shared SQLite handles or open concurrent write transactions against local sidecars inside the active workspace directory",
  " */",
  "/* subtle race when the outbound event queue drains concurrently with transport teardown while buffered frames are still flushing over the IPC channel during graceful shutdown */",
  "// must not touch global process environment state inside request handlers because concurrent workspace runtimes execute in the same host process and share identical environment variables",
  "export const trailing = 1;",
  "// ordinary comment with fewer words and no cue",
  "",
].join("\n");

describe("GitCommitHarvestSource — defensive comment excerpts", () => {
  it("extracts added comment lines with exact path, NEW line number, cue, and stripped text", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "src/guard.ts", GUARD_FILE_SOURCE);
    commitRepo(dir, { subject: "add guard", dateIso: COMMIT_DATES.first });

    const result = await source().scanCommits({ workspaceRoot: dir });

    const comments = result.commits[0]?.defensiveComments ?? [];
    assert.deepEqual(comments, [
      {
        relativePath: "src/guard.ts",
        lineNumber: 1,
        commentText:
          "invariant: callers must hold the exclusive landing lock before mutating canonical refs so parallel worker sessions never clobber shared repository branch pointers during atomic updates across isolated worktrees",
        matchedCue: "invariant",
      },
      {
        relativePath: "src/guard.ts",
        lineNumber: 3,
        commentText:
          "workaround for upstream parser bug when streaming concatenated archives across child process pipes without framing boundaries during background session scans on large repositories with binary blobs",
        matchedCue: "workaround",
      },
      {
        relativePath: "src/guard.ts",
        lineNumber: 5,
        commentText:
          "caveat: only safe during early process bootstrap before worker threads attach shared SQLite handles or open concurrent write transactions against local sidecars inside the active workspace directory",
        matchedCue: "caveat",
      },
      {
        relativePath: "src/guard.ts",
        lineNumber: 7,
        commentText:
          "subtle race when the outbound event queue drains concurrently with transport teardown while buffered frames are still flushing over the IPC channel during graceful shutdown",
        matchedCue: "race",
      },
      {
        relativePath: "src/guard.ts",
        lineNumber: 8,
        commentText:
          "must not touch global process environment state inside request handlers because concurrent workspace runtimes execute in the same host process and share identical environment variables",
        matchedCue: "must not",
      },
    ]);
  });

  it("tracks new-file line numbers after earlier additions and ignores deleted comments", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(
      dir,
      "src/legacy.ts",
      "// landmine: do not remove this fallback branch because older persisted session headers omit the schema version field when replayed from cold storage archives before migration completes\nlet x = 1;\n",
    );
    const first = commitRepo(dir, { subject: "add legacy", dateIso: COMMIT_DATES.first });
    removeRepoFile(dir, "src/legacy.ts");
    writeRepoFile(dir, "src/legacy.ts", "let x = 2;\n");
    commitRepo(dir, { subject: "delete defensive comment", dateIso: COMMIT_DATES.second });

    const all = await source().scanCommits({ workspaceRoot: dir });
    // The added comment is reported once, from the commit that added it...
    assert.deepEqual(all.commits[1]?.defensiveComments, [
      {
        relativePath: "src/legacy.ts",
        lineNumber: 1,
        commentText:
          "landmine: do not remove this fallback branch because older persisted session headers omit the schema version field when replayed from cold storage archives before migration completes",
        matchedCue: "landmine",
      },
    ]);
    // ...while the deleting commit's `-…` line is never reported as an added comment.
    assert.deepEqual(all.commits[0]?.defensiveComments, []);

    // Scanning only the deleting commit must not surface the removed comment either.
    const deletionOnly = await source().scanCommits({ workspaceRoot: dir, sinceCommitSha: first });
    assert.deepEqual(
      deletionOnly.commits.map((commit) => commit.defensiveComments),
      [[]],
    );
  });

  it("advances line numbers only for added lines inside hunk new-file coordinates", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(
      dir,
      "src/counter.ts",
      ["line one", "line two", "line three", "line four", "line five"].join("\n") + "\n",
    );
    commitRepo(dir, { subject: "seed counter", dateIso: COMMIT_DATES.first });
    writeRepoFile(
      dir,
      "src/counter.ts",
      [
        "line one",
        "// do not reorder these initialization steps because the schema migration check reads pragma user_version before preparing any cached statements on the active database connection",
        "line two",
        "line three",
        "line four",
        "line five",
        "// footgun: byte offset math is off by one whenever multi-byte UTF-8 sequences straddle chunk boundaries during incremental frame scanning across streamed binary session payloads",
      ].join("\n") + "\n",
    );
    commitRepo(dir, { subject: "insert comments", dateIso: COMMIT_DATES.second });

    const result = await source().scanCommits({ workspaceRoot: dir });

    assert.deepEqual(result.commits[0]?.defensiveComments, [
      {
        relativePath: "src/counter.ts",
        lineNumber: 2,
        commentText:
          "do not reorder these initialization steps because the schema migration check reads pragma user_version before preparing any cached statements on the active database connection",
        matchedCue: "do not",
      },
      {
        relativePath: "src/counter.ts",
        lineNumber: 7,
        commentText:
          "footgun: byte offset math is off by one whenever multi-byte UTF-8 sequences straddle chunk boundaries during incremental frame scanning across streamed binary session payloads",
        matchedCue: "footgun",
      },
    ]);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Work-ref canonicalization                                                                    */
/* -------------------------------------------------------------------------------------------- */

describe("GitCommitHarvestSource — referencedWorkRefs", () => {
  it("preserves linear:// URIs and canonicalizes bare WOS-/WIZ-/P-WOS- ids from subject + body", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "work.txt", "work\n");
    commitRepo(dir, {
      subject: "fix: unblock WOS-42 and P-WOS-17",
      body: "Cross-checked wos-7 with linear://P-WOS-17. Earlier work in linear://WIZ-3.",
      dateIso: COMMIT_DATES.first,
    });

    const result = await source().scanCommits({ workspaceRoot: dir });

    assert.deepEqual(result.commits[0]?.referencedWorkRefs, [
      "linear://P-WOS-17",
      "linear://WIZ-3",
      "linear://WOS-42",
      "linear://WOS-7",
    ]);
  });

  it("supports configurable issueKeyPrefixes with safe regex escaping", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "work.txt", "work\n");
    commitRepo(dir, {
      subject: "feat: ship ENG-12 and OPS.CORE-9 (ignores WOS-42)",
      body: "Follow-up P-ENG-4.",
      dateIso: COMMIT_DATES.first,
    });

    const customSource = new GitCommitHarvestSource({
      issueKeyPrefixes: ["ENG", "OPS.CORE"],
    });
    const result = await customSource.scanCommits({ workspaceRoot: dir });

    assert.deepEqual(result.commits[0]?.referencedWorkRefs, [
      "linear://ENG-12",
      "linear://OPS.CORE-9",
      "linear://P-ENG-4",
    ]);
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Errors                                                                                       */
/* -------------------------------------------------------------------------------------------- */

function captureScanError(error: unknown): GitCommitScanError {
  assert.ok(error instanceof GitCommitScanError, `expected GitCommitScanError, got ${String(error)}`);
  return error;
}

/** Awaits a scan that must reject and returns the typed `GitCommitScanError`. */
async function expectScanRejection(scan: Promise<unknown>): Promise<GitCommitScanError> {
  try {
    await scan;
  } catch (error) {
    return captureScanError(error);
  }
  assert.fail("expected scanCommits to reject");
}

describe("GitCommitHarvestSource — typed errors", () => {
  it("throws NOT_A_GIT_REPO for a non-Git directory and folds Git's diagnostic text", async (t) => {
    const dir = makeTempDir(t);

    const scanError = await expectScanRejection(source().scanCommits({ workspaceRoot: dir }));

    assert.equal(scanError.code, "NOT_A_GIT_REPO");
    assert.match(scanError.message, /not a git repository/i);
    assert.ok(scanError.cause instanceof Error, "child error must be preserved as `cause`");
    assert.equal(scanError.workspaceRoot, path.resolve(dir));
    assert.equal(scanError.ref, "refs/heads/main");
  });

  it("throws UNRESOLVABLE_REF when the canonical ref does not resolve to a commit", async (t) => {
    const dir = makeRepo(t);
    writeRepoFile(dir, "a.txt", "a\n");
    commitRepo(dir, { subject: "only commit", dateIso: COMMIT_DATES.first });

    const scanError = await expectScanRejection(
      source().scanCommits({
        workspaceRoot: dir,
        canonicalRef: "refs/heads/does-not-exist",
      }),
    );

    assert.equal(scanError.code, "UNRESOLVABLE_REF");
    assert.match(scanError.message, /refs\/heads\/does-not-exist/u);
    assert.ok(scanError.cause !== undefined);
  });

  it("honors a pre-aborted signal with a DOMException-style AbortError", async (t) => {
    const { dir } = seedThreeCommits(t);
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () => source().scanCommits({ workspaceRoot: dir, signal: controller.signal }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.name, "AbortError");
        return true;
      },
    );
  });
});

/* -------------------------------------------------------------------------------------------- */
/* Child-process stderr probe (`WOS-15`)                                                        */
/* -------------------------------------------------------------------------------------------- */

/**
 * Runs inside a fresh Node process so the parent test observes exactly what a *parent*
 * process's `stderr` would receive: `execFileSync` re-echoes an un-pinned child `stderr`
 * there, which is precisely the leak this suite guards against.
 *
 * Emits one JSON document on stdout describing the thrown `GitCommitScanError` (if any).
 */
const CHILD_PROBE_SOURCE = `
const moduleUrl = process.argv[2];
const workspaceRoot = process.argv[3];

const { GitCommitHarvestSource, GitCommitScanError } = await import(moduleUrl);

let outcome;
try {
  await new GitCommitHarvestSource().scanCommits({ workspaceRoot });
  outcome = { threw: false, isGitCommitScanError: false, code: null, message: "" };
} catch (error) {
  outcome = {
    threw: true,
    isGitCommitScanError: error instanceof GitCommitScanError,
    code: typeof error.code === "string" ? error.code : null,
    message: error instanceof Error ? error.message : String(error),
  };
}
process.stdout.write(JSON.stringify(outcome));
`;

interface ChildProbeOutcome {
  readonly threw: boolean;
  readonly isGitCommitScanError: boolean;
  readonly code: string | null;
  readonly message: string;
}

interface ChildProbeRun {
  readonly outcome: ChildProbeOutcome;
  /** The child process's `stderr`; must be `""` when the Git stderr suppression holds. */
  readonly stderr: string;
}

function runChildProbe(
  t: { after: (fn: () => void) => void },
  workspaceRoot: string,
): ChildProbeRun {
  assert.ok(
    fs.existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "git-commit-source.js")),
    "the built git-commit-source.js module is missing; build @wikiwiz/core before running this suite",
  );
  const probeDir = makeTempDir(t);
  const probePath = path.join(probeDir, "stderr-probe.mjs");
  fs.writeFileSync(probePath, CHILD_PROBE_SOURCE, "utf8");

  const result = spawnSync(
    process.execPath,
    [probePath, GIT_COMMIT_SOURCE_MODULE_URL, workspaceRoot],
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

describe("GitCommitHarvestSource — suppresses raw child git stderr (WOS-15)", () => {
  it("writes 0 bytes to stderr for a non-Git directory while preserving NOT_A_GIT_REPO diagnostics", async (t) => {
    const dir = makeTempDir(t);

    const { outcome, stderr } = runChildProbe(t, dir);

    assert.equal(
      stderr,
      "",
      "a failing `git rev-parse` must not echo raw child stderr onto the parent process's stderr",
    );
    assert.equal(outcome.threw, true);
    assert.equal(outcome.isGitCommitScanError, true);
    assert.equal(outcome.code, "NOT_A_GIT_REPO");
    // The captured child stderr text must still be folded into the thrown message.
    assert.match(outcome.message, /not a git repository/i);
  });

  it("writes 0 bytes to stderr when the canonical ref is unresolvable", async (t) => {
    // A repository whose only branch is `trunk`: the default canonical ref is absent, so the
    // head resolution fails while the child `git rev-parse --verify` diagnostic stays captured.
    const repo = makeRepo(t);
    writeRepoFile(repo, "a.txt", "a\n");
    commitRepo(repo, { subject: "trunk commit", dateIso: COMMIT_DATES.first });
    git(repo, ["checkout", "-q", "-b", "trunk"]);
    git(repo, ["branch", "-q", "-D", "main"]);

    const { outcome, stderr } = runChildProbe(t, repo);

    assert.equal(stderr, "", "a failing `git rev-parse --verify` must not echo child stderr");
    assert.equal(outcome.threw, true);
    assert.equal(outcome.isGitCommitScanError, true);
    assert.equal(outcome.code, "UNRESOLVABLE_REF");
    assert.match(outcome.message, /refs\/heads\/main/u);
  });
});
