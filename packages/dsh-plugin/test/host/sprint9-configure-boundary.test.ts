/**
 * `workspace.configureBoundary` & Silo isolation suites (`D012`, `WOS-83`).
 *
 * Drives the real Host handlers against disposable temp vaults: boundary mode switching, parent
 * inheritance, opt-in non-transitive peers, Organization/Profile parent-vault scaffolding, the
 * zero-YAML `.wikiwiz/config.yaml` rewrite through `serializeWorkspaceManifest`, atomic
 * `$WIKIWIZ_HOME/registry.json` updates, path validation (self-inheritance, self-peer, secret and
 * system locations), runtime refresh, and strict Silo filtering of the workspace switcher.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { parseWorkspaceManifest } from "@wikiwiz/core";

import type { WorkspaceConfigureBoundaryParams } from "../../src/contracts/rpc.js";
import { WikiWizHostError } from "@wikiwiz/runtime/errors.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import type { WorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import {
  workspaceConfigureBoundary,
  workspaceStatus,
} from "@wikiwiz/runtime/service/workspace.js";
import {
  findRegisteredWorkspace,
  readWorkspaceRegistry,
  resolveWorkspaceRegistryPath,
} from "@wikiwiz/runtime/workspace-registry.js";
import { createVaultFixture, relativeVaultPath } from "./helpers/vault-fixture.js";
import type { CreateVaultFixtureOptions, VaultFixture } from "./helpers/vault-fixture.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function makeFixture(options: CreateVaultFixtureOptions = {}): VaultFixture {
  const fixture = createVaultFixture(options);
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

function makeRuntime(fixture: VaultFixture): WorkspaceRuntime {
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "worktree" });
  cleanups.push(() => {
    runtime.close();
  });
  return runtime;
}

/** Disposable `$WIKIWIZ_HOME` directory so no test touches the developer's real registry. */
function makeRegistryHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-registry-"));
  cleanups.push(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Canonical on-disk path (macOS resolves `/var` -> `/private/var`). */
function realPath(candidate: string): string {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return path.resolve(candidate);
  }
}

function captureHostError(run: () => unknown): WikiWizHostError {
  try {
    run();
  } catch (error) {
    assert.ok(
      error instanceof WikiWizHostError,
      `expected a WikiWizHostError, received ${String(error)}`,
    );
    return error;
  }
  assert.fail("expected a WikiWizHostError to be thrown");
}

function readManifest(vaultRoot: string) {
  const raw = fs.readFileSync(path.join(vaultRoot, ".wikiwiz", "config.yaml"), "utf8");
  const parsed = parseWorkspaceManifest(raw, { relativePath: ".wikiwiz/config.yaml" });
  assert.ok(parsed.manifest, `manifest failed to parse: ${JSON.stringify(parsed.diagnostics)}`);
  assert.deepEqual(parsed.diagnostics, []);
  return parsed.manifest;
}

describe("D012 workspace.configureBoundary", () => {
  it("switches a walled workspace to an inheriting one, rewrites the manifest, and registers the Silo", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const parent = makeFixture({
      workspaceId: "org-root",
      name: "Organization Root",
      role: "org-root",
      nodes: [
        {
          id: "org-constitution",
          type: "principle",
          status: "active-truth",
          scopes: ["domain:org"],
          body: "One organization-wide constitution.",
        },
      ],
    });
    const child = makeFixture({ workspaceId: "alpha", name: "Alpha" });
    const runtime = makeRuntime(child);

    const result = workspaceConfigureBoundary(
      runtime,
      {
        boundaryMode: "inherits",
        inheritsFrom: relativeVaultPath(child.root, parent.root),
        siloId: "Work",
        collectionId: "acme",
        collectionName: "Acme Corp",
      },
      undefined,
      { registryPath },
    );

    // 1. The manifest was rewritten through `serializeWorkspaceManifest` and round-trips cleanly.
    assert.equal(result.updatedManifestPath, path.join(child.root, ".wikiwiz", "config.yaml"));
    const manifest = readManifest(child.root);
    assert.equal(manifest.workspace.boundaryMode, "inherits");
    assert.equal(manifest.workspace.siloId, "work");
    assert.equal(manifest.workspace.collectionId, "acme");
    // A sibling vault is stored relative to the workspace root (`../org-root`), the canonical
    // spelling this repo uses, and resolves back to the same directory.
    assert.equal(
      path.resolve(child.root, manifest.workspace.inheritsFrom ?? ""),
      path.resolve(parent.root),
      "the stored reference must resolve back to the linked parent",
    );
    assert.equal(manifest.workspace.peers, undefined);

    // 2. The registry was updated atomically with the Silo, Collection, and workspace row.
    assert.equal(result.registryPath, registryPath);
    const registry = readWorkspaceRegistry(registryPath).registry;
    assert.deepEqual(registry.silos.map((silo) => silo.siloId), ["work"]);
    assert.equal(registry.silos[0]?.name, "Work");
    assert.deepEqual(
      registry.collections.map((collection) => [
        collection.collectionId,
        collection.siloId,
        collection.name,
        collection.parentVaultPath,
      ]),
      [["acme", "work", "Acme Corp", realPath(parent.root)]],
    );
    const registered = findRegisteredWorkspace(registry, child.root);
    assert.ok(registered);
    assert.equal(registered.workspaceId, "alpha");
    assert.equal(registered.siloId, "work");
    assert.equal(registered.collectionId, "acme");

    // 3. The returned status is the recomputed one: inherited nodes are now readable.
    assert.equal(result.status.activeSiloId, "work");
    assert.equal(result.status.currentWorkspace.boundaryMode, "inherits");
    assert.equal(result.status.currentWorkspace.siloId, "work");
    assert.equal(result.status.currentWorkspace.collectionId, "acme");
    assert.equal(result.status.currentWorkspace.collectionName, "Acme Corp");
    assert.equal(result.status.currentWorkspace.inheritedNodeCount, 1);
    assert.deepEqual(result.status.collections, [
      {
        collectionId: "acme",
        siloId: "work",
        name: "Acme Corp",
        parentVaultPath: realPath(parent.root),
        workspaceIds: ["alpha"],
      },
    ]);
  });

  it("scaffolds a missing Organization/Profile parent vault before linking it", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const child = makeFixture({ workspaceId: "alpha", name: "Alpha" });
    const runtime = makeRuntime(child);
    const parentRoot = path.join(path.dirname(child.root), "acme-profile");
    cleanups.push(() => {
      fs.rmSync(parentRoot, { recursive: true, force: true });
    });
    assert.equal(fs.existsSync(parentRoot), false);

    const result = workspaceConfigureBoundary(
      runtime,
      {
        boundaryMode: "inherits",
        inheritsFrom: relativeVaultPath(child.root, parentRoot),
        createParentVaultIfMissing: true,
      },
      undefined,
      { registryPath },
    );

    // The parent vault is a real `org-root` vault with a Home node, not a dangling path.
    const parentManifest = readManifest(parentRoot);
    assert.equal(parentManifest.workspace.role, "org-root");
    assert.equal(parentManifest.workspace.id, "acme-profile");
    assert.equal(parentManifest.workspace.boundaryMode, "walled-garden");
    const homePath = path.join(parentRoot, "wiki", "home.md");
    assert.equal(fs.existsSync(homePath), true);
    const homeMarkdown = fs.readFileSync(homePath, "utf8");
    // `D009` invariants: the canonical Home path must carry the canonical `home` node id.
    assert.match(homeMarkdown, /^id: home$/mu);
    assert.match(homeMarkdown, /# Acme Profile/u);

    // The child now resolves that freshly created parent.
    assert.equal(
      path.resolve(child.root, result.status.currentWorkspace.inheritsFrom ?? ""),
      path.resolve(parentRoot),
    );
    assert.deepEqual(result.status.availableWorkspaces.map((entry) => entry.workspaceId).sort(), [
      "acme-profile",
      "alpha",
    ]);
  });

  it("links opt-in peer vaults non-transitively and reports peer paths plus a peer node count", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const peerA = makeFixture({
      workspaceId: "peer-a",
      name: "Peer A",
      nodes: [
        {
          id: "peer-a-note",
          type: "note",
          status: "exploratory",
          body: "Peer A knowledge.",
        },
      ],
    });
    const peerB = makeFixture({
      workspaceId: "peer-b",
      name: "Peer B",
      nodes: [
        {
          id: "peer-b-note",
          type: "note",
          status: "exploratory",
          body: "Peer B knowledge.",
        },
      ],
    });
    const child = makeFixture({ workspaceId: "hub", name: "Hub" });
    const runtime = makeRuntime(child);

    const result = workspaceConfigureBoundary(
      runtime,
      {
        boundaryMode: "peers",
        peerPaths: [relativeVaultPath(child.root, peerA.root), relativeVaultPath(child.root, peerB.root)],
        siloId: "work",
      },
      undefined,
      { registryPath },
    );

    const manifest = readManifest(child.root);
    assert.equal(manifest.workspace.boundaryMode, "peers");
    assert.deepEqual(
      (manifest.workspace.peers ?? []).map((peer) => path.resolve(child.root, peer)),
      [path.resolve(peerA.root), path.resolve(peerB.root)],
    );

    assert.equal(result.status.currentWorkspace.boundaryMode, "peers");
    assert.deepEqual(result.status.currentWorkspace.peerPaths, [
      path.resolve(peerA.root),
      path.resolve(peerB.root),
    ]);
    // Peers are strictly 1-hop: exactly the two peer nodes are merged, nothing transitive.
    assert.equal(result.status.currentWorkspace.peerNodeCount, 2);
    assert.equal(result.status.currentWorkspace.inheritedNodeCount, 0);
  });

  it("returns to a sealed walled garden and clears inherits_from / peers", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const parent = makeFixture({ workspaceId: "org-root", role: "org-root" });
    const child = makeFixture({
      workspaceId: "alpha",
      inheritsFrom: relativeVaultPath(
        path.join(os.tmpdir(), "placeholder"),
        parent.root,
      ),
      boundaryMode: "inherits",
    });
    const runtime = makeRuntime(child);

    const before = readManifest(child.root);
    assert.equal(before.workspace.boundaryMode, "inherits");
    assert.ok(before.workspace.inheritsFrom);

    const result = workspaceConfigureBoundary(
      runtime,
      { boundaryMode: "walled-garden" },
      undefined,
      { registryPath },
    );

    const after = readManifest(child.root);
    assert.equal(after.workspace.boundaryMode, "walled-garden");
    assert.equal(after.workspace.inheritsFrom, undefined);
    assert.equal(after.workspace.peers, undefined);
    assert.equal(result.status.currentWorkspace.boundaryMode, "walled-garden");
    assert.equal(result.status.currentWorkspace.inheritsFrom, undefined);
    assert.equal(result.status.currentWorkspace.inheritedNodeCount, 0);
  });

  it("rejects invalid configurations before writing anything", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const child = makeFixture({ workspaceId: "alpha" });
    const runtime = makeRuntime(child);
    const before = fs.readFileSync(path.join(child.root, ".wikiwiz", "config.yaml"), "utf8");

    const cases: Array<{ params: WorkspaceConfigureBoundaryParams; match: RegExp }> = [
      {
        params: { boundaryMode: "inherits", inheritsFrom: "." },
        match: /cannot inherit from the workspace itself/u,
      },
      {
        params: { boundaryMode: "inherits", inheritsFrom: child.root },
        match: /cannot inherit from the workspace itself/u,
      },
      {
        params: { boundaryMode: "peers", peerPaths: [child.root] },
        match: /cannot link the workspace to itself as a peer/u,
      },
      {
        params: { boundaryMode: "inherits", inheritsFrom: path.join(os.homedir(), ".ssh") },
        match: /secret\/configuration directory/u,
      },
      {
        params: { boundaryMode: "peers", peerPaths: [path.join(os.homedir(), ".aws", "config")] },
        match: /secret\/configuration directory/u,
      },
      { params: { boundaryMode: "inherits", inheritsFrom: "/etc" }, match: /system directory/u },
      { params: { boundaryMode: "peers", peerPaths: ["/usr/local"] }, match: /system directory/u },
      { params: { boundaryMode: "inherits" }, match: /requires `inheritsFrom`/u },
      { params: { boundaryMode: "peers" }, match: /`inheritsFrom` and\/or `peerPaths`/u },
      {
        params: { boundaryMode: "walled-garden", inheritsFrom: "../elsewhere" },
        match: /ignores `inheritsFrom`/u,
      },
      {
        params: { boundaryMode: "not-a-mode" as WorkspaceConfigureBoundaryParams["boundaryMode"] },
        match: /must be one of walled-garden, inherits, peers/u,
      },
    ];

    for (const testCase of cases) {
      const error = captureHostError(() =>
        workspaceConfigureBoundary(runtime, testCase.params, undefined, { registryPath }),
      );
      assert.equal(error.code, "VALIDATION_ERROR", `case: ${JSON.stringify(testCase.params)}`);
      assert.match(error.message, testCase.match);
    }

    // Nothing was written: neither the manifest nor the registry.
    assert.equal(
      fs.readFileSync(path.join(child.root, ".wikiwiz", "config.yaml"), "utf8"),
      before,
    );
    assert.equal(fs.existsSync(registryPath), false);
  });

  it("refuses to configure an uninitialized folder and leaves it untouched", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-plain-"));
    cleanups.push(() => {
      fs.rmSync(plainDir, { recursive: true, force: true });
    });
    const runtime = openWorkspaceRuntime({ workspacePath: plainDir, mode: "worktree" });
    cleanups.push(() => {
      runtime.close();
    });

    const error = captureHostError(() =>
      workspaceConfigureBoundary(runtime, { boundaryMode: "walled-garden" }, undefined, {
        registryPath,
      }),
    );
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.match(error.message, /requires an initialized WikiWiz workspace/u);
    assert.deepEqual(fs.readdirSync(plainDir), []);
    assert.equal(fs.existsSync(registryPath), false);
  });

  it("refreshes the cached runtime so the returned status reflects the rewritten manifest", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const parent = makeFixture({ workspaceId: "org-root", role: "org-root" });
    const child = makeFixture({ workspaceId: "alpha" });
    const runtime = makeRuntime(child);

    let refreshed: WorkspaceRuntime | null = null;
    const result = workspaceConfigureBoundary(
      runtime,
      {
        boundaryMode: "inherits",
        inheritsFrom: relativeVaultPath(child.root, parent.root),
      },
      undefined,
      {
        registryPath,
        refreshRuntime: (workspacePath) => {
          refreshed = openWorkspaceRuntime({ workspacePath, mode: "worktree" });
          cleanups.push(() => {
            (refreshed as WorkspaceRuntime | null)?.close();
          });
          return refreshed;
        },
      },
    );

    assert.ok(refreshed !== null, "the refresh hook must be invoked");
    assert.notEqual(refreshed, runtime);
    assert.equal(result.status.currentWorkspace.boundaryMode, "inherits");
  });
});

describe("D012 workspace.status Silo isolation", () => {
  it("walls the switcher to the active Silo while still cataloguing every known Silo", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);

    const workAlpha = makeFixture({
      workspaceId: "work-alpha",
      name: "Work Alpha",
      siloId: "work",
      collectionId: "acme",
    });
    const workBeta = makeFixture({
      workspaceId: "work-beta",
      name: "Work Beta",
      siloId: "work",
      collectionId: "acme",
    });
    const personal = makeFixture({
      workspaceId: "personal-journal",
      name: "Personal Journal",
      siloId: "personal",
    });
    const runtime = makeRuntime(workAlpha);

    const status = workspaceStatus(
      runtime,
      {},
      undefined,
      [workAlpha.root, workBeta.root, personal.root],
      { registryPath },
    );

    // Only the active Silo's workspaces reach the switcher.
    assert.equal(status.activeSiloId, "work");
    assert.deepEqual(
      status.availableWorkspaces.map((entry) => entry.workspaceId),
      ["work-alpha", "work-beta"],
    );
    assert.equal(
      status.availableWorkspaces.some((entry) => entry.workspaceId === "personal-journal"),
      false,
      "an unrelated life silo must never leak into the switcher",
    );

    // Every known Silo is still catalogued with truthful member counts.
    assert.deepEqual(
      status.silos?.map((silo) => [silo.siloId, silo.workspaceCount]),
      [
        ["default", 0],
        ["personal", 1],
        ["work", 2],
      ],
    );

    // Collection grouping is resolved from the manifests even before any registration ran.
    assert.deepEqual(status.collections, [
      {
        collectionId: "acme",
        siloId: "work",
        name: "Acme",
        workspaceIds: ["work-alpha", "work-beta"],
      },
    ]);
  });

  it("honors an explicit siloId selector without misreporting the current workspace's own Silo", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const personal = makeFixture({ workspaceId: "personal-journal", siloId: "personal" });
    const work = makeFixture({ workspaceId: "work-alpha", siloId: "work" });
    const runtime = makeRuntime(personal);

    const status = workspaceStatus(runtime, { siloId: "personal" }, undefined, [work.root], {
      registryPath,
    });
    assert.equal(status.activeSiloId, "personal");
    // The current workspace always reports its real Silo.
    assert.equal(status.currentWorkspace.siloId, "personal");
    assert.deepEqual(
      status.availableWorkspaces.map((entry) => entry.workspaceId),
      ["personal-journal"],
    );

    // Flipping to the Work Silo shows Work's members (and never hides the workspace being viewed).
    const flipped = workspaceStatus(runtime, { siloId: "work" }, undefined, [work.root], {
      registryPath,
    });
    assert.equal(flipped.activeSiloId, "work");
    assert.deepEqual(
      flipped.availableWorkspaces.map((entry) => entry.workspaceId),
      ["personal-journal", "work-alpha"],
    );
  });

  it("applies the $DSH_HOME profile Silo hint only when no explicit silo_id exists", () => {
    const registryHome = makeRegistryHome();
    const registryPath = resolveWorkspaceRegistryPath(registryHome);
    const explicit = makeFixture({ workspaceId: "explicit", siloId: "work" });
    const hinted = makeFixture({ workspaceId: "hinted" });

    const explicitStatus = workspaceStatus(
      makeRuntime(explicit),
      {},
      undefined,
      undefined,
      { registryPath, dshSiloHint: "personal" },
    );
    assert.equal(explicitStatus.currentWorkspace.siloId, "work");
    assert.equal(explicitStatus.activeSiloId, "work");

    const hintedStatus = workspaceStatus(
      makeRuntime(hinted),
      {},
      undefined,
      undefined,
      { registryPath, dshSiloHint: "personal" },
    );
    assert.equal(hintedStatus.currentWorkspace.siloId, "personal");
    assert.equal(hintedStatus.activeSiloId, "personal");
  });
});
