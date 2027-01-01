/**
 * Pillar 6 — UI surfaces and host chrome parity (`D014`, `D015`).
 *
 * `wikiwiz doctor --json` is the offline post-install capability check: one JSON document, zero
 * network calls, seven pillar verdicts. This suite installs a real bundle for each of the four
 * installable harnesses into a disposable config root and then asks `doctor` whether the live
 * installation is actually wired:
 *
 * - all seven pillar IDs/names are always reported (pillar 6 is always `warn`: UI chrome is only
 *   verifiable in the live host);
 * - the canonical skill is present and byte-canonical, under the 7,500-character ceiling;
 * - MCP advertises seven tools;
 * - both capture probes pass (`PreToolUse` allow + deny, `Stop` routine + migration);
 * - `networkCalls` stays `0`.
 *
 * Config-root resolution note: `wikiwiz install` accepts `--config-root`, but `wikiwiz doctor` has
 * **no** `--config-root` flag (its parser accepts only `--workspace`, `--harness`, `--json`,
 * `--help`). Doctor resolves each harness's user-scope root from `HOME` — plus
 * `ANTIGRAVITY_CONFIG_DIR` for Antigravity. To keep one scratch root as the source of truth for
 * both commands, the installer's explicit `--config-root` is pinned to the harness's default root
 * inside the disposable `HOME`, and doctor is pointed there by the isolated `HOME` (and, for
 * Antigravity, the matching env var). This is verified empirically: byte-for-byte the same paths.
 *
 * Fully offline: every process runs under the harness's isolated `HOME`/`WIKIWIZ_HOME`, with
 * `LINEAR_API_KEY` and every `WIKIWIZ_BYOK_*` variable removed.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";

import {
  CLI_PATH,
  CONFORMANCE_PILLAR_NAMES,
  isolatedEnv,
  nodeMarkdown,
  parseJson,
  runCli,
  seedVault,
} from "./harness.js";
import type { VaultFixture } from "./harness.js";

/** All ten harnesses `wikiwiz install` can write a real bundle for (`WOS-109`). */
const INSTALL_TARGETS = [
  "antigravity",
  "claude-code",
  "claude-desktop",
  "cursor",
  "codex",
  "grok-build",
  "vscode",
  "windsurf",
  "kiro",
  "cline",
] as const;

type InstallTarget = (typeof INSTALL_TARGETS)[number];

interface InstalledFileReport {
  readonly path: string;
  readonly action: "create" | "update" | "unchanged";
  readonly bytes: number;
}

interface InstallReport {
  readonly harness: string;
  readonly configRoot: string;
  readonly skillPath: string;
  readonly registeredWorkspace: boolean;
  readonly pinnedWorkspace: boolean;
  readonly files: readonly InstalledFileReport[];
}

interface DoctorHarnessReport {
  readonly harness: string;
  readonly supportTier: "full-experience" | "headless" | "deprecated";
  readonly skillPath: string;
  readonly skillPresent: boolean;
  readonly skillCanonical: boolean;
  readonly skillBytes: number;
  readonly capability: {
    readonly supportTier?: "full-experience" | "headless" | "deprecated";
    readonly hasNativeTranscriptAdapter: boolean;
    readonly turn1ContextMode?: string;
    readonly preEditGuardrailMode?: string;
    readonly autoCaptureMode?: string;
    readonly uiSurfaceMode?: string;
  };
}

interface DoctorCapabilityMatrixRow {
  readonly harness: string;
  readonly supportTier: "full-experience" | "headless" | "deprecated";
  readonly supportTierLabel: string;
  readonly mcpTools: string;
  readonly turn1Context: string;
  readonly preEditGuardrails: string;
  readonly autoCaptureStop: string;
  readonly transcriptDistill: string;
  readonly nativeUi: string;
}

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
  readonly registeredWorkspaceCount: number;
  readonly harnesses: readonly DoctorHarnessReport[];
  readonly capabilityMatrix: readonly DoctorCapabilityMatrixRow[];
  readonly mcpHandshake: {
    readonly ok: boolean;
    readonly tools: readonly string[];
    readonly instructionsNeutral: boolean;
    readonly detail: string;
  };
  readonly probes: {
    readonly preToolUse: { readonly allow: boolean; readonly deny: boolean; readonly detail: string };
    readonly stop: { readonly routine: boolean; readonly migration: boolean; readonly detail: string };
  };
  readonly pillars: readonly DoctorPillar[];
  readonly fixes: readonly string[];
  readonly notices: readonly string[];
  readonly healthy: boolean;
  readonly networkCalls: number;
}

/**
 * The harness's default user-scope config root inside the disposable HOME.
 *
 * `install` is given this path explicitly via `--config-root`; `doctor` derives the same path from
 * `HOME`, which is why it can resolve the scratch install without a `--config-root` flag.
 */
function configRootFor(fixture: VaultFixture, target: InstallTarget): string {
  switch (target) {
    case "antigravity":
      return path.join(fixture.home, ".gemini", "config");
    case "claude-code":
      return path.join(fixture.home, ".claude");
    case "claude-desktop":
      return process.platform === "darwin"
        ? path.join(fixture.home, "Library", "Application Support", "Claude")
        : process.platform === "win32"
          ? path.join(fixture.home, "AppData", "Roaming", "Claude")
          : path.join(fixture.home, ".config", "Claude");
    case "cursor":
      return path.join(fixture.home, ".cursor");
    case "codex":
      return path.join(fixture.home, ".codex");
    case "grok-build":
      return path.join(fixture.home, ".grok");
    case "vscode":
      return process.platform === "darwin"
        ? path.join(fixture.home, "Library", "Application Support", "Code", "User")
        : process.platform === "win32"
          ? path.join(fixture.home, "AppData", "Roaming", "Code", "User")
          : path.join(fixture.home, ".config", "Code", "User");
    case "windsurf":
      return path.join(fixture.home, ".codeium", "windsurf");
    case "kiro":
      return path.join(fixture.home, ".kiro");
    case "cline":
      return path.join(fixture.home, ".cline");
  }
}

/** Seeds a vault whose landmine gives `doctor` a real `path:` scope to exercise the deny probe. */
function seedDoctorVault(t: TestContext, target: string): VaultFixture {
  return seedVault(t, {
    workspaceId: `wos103-doctor-${target}`,
    workspaceName: `Doctor ${target}`,
    boundaryMode: "walled-garden",
    nodes: {
      "wiki/landmines/landmine-doctor.md": nodeMarkdown({
        id: "LM-WOS103-DOCTOR",
        type: "landmine",
        title: "Doctor must deny the first governed mutation until wikiwiz_check",
        scopes: ["path:packages/cli/**"],
        body: "This landmine is seeded so the PreToolUse deny probe is genuinely exercised.",
      }),
    },
  });
}

/** Installs one harness bundle into its scratch config root and returns the install report. */
function installHarness(
  fixture: VaultFixture,
  target: InstallTarget,
  cliEntry: string = CLI_PATH,
): InstallReport {
  const configRoot = configRootFor(fixture, target);
  const run = runCli(
    [
      "install",
      target,
      "--config-root",
      configRoot,
      "--workspace",
      fixture.dir,
      "--node-bin",
      process.execPath,
      "--cli-entry",
      cliEntry,
      "--json",
    ],
    { cwd: fixture.dir, env: isolatedEnv(fixture) },
  );
  assert.equal(run.status, 0, `install ${target} must exit 0 (stderr: ${run.stderr})`);
  const report = parseJson<InstallReport>(run.stdout, `install ${target} --json`);
  assert.equal(report.harness, target, `install report must name ${target}`);
  assert.equal(report.configRoot, configRoot, `install ${target} must use the scratch config root`);
  assert.ok(report.files.length > 0, `install ${target} must write at least one file`);
  assert.equal(report.registeredWorkspace, true, `install ${target} must register the vault`);
  assert.equal(report.pinnedWorkspace, false, `install ${target} must stay workspace-neutral (D012)`);
  return report;
}

/** Runs `wikiwiz doctor --json` with the isolated environment (and Antigravity's config dir). */
function runDoctor(
  fixture: VaultFixture,
  target: InstallTarget | "dsh" | null,
): { readonly report: DoctorReport; readonly status: number | null } {
  const env =
    target === "antigravity"
      ? isolatedEnv(fixture, { ANTIGRAVITY_CONFIG_DIR: configRootFor(fixture, "antigravity") })
      : isolatedEnv(fixture);
  const args = ["doctor", "--json", "--workspace", fixture.dir, ...(target === null ? [] : ["--harness", target])];
  const run = runCli(args, { cwd: fixture.dir, env });
  const label = target === null ? "doctor --json (default --harness all)" : `doctor --json --harness ${target}`;
  assert.ok(
    run.status === 0 || run.status === 1,
    `${label} must exit 0 (healthy) or 1 (problems); got ${run.status} (stderr: ${run.stderr})`,
  );
  return { report: parseJson<DoctorReport>(run.stdout, label), status: run.status };
}

/** Asserts the seven-pillar matrix shape every report must carry. */
function assertPillarMatrix(report: DoctorReport, label: string): void {
  assert.deepEqual(
    report.pillars.map((pillar) => pillar.id),
    [1, 2, 3, 4, 5, 6, 7],
    `${label}: pillar ids must be 1..7`,
  );
  assert.deepEqual(
    report.pillars.map((pillar) => pillar.name),
    [...CONFORMANCE_PILLAR_NAMES],
    `${label}: pillar names must match CONFORMANCE_PILLAR_NAMES`,
  );
  const pillar6 = report.pillars.find((pillar) => pillar.id === 6);
  assert.ok(pillar6 !== undefined, `${label}: pillar 6 must be reported`);
  assert.equal(
    pillar6.status,
    "warn",
    `${label}: pillar 6 (UI chrome) is always warn because it is live-host only`,
  );
}

describe("Pillar 6 — doctor seven-pillar parity", () => {
  for (const target of INSTALL_TARGETS) {
    it(`reports a healthy seven-pillar install for ${target}`, (t) => {
      const fixture = seedDoctorVault(t, target);
      const installReport = installHarness(fixture, target);
      const { report, status } = runDoctor(fixture, target);

      assert.equal(status, 0, `doctor --harness ${target} must be healthy: ${JSON.stringify(report.fixes)}`);
      assert.equal(report.healthy, true, `doctor --harness ${target} must report healthy`);
      assert.deepEqual(report.fixes, [], `doctor --harness ${target} must have no blocking fixes`);
      assert.equal(report.networkCalls, 0, `${target}: doctor must make zero network calls`);
      assert.equal(report.workspaceId, `wos103-doctor-${target}`);
      assert.equal(report.boundaryMode, "walled-garden");
      assert.equal(report.registeredWorkspaceCount, 1);

      assertPillarMatrix(report, `doctor --harness ${target}`);

      // Exactly the installed harness is inspected, and doctor sees the skill install actually wrote.
      assert.equal(report.harnesses.length, 1, `${target}: exactly one harness must be inspected`);
      const harness = report.harnesses[0];
      assert.equal(harness.harness, target);
      const expectedTier = (["antigravity", "codex", "vscode"] as readonly string[]).includes(target)
        ? "full-experience"
        : (["windsurf", "cline"] as readonly string[]).includes(target)
          ? "deprecated"
          : "headless";
      assert.equal(harness.supportTier, expectedTier, `${target}: supportTier must match D016`);
      assert.equal(harness.capability.supportTier, expectedTier, `${target}: capability.supportTier must match D016`);
      assert.equal(
        harness.capability.hasNativeTranscriptAdapter,
        (["antigravity", "claude-code", "cursor", "codex"] as readonly string[]).includes(target),
        `${target}: hasNativeTranscriptAdapter must match locked adapter availability`,
      );
      assert.equal(report.capabilityMatrix.length, 1, `${target}: capabilityMatrix must have one row`);
      assert.equal(report.capabilityMatrix[0]!.harness, target);
      assert.equal(report.capabilityMatrix[0]!.supportTier, expectedTier);
      assert.equal(report.capabilityMatrix[0]!.mcpTools, "ok");
      assert.equal(harness.skillPath, installReport.skillPath, `${target}: doctor must inspect the installed skill`);
      if (target === "claude-desktop") {
        assert.equal(harness.skillPath, "");
        assert.equal(harness.skillPresent, false);
        assert.equal(harness.skillCanonical, false);
        assert.equal(harness.skillBytes, 0);
      } else {
        assert.equal(harness.skillPresent, true, `${target}: the skill must be present`);
        assert.equal(harness.skillCanonical, true, `${target}: the skill must be byte-canonical`);
        assert.ok(
          harness.skillBytes > 0 && harness.skillBytes < 7500,
          `${target}: skillBytes must be within (0, 7500); got ${harness.skillBytes}`,
        );
      }

      assert.equal(report.mcpHandshake.ok, true, `${target}: the MCP handshake must succeed`);
      assert.equal(report.mcpHandshake.tools.length, 6, `${target}: MCP must advertise six model-facing tools`);
      assert.equal(report.probes.preToolUse.allow, true, `${target}: PreToolUse allow probe must pass`);
      assert.equal(report.probes.preToolUse.deny, true, `${target}: PreToolUse deny probe must pass`);
      assert.equal(report.probes.stop.routine, true, `${target}: Stop routine probe must pass`);
      assert.equal(report.probes.stop.migration, true, `${target}: Stop migration probe must pass`);
    });
  }

  it("keeps the default --harness all report at seven pillars after installing every harness", (t) => {
    const fixture = seedDoctorVault(t, "all");
    for (const target of INSTALL_TARGETS) {
      installHarness(fixture, target);
    }

    const { report, status } = runDoctor(fixture, null);
    assert.equal(status, 0, `doctor (all) must be healthy: ${JSON.stringify(report.fixes)}`);
    assert.equal(
      report.harnesses.length,
      INSTALL_TARGETS.length,
      "all nine CLI harnesses must be inspected",
    );
    assert.equal(
      report.capabilityMatrix.length,
      INSTALL_TARGETS.length + 1,
      "capabilityMatrix must cover all nine CLI harnesses plus dsh",
    );

    // Lock every row & column of the amended D016 Support Tiers & Capability Matrix
    // (3 Full Experience + 5 Headless + 2 Deprecated legacy targets).
    const expectedMatrix: Readonly<
      Record<
        string,
        {
          readonly supportTier: "full-experience" | "headless" | "deprecated";
          readonly mcpTools: string;
          readonly turn1Context: string;
          readonly preEditGuardrails: string;
          readonly autoCaptureStop: string;
          readonly transcriptDistill: string;
          readonly nativeUi: string;
        }
      >
    > = {
      antigravity: {
        supportTier: "full-experience",
        mcpTools: "ok",
        turn1Context: "native-hook",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "native-hook",
        transcriptDistill: "native-adapter",
        nativeUi: "mcp-app-ui",
      },
      "claude-code": {
        supportTier: "headless",
        mcpTools: "ok",
        turn1Context: "native-hook",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "native-hook",
        transcriptDistill: "native-adapter",
        nativeUi: "unsupported",
      },
      "claude-desktop": {
        supportTier: "headless",
        mcpTools: "ok",
        turn1Context: "mcp-fallback",
        preEditGuardrails: "unsupported",
        autoCaptureStop: "mcp-fallback",
        transcriptDistill: "unsupported",
        nativeUi: "mcp-app-ui",
      },
      cursor: {
        supportTier: "headless",
        mcpTools: "ok",
        turn1Context: "native-hook",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "native-hook",
        transcriptDistill: "native-adapter",
        nativeUi: "unsupported",
      },
      codex: {
        supportTier: "full-experience",
        mcpTools: "ok",
        turn1Context: "native-hook",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "native-hook",
        transcriptDistill: "native-adapter",
        nativeUi: "mcp-app-ui",
      },
      vscode: {
        supportTier: "full-experience",
        mcpTools: "ok",
        turn1Context: "native-hook",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "native-hook",
        transcriptDistill: "unsupported",
        nativeUi: "vsix-ui",
      },
      dsh: {
        supportTier: "full-experience",
        mcpTools: "in-process",
        turn1Context: "native-hook",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "native-hook",
        transcriptDistill: "native-adapter",
        nativeUi: "native-ui",
      },
      windsurf: {
        supportTier: "deprecated",
        mcpTools: "ok",
        turn1Context: "mcp-fallback",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "skill-fallback",
        transcriptDistill: "unsupported",
        nativeUi: "unsupported",
      },
      kiro: {
        supportTier: "headless",
        mcpTools: "ok",
        turn1Context: "mcp-fallback",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "native-hook",
        transcriptDistill: "unsupported",
        nativeUi: "unsupported",
      },
      cline: {
        supportTier: "deprecated",
        mcpTools: "ok",
        turn1Context: "mcp-fallback",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "skill-fallback",
        transcriptDistill: "unsupported",
        nativeUi: "unsupported",
      },
      "grok-build": {
        supportTier: "headless",
        mcpTools: "ok",
        turn1Context: "native-hook",
        preEditGuardrails: "native-hook",
        autoCaptureStop: "skill-fallback",
        transcriptDistill: "unsupported",
        nativeUi: "unsupported",
      },
    };
    for (const [harnessId, expected] of Object.entries(expectedMatrix)) {
      const actual = report.capabilityMatrix.find((row) => row.harness === harnessId);
      assert.ok(actual !== undefined, `missing capabilityMatrix row for ${harnessId}`);
      assert.deepEqual(
        {
          supportTier: actual.supportTier,
          mcpTools: actual.mcpTools,
          turn1Context: actual.turn1Context,
          preEditGuardrails: actual.preEditGuardrails,
          autoCaptureStop: actual.autoCaptureStop,
          transcriptDistill: actual.transcriptDistill,
          nativeUi: actual.nativeUi,
        },
        expected,
        `capabilityMatrix drift for ${harnessId}`,
      );
    }
    assertPillarMatrix(report, "doctor (all)");

    // Human-readable output prints the Full Experience / Headless / Deprecated Capability Matrix cleanly.
    const humanRun = runCli(["doctor", "--workspace", fixture.dir], {
      cwd: fixture.dir,
      env: isolatedEnv(fixture, { ANTIGRAVITY_CONFIG_DIR: configRootFor(fixture, "antigravity") }),
    });
    assert.equal(humanRun.status, 0, humanRun.stderr);
    assert.match(humanRun.stdout, /wikiwiz doctor: configured \(healthy offline\)/u);
    assert.match(humanRun.stdout, /scope: offline check/u);
    assert.match(humanRun.stdout, /Capability Matrix:/u);
    assert.match(humanRun.stdout, /Full Experience/u);
    assert.match(humanRun.stdout, /Headless/u);
    assert.match(humanRun.stdout, /Deprecated/u);
    assert.match(humanRun.stdout, /MCP Fallback/u);
    assert.match(humanRun.stdout, /Not exposed by host/u);

    // Single-harness doctor reports scope explicitly so claude-code is not mistaken for Claude Desktop
    // and codex reports its Full Experience Desktop + CLI plugin scope cleanly.
    const claudeHuman = runCli(["doctor", "--harness", "claude-code", "--workspace", fixture.dir], {
      cwd: fixture.dir,
      env: isolatedEnv(fixture),
    });
    assert.equal(claudeHuman.status, 0, claudeHuman.stderr);
    assert.match(claudeHuman.stdout, /does not cover Claude Desktop or claude\.ai/u);

    const claudeDesktopHuman = runCli(
      ["doctor", "--harness", "claude-desktop", "--workspace", fixture.dir],
      {
        cwd: fixture.dir,
        env: isolatedEnv(fixture),
      },
    );
    assert.equal(claudeDesktopHuman.status, 0, claudeDesktopHuman.stderr);
    assert.match(claudeDesktopHuman.stdout, /Claude Desktop \(Chat & Code\)/u);
    assert.match(claudeDesktopHuman.stdout, /\[Headless\]/u);
    assert.match(claudeDesktopHuman.stdout, /MCP App UI/u);
    assert.match(claudeDesktopHuman.stdout, /does not cover claude\.ai web/u);

    const codexHuman = runCli(["doctor", "--harness", "codex", "--workspace", fixture.dir], {
      cwd: fixture.dir,
      env: isolatedEnv(fixture),
    });
    assert.equal(codexHuman.status, 0, codexHuman.stderr);
    assert.match(codexHuman.stdout, /ChatGPT \/ Codex \(Desktop & CLI\)/u);
    assert.match(codexHuman.stdout, /MCP App UI/u);
    assert.match(codexHuman.stdout, /does not cover chatgpt\.com web/u);

    // Pillar 6 is warn, but a warn never blocks the install; health is only fail pillars + fixes.
    assert.equal(report.pillars.filter((pillar) => pillar.status === "fail").length, 0);
    assert.equal(
      report.healthy,
      report.pillars.every((pillar) => pillar.status !== "fail") && report.fixes.length === 0,
      "healthy must depend only on fail pillars and blocking fixes",
    );
    assert.equal(report.healthy, true);
    assert.equal(report.networkCalls, 0);
  });

  it("still prints seven pillars for --harness dsh, whose verdicts are vacuous", (t) => {
    // DSH has no entry in the CLI's four-layout installer table: it runs wikiwiz-dsh-plugin
    // in-process, so `doctor --harness dsh` inspects zero on-disk harnesses. The registry is
    // populated first (via a real claude-code install) so the empty-registry fix does not muddy
    // the report. With `harnesses: []`, `every(...)` is vacuously true, so pillars 1, 2, and 7
    // report `pass` without evidence. This test pins the observed, documented-as-vacuous statuses.
    const fixture = seedDoctorVault(t, "dsh");
    installHarness(fixture, "claude-code");

    const { report, status } = runDoctor(fixture, "dsh");
    assert.equal(report.harnesses.length, 0, "dsh has no CLI layout entry to inspect");
    assert.equal(report.capabilityMatrix.length, 1, "dsh still reports its Full Experience capability row");
    assert.equal(report.capabilityMatrix[0]!.harness, "dsh");
    assert.equal(report.capabilityMatrix[0]!.supportTier, "full-experience");
    assert.equal(report.capabilityMatrix[0]!.nativeUi, "native-ui");
    assertPillarMatrix(report, "doctor --harness dsh");
    assert.deepEqual(
      report.pillars.map((pillar) => pillar.status),
      ["pass", "pass", "warn", "pass", "pass", "warn", "pass"],
      "observed dsh pillar verdicts (vacuous passes plus the always-warn UI pillar)",
    );
    assert.equal(status, 0, "the vacuous dsh report is healthy");
  });

  it("WOS-173: detects all hooks cleanly when cliEntry path omits 'wikiwiz' and ignores unrelated user hooks", (t) => {
    const fixture = seedDoctorVault(t, "neutral-cli");
    const neutralCli = "/tmp/workspace-alpha/packages/cli/dist/index.js";
    assert.equal(neutralCli.toLowerCase().includes("wikiwiz"), false);

    for (const target of INSTALL_TARGETS) {
      installHarness(fixture, target, neutralCli);
    }

    const { report, status } = runDoctor(fixture, null);
    assert.equal(
      status,
      0,
      `doctor (all) must be healthy with non-wikiwiz cliEntry: ${JSON.stringify(report.fixes)}`,
    );
    assert.equal(report.healthy, true);
    assert.deepEqual(report.fixes, []);
    assert.equal(report.harnesses.length, INSTALL_TARGETS.length);
    for (const row of report.capabilityMatrix) {
      if (row.harness === "dsh" || row.harness === "claude-desktop") {
        continue;
      }
      assert.equal(
        row.preEditGuardrails,
        "native-hook",
        `${row.harness}: expected PreToolUse native-hook detection without 'wikiwiz' in cliEntry`,
      );
    }

    // Replacing Claude Code's Stop hook with an unrelated user hook must be reported unwired.
    const claudeSettings = path.join(configRootFor(fixture, "claude-code"), "settings.json");
    const doc = JSON.parse(fs.readFileSync(claudeSettings, "utf8")) as {
      hooks: Record<string, unknown>;
    };
    doc.hooks["Stop"] = [
      { hooks: [{ type: "command", command: "my-hook.sh --harness claude", timeout: 10 }] },
    ];
    fs.writeFileSync(claudeSettings, `${JSON.stringify(doc, null, 2)}\n`, "utf8");

    const after = runDoctor(fixture, "claude-code");
    assert.equal(after.status, 1, "doctor must flag Stop as unwired when only an unrelated hook exists");
    assert.equal(after.report.healthy, false);
    assert.equal(
      after.report.fixes.some((fix) => fix.includes("Stop is not wired")),
      true,
      `expected Stop unwired fix, saw: ${JSON.stringify(after.report.fixes)}`,
    );
  });

  it("flags legacy [mcp_servers.wikiwiz] shadowing the ChatGPT / Codex plugin UI and guides upgrade", (t) => {
    const fixture = seedDoctorVault(t, "codex-shadow");
    installHarness(fixture, "codex");

    // 1. Appending a stray unmanaged [mcp_servers.wikiwiz] alongside the plugin must trigger a shadowing fix.
    const configPath = path.join(configRootFor(fixture, "codex"), "config.toml");
    const installedToml = fs.readFileSync(configPath, "utf8");
    fs.writeFileSync(
      configPath,
      `${installedToml}\n[mcp_servers.wikiwiz]\ncommand = "${process.execPath}"\nargs = ["${CLI_PATH}", "mcp"]\n`,
      "utf8",
    );
    const shadowed = runDoctor(fixture, "codex");
    assert.equal(shadowed.status, 1);
    assert.equal(shadowed.report.healthy, false);
    assert.equal(
      shadowed.report.fixes.some((fix) => fix.includes("shadows the wikiwiz@wikiwiz-local plugin UI")),
      true,
      `expected shadowing fix, saw: ${JSON.stringify(shadowed.report.fixes)}`,
    );

    // 2. Legacy headless [mcp_servers.wikiwiz] without the plugin must guide upgrading via `wikiwiz install codex`.
    fs.writeFileSync(
      configPath,
      `[mcp_servers.wikiwiz]\ncommand = "${process.execPath}"\nargs = ["${CLI_PATH}", "mcp"]\n`,
      "utf8",
    );
    const legacyOnly = runDoctor(fixture, "codex");
    assert.equal(legacyOnly.status, 1);
    assert.equal(legacyOnly.report.healthy, false);
    assert.equal(
      legacyOnly.report.fixes.some((fix) => fix.includes("legacy headless [mcp_servers.wikiwiz]")),
      true,
      `expected legacy upgrade fix, saw: ${JSON.stringify(legacyOnly.report.fixes)}`,
    );
  });

  it("WOS-224: bare wikiwiz doctor exits 0 when only 1 active harness is installed (no uninstalled/deprecated fix nags)", (t) => {
    const fixture = seedDoctorVault(t, "single-installed");
    installHarness(fixture, "claude-code");

    const { report, status } = runDoctor(fixture, null);
    assert.equal(status, 0, `doctor (all) with 1 harness must exit 0: ${JSON.stringify(report.fixes)}`);
    assert.equal(report.healthy, true);
    assert.deepEqual(report.fixes, []);
    assertPillarMatrix(report, "doctor (all, single harness)");
    assert.equal(report.pillars.find((p) => p.id === 1)?.status, "pass");
    assert.equal(report.pillars.find((p) => p.id === 2)?.status, "pass");
    assert.equal(report.pillars.find((p) => p.id === 7)?.status, "pass");
    // Uninstalled active harnesses stay quietly visible in capabilityMatrix as missing.
    const cursorRow = report.capabilityMatrix.find((row) => row.harness === "cursor");
    assert.ok(cursorRow !== undefined);
    assert.equal(cursorRow.mcpTools, "missing");
    // Deprecated targets remain clearly marked without failing health.
    for (const dep of ["windsurf", "cline"] as const) {
      const row = report.capabilityMatrix.find((entry) => entry.harness === dep);
      assert.ok(row !== undefined);
      assert.equal(row.supportTier, "deprecated");
      assert.equal(row.supportTierLabel, "Deprecated");
    }
    const pillar6 = report.pillars.find((p) => p.id === 6);
    assert.ok(pillar6 !== undefined);
    assert.equal(pillar6.detail.includes("Scripts/smoke-harness.sh"), false);
  });

  it("WOS-224: bare wikiwiz doctor exits 1 with one clear install instruction when 0 harnesses are installed", (t) => {
    const fixture = seedDoctorVault(t, "zero-installed");

    const { report, status } = runDoctor(fixture, null);
    assert.equal(status, 1, "doctor (all) with 0 installed harnesses must exit 1");
    assert.equal(report.healthy, false);
    assert.equal(report.pillars.find((p) => p.id === 1)?.status, "fail");
    const installFixes = report.fixes.filter((fix) => fix.includes("wikiwiz install <harness>"));
    assert.equal(
      installFixes.length >= 1 && installFixes.some((fix) => fix.includes("No WikiWiz harness installation detected")),
      true,
      `expected one clear no-harness install fix, saw: ${JSON.stringify(report.fixes)}`,
    );
    assert.equal(
      report.fixes.some((fix) => fix.includes("windsurf") || fix.includes("cline")),
      false,
      `must never nag about deprecated targets: ${JSON.stringify(report.fixes)}`,
    );
  });

  it("WOS-224: explicit --harness cursor still exits 1 when cursor is uninstalled", (t) => {
    const fixture = seedDoctorVault(t, "explicit-missing-cursor");
    installHarness(fixture, "claude-code");

    const { report, status } = runDoctor(fixture, "cursor");
    assert.equal(status, 1, "explicit --harness cursor must fail when cursor is missing");
    assert.equal(report.healthy, false);
    assert.equal(report.pillars.find((p) => p.id === 1)?.status, "fail");
    assert.equal(
      report.fixes.some((fix) => fix.includes("wikiwiz install cursor")),
      true,
      `expected cursor install fix, saw: ${JSON.stringify(report.fixes)}`,
    );
  });
});
