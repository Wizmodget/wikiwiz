/**
 * `workspace.register` host-neutral non-DSH registration RPC tests (`D012`, `D016`, `WOS-115`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import test from "node:test";

import { parseWorkspaceManifest, serializeWorkspaceManifest } from "@wikiwiz/core";

import {
  createWikiWizHostService,
  findRegisteredWorkspace,
  readWorkspaceRegistry,
  renderOnboardingWorkspaceConfig,
  workspaceRegister,
  workspaceRename,
  workspaceUnregister,
} from "../src/index.js";
import { storageConfigure } from "../src/service/storage.js";

function makeTempDir(t: TestContext, prefix = "wos115-register-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function seedInitializedVault(dir: string, workspaceId: string, name: string): void {
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(dir, "wiki"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    renderOnboardingWorkspaceConfig({ workspaceId, workspaceName: name }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "home.md"),
    [
      "---",
      "id: home",
      "type: playbook",
      "status: active-truth",
      "owners: [team]",
      "scopes: [domain:general]",
      "---",
      "",
      `# ${name}`,
      "",
      "Overview of the project.",
      "",
    ].join("\n"),
    "utf8",
  );
}

test("workspace.register registers an existing initialized vault without opening SQLite sidecars", async (t) => {
  const primaryVault = makeTempDir(t, "wos115-primary-");
  const existingVault = makeTempDir(t, "wos115-existing-");
  const registryDir = makeTempDir(t, "wos115-reg-");
  const registryPath = path.join(registryDir, "registry.json");

  seedInitializedVault(primaryVault, "primary-vault", "Primary Vault");
  seedInitializedVault(existingVault, "existing-vault", "Existing Vault");

  const handle = createWikiWizHostService({
    defaultWorkspacePath: primaryVault,
    workspaceRegistryPath: registryPath,
  });
  t.after(() => handle.close());

  const res = await handle.service["workspace.register"](
    { workspacePath: existingVault, siloId: "default" },
    {},
  );

  assert.equal(res.registered, true);
  assert.equal(res.alreadyInitialized, true);
  assert.equal(res.workspace.workspaceId, "existing-vault");
  assert.equal(res.workspace.name, "Existing Vault");
  assert.equal(res.workspace.nodeCount, 1);
  assert.equal(res.workspace.siloId, "default");
  assert.equal(path.resolve(res.registryPath), path.resolve(registryPath));

  // Zero SQLite sidecars created in the registered vault
  assert.equal(fs.existsSync(path.join(existingVault, ".wikiwiz", "index.sqlite")), false);
  assert.equal(fs.existsSync(path.join(existingVault, ".wikiwiz", "staging.sqlite")), false);
  assert.equal(fs.existsSync(path.join(existingVault, ".wikiwiz", "telemetry.sqlite")), false);

  // `workspace.status` now discovers the newly registered vault with zero DSH coupling
  const status = await handle.service["workspace.status"]({}, {});
  const paths = status.availableWorkspaces.map((ws) => fs.realpathSync(ws.workspacePath));
  assert.equal(paths.includes(fs.realpathSync(existingVault)), true);
});

test("workspace.register adds an uninitialized folder for onboarding without writing into it", async (t) => {
  const primaryVault = makeTempDir(t, "wos115-primary-");
  const plainFolder = makeTempDir(t, "wos115-plain-");
  const registryDir = makeTempDir(t, "wos115-reg-");
  const registryPath = path.join(registryDir, "registry.json");

  seedInitializedVault(primaryVault, "primary-vault", "Primary Vault");
  fs.writeFileSync(path.join(plainFolder, "README.md"), "# Plain Project\n", "utf8");

  const handle = createWikiWizHostService({
    defaultWorkspacePath: primaryVault,
    workspaceRegistryPath: registryPath,
  });
  t.after(() => handle.close());

  const res = await handle.service["workspace.register"](
    {
      workspacePath: plainFolder,
      name: "Plain Project",
      siloId: "default",
    },
    {},
  );

  assert.equal(res.registered, true);
  assert.equal(res.alreadyInitialized, false);
  assert.equal(res.workspace.name, "Plain Project");
  assert.equal(res.workspace.nodeCount, 0);
  assert.equal(res.workspace.siloId, "default");
  assert.equal(fs.existsSync(path.join(plainFolder, ".wikiwiz")), false);

  // Re-registering the same folder is idempotent (no duplicate entries)
  await handle.service["workspace.register"](
    {
      workspacePath: plainFolder,
      name: "Plain Project Renamed",
      siloId: "work",
    },
    {},
  );
  const reg = readWorkspaceRegistry(registryPath);
  assert.equal(reg.registry.workspaces.length, 1);
  const entry = findRegisteredWorkspace(reg.registry, plainFolder);
  assert.ok(entry !== null);
  assert.equal(entry.name, "Plain Project Renamed");
  assert.equal(entry.siloId, "work");
});

test("workspace.register validates missing paths, files, and malformed fields loudly", (t) => {
  const tempDir = makeTempDir(t, "wos115-err-");
  const registryPath = path.join(tempDir, "registry.json");
  const filePath = path.join(tempDir, "not-a-dir.txt");
  fs.writeFileSync(filePath, "hello", "utf8");

  assert.throws(
    () => workspaceRegister({ workspacePath: "" }, undefined, { registryPath }),
    /non-empty `workspacePath`/u,
  );
  assert.throws(
    () =>
      workspaceRegister(
        { workspacePath: path.join(tempDir, "does-not-exist") },
        undefined,
        { registryPath },
      ),
    /does not exist/u,
  );
  assert.throws(
    () => workspaceRegister({ workspacePath: filePath }, undefined, { registryPath }),
    /not a directory/u,
  );
  assert.throws(
    () => workspaceRegister({ workspacePath: tempDir, siloId: "   " }, undefined, { registryPath }),
    /`siloId` must be a non-empty string/u,
  );
});

test("workspace.register & workspace.rename resolve managed-separate vaults via storage-bindings.json (D022)", (t) => {
  const prevHome = process.env["WIKIWIZ_HOME"];
  const wikiwizHome = makeTempDir(t, "wos149-reg-home-");
  process.env["WIKIWIZ_HOME"] = wikiwizHome;
  t.after(() => {
    if (prevHome === undefined) {
      delete process.env["WIKIWIZ_HOME"];
    } else {
      process.env["WIKIWIZ_HOME"] = prevHome;
    }
  });

  const registryPath = path.join(wikiwizHome, "registry.json");
  const projectDir = makeTempDir(t, "wos149-managed-proj-");

  const configured = storageConfigure(
    projectDir,
    { mode: "managed-separate" },
    undefined,
    { registryPath },
  );
  const managedVaultRoot = configured.status.vaultPath;

  // Registering a managed-separate folder created via storage.configure (not yet in registry.json)
  // returns alreadyInitialized: true and preserves storageMode + managedVaultPath.
  const registered = workspaceRegister({ workspacePath: projectDir }, undefined, { registryPath });
  assert.equal(registered.alreadyInitialized, true);
  assert.equal(registered.workspace.workspaceId, path.basename(projectDir).toLowerCase());
  const regEntry = findRegisteredWorkspace(readWorkspaceRegistry(registryPath).registry, projectDir);
  assert.equal(regEntry?.storageMode, "managed-separate");
  assert.equal(regEntry?.managedVaultPath, managedVaultRoot);

  // Unregistering and re-registering still preserves managed-separate and alreadyInitialized: true.
  workspaceUnregister({ workspacePath: projectDir }, undefined, { registryPath });
  const reRegistered = workspaceRegister({ workspacePath: projectDir }, undefined, { registryPath });
  assert.equal(reRegistered.alreadyInitialized, true);
  const reRegEntry = findRegisteredWorkspace(
    readWorkspaceRegistry(registryPath).registry,
    projectDir,
  );
  assert.equal(reRegEntry?.storageMode, "managed-separate");
  assert.equal(reRegEntry?.managedVaultPath, managedVaultRoot);

  // workspace.rename updates config.yaml inside the managed vault even if registry entry omits managedVaultPath.
  const renamed = workspaceRename(
    { workspacePath: projectDir, name: "Renamed Managed" },
    undefined,
    { registryPath },
  );
  assert.equal(renamed.updatedConfigPath, path.join(managedVaultRoot, ".wikiwiz/config.yaml"));
  const parsed = parseWorkspaceManifest(
    fs.readFileSync(path.join(managedVaultRoot, ".wikiwiz/config.yaml"), "utf8"),
  );
  assert.equal(parsed.manifest?.workspace.name, "Renamed Managed");
});

test("workspace.unregister clears stale inheritsFrom references and updates boundaryMode (D022)", (t) => {
  const tempDir = makeTempDir(t, "wos149-unreg-");
  const registryPath = path.join(tempDir, "registry.json");
  const parentDir = path.join(tempDir, "org-vault");
  const childDir = path.join(tempDir, "child-vault");
  fs.mkdirSync(parentDir, { recursive: true });
  fs.mkdirSync(childDir, { recursive: true });

  seedInitializedVault(parentDir, "org-vault", "Org Vault");
  seedInitializedVault(childDir, "child-vault", "Child Vault");
  const childConfigPath = path.join(childDir, ".wikiwiz", "config.yaml");
  const parsedSeed = parseWorkspaceManifest(fs.readFileSync(childConfigPath, "utf8"));
  assert.ok(parsedSeed.manifest !== null);
  fs.writeFileSync(
    childConfigPath,
    serializeWorkspaceManifest({
      ...parsedSeed.manifest,
      workspace: {
        ...parsedSeed.manifest.workspace,
        boundaryMode: "inherits",
        inheritsFrom: "../org-vault",
      },
    }),
    "utf8",
  );

  workspaceRegister({ workspacePath: parentDir }, undefined, { registryPath });
  workspaceRegister({ workspacePath: childDir }, undefined, { registryPath });

  const result = workspaceUnregister({ workspacePath: parentDir }, undefined, { registryPath });
  assert.equal(result.removedConnectionCount, 1);

  const parsedChild = parseWorkspaceManifest(
    fs.readFileSync(path.join(childDir, ".wikiwiz", "config.yaml"), "utf8"),
  );
  assert.equal(parsedChild.manifest?.workspace.inheritsFrom, undefined);
  assert.equal(parsedChild.manifest?.workspace.boundaryMode, "walled-garden");
});

test("workspace.status with includeAllSilos returns cross-silo and same-name vaults without breaking D012 silo isolation", async (t) => {
  const tempDir = makeTempDir(t, "wos-cross-silo-");
  const registryPath = path.join(tempDir, "registry.json");
  const studioDir = path.join(tempDir, "wizmodget-studio");
  const wizmocoDir = path.join(tempDir, "WizmoCo");
  const corpusDir = path.join(tempDir, "wizmoco-corpus-view");
  fs.mkdirSync(studioDir, { recursive: true });
  fs.mkdirSync(wizmocoDir, { recursive: true });
  fs.mkdirSync(corpusDir, { recursive: true });

  seedInitializedVault(studioDir, "wizmodget-studio", "Wizmodget Studio");
  seedInitializedVault(wizmocoDir, "wizmoco", "WizmoCo");
  // Same display name ("WizmoCo") and registered under a non-default siloId ("wizmoco-live").
  seedInitializedVault(corpusDir, "wizmoco-corpus", "WizmoCo");

  workspaceRegister({ workspacePath: studioDir, siloId: "default" }, undefined, { registryPath });
  workspaceRegister({ workspacePath: wizmocoDir, siloId: "default" }, undefined, { registryPath });
  workspaceRegister({ workspacePath: corpusDir, siloId: "wizmoco-live" }, undefined, {
    registryPath,
  });

  // Re-registering without an explicit name override preserves the initialized vault's custom name.
  workspaceRename({ workspacePath: corpusDir, name: "WizmoCo-corpus-view" }, undefined, {
    registryPath,
  });
  const reregistered = workspaceRegister({ workspacePath: corpusDir }, undefined, {
    registryPath,
  });
  assert.equal(reregistered.workspace.name, "WizmoCo-corpus-view");
  assert.equal(
    findRegisteredWorkspace(readWorkspaceRegistry(registryPath).registry, corpusDir)?.name,
    "WizmoCo-corpus-view",
  );

  const handle = createWikiWizHostService({
    defaultWorkspacePath: studioDir,
    workspaceRegistryPath: registryPath,
    siloHint: null,
  });
  t.after(() => handle.close());

  // Default D012 call (without includeAllSilos) still isolates to the active silo.
  const siloedFromStudio = await handle.service["workspace.status"](
    { workspacePath: studioDir },
    {},
  );
  assert.deepEqual(
    siloedFromStudio.availableWorkspaces.map((ws) => ws.workspaceId).sort(),
    ["wizmoco", "wizmodget-studio"],
  );

  // Explicit siloId selector still wins even if includeAllSilos is also passed.
  const explicitSilo = await handle.service["workspace.status"](
    { workspacePath: studioDir, siloId: "default", includeAllSilos: true },
    {},
  );
  assert.deepEqual(
    explicitSilo.availableWorkspaces.map((ws) => ws.workspaceId).sort(),
    ["wizmoco", "wizmodget-studio"],
  );

  // D021 UI switcher call (`includeAllSilos: true`) surfaces every registered vault regardless of silo.
  const allFromStudio = await handle.service["workspace.status"](
    { workspacePath: studioDir, includeAllSilos: true },
    {},
  );
  assert.deepEqual(
    allFromStudio.availableWorkspaces.map((ws) => ws.workspaceId).sort(),
    ["wizmoco", "wizmoco-corpus", "wizmodget-studio"],
  );

  // Switching to the non-default silo vault with `includeAllSilos: true` never strands it alone.
  const allFromCorpus = await handle.service["workspace.status"](
    { workspacePath: corpusDir, includeAllSilos: true },
    {},
  );
  assert.equal(allFromCorpus.currentWorkspace.workspaceId, "wizmoco-corpus");
  assert.equal(allFromCorpus.currentWorkspace.siloId, "wizmoco-live");
  assert.deepEqual(
    allFromCorpus.availableWorkspaces.map((ws) => ws.workspaceId).sort(),
    ["wizmoco", "wizmoco-corpus", "wizmodget-studio"],
  );
});
