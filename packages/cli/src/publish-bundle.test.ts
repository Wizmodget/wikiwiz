/**
 * Standalone npm Package & Zero-Dependency Bundle Verification (`WOS-97`, `D013`, `D014`).
 *
 * Proves three launch invariants completely offline:
 *   1. Published packages (`wikiwiz`, `wikiwiz-dsh-plugin`) declare Apache-2.0, `wizmodget/wikiwiz`
 *      metadata, `private: false`, ZERO runtime `dependencies`, ZERO `postinstall`/`preinstall`/
 *      `install` lifecycle scripts (`D014`), and byte-identical copies of root `LICENSE` + `NOTICE`.
 *   2. Internal monorepo packages (`@wikiwiz/{core,runtime,ui,mcp}`, `@wikiwiz/vscode`) remain
 *      `private: true` on npm while carrying `Apache-2.0` licensing metadata.
 *   3. Copying ONLY the published `files` list of `packages/cli` into an isolated temporary directory
 *      with NO `node_modules` anywhere above it executes `wikiwiz --help`, `wikiwiz verify`,
 *      `wikiwiz install claude-code --dry-run --json`, and `wikiwiz mcp --ui-apps` (`initialize`,
 *      `tools/list`, and `resources/read` for `ui://wikiwiz/workspace`).
 */

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { TestContext } from "node:test";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_DIST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_PKG_ROOT = path.resolve(CLI_DIST_DIR, "..");
const REPO_ROOT = path.resolve(CLI_PKG_ROOT, "../..");

interface PackageManifest {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly license?: string;
  readonly author?: string;
  readonly mcpName?: string;
  readonly homepage?: string;
  readonly repository?: { readonly url?: string; readonly directory?: string } | string;
  readonly bugs?: { readonly url?: string } | string;
  readonly bin?: Readonly<Record<string, string>>;
  readonly files?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly publishConfig?: { readonly access?: string };
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function seedTinyVault(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wos97-standalone-vault-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
  fs.mkdirSync(path.join(dir, "wiki", "decisions"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".wikiwiz", "config.yaml"),
    [
      "schema_version: 0.1.0",
      "workspace:",
      "  id: standalone-smoke",
      "  name: Standalone Smoke",
      "  role: product-workspace",
      "  nodes_dir: wiki",
      "storage:",
      "  canonical_ref: refs/heads/main",
      "  derived_index: .wikiwiz/index.sqlite",
      "  staging_store: .wikiwiz/staging.sqlite",
      "  telemetry_store: .wikiwiz/telemetry.sqlite",
      "ontology:",
      "  packs:",
      "    - wizos-core-v1",
      "model_tiers:",
      "  frontier:",
      '    posture: "Architecture"',
      "  economy:",
      '    posture: "Execution"',
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "wiki", "decisions", "D001-smoke.md"),
    [
      "---",
      "id: D001-smoke",
      "type: decision",
      "status: ratified-decision",
      "owners: [tester]",
      "scopes:",
      "  - domain:smoke",
      "---",
      "",
      "# D001: Standalone Smoke",
      "",
      "Published standalone CLI verification fixture.",
      "",
    ].join("\n"),
    "utf8",
  );
  execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=WOS-97",
      "-c",
      "user.email=wos97@local",
      "commit",
      "-q",
      "-m",
      "Seed smoke vault",
    ],
    { encoding: "utf8" },
  );
  return dir;
}

describe("npm publishing, version alignment & D014 privacy invariants", () => {
  it("enforces cross-package version alignment, CHANGELOG.md, Apache-2.0 metadata, zero runtime dependencies, zero install beacons, and synced LICENSE/NOTICE", () => {
    const rootManifest = readJson<PackageManifest>(path.join(REPO_ROOT, "package.json"));
    const expectedVersion = rootManifest.version ?? "";
    assert.match(
      expectedVersion,
      /^[1-9]\d*\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u,
      `root package.json version must be a valid >= 1.0.0 semver (got ${expectedVersion})`,
    );
    assert.equal(rootManifest.author, "Wizmodget <hello@wizmodget.com>");
    const changelog = fs.readFileSync(path.join(REPO_ROOT, "CHANGELOG.md"), "utf8");
    assert.match(changelog, /^# Changelog\b/mu, "root CHANGELOG.md must begin with # Changelog");
    assert.ok(
      new RegExp(`^## \\[${expectedVersion.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\]`, "mu").test(changelog),
      `root CHANGELOG.md must document current version [${expectedVersion}]`,
    );
    const rootLicense = fs.readFileSync(path.join(REPO_ROOT, "LICENSE"), "utf8");
    const rootNotice = fs.readFileSync(path.join(REPO_ROOT, "NOTICE"), "utf8");
    assert.ok(rootLicense.includes("Apache License"), "root LICENSE must be Apache-2.0");
    assert.ok(rootLicense.includes("Version 2.0, January 2004"));
    assert.ok(rootLicense.includes("Copyright 2026 Wizmodget"), "root LICENSE must attribute Wizmodget");
    assert.equal(rootLicense.includes("WizModget"), false, "root LICENSE must not contain retired WizModget casing");
    assert.ok(rootNotice.includes("Wizmodget"), "root NOTICE must attribute Wizmodget");
    assert.equal(rootNotice.includes("WizModget"), false, "root NOTICE must not contain retired WizModget casing");

    const serverJson = readJson<{
      name?: string;
      title?: string;
      version?: string;
      websiteUrl?: string;
      repository?: { url?: string; source?: string };
      packages?: Array<{ registryType?: string; identifier?: string; version?: string; transport?: { type?: string } }>;
    }>(path.join(REPO_ROOT, "server.json"));
    assert.equal(serverJson.name, "com.wizmodget/wikiwiz");
    assert.equal(serverJson.title, "WikiWiz by Wizmodget");
    assert.equal(serverJson.version, expectedVersion, "server.json version must match root package.json");
    assert.equal(
      serverJson.packages?.[0]?.version,
      expectedVersion,
      "server.json packages[0].version must match root package.json",
    );
    assert.equal(serverJson.websiteUrl, "https://wizmodget.com/wikiwiz");
    assert.equal(serverJson.repository?.url, "https://github.com/Wizmodget/wikiwiz");
    assert.equal(serverJson.packages?.[0]?.registryType, "npm");
    assert.equal(serverJson.packages?.[0]?.identifier, "wikiwiz");
    assert.equal(serverJson.packages?.[0]?.transport?.type, "stdio");
    assert.equal(JSON.stringify(serverJson).toLowerCase().includes("wizos"), false, "server.json must not leak wizos");

    const publishedPackages = [
      { dir: "packages/cli", expectedName: "wikiwiz" },
      { dir: "packages/dsh-plugin", expectedName: "wikiwiz-dsh-plugin" },
    ] as const;

    const forbiddenLifecycleScripts = ["preinstall", "install", "postinstall", "preuninstall", "postuninstall"];

    for (const { dir, expectedName } of publishedPackages) {
      const pkgDir = path.join(REPO_ROOT, dir);
      const manifest = readJson<PackageManifest>(path.join(pkgDir, "package.json"));
      assert.equal(manifest.name, expectedName);
      assert.equal(manifest.version, expectedVersion, `${expectedName} version must match root package.json`);
      assert.equal(manifest.private, false, `${expectedName} must be publishable (private: false)`);
      assert.equal(manifest.license, "Apache-2.0");
      assert.equal(manifest.author, "Wizmodget <hello@wizmodget.com>");
      if (expectedName === "wikiwiz") {
        assert.equal(manifest.mcpName, "com.wizmodget/wikiwiz");
      }
      assert.equal(manifest.homepage, "https://wizmodget.com/wikiwiz");
      assert.equal(manifest.publishConfig?.access, "public");
      const repoUrl = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
      assert.equal(repoUrl, "https://github.com/Wizmodget/wikiwiz.git");
      assert.equal(
        Object.keys(manifest.dependencies ?? {}).length,
        0,
        `${expectedName} must ship with 0 runtime npm dependencies`,
      );
      for (const hook of forbiddenLifecycleScripts) {
        assert.equal(
          manifest.scripts?.[hook],
          undefined,
          `${expectedName} must not declare ${hook} script (D014)`,
        );
      }
      assert.equal(
        fs.readFileSync(path.join(pkgDir, "LICENSE"), "utf8"),
        rootLicense,
        `${dir}/LICENSE must match repo root LICENSE byte-for-byte`,
      );
      assert.equal(
        fs.readFileSync(path.join(pkgDir, "NOTICE"), "utf8"),
        rootNotice,
        `${dir}/NOTICE must match repo root NOTICE byte-for-byte`,
      );
      assert.ok(
        fs.existsSync(path.join(pkgDir, "README.md")),
        `${dir}/README.md must exist for npm package page`,
      );
      assert.ok(manifest.files?.includes("LICENSE"), `${dir} files list must include LICENSE`);
      assert.ok(manifest.files?.includes("NOTICE"), `${dir} files list must include NOTICE`);
      assert.ok(manifest.files?.includes("README.md"), `${dir} files list must include README.md`);
    }

    const privatePackages = [
      "packages/core",
      "packages/runtime",
      "packages/ui",
      "packages/mcp",
      "packages/vscode",
    ] as const;
    for (const dir of privatePackages) {
      const manifest = readJson<PackageManifest>(path.join(REPO_ROOT, dir, "package.json"));
      assert.equal(manifest.version, expectedVersion, `${dir} version must match root package.json`);
      assert.equal(manifest.private, true, `${dir} must stay private: true on npm`);
      assert.equal(manifest.license, "Apache-2.0", `${dir} must carry Apache-2.0 license metadata`);
      for (const hook of forbiddenLifecycleScripts) {
        assert.equal(manifest.scripts?.[hook], undefined, `${dir} must not declare ${hook} script (D014)`);
      }
    }

    // Verify all runtime, CLI, MCP, and UI version constants stay aligned with root package.json.
    const constantChecks: ReadonlyArray<{ readonly relPath: string; readonly pattern: RegExp }> = [
      {
        relPath: "packages/cli/src/cli.ts",
        pattern: /Fall back to the release version[^\n]*\n\s*\}\s*\n\s*return "([^"]+)";/u,
      },
      {
        relPath: "packages/cli/src/commands/install.ts",
        pattern: /displayName:\s*"WikiWiz",\s*\n\s*version:\s*"([^"]+)",/u,
      },
      { relPath: "packages/mcp/src/contracts.ts", pattern: /WIKIWIZ_MCP_SERVER_VERSION\s*=\s*"([^"]+)"/u },
      { relPath: "packages/runtime/src/update-check.ts", pattern: /FALLBACK_WIKIWIZ_VERSION\s*=\s*"([^"]+)"/u },
      { relPath: "packages/ui/src/design-system/help-menu.tsx", pattern: /WIKIWIZ_UI_VERSION\s*=\s*"([^"]+)"/u },
    ];
    for (const check of constantChecks) {
      const src = fs.readFileSync(path.join(REPO_ROOT, check.relPath), "utf8");
      const match = check.pattern.exec(src);
      assert.ok(match, `expected version constant in ${check.relPath}`);
      assert.equal(
        match[1],
        expectedVersion,
        `${check.relPath} version constant (${match[1]}) must match root package.json (${expectedVersion})`,
      );
    }
  });

  it("runs the published wikiwiz tarball files standalone in an isolated directory with ZERO node_modules", async (t) => {
    const manifest = readJson<PackageManifest>(path.join(CLI_PKG_ROOT, "package.json"));
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "wos97-isolated-wikiwiz-"));
    t.after(() => fs.rmSync(stageDir, { recursive: true, force: true }));

    // Copy ONLY `package.json` and the exact `files` entries that npm packs into the tarball.
    fs.copyFileSync(path.join(CLI_PKG_ROOT, "package.json"), path.join(stageDir, "package.json"));
    for (const rel of manifest.files ?? []) {
      const src = path.join(CLI_PKG_ROOT, rel);
      const dst = path.join(stageDir, rel);
      assert.ok(fs.existsSync(src), `expected published CLI file to exist: ${rel}`);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }

    const isolatedEntry = path.join(stageDir, "dist", "index.js");
    const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), "wos97-isolated-home-"));
    t.after(() => fs.rmSync(isolatedHome, { recursive: true, force: true }));
    const vaultDir = seedTinyVault(t);

    const env = {
      ...process.env,
      HOME: isolatedHome,
      WIKIWIZ_HOME: path.join(isolatedHome, ".wikiwiz"),
      WIKIWIZ_WORKSPACE: "",
    };

    // 1. `--help` lists all 9 harness targets and exits 0.
    const helpRun = spawnSync(process.execPath, [isolatedEntry, "--help"], {
      cwd: stageDir,
      env,
      encoding: "utf8",
    });
    assert.equal(helpRun.status, 0, `standalone --help failed: ${helpRun.stderr}`);
    assert.ok(helpRun.stdout.includes("windsurf") && helpRun.stdout.includes("cline"));

    // 2. `verify --worktree --json` executes `@wikiwiz/core` from inside the bundle.
    const verifyRun = spawnSync(
      process.execPath,
      [isolatedEntry, "verify", "--worktree", "--json", "--workspace", vaultDir],
      { cwd: stageDir, env, encoding: "utf8" },
    );
    assert.equal(verifyRun.status, 0, `standalone verify failed: ${verifyRun.stderr}`);
    const verifyReport = JSON.parse(verifyRun.stdout) as { ok: boolean; workspaceId: string; nodeCount: number };
    assert.equal(verifyReport.ok, true);
    assert.equal(verifyReport.workspaceId, "standalone-smoke");
    assert.equal(verifyReport.nodeCount, 1);

    // 3. `install claude-code --dry-run --json` resolves default cliEntry to the isolated dist/index.js!
    const installRun = spawnSync(
      process.execPath,
      [isolatedEntry, "install", "claude-code", "--dry-run", "--json"],
      { cwd: stageDir, env, encoding: "utf8" },
    );
    assert.equal(installRun.status, 0, `standalone install dry-run failed: ${installRun.stderr}`);
    const installReport = JSON.parse(installRun.stdout) as {
      harness: string;
      dryRun: boolean;
      cliEntry: string;
      warnings: string[];
    };
    assert.equal(installReport.harness, "claude-code");
    assert.equal(installReport.dryRun, true);
    assert.deepEqual(installReport.warnings, []);
    assert.equal(fs.realpathSync(installReport.cliEntry), fs.realpathSync(isolatedEntry));

    // 4. `mcp --ui-apps` serves tools/list AND reads co-located `dist/mcp-app.js` via `resources/read`!
    const responses = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [isolatedEntry, "mcp", "--ui-apps", "--workspace", vaultDir],
        { cwd: stageDir, env, stdio: ["pipe", "pipe", "pipe"] },
      );
      const lines: Array<Record<string, unknown>> = [];
      let buffer = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`standalone mcp timed out; stderr=${stderr}`));
      }, 10_000);

      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        let nl = buffer.indexOf("\n");
        while (nl !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line.length > 0) {
            lines.push(JSON.parse(line) as Record<string, unknown>);
          }
          nl = buffer.indexOf("\n");
        }
        if (lines.length >= 3) {
          clearTimeout(timer);
          child.stdin.end();
          child.kill("SIGTERM");
          resolve(lines);
        }
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });

      const requests = [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "standalone-test", version: "0.1.0" },
          },
        },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "resources/read",
          params: { uri: "ui://wikiwiz/workspace" },
        },
      ];
      for (const req of requests) {
        child.stdin.write(`${JSON.stringify(req)}\n`);
      }
    });

    const toolsResp = responses.find((r) => r.id === 2) as { result?: { tools?: unknown[] } } | undefined;
    assert.ok((toolsResp?.result?.tools?.length ?? 0) >= 7, "standalone mcp must advertise >= 7 tools");
    const uiResp = responses.find((r) => r.id === 3) as
      | { result?: { contents?: Array<{ text?: string; mimeType?: string }> } }
      | undefined;
    const html = uiResp?.result?.contents?.[0]?.text ?? "";
    assert.ok(html.includes("<script"), "standalone mcp ui://wikiwiz/workspace must embed co-located mcp-app.js");
    assert.ok(html.length > 5000, "embedded MCP App HTML must carry the real bundled workspace shell");
  });
});
