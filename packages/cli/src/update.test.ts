/**
 * Offline tests for `wikiwiz update`, passive TTY update notices on `doctor`/`install`,
 * and the hard `D014` 0-network invariant on `wikiwiz mcp` and `wikiwiz hook` (`WOS-112`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import type { AppCheckUpdateResult, UpdateCheckFetch } from "@wikiwiz/runtime";

import { runCli } from "./cli.js";
import { runUpdateCommand } from "./commands/update.js";
import { maybePrintPassiveUpdateNotice } from "./update-notice.js";

const CLI_DIST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_SRC_DIR = path.resolve(CLI_DIST_DIR, "..", "src");

function makeTempHome(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos112-cli-update-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createBuffers(cwd: string): {
  readonly io: {
    readonly stdout: { write(chunk: string): void };
    readonly stderr: { write(chunk: string): void };
    readonly cwd: string;
  };
  stdoutText(): string;
  stderrText(): string;
} {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: { write: (chunk: string) => { out += chunk; } },
      stderr: { write: (chunk: string) => { err += chunk; } },
      cwd,
    },
    stdoutText: () => out,
    stderrText: () => err,
  };
}

describe("wikiwiz update CLI command & passive TTY notice (WOS-112)", () => {
  it("supports --help, --json, 24h caching, --check force bypass, and offline fail-open", async (t) => {
    const homeDir = makeTempHome(t);
    let fetchCalls = 0;
    const mockFetch: UpdateCheckFetch = async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: "1.0.0" }),
      };
    };

    const helpBuf = createBuffers(homeDir);
    assert.equal(await runUpdateCommand(["--help"], helpBuf.io), 0);
    assert.match(helpBuf.stdoutText(), /Usage: wikiwiz update/u);
    assert.equal(fetchCalls, 0);

    const jsonBuf = createBuffers(homeDir);
    assert.equal(
      await runUpdateCommand(["--json"], jsonBuf.io, {
        homeDir,
        env: {},
        currentVersion: "0.1.0",
        fetchImpl: mockFetch,
      }),
      0,
    );
    assert.equal(fetchCalls, 1);
    const parsed = JSON.parse(jsonBuf.stdoutText()) as AppCheckUpdateResult;
    assert.equal(parsed.status, "update-available");
    assert.equal(parsed.currentVersion, "0.1.0");
    assert.equal(parsed.latestVersion, "1.0.0");
    assert.equal(parsed.fromCache, false);

    // Second invocation hits 24h cache.
    const humanBuf = createBuffers(homeDir);
    assert.equal(
      await runUpdateCommand([], humanBuf.io, {
        homeDir,
        env: {},
        currentVersion: "0.1.0",
        fetchImpl: mockFetch,
      }),
      0,
    );
    assert.equal(fetchCalls, 1);
    assert.match(humanBuf.stdoutText(), /new version available \(0\.1\.0 -> 1\.0\.0\)/u);
    assert.match(humanBuf.stdoutText(), /npm install -g wikiwiz/u);

    // `--check` forces a live check bypassing the cache.
    const forceBuf = createBuffers(homeDir);
    assert.equal(
      await runUpdateCommand(["--check", "--json"], forceBuf.io, {
        homeDir,
        env: {},
        currentVersion: "1.0.0",
        fetchImpl: mockFetch,
      }),
      0,
    );
    assert.equal(fetchCalls, 2);
    const forced = JSON.parse(forceBuf.stdoutText()) as AppCheckUpdateResult;
    assert.equal(forced.status, "up-to-date");
    assert.equal(forced.fromCache, false);

    // Offline fails open with exit 0.
    const offlineBuf = createBuffers(homeDir);
    assert.equal(
      await runUpdateCommand(["--check"], offlineBuf.io, {
        homeDir,
        env: {},
        currentVersion: "0.1.0",
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
      0,
    );
    assert.match(offlineBuf.stdoutText(), /offline/u);

    // Invalid flag exits 2 through the top-level CLI dispatcher.
    const badArgBuf = createBuffers(homeDir);
    assert.equal(await runCli(["update", "--bogus"], badArgBuf.io), 2);
    assert.match(badArgBuf.stderrText(), /invalid arguments/u);
  });

  it("prints a subtle 1-line notice only on interactive TTY doctor/install runs without --json or opt-out", async (t) => {
    const homeDir = makeTempHome(t);
    let fetchCalls = 0;
    const mockFetch: UpdateCheckFetch = async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: "1.0.0" }),
      };
    };

    // Interactive TTY `doctor` prints 1-line notice on stderr.
    const ttyDoctor = createBuffers(homeDir);
    const printedDoctor = await maybePrintPassiveUpdateNotice("doctor", [], ttyDoctor.io, {
      homeDir,
      env: {},
      currentVersion: "0.1.0",
      isInteractiveTty: true,
      fetchImpl: mockFetch,
    });
    assert.equal(printedDoctor, true);
    assert.equal(fetchCalls, 1);
    const noticeLines = ttyDoctor.stderrText().trim().split("\n");
    assert.equal(noticeLines.length, 1);
    assert.match(noticeLines[0] ?? "", /Update available: wikiwiz 0\.1\.0 -> 1\.0\.0/u);
    assert.equal(ttyDoctor.stdoutText(), "");

    // Interactive TTY `install` hits the 24h cache and prints 1-line notice.
    const ttyInstall = createBuffers(homeDir);
    const printedInstall = await maybePrintPassiveUpdateNotice(
      "install",
      ["claude-code"],
      ttyInstall.io,
      {
        homeDir,
        env: {},
        currentVersion: "0.1.0",
        isInteractiveTty: true,
        fetchImpl: mockFetch,
      },
    );
    assert.equal(printedInstall, true);
    assert.equal(fetchCalls, 1);
    assert.match(ttyInstall.stderrText(), /npm install -g wikiwiz/u);

    // Suppressed when --json, non-TTY, opt-out env var, or non-eligible command.
    const suppressedCases: readonly [string, readonly string[], boolean, NodeJS.ProcessEnv][] = [
      ["doctor", ["--json"], true, {}],
      ["install", ["claude-code", "--json"], true, {}],
      ["doctor", ["--help"], true, {}],
      ["doctor", [], false, {}],
      ["install", ["claude-code"], false, {}],
      ["doctor", [], true, { WIKIWIZ_NO_UPDATE_CHECK: "1" }],
      ["doctor", [], true, { DO_NOT_TRACK: "1" }],
      ["doctor", [], true, { CI: "true" }],
      ["doctor", [], true, { WIKIWIZ_NO_TELEMETRY: "1" }],
      ["mcp", [], true, {}],
      ["hook", ["pre-tool-use"], true, {}],
      ["verify", [], true, {}],
    ];

    for (const [cmd, args, isInteractiveTty, env] of suppressedCases) {
      const buf = createBuffers(homeDir);
      let callsForCase = 0;
      const printed = await maybePrintPassiveUpdateNotice(cmd, args, buf.io, {
        homeDir: makeTempHome(t),
        env,
        currentVersion: "0.1.0",
        isInteractiveTty,
        fetchImpl: async () => {
          callsForCase += 1;
          return { ok: true, status: 200, json: async () => ({ version: "1.0.0" }) };
        },
      });
      assert.equal(printed, false, `expected suppression for ${cmd} ${args.join(" ")}`);
      assert.equal(callsForCase, 0, `expected 0 network calls for ${cmd} ${args.join(" ")}`);
      assert.equal(buf.stderrText(), "");
    }
  });

  it("D014 invariant: wikiwiz mcp and wikiwiz hook never import update-check or call fetch", async (t) => {
    // 1. Static import-graph guard on mcp.ts and hook.ts.
    const mcpSource = fs.readFileSync(path.join(CLI_SRC_DIR, "commands", "mcp.ts"), "utf8");
    const hookSource = fs.readFileSync(path.join(CLI_SRC_DIR, "commands", "hook.ts"), "utf8");
    for (const [name, src] of [
      ["commands/mcp.ts", mcpSource],
      ["commands/hook.ts", hookSource],
    ] as const) {
      assert.equal(
        /update-notice|update-check|checkForUpdates|commands\/update/u.test(src),
        false,
        `${name} must never import or invoke the update checker (D014)`,
      );
    }

    // 2. Runtime 0-network guard: monkey-patch globalThis.fetch to fail loudly if touched.
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("D014 violation: outbound fetch called during mcp/hook");
    }) as typeof fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
    });

    const tempDir = makeTempHome(t);
    const mcpBuf = createBuffers(tempDir);
    assert.equal(await runCli(["mcp", "--help"], mcpBuf.io), 0);

    const hookBuf = createBuffers(tempDir);
    assert.equal(await runCli(["hook", "pre-tool-use", "--help"], hookBuf.io), 0);

    assert.equal(fetchCalls, 0);
  });

  it("supports wikiwiz update --apply with provenance-aware success and failure exit codes (WOS-209)", async (t) => {
    const homeDir = makeTempHome(t);

    const helpBuf = createBuffers(homeDir);
    assert.equal(await runUpdateCommand(["--help"], helpBuf.io), 0);
    assert.match(helpBuf.stdoutText(), /--apply/u);
    assert.match(helpBuf.stdoutText(), /4 hours/u);

    // Success path (JSON & human)
    const okJsonBuf = createBuffers(homeDir);
    const okExit = await runUpdateCommand(["--apply", "--json"], okJsonBuf.io, {
      homeDir,
      env: {},
      currentVersion: "1.0.0",
      entryPath: "/usr/local/lib/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
      accessSync: () => undefined,
      whichNpm: () => "/usr/local/bin/npm",
      execFileImpl: async () => ({ stdout: "", stderr: "" }),
    });
    assert.equal(okExit, 0);
    const appliedJson = JSON.parse(okJsonBuf.stdoutText()) as {
      applied: boolean;
      installProvenance: string;
      restartRequired: boolean;
    };
    assert.equal(appliedJson.applied, true);
    assert.equal(appliedJson.installProvenance, "npm-global");
    assert.equal(appliedJson.restartRequired, true);

    // Unsupported provenance exits 1 with manual command
    const failBuf = createBuffers(homeDir);
    const failExit = await runUpdateCommand(["--apply"], failBuf.io, {
      homeDir,
      env: {},
      currentVersion: "1.0.0",
      entryPath: "/tmp/.npm/_npx/12345/node_modules/wikiwiz/dist/bin.js",
      realpathSync: (p) => p,
      existsSync: () => false,
    });
    assert.equal(failExit, 1);
    assert.match(failBuf.stdoutText(), /npm install -g wikiwiz/u);
  });
});
