/**
 * Deterministic structural doc-staleness Sweeper pass (`D015`, `WOS-99`).
 *
 * Proves the Harvester flags stale architecture/playbook/spec/landmine/`home` docs from landed Git
 * commits alone — **zero LLM calls, zero network** — for two signals:
 * 1. infrastructure/config anchor churn (Vercel -> Cloudflare migration fixture);
 * 2. significant churn inside a doc's declared `path:` scopes while the doc itself is untouched.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  HarvestedGitCommit,
  HarvesterInputBundle,
  HarvesterSynthesisContext,
  WikiNode,
} from "@wikiwiz/core";
import {
  DAILY_HARVESTER_TARGET_PROPOSAL_BAND,
  DeterministicRuleSynthesizer,
  STRUCTURAL_DOC_STALENESS_MIN_SCOPED_CHURN_PATHS,
  detectStructuralDocStaleness,
  pathMatchesScope,
  renderNeedsReviewMarkdown,
} from "@wikiwiz/core";

const WORKSPACE_ID = "wikiwiz";
const BASE_ISO = "2026-12-09T18:00:00.000Z";

function at(minutes: number): string {
  return new Date(Date.parse(BASE_ISO) + minutes * 60_000).toISOString();
}

function makeNode(overrides: Partial<WikiNode> & { id: string }): WikiNode {
  const defaults = overrides.needsReview === undefined ? {} : { needsReview: overrides.needsReview };
  const body = overrides.body ?? "Deploys run on Vercel with `vercel.json` redirects.\n";
  return {
    type: "architecture",
    status: "active-truth",
    owners: ["john"],
    scopes: ["path:packages/web/**"],
    invariants: {},
    links: {},
    title: "Deployment architecture",
    wikilinks: [],
    ...defaults,
    ...overrides,
    body,
    rawMarkdown:
      overrides.rawMarkdown ??
      `---\nid: ${overrides.id}\ntype: architecture\nstatus: active-truth\n---\n\n# Deployment architecture\n\n${body}`,
    provenance: overrides.provenance ?? {
      workspaceId: WORKSPACE_ID,
      vaultRole: "product-workspace",
      inherited: false,
      sourceRef: "refs/heads/main",
      commitSha: "a".repeat(40),
      blobSha: null,
      contentSha256: "c".repeat(64),
      relativePath: `wiki/architecture/${overrides.id}.md`,
    },
  };
}

function makeCommit(overrides: Partial<HarvestedGitCommit> = {}): HarvestedGitCommit {
  const commitSha = overrides.commitSha ?? "1".repeat(40);
  return {
    commitSha,
    shortSha: commitSha.slice(0, 7),
    subject: overrides.subject ?? "chore(deploy): migrate Vercel config to Cloudflare Workers",
    body: "",
    authorName: "Fixture Author",
    committedAtIso: at(5),
    changedPaths: ["vercel.json", "wrangler.jsonc", "packages/web/index.ts"],
    defensiveComments: [],
    referencedWorkRefs: [],
    ...overrides,
  };
}

function makeBundle(overrides: Partial<HarvesterInputBundle> = {}): HarvesterInputBundle {
  return {
    workspaceId: WORKSPACE_ID,
    windowSince: at(0),
    windowUntil: at(60),
    headCommitSha: "1".repeat(40),
    trajectories: [],
    commits: [],
    completedReceipts: [],
    escalationThreads: [],
    ...overrides,
  };
}

function makeContext(overrides: Partial<HarvesterSynthesisContext> = {}): HarvesterSynthesisContext {
  return {
    existingNodes: [],
    pendingProposals: [],
    playbookNode: null,
    maxProposals: DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max,
    ...overrides,
  };
}

describe("glob scope matching", () => {
  it("matches nested and direct paths with ** and *", () => {
    assert.equal(pathMatchesScope("path:packages/core/**", "packages/core/src/a.ts"), true);
    assert.equal(pathMatchesScope("path:packages/core/**", "packages/core/src/deep/a.ts"), true);
    assert.equal(pathMatchesScope("path:packages/core/*.ts", "packages/core/a.ts"), true);
    assert.equal(pathMatchesScope("path:packages/core/*.ts", "packages/core/src/a.ts"), false);
    assert.equal(pathMatchesScope("path:wiki/**", "apps/web/x.ts"), false);
    assert.equal(pathMatchesScope("domain:metabolism", "packages/core/a.ts"), false);
  });
});

describe("detectStructuralDocStaleness", () => {
  it("flags a Vercel-to-Cloudflare migration that never touched the architecture doc", () => {
    const node = makeNode({ id: "arch-deployment" });
    const findings = detectStructuralDocStaleness({
      nodes: [node],
      commits: [makeCommit()],
    });
    assert.equal(findings.length, 1);
    const finding = findings[0];
    assert.equal(finding?.kind, "infra-anchor");
    assert.deepEqual(finding?.changedPaths, ["vercel.json", "wrangler.jsonc"]);
    assert.deepEqual(finding?.anchorFamilies, ["cloudflare", "vercel"]);
    assert.match(finding?.summary ?? "", /vercel\.json/u);
    assert.match(finding?.summary ?? "", /wrangler\.jsonc/u);
    assert.match(finding?.summary ?? "", /arch-deployment\.md/u);
  });

  it("does not flag a doc the same commit explicitly updated", () => {
    const node = makeNode({ id: "arch-deployment" });
    const findings = detectStructuralDocStaleness({
      nodes: [node],
      commits: [
        makeCommit({ changedPaths: ["vercel.json", "wrangler.jsonc", node.provenance.relativePath] }),
      ],
    });
    assert.equal(findings.length, 0);
  });

  it("flags scoped churn at and above the deterministic threshold only", () => {
    const node = makeNode({
      id: "arch-core",
      scopes: ["path:packages/core/**"],
      body: "Core engine internals.\n",
    });
    const below = detectStructuralDocStaleness({
      nodes: [node],
      commits: [
        makeCommit({
          changedPaths: ["packages/core/src/a.ts", "packages/core/src/b.ts"],
        }),
      ],
    });
    assert.equal(below.length, 0);

    const above = detectStructuralDocStaleness({
      nodes: [node],
      commits: [
        makeCommit({
          changedPaths: [
            "packages/core/src/a.ts",
            "packages/core/src/b.ts",
            "packages/core/src/c.ts",
          ],
        }),
      ],
    });
    assert.equal(above.length, 1);
    assert.equal(above[0]?.kind, "scoped-churn");
    assert.equal(
      above[0]?.changedPaths.length >= STRUCTURAL_DOC_STALENESS_MIN_SCOPED_CHURN_PATHS,
      true,
    );
  });

  it("ignores dead docs and non-structural node types", () => {
    const archived = makeNode({ id: "arch-archived", status: "superseded" });
    const note = makeNode({ id: "note-one", type: "note" });
    const findings = detectStructuralDocStaleness({
      nodes: [archived, note],
      commits: [makeCommit()],
    });
    assert.equal(findings.length, 0);
  });
});

describe("DeterministicRuleSynthesizer structural staleness", () => {
  it("stages a flag-needs-review proposal naming changed files and commit SHAs with 0 LLM calls", async () => {
    const node = makeNode({ id: "arch-deployment" });
    const commit = makeCommit({ commitSha: "deadbee".padEnd(40, "f") });
    const synthesizer = new DeterministicRuleSynthesizer();
    const proposals = await synthesizer.synthesizeProposals(
      makeBundle({ commits: [commit] }),
      makeContext({ existingNodes: [node] }),
    );

    assert.equal(proposals.length, 1);
    const proposal = proposals[0];
    assert.ok(proposal !== undefined);
    assert.equal(proposal.operation, "flag-needs-review");
    assert.equal(proposal.targetNodeId, "arch-deployment");
    assert.equal(proposal.targetRelativePath, "wiki/architecture/arch-deployment.md");
    assert.equal(proposal.baseContentSha256, node.provenance.contentSha256);
    assert.match(proposal.proposedMarkdown, /needs_review: true/u);
    assert.match(proposal.rationale, /zero LLM calls/u);
    assert.match(proposal.rationale, /vercel\.json/u);
    assert.match(proposal.rationale, /wrangler\.jsonc/u);
    assert.match(proposal.rationale, /deadbee/u);
    assert.equal(
      proposal.provenanceRefs.some((ref) => ref.kind === "git-commit"),
      true,
    );
    assert.equal(
      proposal.provenanceRefs.some((ref) => ref.kind === "file-path" && ref.uri === "file://vercel.json"),
      true,
    );
  });

  it("is capped inside the playbook proposal band", async () => {
    const nodes = Array.from({ length: 6 }, (_unused, index) =>
      makeNode({ id: `arch-deployment-${String(index)}` }),
    );
    const proposals = await new DeterministicRuleSynthesizer().synthesizeProposals(
      makeBundle({ commits: [makeCommit()] }),
      makeContext({ existingNodes: nodes, maxProposals: DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max }),
    );
    assert.ok(proposals.length <= DAILY_HARVESTER_TARGET_PROPOSAL_BAND.max);
    assert.equal(proposals.length, 3);
    for (const proposal of proposals) {
      assert.equal(proposal.operation, "flag-needs-review");
    }
  });

  it("skips docs already flagged for review", async () => {
    const node = makeNode({ id: "arch-already-flagged", needsReview: true });
    const proposals = await new DeterministicRuleSynthesizer().synthesizeProposals(
      makeBundle({ commits: [makeCommit()] }),
      makeContext({ existingNodes: [node] }),
    );
    assert.equal(proposals.length, 0);
  });

  it("renders needs_review into frontmatter without duplicating the key", () => {
    const node = makeNode({ id: "arch-render" });
    const rendered = renderNeedsReviewMarkdown(node);
    assert.equal(rendered.split("needs_review:").length - 1, 1);
    assert.match(rendered, /status: active-truth\nneeds_review: true/u);
  });
});
