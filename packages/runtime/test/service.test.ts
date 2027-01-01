/**
 * `WikiWizHostService` integration tests (`D012`, `D013`).
 *
 * Covers every one of the 20 locked `WikiWizRpcMethodMap` handlers against real Git-backed
 * fixtures, plus the 4-vault multi-workspace boundary model: an `org-root` parent, one
 * `product-workspace` that inherits it, and two non-transitive peers.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { ProposalSubmission } from "@wikiwiz/core";
import {
  HOST_RPC_READ_MODE,
  QuietBackgroundCommitQueue,
  WIKIWIZ_RPC_METHODS,
  createWikiWizAiSettingsStore,
  openWorkspaceRuntime,
  readWorkspaceRegistry,
} from "../src/index.js";
import type { WikiWizHostServiceHandle } from "../src/index.js";
import { createWikiWizHostService } from "../src/index.js";
import { extractL1Summary } from "../src/service/ask-cited.js";
import {
  commitRepo,
  initRepo,
  makeTempRoot,
  manifestYaml,
  nodeMarkdown,
  nodeRelativePath,
  seedVault,
  writeRepoFile,
} from "./support/vault-fixture.js";

function serviceFor(
  t: import("node:test").TestContext,
  defaultWorkspacePath: string,
): { readonly handle: WikiWizHostServiceHandle; readonly registryPath: string } {
  const registryPath = path.join(makeTempRoot(t, "wos87-registry-"), "registry.json");
  const handle = createWikiWizHostService({
    defaultWorkspacePath,
    workspaceRegistryPath: registryPath,
    siloHint: null,
    includeInherited: true,
  });
  t.after(() => {
    handle.close();
  });
  return { handle, registryPath };
}

function hasMethod(handle: WikiWizHostServiceHandle, method: string): boolean {
  return typeof (handle.service as Record<string, unknown>)[method] === "function";
}

function submissionFor(): ProposalSubmission {
  return {
    operation: "create-node",
    targetNodeId: "note-runtime-extraction",
    candidateNodeType: "note",
    candidateEpistemicStatus: "exploratory",
    targetRelativePath: "wiki/notes/note-runtime-extraction.md",
    proposedMarkdown: nodeMarkdown({
      id: "note-runtime-extraction",
      title: "Runtime extraction note",
      type: "note",
      status: "exploratory",
      body: "The host-neutral runtime now owns the RPC surface.",
    }),
    rationale: "Record the extraction decision for human review.",
    producerId: "wos-87-test",
    modelTier: "economy",
    provenanceRefs: [{ uri: "dsh-session:wos-87-test", kind: "dsh-session" }],
  };
}

test("the service implements every locked RPC method", () => {
  assert.equal(WIKIWIZ_RPC_METHODS.length, 52);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("proposals.getRevision"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("proposals.draftCombined"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("proposals.restoreSuperseded"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.configurePlanning"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.register"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.commitWiki"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("app.checkUpdate"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("app.updateSettings"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("storage.getStatus"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("changes.listRecent"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("changes.undoSweep"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("approvals.getSettings"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.setConnectionEdge"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.rename"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.unregister"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.discoverOpenFolders"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("workspace.pickFolder"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("onboarding.initialize"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("ai.saveApiKey"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("ai.handoffAction"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("update.apply"), true);
  assert.equal(WIKIWIZ_RPC_METHODS.includes("app.copyText"), true);
});

test("every locked RPC method answers coherently on one vault", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "solo",
    nodes: [
      {
        id: "D001-solo",
        title: "Solo decision",
        body: "The solo decision body.",
        scopes: ["domain:runtime"],
        invariants: { zero_new_npm_runtime_dependencies: true },
        links: { constrains: ["D002-solo"] },
      },
      { id: "D002-solo", title: "Solo target", type: "landmine", body: "A trap." },
      {
        id: "note-solo",
        title: "Solo note",
        type: "note",
        status: "exploratory",
        body: "A note body.",
      },
    ],
  });
  const { handle, registryPath } = serviceFor(t, vault.dir);
  const service = handle.service;
  const call = { signal: undefined } as const;

  for (const method of WIKIWIZ_RPC_METHODS) {
    assert.equal(hasMethod(handle, method), true, `missing handler for ${method}`);
  }

  // 1. workspace.status
  const status = await service["workspace.status"]({ workspacePath: vault.dir }, call);
  assert.equal(status.activeScopeMode, "unified-wizos");
  assert.equal(status.currentWorkspace.workspaceId, "solo");
  assert.ok(status.currentWorkspace.nodeCount >= 3);
  assert.equal(status.initialized, true);
  assert.ok(registryPath.length > 0);
  fs.statSync(path.dirname(registryPath));

  // 1b. proposals.getRevision (Sprint 17 live Inbox revision contract)
  const revBefore = await service["proposals.getRevision"]({ workspacePath: vault.dir }, call);
  assert.equal(revBefore.workspaceId, "solo");
  assert.equal(revBefore.pendingCount, 0);
  assert.equal(revBefore.latestUpdatedAt, null);
  assert.ok(revBefore.revision.length > 0);

  // 2. nodes.list
  const list = await service["nodes.list"]({ workspacePath: vault.dir }, call);
  assert.equal(list.workspaceId, "solo");
  assert.ok(list.items.some((item) => item.id === "D001-solo"));
  const filtered = await service["nodes.list"](
    { workspacePath: vault.dir, types: ["landmine"] },
    call,
  );
  assert.deepEqual(
    filtered.items.map((item) => item.id),
    ["D002-solo"],
  );

  // 3. nodes.get
  const detail = await service["nodes.get"]({ workspacePath: vault.dir, nodeId: "D001-solo" }, call);
  assert.ok(detail.node !== null);
  assert.equal(detail.node?.title, "Solo decision");
  assert.deepEqual(detail.node?.invariants, { zero_new_npm_runtime_dependencies: true });
  assert.equal(detail.outboundEdges.length, 1);
  assert.equal(detail.inboundEdges.length, 0);
  assert.ok(detail.digest !== null);
  const missing = await service["nodes.get"]({ workspacePath: vault.dir, nodeId: "nope" }, call);
  assert.equal(missing.node, null);

  // 4. atlas.saveNode (staged proposal — a governed artifact is never written directly)
  const saved = await service["atlas.saveNode"](
    {
      workspacePath: vault.dir,
      mode: "stage-proposal",
      operation: "create-node",
      nodeId: "note-atlas",
      candidateNodeType: "note",
      candidateEpistemicStatus: "exploratory",
      targetRelativePath: "wiki/notes/note-atlas.md",
      rawMarkdown: nodeMarkdown({
        id: "note-atlas",
        title: "Atlas note",
        type: "note",
        status: "exploratory",
        body: "Staged from the Atlas editor.",
      }),
      rationale: "stage it",
    },
    call,
  );
  assert.equal(saved.outcome, "staged-proposal");

  // 5. proposals.list
  const proposals = await service["proposals.list"]({ workspacePath: vault.dir }, call);
  assert.equal(proposals.workspaceId, "solo");
  assert.ok(proposals.items.length >= 1);
  assert.equal(typeof proposals.countsByStatus.pending, "number");

  // 6. proposals.submit — core-governance proposals (`decision`) stay `pending` for human review,
  // while operational `note` proposals auto-save with a durable `recentChangesStore` receipt (`D018`/`D019`).
  const governanceSubmission: ProposalSubmission = {
    operation: "create-node",
    targetNodeId: "d999-runtime-extraction",
    candidateNodeType: "decision",
    candidateEpistemicStatus: "ratified-decision",
    targetRelativePath: "wiki/decisions/d999-runtime-extraction.md",
    proposedMarkdown: nodeMarkdown({
      id: "d999-runtime-extraction",
      title: "Runtime extraction decision",
      type: "decision",
      status: "ratified-decision",
      body: "The host-neutral runtime now owns the RPC surface.",
    }),
    rationale: "Record the extraction decision for human review.",
    producerId: "wos-87-test",
    modelTier: "economy",
    provenanceRefs: [{ uri: "dsh-session:wos-87-test", kind: "dsh-session" }],
  };
  const submitted = await service["proposals.submit"](
    { workspacePath: vault.dir, submission: governanceSubmission },
    call,
  );
  assert.equal(submitted.proposal.targetNodeId, "d999-runtime-extraction");
  assert.equal(submitted.proposal.status, "pending");

  const autoSavedNote = await service["proposals.submit"](
    { workspacePath: vault.dir, submission: submissionFor() },
    call,
  );
  assert.equal(autoSavedNote.proposal.status, "accepted");
  const recentChanges = await service["changes.listRecent"]({ workspacePath: vault.dir }, call);
  assert.ok(recentChanges.items.some((entry) => entry.nodeId === "note-runtime-extraction"));

  // 7. proposals.review (reject keeps the vault byte-identical while recording telemetry)
  const reviewed = await service["proposals.review"](
    {
      workspacePath: vault.dir,
      review: {
        proposalId: submitted.proposal.proposalId,
        decision: "reject",
        reviewer: "john",
        reason: "not now",
      },
    },
    call,
  );
  assert.equal(reviewed.proposal.status, "rejected");
  assert.equal(reviewed.telemetryEvent.decision, "reject");

  // 8. graph.impact
  const impact = await service["graph.impact"]({ workspacePath: vault.dir }, call);
  assert.equal(impact.workspaceId, "solo");
  assert.ok(impact.nodes.length >= 3);
  const focused = await service["graph.impact"](
    { workspacePath: vault.dir, focalNodeId: "D001-solo", maxHops: 1 },
    call,
  );
  assert.equal(focused.focalNodeId, "D001-solo");
  assert.ok(focused.nodes.some((node) => node.id === "D001-solo"));
  assert.ok(focused.nodes.every((node) => node.hopDistance !== null));

  // 9. context.compile
  const compiled = await service["context.compile"](
    {
      workspacePath: vault.dir,
      request: { scopes: ["domain:runtime" as const], tokenBudget: 2000 },
    },
    call,
  );
  assert.ok(compiled.pack.sections.length > 0);
  assert.equal(compiled.prunerBudget.exceedsThreshold, false);
  assert.ok(compiled.pack.sections.some((section) => section.nodeIds.includes("D001-solo")));

  // 10. telemetry.catchUp
  const catchUp = await service["telemetry.catchUp"]({ workspacePath: vault.dir }, call);
  assert.equal(catchUp.workspaceId, "solo");
  assert.ok(Array.isArray(catchUp.pendingProposals));
  assert.equal(typeof catchUp.unresolvedMissCount, "number");
  assert.equal(typeof catchUp.attentionCount, "number");

  // 11. metabolism.runNow (offline dry run: no Linear, no writes)
  const metabolism = await service["metabolism.runNow"](
    { workspacePath: vault.dir, dryRun: true, noLinear: true },
    call,
  );
  assert.equal(metabolism.noLinear, true);
  assert.equal(typeof metabolism.statusLine, "string");
  assert.equal(metabolism.prunerBudget.renderedChars > 0, true);

  // 12. search.askCited — no LLM adapter configured, so synthesis degrades to passages-only.
  const asked = await service["search.askCited"]({ workspacePath: vault.dir, query: "solo decision" }, call);
  assert.equal(asked.workspaceId, "solo");
  assert.equal(asked.synthesisMode, "passages-only");
  assert.ok(asked.sources.length >= 1);
  assert.ok(asked.answerText.length > 0);

  // 13. prose.simplify — no adapter route, so the original passage is returned verbatim.
  const simplified = await service["prose.simplify"](
    { workspacePath: vault.dir, passage: "Utilize the aforementioned construct." },
    call,
  );
  assert.equal(simplified.synthesisMode, "unavailable");
  assert.equal(simplified.simplifiedPassage, simplified.originalPassage);

  // 14. home.bootstrap — deterministic template when no adapter route exists.
  const home = await service["home.bootstrap"]({ workspacePath: vault.dir }, call);
  assert.equal(home.synthesisMode, "deterministic-template");
  assert.equal(home.targetRelativePath, "wiki/home.md");
  assert.ok(home.draftMarkdown.includes("#"));

  // 15/16. ai.settings.get / update
  const settings = await service["ai.settings.get"]({ workspacePath: vault.dir }, call);
  assert.equal(settings.autoCaptureEnabled, true);
  assert.deepEqual(settings.availableModels, []);
  assert.equal(settings.effectiveModel, null);
  const updated = await service["ai.settings.update"](
    { workspacePath: vault.dir, autoCaptureEnabled: false },
    call,
  );
  assert.equal(updated.autoCaptureEnabled, false);
  assert.equal(handle.aiSettings.isAutoCaptureEnabled(vault.dir), false);
  // Restore so later assertions in this test are not order-dependent.
  await service["ai.settings.update"]({ workspacePath: vault.dir, autoCaptureEnabled: true }, call);

  // 17/18. onboarding.preview + run on a brownfield (uninitialized) directory.
  const brownfield = path.join(vault.dir, "brownfield");
  fs.mkdirSync(brownfield, { recursive: true });
  fs.writeFileSync(
    path.join(brownfield, "README.md"),
    "# Brownfield\n\nA product repository with no WikiWiz vault yet.\n",
    "utf8",
  );
  fs.writeFileSync(path.join(brownfield, "package.json"), '{ "name": "brownfield" }\n', "utf8");
  const preview = await service["onboarding.preview"]({ workspacePath: brownfield }, call);
  assert.equal(preview.workspacePath, brownfield);
  assert.equal(preview.alreadyInitialized, false);
  assert.ok(preview.sources.length >= 1);
  const onboarded = await service["onboarding.run"]({ workspacePath: brownfield }, call);
  assert.equal(onboarded.initialized, true);
  assert.ok(fs.existsSync(path.join(brownfield, ".wikiwiz", "config.yaml")));
  assert.ok(onboarded.stagedProposals.length >= 1);
  // `D012`: onboarding auto-registers the new vault in `registry.json` so multi-harness switchers discover it.
  const registryAfterOnboard = readWorkspaceRegistry(registryPath).registry;
  assert.equal(
    registryAfterOnboard.workspaces.some(
      (entry) =>
        entry.workspaceId === onboarded.workspaceId &&
        entry.workspacePath === fs.realpathSync(brownfield),
    ),
    true,
    "onboarding.run must register the initialized vault in registry.json",
  );
  const statusAfterOnboard = await service["workspace.status"]({ workspacePath: vault.dir }, call);
  assert.equal(
    statusAfterOnboard.availableWorkspaces.some((ws) => ws.workspaceId === onboarded.workspaceId),
    true,
    "workspace.status must surface the newly onboarded vault in availableWorkspaces",
  );

  // 19. workspace.configureBoundary
  const configured = await service["workspace.configureBoundary"](
    { workspacePath: vault.dir, boundaryMode: "walled-garden" },
    call,
  );
  assert.equal(configured.status.currentWorkspace.workspaceId, "solo");
  assert.equal(configured.status.currentWorkspace.boundaryMode, "walled-garden");
  assert.ok(fs.existsSync(configured.updatedManifestPath));
  assert.ok(fs.existsSync(configured.registryPath));

  // `compilePack` / `readTripwireCatalog` are the harness hook surface.
  assert.ok(handle.compilePack(vault.dir, { scopes: ["domain:runtime" as const] }) !== null);
  const catalog = handle.readTripwireCatalog(vault.dir);
  assert.ok(catalog !== null);
});

test("4-vault boundary model isolates peers and inherits provenance (D012)", async (t) => {
  const root = makeTempRoot(t, "wos87-four-vault-");
  const orgDir = path.join(root, "org");
  const appDir = path.join(root, "app");
  const peerADir = path.join(root, "peer-a");
  const peerBDir = path.join(root, "peer-b");

  interface SeedInOptions {
    readonly workspaceId: string;
    readonly name: string;
    readonly role?: "org-root" | "product-workspace";
    readonly siloId?: string;
    readonly inheritsFrom?: string;
    readonly boundaryMode?: "walled-garden" | "inherits" | "peers";
    readonly peers?: readonly string[];
    readonly nodes: readonly { readonly id: string; readonly title: string; readonly body?: string; readonly scopes?: readonly string[] }[];
  }

  // `seedVault` owns its own temp root, so the four sibling vaults are seeded in place with the
  // same builders and committed inline.
  const seedIn = (dir: string, options: SeedInOptions): void => {
    fs.mkdirSync(dir, { recursive: true });
    initRepo(dir);
    writeRepoFile(
      dir,
      ".wikiwiz/config.yaml",
      manifestYaml({
        workspaceId: options.workspaceId,
        name: options.name,
        ...(options.role !== undefined ? { role: options.role } : {}),
        ...(options.siloId !== undefined ? { siloId: options.siloId } : {}),
        ...(options.inheritsFrom !== undefined ? { inheritsFrom: options.inheritsFrom } : {}),
        ...(options.boundaryMode !== undefined ? { boundaryMode: options.boundaryMode } : {}),
        ...(options.peers !== undefined ? { peers: options.peers } : {}),
      }),
    );
    for (const node of options.nodes) {
      writeRepoFile(
        dir,
        nodeRelativePath(node.id),
        nodeMarkdown({
          id: node.id,
          title: node.title,
          ...(node.body !== undefined ? { body: node.body } : {}),
          ...(node.scopes !== undefined ? { scopes: node.scopes } : {}),
        }),
      );
    }
    commitRepo(dir, `seed ${options.workspaceId}`);
  };

  seedIn(orgDir, {
    workspaceId: "org",
    name: "Organization",
    role: "org-root",
    siloId: "work",
    nodes: [{ id: "D100-org", title: "Org policy", body: "Org-wide policy." }],
  });
  seedIn(peerADir, {
    workspaceId: "peer-a",
    name: "Peer A",
    boundaryMode: "walled-garden",
    nodes: [{ id: "D200-peer-a", title: "Peer A only", body: "Peer A content." }],
  });
  seedIn(peerBDir, {
    workspaceId: "peer-b",
    name: "Peer B",
    boundaryMode: "walled-garden",
    nodes: [{ id: "D300-peer-b", title: "Peer B only", body: "Peer B content." }],
  });
  seedIn(appDir, {
    workspaceId: "app",
    name: "App",
    siloId: "work",
    nodes: [{ id: "D001-app", title: "App decision", body: "App content.", scopes: ["domain:app"] }],
  });

  const registryPath = path.join(makeTempRoot(t, "wos87-registry4-"), "registry.json");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: appDir,
    workspaceRegistryPath: registryPath,
    siloHint: null,
    includeInherited: true,
  });
  t.after(() => {
    handle.close();
  });
  const service = handle.service;
  const call = { signal: undefined } as const;

  // Configure app: inherit the org-root and opt in to both peers (peers are non-transitive).
  const configured = await service["workspace.configureBoundary"](
    {
      workspacePath: appDir,
      boundaryMode: "peers",
      inheritsFrom: orgDir,
      peerPaths: [peerADir, peerBDir],
    },
    call,
  );
  assert.equal(configured.status.currentWorkspace.boundaryMode, "peers");
  assert.deepEqual(
    [...(configured.status.currentWorkspace.peerPaths ?? [])].sort(),
    [peerADir, peerBDir].sort(),
  );

  const status = await service["workspace.status"]({ workspacePath: appDir }, call);
  assert.equal(status.currentWorkspace.workspaceId, "app");
  assert.equal(path.resolve(appDir, status.currentWorkspace.inheritsFrom ?? ""), orgDir);
  assert.equal(status.currentWorkspace.inheritedNodeCount, 1);
  assert.equal(status.currentWorkspace.peerNodeCount, 2);

  const list = await service["nodes.list"]({ workspacePath: appDir }, call);
  // D021: sidebar `nodes.list` returns strictly local documents while 1-hop connected
  // parent/peer documents remain readable via `nodes.get` and `context.compile`.
  assert.deepEqual(
    list.items.map((item) => item.id),
    ["D001-app"],
    `expected local-only nodes.list per D021, saw [${list.items.map((item) => item.id).join(", ")}]`,
  );
  assert.equal(list.items[0]?.isLocal, true);
  assert.equal(list.items[0]?.owningWorkspaceId, "app");

  // `D012` provenance flows straight out of the `WOS-85` index columns.
  const inherited = await service["nodes.get"]({ workspacePath: appDir, nodeId: "D100-org" }, call);
  assert.equal(inherited.node?.provenance.originKind, "inherited-parent");
  assert.equal(inherited.node?.provenance.originWorkspaceId, "org");
  assert.equal(inherited.originKind, "inherited-parent");
  assert.equal(inherited.originWorkspaceId, "org");

  const peer = await service["nodes.get"]({ workspacePath: appDir, nodeId: "D200-peer-a" }, call);
  assert.equal(peer.node?.provenance.originKind, "peer-workspace");
  assert.equal(peer.node?.provenance.originWorkspaceId, "peer-a");

  const local = await service["nodes.get"]({ workspacePath: appDir, nodeId: "D001-app" }, call);
  assert.equal(local.node?.provenance.originKind, "local");
  assert.equal(local.originWorkspaceId, "app");

  // Peer isolation is asymmetric by design: peer A never sees app's or the org's nodes.
  const peerAStatus = await service["workspace.status"]({ workspacePath: peerADir }, call);
  assert.equal(peerAStatus.currentWorkspace.workspaceId, "peer-a");
  const peerAList = await service["nodes.list"]({ workspacePath: peerADir }, call);
  assert.deepEqual(
    peerAList.items.map((item) => item.id),
    ["D200-peer-a"],
  );

  // Switching app back to `walled-garden` drops every inherited and peer node.
  const walled = await service["workspace.configureBoundary"](
    { workspacePath: appDir, boundaryMode: "walled-garden" },
    call,
  );
  assert.equal(walled.status.currentWorkspace.boundaryMode, "walled-garden");
  assert.equal(walled.status.currentWorkspace.peerPaths?.length ?? 0, 0);
  const walledList = await service["nodes.list"]({ workspacePath: appDir }, call);
  assert.deepEqual(
    walledList.items.map((item) => item.id),
    ["D001-app"],
  );
});

test("extractL1Summary strips raw deterministic metadata headers when summary: is absent", () => {
  // Truncated cached L1 digest cut off inside links: before summary:
  const truncatedDigest = [
    "node: spec-human-ui-and-reading-ergonomics",
    "title: Spec: WikiWiz UI Layout, Typography & Reading Experience",
    "type: spec | status: active-truth | delivery: shipped",
    "owners: john",
    "scopes: domain:ui-architecture, domain:design",
    "invariants: allowed_font_weights=[400, 500]; prose_max_measure_ch=68",
    "links:",
    "- derives-from -> vision-wikiwiz",
    "- derives-from -> D003-tiered-epistemic-gover",
  ].join("\n");
  assert.equal(extractL1Summary(truncatedDigest), "");

  // Header-only digest with indented continuation lines, YAML-style bullets, and truncated marker
  const indentedAndPartial = [
    "node: spec-indented",
    "title: Indented header block",
    "type: spec | status: active-truth | delivery: none",
    "owners:",
    "  - john",
    "scopes:",
    "- domain:ui-architecture",
    "invariants: prose_max_measure_ch=68;",
    "  radius_surface_px=20",
    "links:",
    "  - derives-from -> D001-hybrid-git-markdown-storage",
    "-",
    "summ",
  ].join("\n");
  assert.equal(extractL1Summary(indentedAndPartial), "");

  // Empty summary: and heading-only summary: both yield ""
  assert.equal(extractL1Summary("node: D001\ntitle: Foo\nsummary:\n   \n"), "");
  assert.equal(extractL1Summary("node: D001\ntitle: Foo\nsummary:\n# Heading Only\n"), "");

  // `summary:` embedded mid-line inside title:/invariants: must not trigger extraction
  const titleContainsSummary = [
    "node: D099",
    "title: Executive summary: Q4 plan",
    "type: decision | status: ratified-decision | delivery: none",
    "owners: john",
    "invariants: note=summary:ignored",
  ].join("\n");
  assert.equal(extractL1Summary(titleContainsSummary), "");
  assert.equal(
    extractL1Summary(`${titleContainsSummary}\nsummary:\nReal executive prose for Q4.`),
    "Real executive prose for Q4.",
  );

  // Single-line / collapsed-whitespace digests
  assert.equal(
    extractL1Summary(
      "node: spec-ui title: UI Spec type: spec | status: active-truth | delivery: shipped owners: john scopes: domain:ui invariants: a=1 links: - derives-from -> D001",
    ),
    "",
  );
  assert.equal(
    extractL1Summary(
      "node: spec-ui title: Executive summary: Q4 type: spec | status: active-truth | delivery: shipped owners: john",
    ),
    "",
  );
  assert.equal(extractL1Summary("node: spec-ui title: Executive summary: Q4"), "");
  assert.equal(
    extractL1Summary(
      "node: spec-ui title: Executive summary: Q4 type: spec | status: active-truth | delivery: shipped owners: john scopes: domain:ui summary: Quiet reading workspace shared across hosts.",
    ),
    "Quiet reading workspace shared across hosts.",
  );

  // Standalone metadata line without prose returns ""
  for (const line of [
    "node: D001",
    "title: Foo",
    "type: spec | status: active-truth | delivery: shipped",
    "owners: john",
    "scopes: domain:ui",
    "invariants: a=1; b=2",
    "links:",
  ]) {
    assert.equal(extractL1Summary(line), "", `expected empty string for: ${line}`);
  }

  // Plain prose fallback (no summary: marker) stays intact, including mid-sentence `summary:`
  assert.equal(
    extractL1Summary("In summary: canonical Markdown stays in wiki/ while SQLite is disposable."),
    "In summary: canonical Markdown stays in wiki/ while SQLite is disposable.",
  );
  assert.equal(
    extractL1Summary("node: D001\ntitle: Foo\n\nPlain prose trailing a header without marker."),
    "Plain prose trailing a header without marker.",
  );
  assert.equal(
    extractL1Summary("Example YAML:\ntitle: Kept because prose started first."),
    "Example YAML: title: Kept because prose started first.",
  );
});

test("service.close() flushes commitQueue and ai.updateGlobalSettings invalidates aiSettings cache", async (t) => {
  const vault = seedVault(t, { nodes: [] as never });
  const homeDir = makeTempRoot(t, "wos155-home-");
  const registryPath = path.join(homeDir, "registry.json");
  let flushedCount = 0;
  let flushAllCount = 0;
  const customQueue = new QuietBackgroundCommitQueue({
    quietWindowMs: 60_000,
    onFlush: () => {
      flushedCount += 1;
    },
  });
  const origFlushAll = customQueue.flushAll.bind(customQueue);
  customQueue.flushAll = () => {
    flushAllCount += 1;
    return origFlushAll();
  };

  let invalidateCount = 0;
  let autoReviewCallbackValue: boolean | undefined;
  const realAiStore = createWikiWizAiSettingsStore({ homeDir });
  const origInvalidate = realAiStore.invalidateAutoReviewCache?.bind(realAiStore);
  const baseAiStore = {
    ...realAiStore,
    invalidateAutoReviewCache: () => {
      invalidateCount += 1;
      origInvalidate?.();
    },
  };

  const handle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: registryPath,
    homeDir,
    backgroundCommitQueue: customQueue,
    aiSettings: baseAiStore,
    onAutoReviewChanged: (enabled) => {
      autoReviewCallbackValue = enabled;
    },
  });

  await handle.service["ai.updateGlobalSettings"](
    { autoReviewFinishedChats: false },
    {},
  );
  assert.equal(invalidateCount, 1);
  assert.equal(autoReviewCallbackValue, false);

  handle.close();
  assert.equal(flushAllCount, 1);
  assert.equal(flushedCount, 0);
});

test("onboarding.preview includes Ollama starter models from globalAiSettings", async (t) => {
  const projectDir = makeTempRoot(t, "wos155-onboard-");
  initRepo(projectDir);
  writeRepoFile(projectDir, "README.md", "# Demo Project\n");
  commitRepo(projectDir, "init");

  const homeDir = makeTempRoot(t, "wos155-onboard-home-");
  const registryPath = path.join(homeDir, "registry.json");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: projectDir,
    workspaceRegistryPath: registryPath,
    homeDir,
  });
  t.after(() => {
    handle.close();
  });

  await handle.service["ai.updateGlobalSettings"](
    {
      source: "ollama",
      ollamaModel: "qwen2.5:7b",
    },
    {},
  );

  const preview = await handle.service["onboarding.preview"](
    { workspacePath: projectDir },
    {},
  );
  assert.ok(
    preview.availableStarterModels?.some(
      (m) => m.provider === "ollama" && m.model === "qwen2.5:7b",
    ),
    "expected onboarding.preview to include configured Ollama starter model",
  );
});

test("proposals.submit forwards projectRoot and sessionId in managed-separate mode", async (t) => {
  const projectDir = makeTempRoot(t, "wos155-proj-");
  initRepo(projectDir);
  writeRepoFile(projectDir, "README.md", "# Managed Project\n");
  commitRepo(projectDir, "init");

  const homeDir = makeTempRoot(t, "wos155-managed-home-");
  const registryPath = path.join(homeDir, "registry.json");
  const handle = createWikiWizHostService({
    defaultWorkspacePath: projectDir,
    workspaceRegistryPath: registryPath,
    homeDir,
    harness: "antigravity",
  });
  t.after(() => {
    handle.close();
  });

  await handle.service["storage.configure"](
    { workspacePath: projectDir, mode: "managed-separate" },
    {},
  );

  const res = await handle.service["proposals.submit"](
    {
      workspacePath: projectDir,
      sessionId: "sess-123",
      submission: {
        operation: "create-node",
        targetNodeId: "note-managed-submit",
        candidateNodeType: "note",
        candidateEpistemicStatus: "exploratory",
        targetRelativePath: "wiki/notes/note-managed-submit.md",
        proposedMarkdown: nodeMarkdown({
          id: "note-managed-submit",
          title: "Managed submit",
          type: "note",
          status: "exploratory",
        }),
        rationale: "Verify proposals.submit works in managed-separate mode.",
        producerId: "test-agent",
        modelTier: "economy",
        provenanceRefs: [],
        userDirectedQuote: "please record this",
      },
    },
    {},
  );
  assert.equal(res.proposal.targetNodeId, "note-managed-submit");
});

test("WOS-162: proposals.submit evaluates async host thunk for hostLabel and queues commits on service commitQueue", async (t) => {
  const projectDir = makeTempRoot(t, "wos162-proj-");
  initRepo(projectDir);
  writeRepoFile(projectDir, "README.md", "# Host Thunk Project\n");
  commitRepo(projectDir, "init");

  const homeDir = makeTempRoot(t, "wos162-home-");
  const registryPath = path.join(homeDir, "registry.json");
  let enqueuedCount = 0;
  let flushedCount = 0;
  const customQueue = new QuietBackgroundCommitQueue({
    quietWindowMs: 60_000,
    onFlush: (_vaultPath, result) => {
      if (result.committed) {
        flushedCount += 1;
      }
    },
  });
  const origEnqueue = customQueue.enqueue.bind(customQueue);
  customQueue.enqueue = (entry) => {
    enqueuedCount += 1;
    return origEnqueue(entry);
  };

  const handle = createWikiWizHostService({
    defaultWorkspacePath: projectDir,
    workspaceRegistryPath: registryPath,
    homeDir,
    harness: "vscode",
    backgroundCommitQueue: customQueue,
    host: async () => ({
      hostId: "vscode",
      hostLabel: "Visual Studio Code",
      hostBuiltinAvailable: false,
      supportsCodingAgentHandoff: false,
    }),
  });
  t.after(() => {
    handle.close();
  });

  await handle.service["storage.configure"](
    { workspacePath: projectDir, mode: "managed-separate" },
    {},
  );
  await handle.service["workspace.register"](
    { workspacePath: projectDir },
    {},
  );

  // Switcher workspace list must deduplicate the managed-separate project root against its vault root
  const status = await handle.service["workspace.status"]({ workspacePath: projectDir }, {});
  assert.equal(
    status.availableWorkspaces.length,
    1,
    `expected managed-separate project to appear once in switcher, got ${JSON.stringify(status.availableWorkspaces.map((w) => ({ id: w.workspaceId, path: w.workspacePath })))}`,
  );

  // Core-law decision with quote on non-transcript host must escalate with real hostLabel
  const escalated = await handle.service["proposals.submit"](
    {
      workspacePath: projectDir,
      submission: {
        operation: "create-node",
        targetNodeId: "D099-host-label-check",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D099-host-label-check.md",
        proposedMarkdown: nodeMarkdown({
          id: "D099-host-label-check",
          title: "Host label check",
          type: "decision",
          status: "ratified-decision",
        }),
        rationale: "Ensure async host thunk populates hostLabel.",
        producerId: "test-agent",
        modelTier: "frontier",
        provenanceRefs: [],
        userDirectedQuote: "lock this decision",
      },
    },
    {},
  );
  assert.equal(escalated.routingTier, "inbox");
  assert.ok(
    typeof escalated.escalationNote === "string" &&
      escalated.escalationNote.includes("Visual Studio Code"),
    `expected escalationNote to mention Visual Studio Code, got: ${String(escalated.escalationNote)}`,
  );

  // Approving a proposal must enqueue on the service's own commitQueue (flushed on close)
  const beforeReviewEnqueue = enqueuedCount;
  await handle.service["proposals.review"](
    {
      workspacePath: projectDir,
      review: {
        proposalId: escalated.proposal.proposalId,
        decision: "accept",
        reviewer: "alex",
        reason: "Approve to verify commitQueue forwarding.",
      },
    },
    {},
  );
  assert.ok(
    enqueuedCount > beforeReviewEnqueue,
    "expected proposals.review to enqueue into the service commitQueue",
  );
  handle.close();
  assert.ok(flushedCount >= 1, "expected handle.close() to flush proposal commit");
});

test("WOS-179: workspace.status skips readVaultSnapshot on inactive vaults while preserving D021 connection edges", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos179-ws-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  const active = seedVault(t, {
    workspaceId: "active-vault",
    nodes: [{ id: "D001-active", title: "Active Decision" }],
  });
  const peer = seedVault(t, {
    workspaceId: "peer-vault",
    nodes: [{ id: "D001-peer", title: "Peer Decision" }],
  });

  // Connect active -> peer (Both read) and register peer in registry.
  const handle = createWikiWizHostService({
    defaultWorkspacePath: active.dir,
    workspaceRegistryPath: registryPath,
    homeDir,
    additionalWorkspacePaths: [peer.dir],
  });
  t.after(() => handle.close());

  await handle.service["workspace.setConnectionEdge"](
    {
      workspacePath: active.dir,
      targetWorkspaceId: "peer-vault",
      targetWorkspacePath: peer.dir,
      activeReadsPeer: true,
      peerReadsActive: true,
    },
    {},
  );

  // Install a git shim counting `rev-parse` invocations during workspace.status.
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos179-revparse-shim-"));
  t.after(() => fs.rmSync(shimDir, { recursive: true, force: true }));
  const revLog = path.join(shimDir, "rev-parse.log");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(
    path.join(shimDir, "git"),
    `#!/bin/sh
echo "$*" >> "${revLog}"
exec "${realGit}" "$@"
`,
    { mode: 0o755 },
  );
  const originalPath = process.env["PATH"] ?? "";
  process.env["PATH"] = `${shimDir}:${originalPath}`;
  t.after(() => {
    process.env["PATH"] = originalPath;
  });

  const status = await handle.service["workspace.status"]({ workspacePath: active.dir }, {});
  const peerSummary = status.availableWorkspaces.find((w) => w.workspaceId === "peer-vault");
  assert.ok(peerSummary !== undefined, "expected inactive peer vault in availableWorkspaces");
  assert.equal(peerSummary.nodeCount, 0, "inactive vault must use lightweight metadata summary");
  assert.equal(peerSummary.commitSha, null, "inactive vault must not spawn git rev-parse");

  const activeEdge = status.currentWorkspace.connections?.find(
    (e) => e.targetWorkspaceId === "peer-vault",
  );
  assert.ok(activeEdge !== undefined, "expected D021 connection edge on active workspace");
  assert.equal(activeEdge.activeReadsPeer, true);
  assert.equal(activeEdge.peerReadsActive, true);

  const peerEdge = peerSummary.connections?.find((e) => e.targetWorkspaceId === "active-vault");
  assert.ok(peerEdge !== undefined, "expected reciprocal D021 connection edge on inactive peer");
  assert.equal(peerEdge.activeReadsPeer, true);
  assert.equal(peerEdge.peerReadsActive, true);

  const gitLines = fs.existsSync(revLog)
    ? fs
        .readFileSync(revLog, "utf8")
        .split(/\r?\n/u)
        .filter((line) => line.includes(peer.dir))
    : [];
  assert.equal(
    gitLines.length,
    0,
    `expected 0 git calls against inactive peer vault, got: ${gitLines.join(" | ")}`,
  );
});

test("WOS-179: proposals.getRevision avoids runtime.prepare(), avoids creating sidecars, and proposals.list avoids hydrating historical statuses", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos179-rev-home-"));
  const registryPath = path.join(homeDir, "registry.json");
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));

  // 1. Uninitialized folder must never grow `.wikiwiz/staging.sqlite`
  const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos179-plain-"));
  t.after(() => fs.rmSync(plainDir, { recursive: true, force: true }));
  const plainHandle = createWikiWizHostService({
    defaultWorkspacePath: plainDir,
    workspaceRegistryPath: registryPath,
    homeDir,
  });
  t.after(() => plainHandle.close());
  const plainRev = await plainHandle.service["proposals.getRevision"](
    { workspacePath: plainDir },
    {},
  );
  assert.equal(plainRev.pendingCount, 0);
  assert.equal(plainRev.latestUpdatedAt, null);
  assert.equal(fs.existsSync(path.join(plainDir, ".wikiwiz", "staging.sqlite")), false);

  // 2. Initialized vault with spy runtime: getRevision must call prepare() 0 times
  const vault = seedVault(t, {
    workspaceId: "fast-rev",
    nodes: [{ id: "D001-fast", title: "Fast Rev Decision" }],
  });
  let prepareCalls = 0;
  let listStatusesQueried: Array<string | undefined> = [];
  const wrappedHandle = createWikiWizHostService({
    defaultWorkspacePath: vault.dir,
    workspaceRegistryPath: registryPath,
    homeDir,
    openRuntime: (workspacePath) => {
      const real = openWorkspaceRuntime({ workspacePath, mode: HOST_RPC_READ_MODE });
      return {
        ...real,
        workspacePath: real.workspacePath,
        requestedWorkspacePath: real.requestedWorkspacePath,
        mode: real.mode,
        overlayDirtyPrimaryWorktree: real.overlayDirtyPrimaryWorktree,
        readSnapshot: () => real.readSnapshot(),
        compile: (req, sig) => real.compile(req, sig),
        close: () => real.close(),
        prepare: (sig) => {
          prepareCalls += 1;
          const prepared = real.prepare(sig);
          const originalList = prepared.stagingStore.listProposals.bind(prepared.stagingStore);
          return {
            ...prepared,
            stagingStore: {
              ...prepared.stagingStore,
              listProposals: (opts) => {
                listStatusesQueried.push(opts?.status);
                return originalList(opts);
              },
            },
          };
        },
      };
    },
  });
  t.after(() => wrappedHandle.close());

  // Before any staging.sqlite exists, getRevision must return 0 without calling prepare() or creating sidecars.
  const revMissing = await wrappedHandle.service["proposals.getRevision"](
    { workspacePath: vault.dir },
    {},
  );
  assert.equal(revMissing.workspaceId, "fast-rev");
  assert.equal(revMissing.pendingCount, 0);
  assert.equal(prepareCalls, 0);
  assert.equal(fs.existsSync(path.join(vault.dir, ".wikiwiz", "staging.sqlite")), false);

  // Stage 2 governed proposals (always routed to Inbox as pending) and accept 1.
  const s1 = await wrappedHandle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "create-node",
        targetNodeId: "D179-pending-1",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D179-pending-1.md",
        proposedMarkdown: nodeMarkdown({
          id: "D179-pending-1",
          title: "Pending 1",
          type: "decision",
          status: "ratified-decision",
        }),
        rationale: "pending card",
        producerId: "agent-a",
        modelTier: "economy",
        provenanceRefs: [],
      },
    },
    {},
  );
  const s2 = await wrappedHandle.service["proposals.submit"](
    {
      workspacePath: vault.dir,
      submission: {
        operation: "create-node",
        targetNodeId: "D179-accepted-1",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/decisions/D179-accepted-1.md",
        proposedMarkdown: nodeMarkdown({
          id: "D179-accepted-1",
          title: "Accepted 1",
          type: "decision",
          status: "ratified-decision",
        }),
        rationale: "to accept",
        producerId: "agent-a",
        modelTier: "economy",
        provenanceRefs: [],
      },
    },
    {},
  );
  assert.equal(s1.routingTier, "inbox");
  assert.equal(s2.routingTier, "inbox");
  const revAfterStage = await wrappedHandle.service["proposals.getRevision"](
    { workspacePath: vault.dir },
    {},
  );
  await wrappedHandle.service["proposals.review"](
    {
      workspacePath: vault.dir,
      review: {
        proposalId: s2.proposal.proposalId,
        decision: "accept",
        reviewer: "john",
      },
    },
    {},
  );

  // Now check getRevision with prepareCalls reset: 0 prepare() calls, and revision changed!
  prepareCalls = 0;
  const revAfterAccept = await wrappedHandle.service["proposals.getRevision"](
    { workspacePath: vault.dir },
    {},
  );
  assert.equal(prepareCalls, 0, "proposals.getRevision must never call runtime.prepare()");
  assert.equal(revAfterAccept.pendingCount, 1);
  assert.notEqual(revAfterAccept.revision, revAfterStage.revision);
  void s1;

  // proposals.list({ statuses: ["pending"] }) must NOT query accepted/rejected/superseded statuses.
  listStatusesQueried = [];
  const listed = await wrappedHandle.service["proposals.list"](
    { workspacePath: vault.dir, statuses: ["pending"] },
    {},
  );
  assert.deepEqual(listStatusesQueried, ["pending"]);
  assert.equal(listed.countsByStatus.pending, 1);
  assert.equal(listed.countsByStatus.accepted, 1);
  assert.equal(listed.items.length, 1);
});
