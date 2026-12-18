/**
 * Pillar 4 — Walled gardens and boundary enforcement (`D012`).
 *
 * A vault's `workspace.boundary_mode` decides whether canonical knowledge can bleed across
 * projects. `walled-garden` is the effective default (`D012`, and the pre-`D012` compatibility
 * default): the Tripwire Map injected at `SessionStart`, and every `wikiwiz_search`/`node_read`
 * call, must see only the active vault.
 *
 * This suite asserts the boundary from three angles:
 *
 * 1. **Injection** — a `walled-garden` vault's SessionStart map names its own landmine and never a
 *    sibling vault's, for both Antigravity and Claude Code.
 * 2. **Reporting** — `wikiwiz doctor --json` binds the boundary mode to the vault identity
 *    (`workspaceId`, `workspacePath`, registry path) and marks pillar 4 `pass` only for
 *    `walled-garden`. A manifest that omits `boundary_mode` still reports the `D012` default.
 * 3. **Retrieval** — a `wikiwiz_search` executed inside vault B never returns vault A's node ID,
 *    while control queries prove both vaults are independently searchable.
 *
 * Fully offline: every child process inherits the harness's isolated `HOME`, `WIKIWIZ_HOME`,
 * scrubbed `LINEAR_API_KEY`, and scrubbed `WIKIWIZ_BYOK_*` environment.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";

import {
  CONFORMANCE_PILLAR_NAMES,
  assertTripwireMap,
  extractTripwireMarkdown,
  isolatedEnv,
  nodeMarkdown,
  parseJson,
  runCli,
  runHook,
  runMcpTool,
  seedVault,
  sessionStartPayload,
} from "./harness.js";
import type { HookHarness, SeedOptions, VaultFixture } from "./harness.js";

/** Boundary values accepted by `workspace.boundary_mode`. */
type BoundaryMode = "walled-garden" | "inherits" | "peers";

interface DoctorPillar {
  readonly id: number;
  readonly name: string;
  readonly status: "pass" | "warn" | "fail";
  readonly detail: string;
}

interface DoctorReport {
  readonly workspacePath: string | null;
  readonly workspaceId: string | null;
  readonly boundaryMode: string | null;
  readonly registryPath: string;
  readonly registeredWorkspaceCount: number;
  readonly pillars: readonly DoctorPillar[];
  readonly fixes: readonly string[];
  readonly healthy: boolean;
}

interface WallsVaultInput {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly landmineId: string;
  readonly boundaryMode?: BoundaryMode;
  readonly extraNodes?: Readonly<Record<string, string>>;
}

/** Seeds a vault with one live landmine plus any extra docs the test needs. */
function seedWallsVault(t: TestContext, input: WallsVaultInput): VaultFixture {
  const options: SeedOptions = {
    workspaceId: input.workspaceId,
    workspaceName: input.workspaceName,
    ...(input.boundaryMode === undefined ? {} : { boundaryMode: input.boundaryMode }),
    nodes: {
      "wiki/landmines/landmine-walls.md": nodeMarkdown({
        id: input.landmineId,
        type: "landmine",
        title: "Cross-vault knowledge must never leak through a walled garden",
        scopes: ["path:packages/cli/**"],
        body: "This landmine governs the conformance fixture only.",
      }),
      ...(input.extraNodes ?? {}),
    },
  };
  return seedVault(t, options);
}

/** Runs `wikiwiz doctor --json` and returns the parsed report plus the exit code. */
function runDoctor(
  fixture: VaultFixture,
  extraArgs: readonly string[],
): { readonly report: DoctorReport; readonly status: number | null } {
  // doctor deliberately has no --config-root: it resolves user-scope roots from HOME, so the
  // isolated HOME is the only knob this test needs.
  const run = runCli(["doctor", "--json", ...extraArgs], {
    cwd: fixture.dir,
    env: isolatedEnv(fixture),
  });
  assert.ok(
    run.status === 0 || run.status === 1,
    `doctor --json must exit 0 (healthy) or 1 (problems); got ${run.status} (stderr: ${run.stderr})`,
  );
  const report = parseJson<DoctorReport>(run.stdout, "doctor --json");
  assert.deepEqual(
    report.pillars.map((pillar) => pillar.name),
    [...CONFORMANCE_PILLAR_NAMES],
    "doctor must always report the seven canonical pillar names",
  );
  return { report, status: run.status };
}

describe("Pillar 4 — walled gardens and boundary enforcement", () => {
  it("keeps vault B's SessionStart map inside vault B (antigravity, claude-code)", (t) => {
    const vaultA = seedWallsVault(t, {
      workspaceId: "wos103-walls-open-a",
      workspaceName: "Walls Open Vault A",
      landmineId: "LM-WOS103-WALLS-A",
    });
    const vaultB = seedWallsVault(t, {
      workspaceId: "wos103-walls-walled-b",
      workspaceName: "Walls Walled Vault B",
      landmineId: "LM-WOS103-WALLS-B",
      boundaryMode: "walled-garden",
    });
    const harnesses: readonly HookHarness[] = ["antigravity", "claude-code"];

    for (const harness of harnesses) {
      const run = runHook(
        vaultB,
        "session-start",
        harness,
        sessionStartPayload(harness, vaultB.dir, `walls-${harness}`),
      );
      assert.equal(run.status, 0, `${harness}: session-start must exit 0 (stderr: ${run.stderr})`);
      const markdown = extractTripwireMarkdown(
        harness,
        parseJson(run.stdout, `${harness} walled-garden session-start envelope`),
      );

      assertTripwireMap(markdown, `${harness} walled-garden`);
      assert.ok(markdown.includes("Walls Walled Vault B"), `${harness}: the map must name vault B`);
      assert.ok(markdown.includes("LM-WOS103-WALLS-B"), `${harness}: vault B's landmine must be named`);
      assert.equal(
        markdown.includes("LM-WOS103-WALLS-A"),
        false,
        `${harness}: vault A's landmine crossed the walled-garden boundary`,
      );
      assert.equal(
        markdown.includes("Walls Open Vault A"),
        false,
        `${harness}: vault A's workspace name crossed the walled-garden boundary`,
      );
    }
  });

  it("binds an explicit walled-garden boundary to vault B's identity and pillar 4", (t) => {
    const vaultB = seedWallsVault(t, {
      workspaceId: "wos103-walls-walled-b",
      workspaceName: "Walls Walled Vault B",
      landmineId: "LM-WOS103-WALLS-B",
      boundaryMode: "walled-garden",
    });

    const { report } = runDoctor(vaultB, ["--workspace", vaultB.dir]);
    assert.equal(report.workspaceId, "wos103-walls-walled-b", "boundary mode must be bound to the vault identity");
    assert.equal(report.workspacePath, vaultB.dir, "doctor must report the inspected vault path");
    assert.equal(report.boundaryMode, "walled-garden");
    // The registry path is inside the disposable HOME: this is the isolated registry, not the developer's.
    assert.ok(
      report.registryPath.startsWith(vaultB.home),
      `doctor must read the isolated registry (got ${report.registryPath})`,
    );

    const pillar4 = report.pillars.find((pillar) => pillar.id === 4);
    assert.ok(pillar4 !== undefined, "doctor must report pillar 4");
    assert.equal(pillar4.status, "pass", `pillar 4 must pass for walled-garden: ${pillar4.detail}`);
  });

  it("applies the D012 walled-garden default when the manifest omits boundary_mode", (t) => {
    // Empirically verified: `resolveManifestBoundaryMode` falls back to `walled-garden` (the
    // pre-D012 compatibility default), so an absent key reports exactly like an explicit one.
    const vaultDefault = seedWallsVault(t, {
      workspaceId: "wos103-walls-default",
      workspaceName: "Walls Default Vault",
      landmineId: "LM-WOS103-WALLS-DEFAULT",
    });

    const { report } = runDoctor(vaultDefault, ["--workspace", vaultDefault.dir]);
    assert.equal(report.workspaceId, "wos103-walls-default");
    assert.equal(report.boundaryMode, "walled-garden", "D012 default must be walled-garden");
    const pillar4 = report.pillars.find((pillar) => pillar.id === 4);
    assert.ok(pillar4 !== undefined);
    assert.equal(pillar4.status, "pass", `the D012 default must satisfy pillar 4: ${pillar4.detail}`);
  });

  it("never returns vault A's node from a wikiwiz_search executed inside vault B", (t) => {
    const leakToken = "ZQXJ-WALLS-CROSSVAULT-LEAK-TOKEN-A";
    const ownToken = "ZQXJ-WALLS-OWN-TOKEN-B";

    const vaultA = seedWallsVault(t, {
      workspaceId: "wos103-walls-search-a",
      workspaceName: "Walls Search Vault A",
      landmineId: "LM-WOS103-WALLS-SEARCH-A",
      extraNodes: {
        "wiki/notes/walls-leak-a.md": nodeMarkdown({
          id: "NOTE-WOS103-WALLS-A",
          type: "note",
          title: "Vault A private note",
          scopes: ["domain:context-management"],
          body: `Vault A private content ${leakToken}.`,
        }),
      },
    });
    const vaultB = seedWallsVault(t, {
      workspaceId: "wos103-walls-search-b",
      workspaceName: "Walls Search Vault B",
      landmineId: "LM-WOS103-WALLS-SEARCH-B",
      boundaryMode: "walled-garden",
      extraNodes: {
        "wiki/notes/walls-own-b.md": nodeMarkdown({
          id: "NOTE-WOS103-WALLS-B",
          type: "note",
          title: "Vault B own note",
          scopes: ["domain:context-management"],
          body: `Vault B own content ${ownToken}.`,
        }),
      },
    });

    // Controls: each vault is independently searchable, so the cross-vault assertion cannot pass
    // vacuously on an empty or errored result set.
    const controlA = runMcpTool(vaultA, "conformance-walls-a", "wikiwiz_search", {
      query: leakToken,
    });
    assert.equal(controlA.status, 0, `vault A search must exit 0 (stderr: ${controlA.stderr})`);
    assert.ok(controlA.result !== null, "vault A control search must return a result frame");
    assert.ok(
      controlA.text.includes("NOTE-WOS103-WALLS-A"),
      `vault A must find its own node; got ${JSON.stringify(controlA.text)}`,
    );

    const controlB = runMcpTool(vaultB, "conformance-walls-b-control", "wikiwiz_search", {
      query: ownToken,
    });
    assert.equal(controlB.status, 0, `vault B control search must exit 0 (stderr: ${controlB.stderr})`);
    assert.ok(controlB.result !== null, "vault B control search must return a result frame");
    assert.ok(
      controlB.text.includes("NOTE-WOS103-WALLS-B"),
      `vault B must find its own node; got ${JSON.stringify(controlB.text)}`,
    );

    // The assertion under test: vault B cannot see vault A's node, even by its unique token.
    const crossVault = runMcpTool(vaultB, "conformance-walls-b-cross", "wikiwiz_search", {
      query: leakToken,
    });
    assert.equal(crossVault.status, 0, `cross-vault search must exit 0 (stderr: ${crossVault.stderr})`);
    assert.ok(crossVault.result !== null, "cross-vault search must return a result frame");
    assert.equal(
      crossVault.text.includes("NOTE-WOS103-WALLS-A"),
      false,
      `vault A's node leaked into a vault B search: ${JSON.stringify(crossVault.text)}`,
    );
    // Do NOT assert the raw token is absent: the rendered result header echoes the query back
    // (`# wikiwiz_search: <query>`), so the token legitimately appears there. The node ID is the
    // isolation boundary: vault B only ever rendered its own nodes above.
  });
});
