/**
 * 100% offline deterministic tests for `@wikiwiz/runtime` passive update-checker engine &
 * `app.checkUpdate` / `app.updateSettings` RPC handlers (`D014` §1a, `D016`, `WOS-112`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";

import {
  APP_CHECK_UPDATE_METHOD,
  APP_UPDATE_SETTINGS_METHOD,
  UPDATE_APPLY_METHOD,
  UPDATE_APPLY_RPC_TIMEOUT_MS,
  UPDATE_CHECK_CACHE_FILENAME,
  UPDATE_CHECK_DEFAULT_REGISTRY_URL,
  UPDATE_CHECK_DEFAULT_RELEASE_URL,
  UPDATE_CHECK_OPT_OUT_ENV_VARS,
  UPDATE_CHECK_PREFERENCES_FILENAME,
  UPDATE_CHECK_TTL_MS,
  WikiWizHostError,
  applySelfUpdate,
  checkForUpdates,
  compareSemver,
  createWikiWizHostService,
  detectInstallProvenance,
  detectUpdateCheckOptOutEnvVar,
  getUpdateCheckSettings,
  isNewerVersion,
  resolveUpgradeGuidance,
  writeUpdateCheckPreferences,
} from "../src/index.js";
import type { UpdateCheckFetch } from "../src/index.js";

function makeTempHome(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos112-update-home-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface RecordedFetchCall {
  readonly input: string;
  readonly init: { readonly method?: string; readonly signal?: AbortSignal } | undefined;
}

function createMockFetch(
  responder: (
    input: string,
    init?: { readonly method?: string; readonly signal?: AbortSignal },
  ) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>,
): { readonly fetchImpl: UpdateCheckFetch; readonly calls: RecordedFetchCall[] } {
  const calls: RecordedFetchCall[] = [];
  const fetchImpl: UpdateCheckFetch = async (input, init) => {
    calls.push({ input, init });
    return responder(input, init);
  };
  return { fetchImpl, calls };
}

test("local SemVer comparison handles releases, prereleases, and invalid inputs", () => {
  assert.equal(compareSemver("0.1.0", "1.0.0"), -1);
  assert.equal(compareSemver("1.0.0", "1.0.0"), 0);
  assert.equal(compareSemver("1.2.0", "1.1.9"), 1);
  assert.equal(compareSemver("1.0.0-rc.1", "1.0.0"), -1);
  assert.equal(compareSemver("1.0.0-alpha.1", "1.0.0-alpha.2"), -1);
  assert.equal(compareSemver("v1.0.0", "1.0.1"), -1);
  assert.equal(compareSemver("not-semver", "1.0.0"), null);

  assert.equal(isNewerVersion("0.1.0", "1.0.0"), true);
  assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
  assert.equal(isNewerVersion("1.1.0", "1.0.0"), false);
  assert.equal(isNewerVersion("1.0.0-beta.1", "1.0.0"), true);
  assert.equal(isNewerVersion("1.0.0", "invalid"), false);
});

test("zero-identifier fetch, 24h local cache hit/miss, and force:true bypass", async (t) => {
  const homeDir = makeTempHome(t);
  let clockMs = Date.parse("2026-12-10T12:00:00.000Z");

  const { fetchImpl, calls } = createMockFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ version: "1.0.0" }),
  }));

  // 1. Cold cache: fetches once with plain GET, zero custom headers, zero query params.
  const first = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    now: () => clockMs,
    fetchImpl,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.input, UPDATE_CHECK_DEFAULT_REGISTRY_URL);
  assert.equal(calls[0]?.init?.method, "GET");
  assert.equal("headers" in (calls[0]?.init ?? {}), false);
  assert.equal(first.status, "update-available");
  assert.equal(first.currentVersion, "0.1.0");
  assert.equal(first.latestVersion, "1.0.0");
  assert.equal(first.updateAvailable, true);
  assert.equal(first.fromCache, false);
  assert.equal(first.updateCheckEnabled, true);
  assert.equal(first.optOutEnvVar, null);
  assert.equal(first.upgradeCommand, "npm install -g wikiwiz");
  assert.equal(first.releaseUrl, UPDATE_CHECK_DEFAULT_RELEASE_URL);
  assert.equal(fs.existsSync(path.join(homeDir, UPDATE_CHECK_CACHE_FILENAME)), true);

  // 2. Within 24h TTL: served from cache with 0 additional network calls.
  clockMs += UPDATE_CHECK_TTL_MS - 60_000;
  const cached = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    now: () => clockMs,
    fetchImpl,
  });
  assert.equal(calls.length, 1);
  assert.equal(cached.status, "update-available");
  assert.equal(cached.fromCache, true);
  assert.equal(cached.latestVersion, "1.0.0");

  // 3. Explicit manual check (`force: true`): bypasses 24h cache.
  const forced = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "1.0.0",
    force: true,
    now: () => clockMs,
    fetchImpl,
  });
  assert.equal(calls.length, 2);
  assert.equal(forced.status, "up-to-date");
  assert.equal(forced.updateAvailable, false);
  assert.equal(forced.fromCache, false);

  // 4. After 24h TTL expiry: fetches again.
  clockMs += UPDATE_CHECK_TTL_MS + 1;
  const expired = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "1.0.0",
    now: () => clockMs,
    fetchImpl,
  });
  assert.equal(calls.length, 3);
  assert.equal(expired.fromCache, false);
  assert.equal(expired.status, "up-to-date");
});

test("opt-out env vars and preferences.json skip automatic checks with 0 network calls", async (t) => {
  const homeDir = makeTempHome(t);
  const { fetchImpl, calls } = createMockFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ version: "1.0.0" }),
  }));

  // All four D014 env vars disable automatic checks cleanly.
  const envCases: readonly [string, string][] = [
    ["WIKIWIZ_NO_UPDATE_CHECK", "1"],
    ["DO_NOT_TRACK", "1"],
    ["CI", "true"],
    ["WIKIWIZ_NO_TELEMETRY", "1"],
  ];
  assert.deepEqual(
    envCases.map(([name]) => name),
    [...UPDATE_CHECK_OPT_OUT_ENV_VARS],
  );

  for (const [envName, envValue] of envCases) {
    assert.equal(detectUpdateCheckOptOutEnvVar({ [envName]: envValue }), envName);
    const result = await checkForUpdates({
      homeDir,
      env: { [envName]: envValue },
      currentVersion: "0.1.0",
      fetchImpl,
    });
    assert.equal(result.status, "disabled");
    assert.equal(result.optOutEnvVar, envName);
    assert.equal(result.updateAvailable, false);
    assert.equal(calls.length, 0);
  }

  // Falsy env values do NOT opt out.
  assert.equal(
    detectUpdateCheckOptOutEnvVar({
      WIKIWIZ_NO_UPDATE_CHECK: "0",
      DO_NOT_TRACK: "0",
      CI: "false",
      WIKIWIZ_NO_TELEMETRY: "off",
    }),
    null,
  );

  // Persist user opt-out in preferences.json while preserving unrelated keys.
  const prefsPath = path.join(homeDir, UPDATE_CHECK_PREFERENCES_FILENAME);
  fs.writeFileSync(prefsPath, JSON.stringify({ theme: "calm" }), "utf8");
  const updated = writeUpdateCheckPreferences(false, { homeDir, env: {} });
  assert.equal(updated.updateCheckEnabled, false);
  assert.equal(updated.optOutEnvVar, null);
  assert.equal(updated.persistencePath, prefsPath);

  const rawPrefs = JSON.parse(fs.readFileSync(prefsPath, "utf8")) as Record<string, unknown>;
  assert.equal(rawPrefs["theme"], "calm");
  assert.equal(rawPrefs["updateCheckEnabled"], false);

  const disabledResult = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    fetchImpl,
  });
  assert.equal(disabledResult.status, "disabled");
  assert.equal(disabledResult.updateCheckEnabled, false);
  assert.equal(disabledResult.optOutEnvVar, null);
  assert.equal(calls.length, 0);

  // Explicit `force: true` still lets the user run "Check for updates" manually.
  const forcedResult = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    force: true,
    fetchImpl,
  });
  assert.equal(calls.length, 1);
  assert.equal(forcedResult.status, "update-available");
  assert.equal(forcedResult.updateCheckEnabled, false);
});

test("strict fail-open on offline errors, timeouts, non-2xx HTTP, and malformed JSON", async (t) => {
  const homeDir = makeTempHome(t);

  const offline = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    fetchImpl: async () => {
      throw new Error("ENOTFOUND registry.npmjs.org");
    },
  });
  assert.equal(offline.status, "offline");
  assert.equal(offline.latestVersion, null);
  assert.equal(offline.updateAvailable, false);

  const timedOut = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    timeoutMs: 15,
    fetchImpl: async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  assert.equal(timedOut.status, "offline");
  assert.equal(timedOut.updateAvailable, false);

  const http503 = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }),
  });
  assert.equal(http503.status, "error");
  assert.equal(http503.updateAvailable, false);

  const badPayload = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "0.1.0",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ version: "not-a-semver" }),
    }),
  });
  assert.equal(badPayload.status, "error");
  assert.equal(badPayload.latestVersion, null);

  // D014 invariant: failed/timed-out cold-start checks NEVER write update-check.json or claim up-to-date.
  assert.equal(fs.existsSync(path.join(homeDir, UPDATE_CHECK_CACHE_FILENAME)), false);
  assert.equal(offline.fromCache, false);
  assert.equal(timedOut.fromCache, false);
  assert.equal(http503.fromCache, false);
  assert.equal(badPayload.fromCache, false);
  assert.equal(offline.releaseNotesUrl, UPDATE_CHECK_DEFAULT_RELEASE_URL);
  assert.equal(UPDATE_CHECK_TTL_MS, 4 * 60 * 60 * 1000);
});

test("detectInstallProvenance classifies all 6 installation modes deterministically", () => {
  // 1. DSH
  assert.deepEqual(detectInstallProvenance({ hostChannel: "dsh" }), {
    installProvenance: "dsh",
    canSelfUpdate: false,
    selfUpdateUnsupportedReason: "Update in Plugin Manager.",
    manualUpgradeCommand: null,
  });

  // 2. VS Code dev vs prod (with and without installExtension)
  assert.deepEqual(detectInstallProvenance({ hostChannel: "vscode", extensionMode: 2 }), {
    installProvenance: "source-checkout",
    canSelfUpdate: false,
    selfUpdateUnsupportedReason: "Installed from local source.",
    manualUpgradeCommand: null,
  });
  assert.deepEqual(
    detectInstallProvenance({ hostChannel: "vscode", extensionMode: 1, vscodeCanInstallExtension: true }),
    {
      installProvenance: "vscode",
      canSelfUpdate: true,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: null,
    },
  );
  assert.deepEqual(
    detectInstallProvenance({ hostChannel: "vscode", extensionMode: 1, vscodeCanInstallExtension: false }),
    {
      installProvenance: "vscode",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: "Open Extensions to update.",
      manualUpgradeCommand: null,
    },
  );

  // 3. Ephemeral runners
  for (const runnerPath of [
    "/tmp/.npm/_npx/12345/node_modules/wikiwiz/dist/bin.js",
    "/Users/dev/.cache/pnpm/dlx/abc/node_modules/wikiwiz/dist/bin.js",
    "/tmp/bunx-501-wikiwiz/node_modules/wikiwiz/dist/bin.js",
  ]) {
    assert.deepEqual(
      detectInstallProvenance({
        hostChannel: "cli",
        entryPath: runnerPath,
        realpathSync: (p) => p,
        existsSync: () => false,
      }),
      {
        installProvenance: "ephemeral-npx",
        canSelfUpdate: false,
        selfUpdateUnsupportedReason: null,
        manualUpgradeCommand: "npm install -g wikiwiz",
      },
    );
  }

  // 4. Source checkout (.git or monorepo)
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/Users/dev/WikiWiz/packages/cli/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: (p) => p === "/Users/dev/WikiWiz/.git",
    }),
    {
      installProvenance: "source-checkout",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: "Installed from local source.",
      manualUpgradeCommand: null,
    },
  );
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/Users/dev/WikiWiz/packages/cli/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: (p) =>
        p === "/Users/dev/WikiWiz/pnpm-workspace.yaml" ||
        p === "/Users/dev/WikiWiz/packages/cli/package.json",
    }),
    {
      installProvenance: "source-checkout",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: "Installed from local source.",
      manualUpgradeCommand: null,
    },
  );

  // 5. Read-only package managers (Nix, Homebrew Cellar, pnpm global)
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/nix/store/abc-wikiwiz/lib/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
    }),
    {
      installProvenance: "npm-global",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: "npm install -g wikiwiz",
    },
  );
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/opt/homebrew/Cellar/wikiwiz/1.0.0/libexec/lib/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
    }),
    {
      installProvenance: "npm-global",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: "npm install -g wikiwiz",
    },
  );
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/Users/dev/Library/pnpm/global/5/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
    }),
    {
      installProvenance: "npm-global",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: "pnpm add -g wikiwiz",
    },
  );

  // 6. Writable vs non-writable npm-global & missing npm
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/usr/local/lib/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
      accessSync: () => undefined,
      whichNpm: () => "/usr/local/bin/npm",
    }),
    {
      installProvenance: "npm-global",
      canSelfUpdate: true,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: "npm install -g wikiwiz",
    },
  );
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/usr/local/lib/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
      accessSync: () => {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      },
      whichNpm: () => "/usr/local/bin/npm",
    }),
    {
      installProvenance: "npm-global",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: "Permission denied for global install.",
      manualUpgradeCommand: "npm install -g wikiwiz",
    },
  );
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/usr/local/lib/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
      accessSync: () => undefined,
      whichNpm: () => null,
    }),
    {
      installProvenance: "npm-global",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: "npm is not available on PATH.",
      manualUpgradeCommand: "npm install -g wikiwiz",
    },
  );

  // 7. Unknown
  assert.deepEqual(
    detectInstallProvenance({
      hostChannel: "cli",
      entryPath: "/opt/custom/bin/wikiwiz",
      realpathSync: (p) => p,
      existsSync: () => false,
    }),
    {
      installProvenance: "unknown",
      canSelfUpdate: false,
      selfUpdateUnsupportedReason: null,
      manualUpgradeCommand: "npm install -g wikiwiz",
    },
  );
});

test("applySelfUpdate executes writable npm-global upgrade, refreshes cache & harnesses, and guards failures", async (t) => {
  const homeDir = makeTempHome(t);
  const execCalls: Array<{ file: string; args: readonly string[]; timeout: number }> = [];

  // 1. Success path with harness refresh + cache write
  const applied = await applySelfUpdate({
    homeDir,
    env: {},
    hostChannel: "cli",
    currentVersion: "1.0.0",
    targetVersion: "1.2.0",
    entryPath: "/usr/local/lib/node_modules/wikiwiz/dist/bin.js",
    realpathSync: (p) => p,
    existsSync: () => false,
    accessSync: () => undefined,
    whichNpm: () => "/usr/local/bin/npm",
    now: () => Date.parse("2026-12-23T12:00:00.000Z"),
    execFileImpl: async (file, args, opts) => {
      execCalls.push({ file, args, timeout: opts.timeout });
      return { stdout: "added 1 package", stderr: "" };
    },
    refreshInstalledHarnesses: async () => ["claude-code", "antigravity"],
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.previousVersion, "1.0.0");
  assert.equal(applied.installedVersion, "1.2.0");
  assert.equal(applied.installProvenance, "npm-global");
  assert.equal(applied.restartRequired, true);
  assert.equal(applied.canReloadHost, false);
  assert.equal(applied.restartHint, "Restart editor to apply.");
  assert.equal(applied.manualFallbackCommand, null);
  assert.deepEqual(applied.refreshedHarnesses, ["claude-code", "antigravity"]);
  assert.equal(applied.error, null);
  assert.deepEqual(execCalls, [
    {
      file: "/usr/local/bin/npm",
      args: ["install", "-g", "wikiwiz@latest", "--no-audit", "--no-fund"],
      timeout: UPDATE_APPLY_RPC_TIMEOUT_MS,
    },
  ]);

  // Cache should now report up-to-date for 1.2.0 without hitting network
  const afterCheck = await checkForUpdates({
    homeDir,
    env: {},
    currentVersion: "1.2.0",
    now: () => Date.parse("2026-12-23T12:05:00.000Z"),
    fetchImpl: async () => {
      throw new Error("should not fetch from network when cache was updated");
    },
  });
  assert.equal(afterCheck.status, "up-to-date");
  assert.equal(afterCheck.fromCache, true);

  // 2. Unsupported provenance (dsh) never spawns a subprocess
  let spawnedForDsh = false;
  const dshBlocked = await applySelfUpdate({
    homeDir,
    hostChannel: "dsh",
    currentVersion: "1.0.0",
    execFileImpl: async () => {
      spawnedForDsh = true;
      return { stdout: "", stderr: "" };
    },
  });
  assert.equal(spawnedForDsh, false);
  assert.equal(dshBlocked.applied, false);
  assert.equal(dshBlocked.installProvenance, "dsh");
  assert.equal(dshBlocked.error, "Update in Plugin Manager.");
  assert.equal(dshBlocked.manualFallbackCommand, null);

  // 3. EACCES failure returns clean fallback command
  const permDenied = await applySelfUpdate({
    homeDir,
    hostChannel: "cli",
    currentVersion: "1.0.0",
    entryPath: "/usr/local/lib/node_modules/wikiwiz/dist/bin.js",
    realpathSync: (p) => p,
    existsSync: () => false,
    accessSync: () => undefined,
    whichNpm: () => "/usr/local/bin/npm",
    execFileImpl: async () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    },
  });
  assert.equal(permDenied.applied, false);
  assert.equal(permDenied.manualFallbackCommand, "npm install -g wikiwiz");
  assert.equal(permDenied.error, "Permission denied for global install.");

  // 4. Refresh failure does not fail an already-applied upgrade
  const refreshWarned = await applySelfUpdate({
    homeDir,
    hostChannel: "cli",
    currentVersion: "1.0.0",
    targetVersion: "1.3.0",
    entryPath: "/usr/local/lib/node_modules/wikiwiz/dist/bin.js",
    realpathSync: (p) => p,
    existsSync: () => false,
    accessSync: () => undefined,
    whichNpm: () => "/usr/local/bin/npm",
    execFileImpl: async () => ({ stdout: "", stderr: "" }),
    refreshInstalledHarnesses: async () => {
      throw new Error("config warning");
    },
  });
  assert.equal(refreshWarned.applied, true);
  assert.deepEqual(refreshWarned.refreshedHarnesses, []);

  // 5. RPC handler `update.apply` delegates to host `applyUpdate` override when supplied
  const hostHandle = createWikiWizHostService({
    defaultWorkspacePath: homeDir,
    updateCheck: {
      homeDir,
      defaultHostChannel: "vscode",
      applyUpdate: async (params) => ({
        applied: true,
        previousVersion: "1.0.0",
        installedVersion: params.targetVersion ?? "1.2.0",
        installProvenance: "vscode",
        restartRequired: true,
        canReloadHost: true,
        restartHint: "Reload window to apply.",
        manualFallbackCommand: null,
        error: null,
      }),
    },
  });
  t.after(() => hostHandle.close());
  const rpcApplied = await hostHandle.service[UPDATE_APPLY_METHOD](
    { targetVersion: "1.2.0" },
    {},
  );
  assert.equal(rpcApplied.applied, true);
  assert.equal(rpcApplied.installProvenance, "vscode");
  assert.equal(rpcApplied.canReloadHost, true);
  assert.equal(rpcApplied.installedVersion, "1.2.0");
});

test("host-aware upgrade instructions match D016 channels", () => {
  const cli = resolveUpgradeGuidance("cli");
  assert.equal(cli.upgradeCommand, "npm install -g wikiwiz");
  assert.match(cli.upgradeHint, /npm install -g wikiwiz/u);

  const antigravity = resolveUpgradeGuidance("antigravity");
  assert.equal(antigravity.upgradeCommand, "npm install -g wikiwiz");

  const vscode = resolveUpgradeGuidance("vscode");
  assert.equal(vscode.upgradeCommand, null);
  assert.match(vscode.upgradeHint, /Extensions panel/u);

  const dsh = resolveUpgradeGuidance("dsh");
  assert.equal(dsh.upgradeCommand, null);
  assert.match(dsh.upgradeHint, /Plugin Manager/u);
});

test("app.checkUpdate and app.updateSettings RPC handlers round-trip and validate inputs", async (t) => {
  const homeDir = makeTempHome(t);
  const { fetchImpl, calls } = createMockFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ version: "1.0.0" }),
  }));

  const handle = createWikiWizHostService({
    defaultWorkspacePath: homeDir,
    updateCheck: {
      homeDir,
      env: {},
      currentVersion: "0.1.0",
      fetchImpl,
    },
  });
  t.after(() => handle.close());

  const initialSettings = await handle.service[APP_UPDATE_SETTINGS_METHOD]({}, {});
  assert.equal(initialSettings.updateCheckEnabled, true);
  assert.equal(initialSettings.optOutEnvVar, null);

  const checked = await handle.service[APP_CHECK_UPDATE_METHOD](
    { hostChannel: "vscode" },
    {},
  );
  assert.equal(calls.length, 1);
  assert.equal(checked.status, "update-available");
  assert.equal(checked.upgradeCommand, null);
  assert.match(checked.upgradeHint, /Extensions panel/u);

  const disabledSettings = await handle.service[APP_UPDATE_SETTINGS_METHOD](
    { updateCheckEnabled: false },
    {},
  );
  assert.equal(disabledSettings.updateCheckEnabled, false);
  assert.equal(getUpdateCheckSettings({ homeDir, env: {} }).updateCheckEnabled, false);

  const disabledCheck = await handle.service[APP_CHECK_UPDATE_METHOD]({}, {});
  assert.equal(disabledCheck.status, "disabled");
  assert.equal(calls.length, 1);

  await assert.rejects(
    async () =>
      await handle.service[APP_CHECK_UPDATE_METHOD](
        { hostChannel: "unknown" as unknown as "cli" },
        {},
      ),
    (error: unknown) => error instanceof WikiWizHostError && error.code === "VALIDATION_ERROR",
  );

  await assert.rejects(
    async () =>
      await handle.service[APP_UPDATE_SETTINGS_METHOD](
        { updateCheckEnabled: "yes" as unknown as boolean },
        {},
      ),
    (error: unknown) => error instanceof WikiWizHostError && error.code === "VALIDATION_ERROR",
  );
});
