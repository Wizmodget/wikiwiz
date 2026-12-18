/**
 * Harvester Signal Hygiene & Real Git History Suite (`WOS-35`, `P-WOS-30`).
 *
 * Covers every WOS-35 Harvester acceptance criterion:
 * 1. Deterministic exclusion of test/fixture/mock paths (`**\/test\/**`, `**\/tests\/**`,
 *    `**\/__tests__\/**`, `**\/*.test.*`, `**\/*.spec.*`, `**\/fixtures\/**`) unless an explicit
 *    production code path is implicated.
 * 2. Stripping of JSDoc/Markdown list prefixes (`* -`, `// 1.`, leading `*`) and rejection of
 *    self-referential cue matches (`['landmine', 'killed-approach']`, CSS rules like
 *    `'400' and '500' font weights ONLY (never '600')`, substring false hits like `whenever` /
 *    `Trace`, JSDoc headers, and comments under 24 meaningful words).
 * 3. Clean human-readable provenance bullets instead of raw `git://commit/... (git-commit) —`
 *    machine tuples.
 * 4. Empirical verification against the real WikiWiz git history that `runDailyHarvest` emits
 *    `0` candidates from `test/**` or JSDoc comment headers.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DeterministicRuleSynthesizer,
  GitCommitHarvestSource,
  MIN_MEANINGFUL_DEFENSIVE_COMMENT_WORDS,
  countMeaningfulWords,
  createDailyHarvester,
  evaluateDefensiveCommentHygiene,
  findOperationalDefensiveCue,
  formatHumanProvenanceBullet,
  isCommentPathEligible,
  isTestOrFixturePath,
  openStagingStoreInMemory,
  parseWikiNode,
  stripCommentPrefixes,
} from "@wikiwiz/core";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

function findWikiWizWorkspaceRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    if (fs.existsSync(path.join(current, ".wikiwiz", "config.yaml"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.resolve(startDir, "../../../../..");
}

const REAL_WIKIWIZ_ROOT = (() => {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml"))) {
    return override;
  }
  return findWikiWizWorkspaceRoot(THIS_DIR);
})();

function makeTempGitRepo(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos35-harvester-hygiene-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", dir], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return dir;
}

function commitFiles(
  dir: string,
  files: Readonly<Record<string, string>>,
  subject: string,
): string {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, ...relPath.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  execFileSync("git", ["-C", dir, "add", "-A"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=Hygiene Test",
      "-c",
      "user.email=hygiene@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      subject,
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: "2026-12-01T08:00:00Z",
        GIT_COMMITTER_DATE: "2026-12-01T08:00:00Z",
      },
    },
  );
  return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

describe("Harvester Signal Hygiene (`WOS-35`)", () => {
  it("excludes test, fixture, and mock paths unless an explicit production code path is implicated", async (t) => {
    assert.equal(isTestOrFixturePath("packages/core/test/eval/clean-room-eval.test.ts"), true);
    assert.equal(isTestOrFixturePath("packages/dsh-plugin/tests/client/view.tsx"), true);
    assert.equal(isTestOrFixturePath("packages/core/src/__tests__/helper.ts"), true);
    assert.equal(isTestOrFixturePath("packages/core/src/compiler/audit.test.ts"), true);
    assert.equal(isTestOrFixturePath("packages/core/src/compiler/audit.spec.ts"), true);
    assert.equal(isTestOrFixturePath("packages/core/fixtures/sample.ts"), true);
    assert.equal(isTestOrFixturePath("packages/core/src/contracts/fixtures.ts"), true);
    assert.equal(isTestOrFixturePath("packages/core/src/harvester/daily-harvester.ts"), false);

    const genericTestComment =
      "landmine: mock transport fixture responses must never reorder queued promises while simulating concurrent pagination pages inside this unit suite";
    assert.equal(
      isCommentPathEligible("packages/core/test/harvester/mock.ts", genericTestComment),
      false,
    );

    const productionImplicatingComment =
      "landmine: regression guard because packages/core/src/storage/sidecar.ts must never execute pragma user_version schema migrations outside an immediate write transaction when concurrent worker processes open local sidecars";
    assert.equal(
      isCommentPathEligible(
        "packages/core/test/storage/sidecar.test.ts",
        productionImplicatingComment,
      ),
      true,
    );

    // End-to-end through GitCommitHarvestSource on a real git commit:
    const repo = makeTempGitRepo(t);
    commitFiles(
      repo,
      {
        "packages/app/test/unit.test.ts": `// ${genericTestComment} across synthetic test runs\nexport const a = 1;\n`,
        "packages/app/tests/helper.ts": `// ${genericTestComment} across synthetic test runs\nexport const b = 1;\n`,
        "packages/app/src/__tests__/snap.ts": `// ${genericTestComment} across synthetic test runs\nexport const c = 1;\n`,
        "packages/app/src/widget.spec.ts": `// ${genericTestComment} across synthetic test runs\nexport const d = 1;\n`,
        "packages/app/fixtures/seed.ts": `// ${genericTestComment} across synthetic test runs\nexport const e = 1;\n`,
        "packages/app/test/implicated.test.ts": `// ${productionImplicatingComment}\nexport const f = 1;\n`,
      },
      "Add test files and one production-implicating regression comment",
    );

    const scan = await new GitCommitHarvestSource().scanCommits({ workspaceRoot: repo });
    const comments = scan.commits[0]?.defensiveComments ?? [];
    assert.equal(comments.length, 1);
    assert.equal(comments[0]?.relativePath, "packages/app/test/implicated.test.ts");
    assert.ok(comments[0]?.commentText.includes("packages/core/src/storage/sidecar.ts"));
  });

  it("strips JSDoc/Markdown list prefixes and rejects self-referential cues, CSS rules, JSDoc headers, and <24-word comments", () => {
    assert.equal(
      stripCommentPrefixes("* - `400` and `500` font weights ONLY (never `600`)"),
      "`400` and `500` font weights ONLY (never `600`)",
    );
    assert.equal(
      stripCommentPrefixes("// 1. Settled baseline items never show status dots"),
      "Settled baseline items never show status dots",
    );
    assert.equal(
      stripCommentPrefixes(" * Leading star JSDoc line without prefix noise"),
      "Leading star JSDoc line without prefix noise",
    );

    // Self-referential cue literals & substring false matches:
    assert.equal(findOperationalDefensiveCue("const cues = ['landmine', 'killed-approach'];"), null);
    assert.equal(
      findOperationalDefensiveCue(
        "('arch-contracts', 'landmine-ui', 'playbook-harvest', 'killed-approach-old') are lit!",
      ),
      null,
    );
    assert.equal(
      findOperationalDefensiveCue("Causal Graph Index, Connector Deduplication & Transitive Trace Engine"),
      null,
    );
    assert.equal(
      findOperationalDefensiveCue("Quotes human-facing strings whenever they contain whitespace."),
      null,
    );

    // CSS rule comment rejection (even when padded well past 24 meaningful words):
    const longCssRule =
      "// * - '400' and '500' font weights ONLY (never '600' or '700' bold weights) across every component stylesheet so body typography and section headings remain calm and balanced across light and dark themes";
    assert.ok(countMeaningfulWords(stripCommentPrefixes(longCssRule)) >= MIN_MEANINGFUL_DEFENSIVE_COMMENT_WORDS);
    assert.equal(
      evaluateDefensiveCommentHygiene({
        relativePath: "packages/dsh-plugin/src/client/design-system/styles.ts",
        rawComment: longCssRule,
      }),
      null,
    );

    // JSDoc docblock header rejection:
    const jsdocHeader = [
      "/**",
      " * Module overview explaining why callers never mutate canonical truth directly",
      " * and instead route every change through staging proposals with optimistic hashes.",
      " * @param input Canonical node payload to validate before staging.",
      " */",
    ];
    assert.equal(
      evaluateDefensiveCommentHygiene({
        relativePath: "packages/core/src/storage/staging-store.ts",
        rawComment: jsdocHeader.join("\n"),
        rawLines: jsdocHeader,
        startLineNumber: 1,
      }),
      null,
    );

    // Under-24-word operational comment rejection:
    const shortOperational = "// landmine: never call zstdDecompressSync once on concatenated frames.";
    assert.ok(countMeaningfulWords(stripCommentPrefixes(shortOperational)) < MIN_MEANINGFUL_DEFENSIVE_COMMENT_WORDS);
    assert.equal(
      evaluateDefensiveCommentHygiene({
        relativePath: "packages/core/src/harvester/zstd-frames.ts",
        rawComment: shortOperational,
      }),
      null,
    );
  });

  it("formats candidate Markdown with clean human-readable provenance bullets instead of raw machine tuples", async () => {
    assert.equal(
      formatHumanProvenanceBullet({
        uri: "git://commit/6f110ea426757d6420692d5ac71c6cc5feae9ffa",
        kind: "git-commit",
        excerpt: "Lock Cut 1 contracts",
      }),
      "- Commit `6f110ea` (Lock Cut 1 contracts)",
    );
    assert.equal(
      formatHumanProvenanceBullet({
        uri: "file://packages/core/src/harvester/zstd-frames.ts",
        kind: "file-path",
        excerpt: "packages/core/src/harvester/zstd-frames.ts:24 (matched cue 'landmine')",
      }),
      "- Source at `packages/core/src/harvester/zstd-frames.ts:24` (matched cue 'landmine')",
    );
    assert.equal(
      formatHumanProvenanceBullet({
        uri: "linear://WOS-35",
        kind: "work-ref",
      }),
      "- Issue `WOS-35`",
    );

    const synthesizer = new DeterministicRuleSynthesizer();
    const proposals = await synthesizer.synthesizeProposals(
      {
        workspaceId: "hygiene-test-ws",
        windowSince: "2026-12-01T00:00:00.000Z",
        windowUntil: "2026-12-02T00:00:00.000Z",
        headCommitSha: "6f110ea426757d6420692d5ac71c6cc5feae9ffa",
        trajectories: [],
        commits: [
          {
            commitSha: "6f110ea426757d6420692d5ac71c6cc5feae9ffa",
            shortSha: "6f110ea",
            subject: "Harden frame boundary scanner",
            body: "",
            authorName: "Engineer",
            committedAtIso: "2026-12-01T10:00:00.000Z",
            changedPaths: ["packages/core/src/harvester/zstd-frames.ts"],
            defensiveComments: [
              {
                relativePath: "packages/core/src/harvester/zstd-frames.ts",
                lineNumber: 24,
                commentText:
                  "// 1. landmine: single-shot zstdDecompressSync stops after frame zero on concatenated session logs so every subsequent turn event is silently lost unless frames are scanned sequentially",
                matchedCue: "landmine",
              },
            ],
            referencedWorkRefs: ["linear://WOS-35"],
          },
        ],
        completedReceipts: [],
        escalationThreads: [],
      },
      {
        existingNodes: [],
        pendingProposals: [],
        playbookNode: null,
        maxProposals: 7,
      },
    );

    assert.equal(proposals.length, 1);
    const [proposal] = proposals;
    assert.ok(proposal !== undefined);
    assert.doesNotMatch(proposal.proposedMarkdown, /^# [^:\n]+:\s*(?:\*|-|\/\/|\d+\.)/mu);
    assert.doesNotMatch(proposal.proposedMarkdown, /git:\/\/commit\//u);
    assert.doesNotMatch(proposal.proposedMarkdown, /\(git-commit\)\s*—/u);
    assert.doesNotMatch(proposal.proposedMarkdown, /\(file-path\)\s*—/u);
    assert.doesNotMatch(proposal.proposedMarkdown, /\(work-ref\)/u);
    assert.match(proposal.proposedMarkdown, /- Commit `6f110ea` \(Harden frame boundary scanner\)/u);
    assert.match(
      proposal.proposedMarkdown,
      /- Source at `packages\/core\/src\/harvester\/zstd-frames\.ts:24` \(matched cue 'landmine'\)/u,
    );
    assert.match(proposal.proposedMarkdown, /- Issue `WOS-35`/u);
  });

  it("verifies against the real WikiWiz git history that `runDailyHarvest` emits 0 candidates from `test/**` or JSDoc comment headers", async (t) => {
    if (!fs.existsSync(path.join(REAL_WIKIWIZ_ROOT, ".wikiwiz", "config.yaml"))) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }

    const commitSource = new GitCommitHarvestSource();
    const fullScan = await commitSource.scanCommits({
      workspaceRoot: REAL_WIKIWIZ_ROOT,
      limit: 500,
    });
    if (fullScan.commits.length < 20) {
      t.skip(`expected >= 20 commits in ${REAL_WIKIWIZ_ROOT} (found ${fullScan.commits.length})`);
      return;
    }

    for (const commit of fullScan.commits) {
      for (const dc of commit.defensiveComments) {
        assert.equal(
          isTestOrFixturePath(dc.relativePath) &&
            !isCommentPathEligible(dc.relativePath, dc.commentText),
          false,
          `unexpected un-implicated test/fixture comment from ${dc.relativePath}:${String(dc.lineNumber)}`,
        );
        assert.equal(
          /(?:^|\/)(?:test|tests|__tests__|fixtures)(?:\/|$)|\.(?:test|spec)\./iu.test(
            dc.relativePath,
          ),
          false,
          `real WikiWiz history must emit 0 defensive comments from test/fixture paths (saw ${dc.relativePath}:${String(dc.lineNumber)})`,
        );
        assert.doesNotMatch(
          dc.commentText,
          /^(?:\*\s*-\s*|\*\s+|\/\*\*|\/\/\s*\d+\.)/u,
          `unstripped comment prefix in ${dc.relativePath}:${String(dc.lineNumber)}: ${dc.commentText}`,
        );
      }
    }

    const harvester = createDailyHarvester();
    const report = await harvester.runDailyHarvest({
      workspaceRoot: REAL_WIKIWIZ_ROOT,
      sinceIso: "2020-01-01T00:00:00.000Z",
      untilIso: "2030-01-01T00:00:00.000Z",
      maxProposals: 50,
      dryRun: true,
      trajectorySource: { scanTrajectories: async () => [] },
      executionAdapter: null,
    });

    assert.ok(report.run.commitsScanned >= 20);

    const stagingStore = openStagingStoreInMemory();
    try {
      for (const candidate of report.candidateProposals) {
        for (const ref of candidate.provenanceRefs) {
          if (ref.kind === "file-path") {
            const relPath = ref.uri.replace(/^file:\/\//u, "");
            assert.equal(
              /(?:^|\/)(?:test|tests|__tests__|fixtures)(?:\/|$)|\.(?:test|spec)\./iu.test(relPath),
              false,
              `candidate ${candidate.targetNodeId} originated from test/fixture file ${relPath}`,
            );
            assert.equal(
              /^wiki\/|\.mdx?$/iu.test(relPath),
              false,
              `candidate ${candidate.targetNodeId} originated from prose/wiki file ${relPath}`,
            );
          }
        }

        // Zero JSDoc comment header prefixes or raw machine provenance tuples:
        assert.doesNotMatch(candidate.proposedMarkdown, /^# [^:\n]+:\s*(?:\*|\/\*|\/\/|#)/mu);
        assert.doesNotMatch(candidate.proposedMarkdown, /\(git-commit\)\s*—/u);
        assert.doesNotMatch(candidate.proposedMarkdown, /\(file-path\)\s*—/u);
        assert.doesNotMatch(candidate.proposedMarkdown, /git:\/\/commit\//u);

        // Must pass both StagingStore validation and canonical WikiNode parsing cleanly:
        const staged = stagingStore.submitProposal(candidate);
        assert.equal(staged.status, "pending");
        if (candidate.operation === "create-node") {
          const parsed = parseWikiNode({
            rawMarkdown: candidate.proposedMarkdown,
            relativePath: candidate.targetRelativePath,
            workspaceId: "wikiwiz",
            vaultRole: "product-workspace",
            inherited: false,
            sourceRef: "refs/heads/main",
            commitSha: null,
            blobSha: null,
          });
          assert.ok(parsed.node !== null);
          assert.deepEqual(parsed.diagnostics, []);
        }
      }
    } finally {
      stagingStore.close();
    }
  });
});
