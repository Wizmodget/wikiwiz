#!/usr/bin/env node
/**
 * 100% Offline `.vsix` Packager (`D013`, `WOS-91`).
 *
 * Builds `dist/wikiwiz-vscode-<version>.vsix` — a deterministic Open Packaging Conventions archive
 * accepted by VS Code, Cursor, Google Antigravity, Windsurf, AWS Kiro, and the Cline / Roo Code /
 * Kilo Code family — using nothing but Node built-ins (`node:zlib` for Deflate, hand-rolled CRC-32
 * and ZIP records). No `@vscode/vsce`, no `jszip`, no network: `./Scripts/verify.sh` stays offline
 * (`D013` `zero_new_npm_runtime_dependencies`, `verify_gate_offline`).
 *
 * ## Determinism
 *
 * Every entry is written in sorted path order with a fixed 1980-01-01 DOS timestamp, no extra fields,
 * no data descriptors, no comments, and no compression of already-compressed content decisions. Two
 * runs over the same inputs therefore produce byte-identical archives, so the gate can assert a
 * stable SHA-256 instead of "it probably changed".
 *
 * ## Archive layout
 *
 * ```
 * [Content_Types].xml
 * extension.vsixmanifest
 * extension/CHANGELOG.md
 * extension/LICENSE.txt
 * extension/NOTICE.txt
 * extension/package.json      (extension identity + contributes, name normalized for Code-OSS)
 * extension/README.md
 * extension/icon.png
 * extension/icon.svg
 * extension/dist/extension.cjs
 * extension/dist/webview.js
 * ```
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { PACKAGE_ROOT } from "./lib-bundle.mjs";

/** Valid Code-OSS extension name; with `publisher` it forms `wizmodget.wikiwiz-vscode`. */
export const VSIX_EXTENSION_NAME = "wikiwiz-vscode";

/** Directory inside the archive that holds the unpacked extension. */
export const VSIX_EXTENSION_ROOT = "extension";

export const VSIX_OUT_DIR = path.join(PACKAGE_ROOT, "dist");
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, "../..");

const OPC_CONTENT_TYPES_PATH = "[Content_Types].xml";
const OPC_MANIFEST_PATH = "extension.vsixmanifest";

/** Fixed DOS timestamp: 1980-01-01T00:00:00Z (the ZIP epoch), expressed as date/time fields. */
const DOS_TIME = 0x0000;
const DOS_DATE = 0x0021;

const ZIP_LOCAL_HEADER_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const ZIP_END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const ZIP_VERSION = 20;
const ZIP_METHOD_DEFLATE = 8;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/** Standard CRC-32 (IEEE 802.3), the checksum ZIP central directories carry. */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function renderContentTypesXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="cjs" ContentType="application/javascript" />
  <Default Extension="js" ContentType="application/javascript" />
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="md" ContentType="text/markdown" />
  <Default Extension="png" ContentType="image/png" />
  <Default Extension="svg" ContentType="image/svg+xml" />
  <Default Extension="txt" ContentType="text/plain" />
  <Default Extension="vsixmanifest" ContentType="text/xml" />
</Types>
`;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

function renderVsixManifest(pkg) {
  const description = escapeXml(pkg.description ?? "WikiWiz for Code-OSS editors");
  const repoUrl = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? "";
  const homepageUrl = pkg.homepage ?? "";
  const bugsUrl = typeof pkg.bugs === "string" ? pkg.bugs : pkg.bugs?.url ?? "";
  const linkProperties = [
    homepageUrl
      ? `      <Property Id="Microsoft.VisualStudio.Services.Links.Getstarted" Value="${escapeXml(homepageUrl)}" />`
      : "",
    repoUrl
      ? `      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${escapeXml(repoUrl)}" />`
      : "",
    bugsUrl
      ? `      <Property Id="Microsoft.VisualStudio.Services.Links.Support" Value="${escapeXml(bugsUrl)}" />`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${escapeXml(VSIX_EXTENSION_NAME)}" Version="${escapeXml(pkg.version)}" Publisher="${escapeXml(pkg.publisher)}" />
    <DisplayName>${escapeXml(pkg.displayName ?? "WikiWiz by Wizmodget")}</DisplayName>
    <Description xml:space="preserve">${description}</Description>
    <Tags>wikiwiz,context,organizational-memory,agents,copilot</Tags>
    <Categories>Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${escapeXml(pkg.engines?.vscode ?? "^1.90.0")}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
${linkProperties}
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="${VSIX_EXTENSION_ROOT}/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="${VSIX_EXTENSION_ROOT}/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="${VSIX_EXTENSION_ROOT}/CHANGELOG.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="${VSIX_EXTENSION_ROOT}/LICENSE.txt" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="${VSIX_EXTENSION_ROOT}/icon.png" Addressable="true" />
  </Assets>
</PackageManifest>
`;
}

/**
 * Derives the packaged `extension/package.json`.
 *
 * The workspace name is scoped (`@wikiwiz/vscode`) for monorepo imports, while a Code-OSS extension
 * name must be a bare lowercase identifier; normalization here keeps both true and pins `main` at the
 * bundled CommonJS entry. Dev-only fields (`scripts`, `devDependencies`, `exports`, `files`, `type`)
 * are dropped because the archive ships only the two bundles.
 */
export function buildPackagedManifest(pkg) {
  const manifest = {
    name: VSIX_EXTENSION_NAME,
    displayName: pkg.displayName,
    description: pkg.description,
    version: pkg.version,
    publisher: pkg.publisher,
    ...(pkg.license ? { license: pkg.license } : {}),
    ...(pkg.homepage ? { homepage: pkg.homepage } : {}),
    ...(pkg.repository ? { repository: pkg.repository } : {}),
    ...(pkg.bugs ? { bugs: pkg.bugs } : {}),
    engines: { vscode: pkg.engines?.vscode ?? "^1.90.0" },
    categories: ["Other"],
    keywords: ["wikiwiz", "context", "organizational-memory", "agents", "copilot"],
    icon: "icon.png",
    main: "./dist/extension.cjs",
    activationEvents: pkg.activationEvents ?? [],
    contributes: pkg.contributes,
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Builds the deterministic entry table (sorted by archive path) for one package. */
export function buildVsixEntries() {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
  const extensionCjs = path.join(VSIX_OUT_DIR, "extension.cjs");
  const webviewJs = path.join(VSIX_OUT_DIR, "webview.js");
  const licensePath = path.join(REPO_ROOT, "LICENSE");
  const noticePath = path.join(REPO_ROOT, "NOTICE");
  const changelogPath = path.join(REPO_ROOT, "CHANGELOG.md");
  for (const required of [extensionCjs, webviewJs, licensePath, noticePath, changelogPath]) {
    if (!fs.existsSync(required)) {
      throw new Error(
        `package-vsix: missing ${path.relative(REPO_ROOT, required)}; run build-extension.mjs and build-webview.mjs first`,
      );
    }
  }

  const entries = [
    {
      name: OPC_CONTENT_TYPES_PATH,
      data: Buffer.from(renderContentTypesXml(), "utf8"),
    },
    {
      name: OPC_MANIFEST_PATH,
      data: Buffer.from(renderVsixManifest(pkg), "utf8"),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/CHANGELOG.md`,
      data: fs.readFileSync(changelogPath),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/LICENSE.txt`,
      data: fs.readFileSync(licensePath),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/NOTICE.txt`,
      data: fs.readFileSync(noticePath),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/package.json`,
      data: Buffer.from(buildPackagedManifest(pkg), "utf8"),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/README.md`,
      data: fs.readFileSync(path.join(PACKAGE_ROOT, "README.md")),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/icon.png`,
      data: fs.readFileSync(path.join(PACKAGE_ROOT, "icon.png")),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/icon.svg`,
      data: fs.readFileSync(path.join(PACKAGE_ROOT, "icon.svg")),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/dist/extension.cjs`,
      data: fs.readFileSync(extensionCjs),
    },
    {
      name: `${VSIX_EXTENSION_ROOT}/dist/webview.js`,
      data: fs.readFileSync(webviewJs),
    },
  ];

  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return entries;
}

/**
 * Serializes `{ name, data }` entries into a ZIP archive Buffer.
 *
 * Deflate is applied to every payload (the two bundles compress well; the small XML/JSON entries are
 * negligible either way), which also keeps the record layout uniform.
 */
export function writeZipArchive(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(ZIP_LOCAL_HEADER_SIGNATURE, 0);
    localHeader.writeUInt16LE(ZIP_VERSION, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(ZIP_METHOD_DEFLATE, 8);
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBytes, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(ZIP_CENTRAL_DIRECTORY_SIGNATURE, 0);
    centralHeader.writeUInt16LE(ZIP_VERSION, 4);
    centralHeader.writeUInt16LE(ZIP_VERSION, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(ZIP_METHOD_DEFLATE, 10);
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBytes);

    offset += localHeader.length + nameBytes.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralChunks);
  const endOfCentralDirectory = Buffer.alloc(22);
  endOfCentralDirectory.writeUInt32LE(ZIP_END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  endOfCentralDirectory.writeUInt16LE(0, 4);
  endOfCentralDirectory.writeUInt16LE(0, 6);
  endOfCentralDirectory.writeUInt16LE(entries.length, 8);
  endOfCentralDirectory.writeUInt16LE(entries.length, 10);
  endOfCentralDirectory.writeUInt32LE(centralDirectory.length, 12);
  endOfCentralDirectory.writeUInt32LE(offset, 16);
  endOfCentralDirectory.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDirectory, endOfCentralDirectory]);
}

/**
 * Parses a ZIP archive by its central directory (what every Code-OSS installer reads).
 *
 * Returns entries in archive order with their recorded checksums and inflated content, so tests can
 * assert CRC-32, sizes, and the extracted `extension/package.json` identity without a ZIP library.
 */
export function readZipArchive(buffer) {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (centralOffset + centralSize > buffer.length) {
    throw new Error("readZipArchive: central directory points outside the archive");
  }

  const entries = [];
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_DIRECTORY_SIGNATURE) {
      throw new Error(`readZipArchive: bad central directory signature at entry ${index}`);
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const checksum = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;

    if (buffer.readUInt32LE(localOffset) !== ZIP_LOCAL_HEADER_SIGNATURE) {
      throw new Error(`readZipArchive: bad local header signature for entry "${name}"`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === ZIP_METHOD_DEFLATE) {
      data = zlib.inflateRawSync(rawData);
    } else if (method === 0) {
      data = Buffer.from(rawData);
    } else {
      throw new Error(`readZipArchive: unsupported compression method ${method} for entry "${name}"`);
    }
    entries.push({
      name,
      method,
      crc32: checksum,
      compressedSize,
      uncompressedSize,
      data,
    });
  }

  return entries;
}

function findEndOfCentralDirectory(buffer) {
  const minimumOffset = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= minimumOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_END_OF_CENTRAL_DIRECTORY_SIGNATURE) {
      return offset;
    }
  }
  throw new Error("readZipArchive: end of central directory record not found");
}

/** Output path for the packaged extension. */
export function vsixOutputPath(version) {
  return path.join(VSIX_OUT_DIR, `${VSIX_EXTENSION_NAME}-${version}.vsix`);
}

/** Builds the `.vsix` and returns its path, size, and SHA-256. */
export function buildVsixPackage() {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));
  const entries = buildVsixEntries();
  const archive = writeZipArchive(entries);
  const outPath = vsixOutputPath(pkg.version);
  fs.mkdirSync(VSIX_OUT_DIR, { recursive: true });
  fs.writeFileSync(outPath, archive);
  return {
    outPath,
    entries: entries.map((entry) => entry.name),
    byteLength: archive.length,
    sha256: sha256Hex(archive),
    contentTypes: OPC_CONTENT_TYPES_PATH,
    manifestPath: OPC_MANIFEST_PATH,
  };
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

const isMain =
  process.argv[1] !== undefined &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));

if (isMain) {
  const built = buildVsixPackage();
  console.log(
    `packaged ${path.relative(PACKAGE_ROOT, built.outPath)} (${built.entries.length} entries, ${built.byteLength} bytes, sha256 ${built.sha256.slice(0, 16)}...)`,
  );
}
