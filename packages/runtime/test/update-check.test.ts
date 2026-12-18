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
  UPDATE_CHECK_CACHE_FILENAME,
  UPDATE_CHECK_DEFAULT_REGISTRY_URL,
  UPDATE_CHECK_DEFAULT_RELEASE_URL,
  UPDATE_CHECK_OPT_OUT_ENV_VARS,
  UPDATE_CHECK_PREFERENCES_FILENAME,
  UPDATE_CHECK_TTL_MS,
  WikiWizHostError,
  checkForUpdates,
  compareSemver,
  createWikiWizHostService,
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
