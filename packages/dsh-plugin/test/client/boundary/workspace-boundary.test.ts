/**
 * Multi-Workspace Boundary, Life Silo & Collection Grouping Primitives (`D012`, `WOS-82`).
 *
 * Pure-model coverage for the grouped Silo/Collection switcher, the quiet boundary pill, the
 * zero-YAML `workspace.configureBoundary` draft mapper, and the non-local provenance descriptors
 * locked by `WOS-78`. Everything here is deterministic and offline: no DOM, no RPC, no SQLite.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BOUNDARY_TEXT,
  boundaryText,
  buildConfigureBoundaryParams,
  createBoundaryDraft,
  dedupePeerPaths,
  describeBoundaryPill,
  describeDocumentOrigin,
  describeOriginReadOnlyNotice,
  groupWorkspacesIntoSwitcherSections,
  isNonLocalOrigin,
  NEW_COLLECTION_OPTION_VALUE,
  parentVaultLabel,
  resolveActiveSiloId,
  resolveBoundaryPillPresentation,
  resolveWorkspaceBoundaryMode,
  validateBoundaryDraft,
} from "@wikiwiz/ui/design-system/workspace-boundary.js";
import type {
  WikiWizCollectionSummary,
  WikiWizSiloSummary,
  WorkspaceSummary,
} from "../../../src/contracts/rpc.js";

const EM_DASH = "\u2014";

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    workspacePath: "/Users/test/WizOS/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 12,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...overrides,
  };
}

const SILOS: readonly WikiWizSiloSummary[] = [
  { siloId: "work", name: "Work", workspaceCount: 3 },
  { siloId: "personal", name: "Personal", workspaceCount: 2 },
  { siloId: "school", name: "School", workspaceCount: 1 },
];

const COLLECTIONS: readonly WikiWizCollectionSummary[] = [
  {
    collectionId: "acme",
    siloId: "work",
    name: "Acme",
    parentVaultPath: "~/org-vault",
    workspaceIds: ["wikiwiz", "billing"],
  },
  {
    collectionId: "cs-101",
    siloId: "school",
    name: "CS 101",
    parentVaultPath: "~/cs-profile",
    workspaceIds: ["cs-101"],
  },
];

describe("D012 multi-workspace boundary primitives (WOS-82)", () => {
  it("resolves the effective boundary mode from the locked D012 fields with a walled-garden default", () => {
    assert.equal(resolveWorkspaceBoundaryMode(null), "walled-garden");
    assert.equal(resolveWorkspaceBoundaryMode(makeWorkspace()), "walled-garden");
    assert.equal(
      resolveWorkspaceBoundaryMode(makeWorkspace({ boundaryMode: "inherits" })),
      "inherits",
    );
    assert.equal(
      resolveWorkspaceBoundaryMode(makeWorkspace({ inheritsFrom: "~/org-vault" })),
      "inherits",
    );
    assert.equal(
      resolveWorkspaceBoundaryMode(
        makeWorkspace({ inheritsFrom: "~/org-vault", peerPaths: ["../billing"] }),
      ),
      "peers",
      "legacy peer fields upgrade to peers mode",
    );
    assert.equal(
      resolveWorkspaceBoundaryMode(
        makeWorkspace({ boundaryMode: "walled-garden", peerPaths: ["../billing"] }),
      ),
      "walled-garden",
      "an explicit walled-garden mode wins over stale legacy peers",
    );
  });

  it("chooses the persisted silo, then the active workspace silo, then the first registry silo", () => {
    assert.equal(resolveActiveSiloId({ silos: SILOS }), "work");
    assert.equal(
      resolveActiveSiloId({ silos: SILOS, requestedSiloId: "school" }),
      "school",
      "an explicit persisted silo wins",
    );
    assert.equal(
      resolveActiveSiloId({ silos: SILOS, workspaceSiloId: "personal" }),
      "personal",
      "the active workspace silo wins over the registry order",
    );
    assert.equal(
      resolveActiveSiloId({ silos: SILOS, requestedSiloId: "retired-silo", workspaceSiloId: "personal" }),
      "personal",
      "an unknown persisted silo falls back instead of stranding the reader",
    );
    assert.equal(resolveActiveSiloId({}), null, "no silo registry means no silo scoping");
  });

  it("groups strictly inside the active Life Silo under Collection headers with a Standalone tail", () => {
    const workspaces: readonly WorkspaceSummary[] = [
      makeWorkspace({ workspaceId: "wikiwiz", name: "WikiWiz", siloId: "work", collectionId: "acme" }),
      makeWorkspace({
        workspaceId: "billing",
        name: "Billing",
        workspacePath: "/Users/test/WizOS/Billing",
        siloId: "work",
        collectionId: "acme",
      }),
      makeWorkspace({
        workspaceId: "journal",
        name: "Journal",
        workspacePath: "/Users/test/WizOS/Journal",
        siloId: "work",
      }),
      makeWorkspace({
        workspaceId: "personal-vault",
        name: "Personal vault",
        workspacePath: "/Users/test/WizOS/Personal",
        siloId: "personal",
      }),
      makeWorkspace({
        workspaceId: "cs-101",
        name: "CS 101",
        workspacePath: "/Users/test/WizOS/CS101",
        siloId: "school",
        collectionId: "cs-101",
      }),
    ];

    const work = groupWorkspacesIntoSwitcherSections({
      workspaces,
      collections: COLLECTIONS,
      silos: SILOS,
      requestedSiloId: "work",
    });
    assert.equal(work.activeSiloId, "work");
    assert.deepEqual(
      work.visibleWorkspaces.map((workspace) => workspace.workspaceId),
      ["wikiwiz", "billing", "journal"],
      "unrelated life contexts must stay out of the visible switcher list",
    );
    assert.equal(work.groups.length, 2);
    assert.deepEqual(work.groups[0], {
      kind: "collection",
      collectionId: "acme",
      name: "Acme",
      workspaces: [work.visibleWorkspaces[0], work.visibleWorkspaces[1]],
    });
    assert.equal(work.groups[1]?.kind, "standalone");
    assert.deepEqual(
      work.groups[1]?.workspaces.map((workspace) => workspace.workspaceId),
      ["journal"],
      "ungrouped repos sink into the Standalone / Walled group",
    );

    const school = groupWorkspacesIntoSwitcherSections({
      workspaces,
      collections: COLLECTIONS,
      silos: SILOS,
      requestedSiloId: "school",
    });
    assert.deepEqual(
      school.visibleWorkspaces.map((workspace) => workspace.workspaceId),
      ["cs-101"],
    );
    assert.deepEqual(
      school.groups.map((group) => (group.kind === "collection" ? group.name : "standalone")),
      ["CS 101"],
    );
  });

  it("never strands registry-less workspaces or Collections that are not in the registry", () => {
    const workspaces: readonly WorkspaceSummary[] = [
      makeWorkspace({ workspaceId: "wikiwiz", name: "WikiWiz", siloId: "work", collectionId: "acme" }),
      makeWorkspace({
        workspaceId: "legacy",
        name: "Legacy repo",
        workspacePath: "/Users/test/WizOS/Legacy",
      }),
      makeWorkspace({
        workspaceId: "orphan",
        name: "Orphan collection member",
        workspacePath: "/Users/test/WizOS/Orphan",
        siloId: "work",
        collectionId: "deleted-collection",
      }),
    ];
    const sections = groupWorkspacesIntoSwitcherSections({
      workspaces,
      collections: COLLECTIONS,
      silos: SILOS,
      requestedSiloId: "work",
    });
    assert.deepEqual(
      sections.visibleWorkspaces.map((workspace) => workspace.workspaceId),
      ["wikiwiz", "legacy", "orphan"],
      "a workspace without a silo id stays reachable instead of disappearing",
    );
    const standalone = sections.groups.find((group) => group.kind === "standalone");
    assert.ok(standalone);
    assert.deepEqual(
      standalone.workspaces.map((workspace) => workspace.workspaceId),
      ["legacy", "orphan"],
    );

    const noRegistry = groupWorkspacesIntoSwitcherSections({ workspaces });
    assert.equal(noRegistry.activeSiloId, null);
    assert.equal(noRegistry.groups.length, 1);
    assert.equal(noRegistry.groups[0]?.kind, "standalone");
    assert.equal(noRegistry.groups[0]?.workspaces.length, 3);
  });

  it("describes Walled, Inherits <Parent> and <N> linked peers pills with calm fallbacks", () => {
    assert.deepEqual(describeBoundaryPill(makeWorkspace()), {
      mode: "walled-garden",
      labelKey: "boundaryPillWalled",
      labelParams: {},
      shortLabel: "private",
    });

    const inherited = describeBoundaryPill(
      makeWorkspace({ boundaryMode: "inherits", inheritsFrom: "~/WizOS/org-vault/" }),
    );
    assert.equal(inherited.mode, "inherits");
    assert.equal(inherited.labelKey, "boundaryPillInherits");
    assert.deepEqual(inherited.labelParams, { parent: "org-vault" });
    assert.equal(parentVaultLabel("~/WizOS/org-vault/"), "org-vault");
    assert.equal(parentVaultLabel(""), null);
    assert.equal(parentVaultLabel(undefined), null);

    const single = describeBoundaryPill(
      makeWorkspace({ boundaryMode: "peers", peerPaths: ["../billing"] }),
    );
    assert.equal(single.labelKey, "boundaryPillPeersOne");
    assert.equal(single.shortLabel, "1 linked");

    const many = describeBoundaryPill(
      makeWorkspace({ boundaryMode: "peers", peerPaths: ["../billing", "../mobile", "  "] }),
    );
    assert.equal(many.labelKey, "boundaryPillPeers");
    assert.deepEqual(many.labelParams, { count: 2 });
    assert.equal(many.shortLabel, "2 linked");

    const combined = describeBoundaryPill(
      makeWorkspace({
        boundaryMode: "peers",
        inheritsFrom: "~/WizOS/org-vault",
        peerPaths: ["../billing", "../mobile"],
      }),
    );
    assert.equal(combined.labelKey, "boundaryPillCombined");
    assert.deepEqual(combined.labelParams, { parent: "org-vault", count: 2 });

    const bare = describeBoundaryPill(makeWorkspace({ boundaryMode: "peers" }));
    assert.equal(bare.labelKey, "boundaryPillPeersBare");
  });

  it("keeps the lone walled-workspace pill quiet until it is configured or touched", () => {
    const quiet = resolveBoundaryPillPresentation({
      workspace: makeWorkspace(),
      workspaceInitialized: true,
      boundaryTouched: false,
      workspaceCount: 1,
    });
    assert.deepEqual(quiet, { visible: true, quiet: true });

    const touched = resolveBoundaryPillPresentation({
      workspace: makeWorkspace(),
      workspaceInitialized: true,
      boundaryTouched: true,
      workspaceCount: 1,
    });
    assert.deepEqual(touched, { visible: true, quiet: false });

    const inherited = resolveBoundaryPillPresentation({
      workspace: makeWorkspace({ boundaryMode: "inherits", inheritsFrom: "~/org-vault" }),
      workspaceInitialized: true,
      boundaryTouched: false,
      workspaceCount: 1,
    });
    assert.deepEqual(inherited, { visible: true, quiet: false });

    const multi = resolveBoundaryPillPresentation({
      workspace: makeWorkspace(),
      workspaceInitialized: true,
      boundaryTouched: false,
      workspaceCount: 2,
    });
    assert.deepEqual(multi, { visible: true, quiet: false });

    const uninitialized = resolveBoundaryPillPresentation({
      workspace: makeWorkspace(),
      workspaceInitialized: false,
      boundaryTouched: false,
      workspaceCount: 1,
    });
    assert.deepEqual(uninitialized, { visible: false, quiet: true });

    const silo = resolveBoundaryPillPresentation({
      workspace: makeWorkspace({ siloId: "work" }),
      workspaceInitialized: true,
      boundaryTouched: false,
      workspaceCount: 1,
    });
    assert.deepEqual(silo, { visible: true, quiet: false });
  });

  it("describes non-local provenance pills and read-only notices while local docs stay bare", () => {
    assert.equal(isNonLocalOrigin("local"), false);
    assert.equal(isNonLocalOrigin(undefined), false);
    assert.equal(isNonLocalOrigin("inherited-parent"), true);
    assert.equal(isNonLocalOrigin("peer-workspace"), true);

    assert.equal(describeDocumentOrigin("local", "WikiWiz"), null);
    assert.equal(describeDocumentOrigin(undefined, undefined), null);

    const inherited = describeDocumentOrigin("inherited-parent", " Acme ");
    assert.ok(inherited);
    assert.equal(inherited.labelKey, "originPillInherited");
    assert.deepEqual(inherited.labelParams, { workspace: "Acme" });
    assert.equal(inherited.shortLabelKey, "originShortInherited");

    const bareInherited = describeDocumentOrigin("inherited-parent", "   ");
    assert.ok(bareInherited);
    assert.equal(bareInherited.labelKey, "originPillInheritedBare");

    const peer = describeDocumentOrigin("peer-workspace", "Billing");
    assert.ok(peer);
    assert.equal(peer.labelKey, "originPillPeer");
    assert.equal(peer.shortLabelKey, "originShortPeer");

    const notice = describeOriginReadOnlyNotice("peer-workspace", "Billing");
    assert.ok(notice);
    assert.equal(notice.labelKey, "originReadOnlyPeer");
    assert.deepEqual(notice.labelParams, { workspace: "Billing" });

    const fallbackNotice = describeOriginReadOnlyNotice("inherited-parent", null);
    assert.ok(fallbackNotice);
    assert.equal(fallbackNotice.labelKey, "originReadOnlyFallback");

    assert.equal(describeOriginReadOnlyNotice("local", "WikiWiz"), null);

    assert.equal(boundaryText(undefined, "originPillInherited", { workspace: "Acme" }), "Shared · Acme");
    assert.equal(boundaryText(undefined, "originPillPeer", { workspace: "Billing" }), "Linked · Billing");
    assert.equal(
      boundaryText((key) => (key === "boundaryPillWalled" ? "Private project" : key), "boundaryPillWalled"),
      "Private project",
      "an explicit shell translation wins over the local table",
    );
  });

  it("seeds, validates and maps the zero-YAML boundary draft onto workspace.configureBoundary", () => {
    const workspace = makeWorkspace({
      boundaryMode: "inherits",
      inheritsFrom: "~/org-vault",
      siloId: "work",
      collectionId: "acme",
    });
    const draft = createBoundaryDraft(workspace);
    assert.equal(draft.mode, "inherits");
    assert.equal(draft.inheritsFrom, "~/org-vault");
    assert.deepEqual(draft.peerPaths, []);
    assert.equal(draft.siloId, "work");
    assert.equal(draft.collectionId, "acme");

    assert.deepEqual(buildConfigureBoundaryParams(draft), {
      boundaryMode: "inherits",
      inheritsFrom: "~/org-vault",
      siloId: "work",
      collectionId: "acme",
    });

    // Self-inheritance and empty parent paths never leave the browser
    assert.deepEqual(validateBoundaryDraft({ ...draft, inheritsFrom: "  " }, workspace.workspacePath), {
      ok: false,
      errorKey: "boundaryErrorParentPathRequired",
    });
    assert.deepEqual(
      validateBoundaryDraft(
        { ...draft, inheritsFrom: "/Users/test/WizOS/WikiWiz/" },
        workspace.workspacePath,
      ),
      { ok: false, errorKey: "boundaryErrorSelfParent" },
    );

    // Peers dedupe deterministically, support parent+peers combined, and reject self links
    const peerDraft = {
      ...draft,
      mode: "peers" as const,
      shareWithParent: false,
      shareWithPeers: true,
      peerPaths: ["../billing", " ../billing/ ", "~/Projects/mobile"],
    };
    assert.deepEqual(dedupePeerPaths(peerDraft.peerPaths), ["../billing", "~/Projects/mobile"]);
    assert.deepEqual(validateBoundaryDraft(peerDraft, workspace.workspacePath), { ok: true });
    assert.deepEqual(
      buildConfigureBoundaryParams(peerDraft),
      {
        boundaryMode: "peers",
        peerPaths: ["../billing", "~/Projects/mobile"],
        siloId: "work",
        collectionId: "acme",
      },
      "parent path is omitted when parent sharing is unchecked",
    );
    // Combined parent + linked projects simultaneously sends both fields under peers mode
    assert.deepEqual(
      buildConfigureBoundaryParams({
        ...peerDraft,
        shareWithParent: true,
        shareWithPeers: true,
      }),
      {
        boundaryMode: "peers",
        inheritsFrom: "~/org-vault",
        peerPaths: ["../billing", "~/Projects/mobile"],
        siloId: "work",
        collectionId: "acme",
      },
      "combining parent knowledge and linked projects sends both fields",
    );
    assert.deepEqual(validateBoundaryDraft({ ...peerDraft, peerPaths: [] }, null), {
      ok: false,
      errorKey: "boundaryErrorPeerPathRequired",
    });
    assert.deepEqual(
      validateBoundaryDraft(
        { ...peerDraft, peerPaths: ["/Users/test/WizOS/WikiWiz"] },
        workspace.workspacePath,
      ),
      { ok: false, errorKey: "boundaryErrorSelfPeer" },
    );

    // Private mode clears the peer list and drops the parent/collection-name noise
    const walled = buildConfigureBoundaryParams({
      ...draft,
      mode: "walled-garden",
      shareWithParent: false,
      shareWithPeers: false,
      inheritsFrom: "~/org-vault",
      peerPaths: ["../billing"],
    });
    assert.deepEqual(walled, {
      boundaryMode: "walled-garden",
      siloId: "work",
      collectionId: "acme",
    });

    // A brand-new Group sends a name and no stale collection id
    const newCollection = buildConfigureBoundaryParams({
      ...draft,
      mode: "walled-garden",
      shareWithParent: false,
      shareWithPeers: false,
      collectionId: NEW_COLLECTION_OPTION_VALUE,
      collectionName: "  CS 101  ",
    });
    assert.deepEqual(newCollection, {
      boundaryMode: "walled-garden",
      siloId: "work",
      collectionName: "CS 101",
    });

    // Opt-in parent folder creation is scoped to parent sharing
    assert.deepEqual(
      buildConfigureBoundaryParams({ ...draft, createParentVaultIfMissing: true }),
      {
        boundaryMode: "inherits",
        inheritsFrom: "~/org-vault",
        siloId: "work",
        collectionId: "acme",
        createParentVaultIfMissing: true,
      },
    );
    assert.equal(
      "createParentVaultIfMissing" in
        buildConfigureBoundaryParams({
          ...draft,
          mode: "walled-garden",
          shareWithParent: false,
          shareWithPeers: false,
          createParentVaultIfMissing: true,
        }),
      false,
    );
  });

  it("ships sentence-case English copy with zero em dashes and no uppercase kickers", () => {
    // Proper-noun acronyms only; no shouting chrome
    const allowedAcronyms = new Set(["CS", "MCP"]);
    for (const [key, value] of Object.entries(BOUNDARY_TEXT)) {
      assert.equal(
        value.includes(EM_DASH),
        false,
        `BOUNDARY_TEXT.${key} must not contain an em dash`,
      );
      for (const acronym of value.replace(/\{[a-zA-Z]+\}/gu, "").match(/\b[A-Z]{2,}\b/gu) ?? []) {
        assert.ok(
          allowedAcronyms.has(acronym),
          `BOUNDARY_TEXT.${key} must stay sentence case (uppercase word "${acronym}"): "${value}"`,
        );
      }
    }
    assert.equal(BOUNDARY_TEXT.boundaryPillWalled, "Private");
    assert.equal(BOUNDARY_TEXT.boundaryPopoverTitle, "Project settings");
    assert.equal(BOUNDARY_TEXT.workspaceGroupStandalone, "Other projects");
    assert.equal(BOUNDARY_TEXT.originPillInherited, "Shared · {workspace}");
    assert.equal(BOUNDARY_TEXT.originPillPeer, "Linked · {workspace}");
  });
});
