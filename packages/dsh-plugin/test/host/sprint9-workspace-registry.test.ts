/**
 * Host-neutral Silo & Collection registry suites (`D012`, `WOS-83`).
 *
 * Covers the `$WIKIWIZ_HOME/registry.json` document contract: home/path resolution, canonical
 * ordering, atomic temp-file + rename writes, corrupt-file resilience with `.corrupt` quarantine,
 * Silo/Collection/Workspace upserts, realpath-equivalent workspace identity, the `siloId` derivation
 * precedence, effective boundary-mode derivation, manifest identity reads, and the single
 * `$DSH_HOME` profile-to-Silo hint seam.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { resolveDshHomeSiloIdHint } from "../../src/host/dsh-workspaces.js";
import {
  DEFAULT_SILO_ID,
  DEFAULT_SILO_NAME,
  DEFAULT_WIKIWIZ_HOME_DIRNAME,
  WORKSPACE_REGISTRY_FILENAME,
  emptyWorkspaceRegistry,
  findRegisteredWorkspace,
  isSameWorkspaceRoot,
  listCollectionSummaries,
  listSiloSummaries,
  readWorkspaceManifestIdentity,
  readWorkspaceRegistry,
  removeRegistryWorkspace,
  resolveActiveSiloId,
  resolveManifestBoundaryMode as resolveEffectiveBoundaryMode,
  resolveWikiWizHomeDir,
  resolveWorkspaceRegistryPath,
  serializeWorkspaceRegistry,
  upsertRegistryCollection,
  upsertRegistrySilo,
  upsertRegistryWorkspace,
  writeWorkspaceRegistry,
} from "@wikiwiz/runtime/workspace-registry.js";
import { createVaultFixture } from "./helpers/vault-fixture.js";
import type { VaultFixture } from "./helpers/vault-fixture.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

/** Disposable `$WIKIWIZ_HOME`-shaped directory (never the developer's real home). */
function makeHomeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-home-"));
  cleanups.push(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeFixture(options: Parameters<typeof createVaultFixture>[0] = {}): VaultFixture {
  const fixture = createVaultFixture(options);
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

function withEnv(key: string, value: string | undefined, run: () => void): void {
  const previous = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  try {
    run();
  } finally {
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  }
}

describe("D012 workspace registry ($WIKIWIZ_HOME/registry.json)", () => {
  it("honors $WIKIWIZ_HOME and otherwise defaults to ~/.wikiwiz/registry.json", () => {
    withEnv("WIKIWIZ_HOME", undefined, () => {
      assert.equal(
        resolveWikiWizHomeDir({}),
        path.join(os.homedir(), DEFAULT_WIKIWIZ_HOME_DIRNAME),
      );
      assert.equal(
        resolveWorkspaceRegistryPath(),
        path.join(os.homedir(), DEFAULT_WIKIWIZ_HOME_DIRNAME, WORKSPACE_REGISTRY_FILENAME),
      );
    });

    const customHome = makeHomeDir();
    withEnv("WIKIWIZ_HOME", customHome, () => {
      assert.equal(resolveWikiWizHomeDir(), path.resolve(customHome));
      assert.equal(
        resolveWorkspaceRegistryPath(),
        path.join(path.resolve(customHome), WORKSPACE_REGISTRY_FILENAME),
      );
    });

    // A blank override must never degrade to the filesystem root.
    withEnv("WIKIWIZ_HOME", "   ", () => {
      assert.equal(
        resolveWikiWizHomeDir(),
        path.join(os.homedir(), DEFAULT_WIKIWIZ_HOME_DIRNAME),
      );
    });
  });

  it("round-trips atomically, leaves no temp files, and re-serializes byte-identically", () => {
    const homeDir = makeHomeDir();
    const registryPath = resolveWorkspaceRegistryPath(homeDir);
    let registry = emptyWorkspaceRegistry();
    registry = upsertRegistrySilo(registry, { siloId: "work", name: "Work", updatedAt: "t1" });
    registry = upsertRegistrySilo(registry, {
      siloId: "personal",
      name: "Personal",
      updatedAt: "t2",
    });
    registry = upsertRegistryCollection(registry, {
      collectionId: "acme",
      siloId: "work",
      name: "Acme",
      updatedAt: "t3",
    });
    registry = upsertRegistryWorkspace(registry, {
      workspaceId: "alpha",
      workspacePath: "/tmp/alpha",
      siloId: "work",
      collectionId: "acme",
      name: "Alpha",
      updatedAt: "t4",
    });

    const written = writeWorkspaceRegistry(registry, registryPath);
    assert.equal(written, registryPath);

    // Only the registry file itself: the temp file was renamed away.
    assert.deepEqual(fs.readdirSync(homeDir), [WORKSPACE_REGISTRY_FILENAME]);

    const read = readWorkspaceRegistry(registryPath);
    assert.equal(read.existed, true);
    assert.equal(read.corrupt, false);
    assert.deepEqual(read.registry.silos.map((silo) => silo.siloId), ["personal", "work"]);
    assert.deepEqual(
      read.registry.workspaces.map((workspace) => workspace.workspacePath),
      ["/tmp/alpha"],
    );

    // Determinism: identical in-memory document serializes to identical bytes.
    assert.equal(serializeWorkspaceRegistry(read.registry), fs.readFileSync(registryPath, "utf8"));
    writeWorkspaceRegistry(read.registry, registryPath);
    assert.equal(serializeWorkspaceRegistry(read.registry), fs.readFileSync(registryPath, "utf8"));
  });

  it("treats a missing registry as empty and quarantines a corrupt one before replacing it", () => {
    const homeDir = makeHomeDir();
    const registryPath = resolveWorkspaceRegistryPath(homeDir);

    const missing = readWorkspaceRegistry(registryPath);
    assert.equal(missing.existed, false);
    assert.equal(missing.corrupt, false);
    assert.deepEqual(missing.registry.silos, []);

    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(registryPath, "{ not json at all", "utf8");
    const corrupt = readWorkspaceRegistry(registryPath);
    assert.equal(corrupt.existed, true);
    assert.equal(corrupt.corrupt, true);
    assert.deepEqual(corrupt.registry.workspaces, []);

    // Overwriting a corrupt document preserves the user's bytes next to it.
    writeWorkspaceRegistry(
      upsertRegistrySilo(emptyWorkspaceRegistry(), { siloId: "work", updatedAt: "t1" }),
      registryPath,
    );
    assert.equal(fs.existsSync(`${registryPath}.corrupt`), true);
    assert.equal(
      fs.readFileSync(`${registryPath}.corrupt`, "utf8"),
      "{ not json at all",
    );
    const healed = readWorkspaceRegistry(registryPath);
    assert.equal(healed.corrupt, false);
    assert.deepEqual(healed.registry.silos.map((silo) => silo.siloId), ["work"]);
  });

  it("drops individually-invalid rows instead of discarding the whole document", () => {
    const homeDir = makeHomeDir();
    const registryPath = resolveWorkspaceRegistryPath(homeDir);
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(
      registryPath,
      JSON.stringify({
        version: 1,
        silos: [{ siloId: "work", name: "Work" }, { name: "no id" }, "nonsense"],
        collections: [{ collectionId: "acme", siloId: "work" }, { collectionId: "orphan" }],
        workspaces: [
          { workspaceId: "alpha", workspacePath: "/tmp/alpha", siloId: "work" },
          { workspaceId: "beta" },
        ],
      }),
      "utf8",
    );
    const read = readWorkspaceRegistry(registryPath);
    assert.equal(read.corrupt, false);
    assert.deepEqual(read.registry.silos.map((silo) => silo.siloId), ["work"]);
    assert.deepEqual(read.registry.collections.map((c) => c.collectionId), ["acme"]);
    assert.deepEqual(read.registry.workspaces.map((w) => w.workspaceId), ["alpha"]);
  });

  it("de-duplicates by id, keeps createdAt, and reports Silo/Collection membership", () => {
    let registry = emptyWorkspaceRegistry();
    registry = upsertRegistrySilo(registry, { siloId: "work", name: "Work", updatedAt: "t1" });
    registry = upsertRegistrySilo(registry, { siloId: "work", updatedAt: "t2" });
    assert.equal(registry.silos.length, 1);
    assert.equal(registry.silos[0]?.name, "Work");
    assert.equal(registry.silos[0]?.createdAt, "t1");
    assert.equal(registry.silos[0]?.updatedAt, "t2");

    registry = upsertRegistryCollection(registry, {
      collectionId: "acme",
      siloId: "work",
      name: "Acme",
      updatedAt: "t3",
    });
    registry = upsertRegistryWorkspace(registry, {
      workspaceId: "alpha",
      workspacePath: "/tmp/alpha",
      siloId: "work",
      collectionId: "acme",
      updatedAt: "t4",
    });
    registry = upsertRegistryWorkspace(registry, {
      workspaceId: "beta",
      workspacePath: "/tmp/beta",
      siloId: "work",
      updatedAt: "t5",
    });
    registry = upsertRegistryWorkspace(registry, {
      workspaceId: "gamma",
      workspacePath: "/tmp/gamma",
      siloId: "personal",
      updatedAt: "t6",
    });

    const silos = listSiloSummaries(registry);
    // `default` is always reported so the switcher has a stable home for unassigned workspaces.
    assert.deepEqual(silos.map((silo) => silo.siloId), ["default", "personal", "work"]);
    assert.equal(silos.find((silo) => silo.siloId === "work")?.workspaceCount, 2);
    assert.equal(silos.find((silo) => silo.siloId === "personal")?.workspaceCount, 1);
    assert.equal(silos.find((silo) => silo.siloId === DEFAULT_SILO_ID)?.name, DEFAULT_SILO_NAME);

    const workCollections = listCollectionSummaries(registry, "work");
    assert.deepEqual(workCollections, [
      { collectionId: "acme", siloId: "work", name: "Acme", workspaceIds: ["alpha"] },
    ]);
    assert.deepEqual(listCollectionSummaries(registry, "personal"), []);

    registry = removeRegistryWorkspace(registry, "/tmp/alpha");
    assert.equal(findRegisteredWorkspace(registry, "/tmp/alpha"), null);
    assert.equal(findRegisteredWorkspace(registry, "/tmp/beta")?.workspaceId, "beta");
  });

  it("matches workspace roots by realpath so a symlinked registration is not a second workspace", () => {
    const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-realpath-"));
    cleanups.push(() => {
      fs.rmSync(parentDir, { recursive: true, force: true });
    });
    const realDir = path.join(parentDir, "real");
    const linkDir = path.join(parentDir, "link");
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir, "dir");

    let registry = upsertRegistryWorkspace(emptyWorkspaceRegistry(), {
      workspaceId: "real",
      workspacePath: realDir,
      updatedAt: "t1",
    });
    assert.equal(isSameWorkspaceRoot(realDir, linkDir), true);
    assert.equal(findRegisteredWorkspace(registry, linkDir)?.workspaceId, "real");
    assert.equal(findRegisteredWorkspace(registry, path.join(realDir, "nested")), null);

    registry = upsertRegistryWorkspace(registry, {
      workspaceId: "link",
      workspacePath: linkDir,
      updatedAt: "t2",
    });
    assert.equal(registry.workspaces.length, 1);
    assert.equal(registry.workspaces[0]?.workspaceId, "link");
  });

  it("resolves activeSiloId as explicit manifest > registry > $DSH_HOME hint > default", () => {
    assert.equal(
      resolveActiveSiloId({
        explicitSiloId: "school",
        registrySiloId: "work",
        dshSiloHint: "personal",
      }),
      "school",
    );
    assert.equal(
      resolveActiveSiloId({ registrySiloId: "work", dshSiloHint: "personal" }),
      "work",
    );
    assert.equal(resolveActiveSiloId({ dshSiloHint: "personal" }), "personal");
    assert.equal(resolveActiveSiloId({}), DEFAULT_SILO_ID);
    // Whitespace-only values are "absent", never an empty Silo id.
    assert.equal(
      resolveActiveSiloId({ explicitSiloId: "  ", registrySiloId: " ", dshSiloHint: "  " }),
      DEFAULT_SILO_ID,
    );
  });

  it("derives the effective boundary mode: explicit wins, then peers, then inherits, then walled-garden", () => {
    const base = makeFixture({ workspaceId: "boundary" });
    const manifest = readWorkspaceManifestIdentity(base.root)?.manifest;
    assert.ok(manifest);
    assert.equal(resolveEffectiveBoundaryMode(manifest), "walled-garden");
    assert.equal(
      resolveEffectiveBoundaryMode({
        ...manifest,
        workspace: { ...manifest.workspace, inheritsFrom: "../org" },
      }),
      "inherits",
    );
    assert.equal(
      resolveEffectiveBoundaryMode({
        ...manifest,
        workspace: { ...manifest.workspace, inheritsFrom: "../org", peers: ["../peer"] },
      }),
      "peers",
    );
    assert.equal(
      resolveEffectiveBoundaryMode({
        ...manifest,
        workspace: { ...manifest.workspace, boundaryMode: "walled-garden", peers: ["../peer"] },
      }),
      "walled-garden",
    );
  });

  it("reads manifest identity without opening a sidecar and returns null for non-vaults", () => {
    const fixture = makeFixture({
      workspaceId: "identity-ws",
      name: "Identity Workspace",
      role: "product-workspace",
      siloId: "work",
      collectionId: "acme",
      inheritsFrom: "../org-root",
      peers: ["../peer-a", "../peer-b"],
    });
    const identity = readWorkspaceManifestIdentity(fixture.root);
    assert.ok(identity);
    assert.equal(identity.workspaceId, "identity-ws");
    assert.equal(identity.name, "Identity Workspace");
    assert.equal(identity.role, "product-workspace");
    assert.equal(identity.siloId, "work");
    assert.equal(identity.collectionId, "acme");
    assert.equal(identity.inheritsFrom, "../org-root");
    assert.deepEqual(identity.peers, ["../peer-a", "../peer-b"]);
    // Explicit `peers` with no `boundary_mode` derives `"peers"`.
    assert.equal(identity.boundaryMode, "peers");
    // Reading identity must not create sidecars.
    assert.equal(fs.existsSync(path.join(fixture.root, ".wikiwiz", "index.sqlite")), false);

    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-plain-"));
    cleanups.push(() => {
      fs.rmSync(plainDir, { recursive: true, force: true });
    });
    assert.equal(readWorkspaceManifestIdentity(plainDir), null);
    assert.equal(readWorkspaceManifestIdentity(""), null);
  });

  it("maps non-default $DSH_HOME profile basenames to a Silo hint and stays silent for the default", () => {
    assert.equal(resolveDshHomeSiloIdHint(path.join(os.homedir(), ".dsh")), null);
    assert.equal(resolveDshHomeSiloIdHint(path.join(os.homedir(), "dsh")), null);
    assert.equal(resolveDshHomeSiloIdHint(path.join(os.homedir(), ".dsh-work")), "work");
    assert.equal(resolveDshHomeSiloIdHint(path.join(os.homedir(), "dsh_personal")), "personal");
    assert.equal(resolveDshHomeSiloIdHint(path.join(os.homedir(), "dsh.school")), "school");
    assert.equal(resolveDshHomeSiloIdHint(path.join(os.homedir(), ".dsh-")), null);
    assert.equal(resolveDshHomeSiloIdHint(""), null);
    // The hint is lexical only: it never touches the filesystem.
    assert.equal(resolveDshHomeSiloIdHint("/nonexistent/root/.dsh-acme"), "acme");
  });
});
