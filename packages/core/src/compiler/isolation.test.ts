/**
 * `D003` Compiler Isolation Guarantee suite for `context.compile` (`WOS-11`).
 *
 * `D003` §3 promises that unratified `exploratory` / `hypothesis` context can never silently
 * override human-signed rulings. Concretely this means:
 * - unratified entries carry `epistemicWarning: true`,
 * - they live ONLY in the dedicated `unratified-exploratory-notes` section,
 * - they are never injected at full `L2` resolution,
 * - `external-claims` packs contain no unratified context at all.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { CUT1_COMPILER_GOLDEN_CASES, CUT1_FIXTURE_SNAPSHOT } from "../contracts/index.js";
import type { ContextCompileRequest, WikiNode } from "../contracts/index.js";
import { computeContentSha256 } from "../parser/index.js";
import { createContextCompiler } from "./index.js";
import {
  createFixtureCompiler,
  entryById,
  includedNodeIds,
  sectionById,
  snapshotWithNode,
} from "./test-helpers.js";

const RATIFIED_STATUSES = new Set(["active-truth", "ratified-decision"]);
const UNRATIFIED_STATUSES = new Set(["exploratory", "hypothesis"]);

const HYPOTHESIS_RAW = `---
id: note-hypothesis-feed-density
type: note
status: hypothesis
owners: [agent-harvester]
scopes:
  - domain:monetization
---

# Hypothesis: Feed Ad Density

Unratified claim that one feed ad per three cards is tolerable for readers.
`;

const HYPOTHESIS_NODE: WikiNode = {
  id: "note-hypothesis-feed-density",
  type: "note",
  status: "hypothesis",
  owners: ["agent-harvester"],
  scopes: ["domain:monetization"],
  invariants: {},
  links: {},
  title: "Hypothesis: Feed Ad Density",
  body: "Unratified claim that one feed ad per three cards is tolerable for readers.",
  rawMarkdown: HYPOTHESIS_RAW,
  wikilinks: [],
  provenance: {
    workspaceId: CUT1_FIXTURE_SNAPSHOT.manifest.workspace.id,
    vaultRole: "product-workspace",
    inherited: false,
    sourceRef: CUT1_FIXTURE_SNAPSHOT.sourceRef,
    commitSha: CUT1_FIXTURE_SNAPSHOT.commitSha,
    blobSha: null,
    contentSha256: computeContentSha256(HYPOTHESIS_RAW),
    relativePath: "wiki/notes/note-hypothesis-feed-density.md",
  },
};

const HYPOTHESIS_SNAPSHOT = snapshotWithNode(CUT1_FIXTURE_SNAPSHOT, HYPOTHESIS_NODE);

function compileFixture(
  request: ContextCompileRequest,
  snapshot = CUT1_FIXTURE_SNAPSHOT,
) {
  return createFixtureCompiler({ snapshot }).compile(request);
}

test("golden 3: scope-matched exploratory notes are isolated, never L2", () => {
  const golden = CUT1_COMPILER_GOLDEN_CASES[2];
  const pack = compileFixture(golden.request);

  const entry = entryById(pack, "note-exploratory-banner-animation");
  assert.ok(entry !== undefined);
  assert.equal(entry.status, "exploratory");
  assert.equal(entry.epistemicWarning, true);
  assert.equal(entry.resolution, "L1");

  const unratified = sectionById(pack, "unratified-exploratory-notes");
  assert.ok(unratified !== undefined);
  assert.equal(unratified.epistemicAuthority, "unratified-exploratory");
  assert.deepEqual(unratified.nodeIds, ["note-exploratory-banner-animation"]);
  assert.ok(unratified.heading.includes("NOT HUMAN-RATIFIED"));

  for (const section of pack.sections) {
    if (section.id === "unratified-exploratory-notes") {
      continue;
    }
    assert.ok(
      !section.nodeIds.includes("note-exploratory-banner-animation"),
      `${section.id}: unratified entry leaked out of the isolated section`,
    );
  }

  // Section order puts all ratified authority BEFORE unratified notes in the payload.
  const ratifiedIndex = pack.renderedMarkdown.indexOf("## Human-Ratified Guardrails & Truth");
  const unratifiedIndex = pack.renderedMarkdown.indexOf(
    "## Unratified Exploratory Notes",
  );
  assert.ok(ratifiedIndex >= 0 && unratifiedIndex > ratifiedIndex);
});

test("golden 1: unratified notes absent from a pack with no isolated section", () => {
  const pack = compileFixture(CUT1_COMPILER_GOLDEN_CASES[0].request);
  assert.equal(sectionById(pack, "unratified-exploratory-notes"), undefined);
  assert.ok(!pack.renderedMarkdown.includes("NOT HUMAN-RATIFIED"));
  // The exploratory note is not smuggled into the navigation map either.
  assert.ok(!pack.workspaceMap.some((entry) => entry.nodeId === "note-exploratory-banner-animation"));
  for (const entry of pack.workspaceMap) {
    assert.ok(RATIFIED_STATUSES.has(entry.status), `${entry.nodeId}: map must be ratified-only`);
  }
});

test("external-claims excludes every exploratory/hypothesis needle", () => {
  const golden = CUT1_COMPILER_GOLDEN_CASES[1];
  const pack = compileFixture(golden.request);

  for (const entry of [...pack.entries, ...pack.workspaceMap]) {
    assert.ok(
      RATIFIED_STATUSES.has(entry.status),
      `${entry.nodeId}: external-claims leaked status "${entry.status}"`,
    );
    assert.equal(entry.epistemicWarning, false);
  }
  assert.ok(
    !pack.renderedMarkdown.includes("note-exploratory-banner-animation"),
    "unratified note leaked into external-claims payload",
  );
  assert.ok(
    !pack.renderedMarkdown.includes("NOT HUMAN-RATIFIED"),
    "external-claims pack must not need an unratified section",
  );
  for (const entry of pack.entries) {
    if (["spec", "strategic-bet", "architecture"].includes(entry.type)) {
      assert.equal(entry.delivery, "shipped", `${entry.nodeId}: unshipped spec leaked`);
    }
  }
  assert.ok(
    pack.diagnostics.excludedDeliveryIds.includes("note-exploratory-banner-animation"),
  );
});

test("external-claims ignores an allowedDeliveries override and locks to shipped", () => {
  const request: ContextCompileRequest = {
    scopes: ["surface:feed-ads"],
    audiencePosture: "external-claims",
    tokenBudget: 4000,
    allowedDeliveries: ["planned"],
  };
  const pack = compileFixture(request);
  assert.ok(!includedNodeIds(pack).includes("spec-ad-rendering"));
  // A packed decision may still *mention* the excluded spec as a `constrains` edge, but the
  // spec's own body/frontmatter must never be injected.
  assert.ok(!pack.renderedMarkdown.includes("id: spec-ad-rendering"));
  assert.ok(!pack.renderedMarkdown.includes("node: spec-ad-rendering"));
  assert.ok(includedNodeIds(pack).includes("spec-feed-core"));
  assert.ok(pack.diagnostics.excludedDeliveryIds.includes("spec-ad-rendering"));
});

test("builder includeExploratory:false filters unratified context", () => {
  const request: ContextCompileRequest = {
    scopes: ["domain:monetization"],
    audiencePosture: "builder",
    tokenBudget: 4000,
    includeExploratory: false,
  };
  const pack = compileFixture(request);
  assert.ok(!includedNodeIds(pack).includes("note-exploratory-banner-animation"));
  assert.ok(pack.diagnostics.excludedDeliveryIds.includes("note-exploratory-banner-animation"));
  for (const entry of pack.entries) {
    assert.ok(RATIFIED_STATUSES.has(entry.status));
  }
});

test("hypothesis nodes are flagged, isolated, and excluded under external-claims", () => {
  const builderRequest: ContextCompileRequest = {
    scopes: ["domain:monetization"],
    audiencePosture: "builder",
    tokenBudget: 4000,
    includeExploratory: true,
  };
  const builderPack = compileFixture(builderRequest, HYPOTHESIS_SNAPSHOT);
  const hypothesis = entryById(builderPack, HYPOTHESIS_NODE.id);
  assert.ok(hypothesis !== undefined, "hypothesis node must be eligible for a builder");
  assert.equal(hypothesis.epistemicWarning, true);
  assert.equal(hypothesis.resolution, "L1");
  assert.ok(
    (sectionById(builderPack, "unratified-exploratory-notes")?.nodeIds ?? []).includes(
      HYPOTHESIS_NODE.id,
    ),
  );
  assert.ok(!builderPack.workspaceMap.some((entry) => entry.nodeId === HYPOTHESIS_NODE.id));

  const externalPack = compileFixture(
    { ...builderRequest, audiencePosture: "external-claims" },
    HYPOTHESIS_SNAPSHOT,
  );
  assert.ok(!includedNodeIds(externalPack).includes(HYPOTHESIS_NODE.id));
  assert.ok(!externalPack.renderedMarkdown.includes(HYPOTHESIS_NODE.id));
  assert.ok(externalPack.diagnostics.excludedDeliveryIds.includes(HYPOTHESIS_NODE.id));

  const noExploratoryPack = compileFixture(
    { ...builderRequest, includeExploratory: false },
    HYPOTHESIS_SNAPSHOT,
  );
  assert.ok(!includedNodeIds(noExploratoryPack).includes(HYPOTHESIS_NODE.id));
});

test("every section token count reconciles with its authority class", () => {
  const pack = compileFixture(CUT1_COMPILER_GOLDEN_CASES[2].request);
  const expectedAuthority = {
    "supersession-tombstones": "tombstone",
    "ratified-guardrails-and-truth": "human-ratified",
    "causal-lineage-context": "human-ratified",
    "unratified-exploratory-notes": "unratified-exploratory",
    "workspace-l0-map": "navigation-map",
  } as const;
  for (const section of pack.sections) {
    assert.equal(section.epistemicAuthority, expectedAuthority[section.id]);
    const sectionEntries = pack.entries.filter((entry) =>
      section.nodeIds.includes(entry.nodeId),
    );
    const mapEntries = pack.workspaceMap.filter((entry) =>
      section.nodeIds.includes(entry.nodeId),
    );
    const tombstoneTokens =
      section.id === "supersession-tombstones" ? pack.budget.tombstoneTokens : 0;
    assert.equal(
      section.tokens,
      sectionEntries.reduce((total, entry) => total + entry.tokens, 0) +
        mapEntries.reduce((total, entry) => total + entry.tokens, 0) +
        tombstoneTokens,
      `${section.id}: section tokens must reconcile`,
    );
  }
});

test("unratified entries are the only epistemicWarning:true entries", () => {
  const pack = compileFixture(CUT1_COMPILER_GOLDEN_CASES[2].request);
  for (const entry of pack.entries) {
    assert.equal(entry.epistemicWarning, UNRATIFIED_STATUSES.has(entry.status));
  }
});

test("directional connections exclude peerReadsActive-only vaults and honor includeInherited:false", () => {
  const readablePeer: WikiNode = {
    ...HYPOTHESIS_NODE,
    id: "note-readable-peer",
    status: "active-truth",
    provenance: {
      ...HYPOTHESIS_NODE.provenance,
      workspaceId: "peer-readable",
      inherited: true,
      originKind: "peer-workspace",
      originWorkspaceId: "peer-readable",
      originWorkspaceName: "Readable Peer",
    },
  };
  const outboundOnlyPeer: WikiNode = {
    ...HYPOTHESIS_NODE,
    id: "note-they-read-only",
    status: "active-truth",
    provenance: {
      ...HYPOTHESIS_NODE.provenance,
      workspaceId: "peer-they-read",
      inherited: true,
      originKind: "peer-workspace",
      originWorkspaceId: "peer-they-read",
      originWorkspaceName: "They Read Peer",
    },
  };

  const directionalSnapshot = {
    ...CUT1_FIXTURE_SNAPSHOT,
    manifest: {
      ...CUT1_FIXTURE_SNAPSHOT.manifest,
      connections: [
        {
          targetWorkspaceId: "peer-readable",
          targetWorkspaceName: "Readable Peer",
          activeReadsPeer: true,
          peerReadsActive: false,
        },
        {
          targetWorkspaceId: "peer-they-read",
          targetWorkspaceName: "They Read Peer",
          activeReadsPeer: false,
          peerReadsActive: true,
        },
      ],
    },
    nodes: [...CUT1_FIXTURE_SNAPSHOT.nodes, readablePeer, outboundOnlyPeer].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    ),
  };

  const pack = compileFixture(
    { scopes: ["domain:monetization"], tokenBudget: 6000 },
    directionalSnapshot,
  );
  const ids = includedNodeIds(pack);
  assert.ok(ids.includes("note-readable-peer"), "activeReadsPeer:true must be included");
  assert.ok(!ids.includes("note-they-read-only"), "activeReadsPeer:false (They read) must be excluded");
  assert.ok(!pack.renderedMarkdown.includes("note-they-read-only"));

  const localOnlyPack = createFixtureCompiler({ snapshot: directionalSnapshot }).compile({
    scopes: ["domain:monetization"],
    tokenBudget: 6000,
  });
  assert.ok(includedNodeIds(localOnlyPack).includes("note-readable-peer"));

  const strictLocal = createContextCompiler({
    workspaceRoot: directionalSnapshot.workspaceRoot,
    vaultSource: { readSnapshot: () => directionalSnapshot },
    includeInherited: false,
  }).compile({
    scopes: ["domain:monetization"],
    tokenBudget: 6000,
  });
  assert.ok(!includedNodeIds(strictLocal).includes("note-readable-peer"));
  assert.ok(!includedNodeIds(strictLocal).includes("note-they-read-only"));
});
