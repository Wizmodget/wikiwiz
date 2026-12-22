/**
 * Offline `.vsix` Packaging Tests (`D013`, `WOS-91`).
 *
 * Reads the packaged archive back through its central directory — the path every Code-OSS installer
 * takes — and asserts the OPC contract, every entry's CRC-32/size, the extension identity, and
 * bit-for-bit determinism. No ZIP library, no `vsce`, no network.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  WIKIWIZ_VSCODE_ACTIVITYBAR_CONTAINER_ID,
  WIKIWIZ_VSCODE_ALL_COMMAND_IDS,
  WIKIWIZ_VSCODE_EXTENSION_ID,
  WIKIWIZ_VSCODE_PANEL_VIEW_TYPE,
  WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID,
} from "../src/contracts.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(currentDir, "../../..");
const repoRoot = path.resolve(pkgRoot, "../..");
const vscodePkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
  version: string;
};

interface PackagerModule {
  VSIX_EXTENSION_NAME: string;
  buildVsixPackage(): {
    outPath: string;
    entries: readonly string[];
    byteLength: number;
    sha256: string;
  };
  buildVsixEntries(): Array<{ name: string; data: Buffer }>;
  writeZipArchive(entries: Array<{ name: string; data: Buffer }>): Buffer;
  readZipArchive(buffer: Buffer): Array<{
    name: string;
    method: number;
    crc32: number;
    compressedSize: number;
    uncompressedSize: number;
    data: Buffer;
  }>;
  crc32(bytes: Buffer): number;
  vsixOutputPath(version: string): string;
}

async function loadPackager(): Promise<PackagerModule> {
  const moduleUrl = pathToFileURL(path.join(pkgRoot, "scripts/package-vsix.mjs")).href;
  return (await import(moduleUrl)) as unknown as PackagerModule;
}

test("packages a deterministic OPC .vsix with every required entry", async () => {
  const packager = await loadPackager();
  const built = packager.buildVsixPackage();

  assert.equal(path.basename(built.outPath), `wikiwiz-vscode-${vscodePkg.version}.vsix`);
  assert.ok(fs.existsSync(built.outPath));
  assert.equal(built.outPath, packager.vsixOutputPath(vscodePkg.version));

  const archive = fs.readFileSync(built.outPath);
  assert.equal(archive.length, built.byteLength);
  assert.deepEqual([...built.entries].sort(), [
    "[Content_Types].xml",
    "extension.vsixmanifest",
    "extension/CHANGELOG.md",
    "extension/LICENSE.txt",
    "extension/NOTICE.txt",
    "extension/README.md",
    "extension/dist/extension.cjs",
    "extension/dist/webview.js",
    "extension/icon.png",
    "extension/icon.svg",
    "extension/package.json",
  ]);
});

test("every archive entry inflates back to its source bytes with a matching CRC-32", async () => {
  const packager = await loadPackager();
  const built = packager.buildVsixPackage();
  const entries = packager.readZipArchive(fs.readFileSync(built.outPath));

  assert.equal(entries.length, 11);
  for (const entry of entries) {
    assert.equal(entry.method, 8, `${entry.name} must be deflated`);
    assert.equal(entry.crc32, packager.crc32(entry.data), `CRC-32 mismatch for ${entry.name}`);
    assert.equal(entry.uncompressedSize, entry.data.length);
    assert.ok(entry.compressedSize > 0);
  }

  const changelogEntry = entries.find((entry) => entry.name === "extension/CHANGELOG.md");
  assert.ok(changelogEntry);
  assert.equal(
    changelogEntry.data.toString("utf8"),
    fs.readFileSync(path.join(repoRoot, "CHANGELOG.md"), "utf8"),
  );

  const bundleEntry = entries.find((entry) => entry.name === "extension/dist/extension.cjs");
  assert.ok(bundleEntry);
  assert.equal(
    bundleEntry.data.toString("utf8"),
    fs.readFileSync(path.join(pkgRoot, "dist/extension.cjs"), "utf8"),
  );

  const webviewEntry = entries.find((entry) => entry.name === "extension/dist/webview.js");
  assert.ok(webviewEntry);
  assert.equal(
    webviewEntry.data.toString("utf8"),
    fs.readFileSync(path.join(pkgRoot, "dist/webview.js"), "utf8"),
  );
});

test("[Content_Types].xml and extension.vsixmanifest describe a valid VSIX", async () => {
  const packager = await loadPackager();
  const built = packager.buildVsixPackage();
  const entries = packager.readZipArchive(fs.readFileSync(built.outPath));
  const byName = new Map(entries.map((entry) => [entry.name, entry.data.toString("utf8")]));

  const contentTypes = byName.get("[Content_Types].xml") ?? "";
  assert.ok(contentTypes.includes('xmlns="http://schemas.openxmlformats.org/package/2006/content-types"'));
  for (const extension of ["cjs", "js", "json", "md", "png", "svg", "txt", "vsixmanifest"]) {
    assert.ok(contentTypes.includes(`Extension="${extension}"`), `missing content type for .${extension}`);
  }

  const manifest = byName.get("extension.vsixmanifest") ?? "";
  assert.ok(manifest.includes('<PackageManifest Version="2.0.0"'));
  assert.ok(manifest.includes(`Id="${packager.VSIX_EXTENSION_NAME}"`));
  assert.ok(manifest.includes(`Publisher="wizmodget"`));
  assert.ok(manifest.includes(`Version="${vscodePkg.version}"`));
  assert.ok(manifest.includes('InstallationTarget Id="Microsoft.VisualStudio.Code"'));
  assert.ok(manifest.includes('Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json"'));
  assert.ok(
    manifest.includes(
      'Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md"',
    ),
  );
  assert.ok(
    manifest.includes(
      'Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md"',
    ),
  );
  assert.ok(
    manifest.includes(
      'Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt"',
    ),
  );
  assert.ok(
    manifest.includes('Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/icon.png"'),
  );
  assert.equal(`wizmodget.${packager.VSIX_EXTENSION_NAME}`, WIKIWIZ_VSCODE_EXTENSION_ID);
});

test("packaged extension/package.json carries the contributed views, commands and entry point", async () => {
  const packager = await loadPackager();
  const built = packager.buildVsixPackage();
  const entries = packager.readZipArchive(fs.readFileSync(built.outPath));
  const packaged = entries.find((entry) => entry.name === "extension/package.json");
  assert.ok(packaged);
  const manifest = JSON.parse(packaged.data.toString("utf8")) as {
    name: string;
    publisher: string;
    license?: string;
    homepage?: string;
    repository?: { url?: string };
    main: string;
    icon: string;
    engines: { vscode: string };
    contributes: {
      viewsContainers: { activitybar: Array<{ id: string; icon: string }> };
      views: Record<string, Array<{ id: string; type: string }>>;
      commands: Array<{ command: string }>;
    };
    devDependencies?: unknown;
    scripts?: unknown;
  };

  assert.equal(manifest.name, "wikiwiz-vscode");
  assert.equal(`${manifest.publisher}.${manifest.name}`, WIKIWIZ_VSCODE_EXTENSION_ID);
  assert.equal(manifest.license, "Apache-2.0");
  assert.equal(manifest.homepage, "https://wizmodget.com/wikiwiz");
  assert.equal(manifest.repository?.url, "https://github.com/Wizmodget/wikiwiz.git");
  assert.equal(manifest.main, "./dist/extension.cjs");
  assert.equal(manifest.icon, "icon.png");
  assert.equal(manifest.engines.vscode, "^1.90.0");
  assert.equal(manifest.devDependencies, undefined, "dev dependencies must not ship");
  assert.equal(manifest.scripts, undefined, "build scripts must not ship");

  const container = manifest.contributes.viewsContainers.activitybar[0];
  assert.equal(container?.id, WIKIWIZ_VSCODE_ACTIVITYBAR_CONTAINER_ID);
  assert.equal(container?.icon, "icon.svg");

  const views = manifest.contributes.views[WIKIWIZ_VSCODE_ACTIVITYBAR_CONTAINER_ID] ?? [];
  assert.deepEqual(
    views.map((view) => ({ id: view.id, type: view.type })),
    [{ id: WIKIWIZ_VSCODE_SIDEBAR_VIEW_ID, type: "webview" }],
  );
  assert.equal(WIKIWIZ_VSCODE_PANEL_VIEW_TYPE, "wikiwiz.workspacePanel");

  assert.deepEqual(
    manifest.contributes.commands.map((command) => command.command),
    [...WIKIWIZ_VSCODE_ALL_COMMAND_IDS],
  );
});

test("two builds over identical inputs are byte-identical", async () => {
  const packager = await loadPackager();
  const first = packager.writeZipArchive(packager.buildVsixEntries());
  const second = packager.writeZipArchive(packager.buildVsixEntries());
  assert.equal(packager.crc32(first), packager.crc32(second));
  assert.equal(first.equals(second), true);
  assert.deepEqual(packager.readZipArchive(first).map((entry) => entry.name), [
    "[Content_Types].xml",
    "extension.vsixmanifest",
    "extension/CHANGELOG.md",
    "extension/LICENSE.txt",
    "extension/NOTICE.txt",
    "extension/README.md",
    "extension/dist/extension.cjs",
    "extension/dist/webview.js",
    "extension/icon.png",
    "extension/icon.svg",
    "extension/package.json",
  ]);
});

test("CRC-32 matches the reference implementation and rejects a truncated archive", async () => {
  const packager = await loadPackager();
  assert.equal(packager.crc32(Buffer.from("123456789", "utf8")), 0xcbf43926);
  assert.equal(packager.crc32(Buffer.alloc(0)), 0);

  const archive = packager.writeZipArchive(packager.buildVsixEntries());
  assert.throws(() => packager.readZipArchive(archive.subarray(0, 16)));
});
