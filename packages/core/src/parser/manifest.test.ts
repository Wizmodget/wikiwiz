import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CUT1_FIXTURE_MANIFEST, resolveEffectiveBoundaryMode } from "../contracts/index.js";
import type { WorkspaceManifest } from "../contracts/index.js";
import { parseWorkspaceManifest, serializeWorkspaceManifest } from "./manifest.js";

const FIXTURE_MANIFEST_YAML = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: explore-fixture",
  "  name: Explore Fixture Workspace",
  "  role: product-workspace",
  "  inherits_from: ../wizos-org-wiki",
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
  '    posture: "Ambiguity resolution, architecture, contradiction synthesis, strategic red-teaming"',
  "  economy:",
  '    posture: "Spec-locked execution, bulk session harvesting, digest generation, deterministic hygiene"',
].join("\n");

const BASE_MANIFEST_LINES = [
  "schema_version: 0.1.0",
  "workspace:",
  "  id: test-vault",
  "  name: Test Vault",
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
  "    posture: Frontier posture",
  "  economy:",
  "    posture: Economy posture",
];

function withoutLine(source: readonly string[], line: string): string[] {
  return source.filter((entry) => entry !== line);
}

function withReplacedLine(
  source: readonly string[],
  from: string,
  to: string,
): string[] {
  return source.map((entry) => (entry === from ? to : entry));
}

function findDogfoodRoot(): string | null {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml"))) return override;
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(directory, ".wikiwiz", "config.yaml"))) return directory;
    const parent = path.dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

test("parses the repository's real .wikiwiz/config.yaml exactly", (t) => {
  const dogfoodRoot = findDogfoodRoot();
  if (dogfoodRoot === null) {
    t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
    return;
  }
  const configPath = path.join(dogfoodRoot, ".wikiwiz", "config.yaml");
  const rawYaml = fs.readFileSync(configPath, "utf8");
  const result = parseWorkspaceManifest(rawYaml);

  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.manifest !== null);
  assert.equal(result.manifest.schemaVersion, "0.1.0");
  assert.deepEqual(result.manifest.workspace, {
    id: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    nodesDir: "wiki",
  });
  assert.equal(result.manifest.storage.canonicalRef, "refs/heads/main");
  assert.equal(result.manifest.storage.derivedIndex, ".wikiwiz/index.sqlite");
  assert.equal(result.manifest.storage.stagingStore, ".wikiwiz/staging.sqlite");
  assert.equal(result.manifest.storage.telemetryStore, ".wikiwiz/telemetry.sqlite");
  assert.deepEqual(result.manifest.ontology, {
    packs: ["wizos-core-v1"],
  });
  assert.deepEqual(result.manifest.modelTiers, {
    frontier: {
      posture:
        "Ambiguity resolution, architecture, contradiction synthesis, strategic red-teaming",
    },
    economy: {
      posture:
        "Spec-locked execution, bulk session harvesting, digest generation, deterministic hygiene",
    },
  });
});

test("re-parses a YAML rendering of CUT1_FIXTURE_MANIFEST into the exact fixture", () => {
  const result = parseWorkspaceManifest(FIXTURE_MANIFEST_YAML);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.manifest !== null);
  assert.deepEqual(result.manifest, CUT1_FIXTURE_MANIFEST);
});

test("applies documented defaults for role, nodes_dir and canonical_ref", () => {
  const source = withoutLine(
    withoutLine(
      withoutLine(BASE_MANIFEST_LINES, "  role: product-workspace"),
      "  nodes_dir: wiki",
    ),
    "  canonical_ref: refs/heads/main",
  );
  const result = parseWorkspaceManifest(source.join("\n"));
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.manifest !== null);
  assert.equal(result.manifest.workspace.role, "product-workspace");
  assert.equal(result.manifest.workspace.nodesDir, "wiki");
  assert.equal(result.manifest.storage.canonicalRef, "refs/heads/main");
  assert.equal("inheritsFrom" in result.manifest.workspace, false);
});

test("rejects explicitly invalid nodes_dir and canonical_ref instead of silently defaulting", () => {
  const invalidNodesDir = parseWorkspaceManifest(
    withReplacedLine(BASE_MANIFEST_LINES, "  nodes_dir: wiki", "  nodes_dir: 42").join("\n"),
  );
  assert.equal(invalidNodesDir.manifest, null);
  assert.equal(invalidNodesDir.diagnostics.length, 1);
  assert.equal(invalidNodesDir.diagnostics[0]?.code, "INVALID_MANIFEST");
  assert.match(invalidNodesDir.diagnostics[0]?.message ?? "", /workspace\.nodes_dir/);
  assert.equal(invalidNodesDir.diagnostics[0]?.line, 6);

  const emptyCanonicalRef = parseWorkspaceManifest(
    withReplacedLine(
      BASE_MANIFEST_LINES,
      "  canonical_ref: refs/heads/main",
      "  canonical_ref:",
    ).join("\n"),
  );
  assert.equal(emptyCanonicalRef.manifest, null);
  assert.equal(emptyCanonicalRef.diagnostics.length, 1);
  assert.equal(emptyCanonicalRef.diagnostics[0]?.code, "INVALID_MANIFEST");
  assert.match(emptyCanonicalRef.diagnostics[0]?.message ?? "", /storage\.canonical_ref/);
  assert.equal(emptyCanonicalRef.diagnostics[0]?.line, 8);
});

test("missing workspace.id rejects the manifest with INVALID_MANIFEST", () => {
  const source = withoutLine(BASE_MANIFEST_LINES, "  id: test-vault");
  const result = parseWorkspaceManifest(source.join("\n"));
  assert.equal(result.manifest, null);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0]?.code, "INVALID_MANIFEST");
  assert.equal(result.diagnostics[0]?.severity, "error");
  assert.equal(result.diagnostics[0]?.relativePath, ".wikiwiz/config.yaml");
  assert.match(result.diagnostics[0]?.message ?? "", /workspace\.id/);
});

test("invalid workspace.role rejects the manifest and reports its line", () => {
  const source = withReplacedLine(
    BASE_MANIFEST_LINES,
    "  role: product-workspace",
    "  role: owner",
  );
  const result = parseWorkspaceManifest(source.join("\n"));
  assert.equal(result.manifest, null);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0]?.code, "INVALID_MANIFEST");
  assert.equal(result.diagnostics[0]?.line, 5);
});

test("invalid ontology pack rejects the manifest and reports the element line", () => {
  const source = withReplacedLine(BASE_MANIFEST_LINES, "    - wizos-core-v1", "    - not-a-pack");
  const result = parseWorkspaceManifest(source.join("\n"));
  assert.equal(result.manifest, null);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0]?.code, "INVALID_MANIFEST");
  assert.match(result.diagnostics[0]?.message ?? "", /ontology\.packs/);
  assert.equal(result.diagnostics[0]?.line, 14);
});

test("missing model_tiers.economy.posture rejects the manifest", () => {
  const source = withoutLine(BASE_MANIFEST_LINES, "    posture: Economy posture");
  const result = parseWorkspaceManifest(source.join("\n"));
  assert.equal(result.manifest, null);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0]?.code, "INVALID_MANIFEST");
  assert.match(result.diagnostics[0]?.message ?? "", /model_tiers\.economy\.posture/);
});

test("propagates YAML syntax errors and rejects the manifest", () => {
  const result = parseWorkspaceManifest(
    ["workspace:", '  id: "unterminated'].join("\n"),
  );
  assert.equal(result.manifest, null);
  const syntaxError = result.diagnostics.find(
    (diagnostic) => diagnostic.code === "YAML_SYNTAX_ERROR",
  );
  assert.ok(syntaxError !== undefined);
  assert.equal(syntaxError.line, 2);
  assert.equal(syntaxError.relativePath, ".wikiwiz/config.yaml");
});

test("duplicate mapping keys reject the manifest with YAML_SYNTAX_ERROR", () => {
  // A duplicate top-level key in `.wikiwiz/config.yaml` is refused outright.
  const duplicateRoot = parseWorkspaceManifest(
    [...BASE_MANIFEST_LINES, "storage:", "  canonical_ref: refs/heads/other"].join("\n"),
  );
  assert.equal(duplicateRoot.manifest, null);
  assert.deepEqual(
    duplicateRoot.diagnostics.map((diagnostic) => diagnostic.code),
    ["YAML_SYNTAX_ERROR"],
  );
  assert.match(duplicateRoot.diagnostics[0]?.message ?? "", /duplicate mapping key "storage"/);
  assert.equal(duplicateRoot.diagnostics[0]?.relativePath, ".wikiwiz/config.yaml");
  assert.equal(duplicateRoot.diagnostics[0]?.line, BASE_MANIFEST_LINES.length + 1);

  // A duplicate nested key is reported at its own line and still rejects the manifest.
  const duplicateNested = parseWorkspaceManifest(
    withReplacedLine(
      BASE_MANIFEST_LINES,
      "  nodes_dir: wiki",
      "  nodes_dir: wiki\n  nodes_dir: wiki",
    ).join("\n"),
  );
  assert.equal(duplicateNested.manifest, null);
  assert.deepEqual(
    duplicateNested.diagnostics.map((diagnostic) => diagnostic.code),
    ["YAML_SYNTAX_ERROR"],
  );
  assert.match(
    duplicateNested.diagnostics[0]?.message ?? "",
    /duplicate mapping key "workspace\.nodes_dir"/,
  );
});

test("ignores unknown keys for forward compatibility", () => {
  const source = [
    "future_top_level: 1",
    ...withReplacedLine(
      BASE_MANIFEST_LINES,
      "  id: test-vault",
      "  id: test-vault\n  future_nested: true",
    ),
  ].join("\n");
  const result = parseWorkspaceManifest(source);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.manifest !== null);
  assert.equal(result.manifest.workspace.id, "test-vault");
});

test("reports every missing required field for an empty document", () => {
  const result = parseWorkspaceManifest("");
  assert.equal(result.manifest, null);
  assert.equal(result.diagnostics.length, 9);
  assert.ok(result.diagnostics.every((diagnostic) => diagnostic.code === "INVALID_MANIFEST"));
});

test("honors a custom relativePath on diagnostics", () => {
  const source = withoutLine(BASE_MANIFEST_LINES, "  id: test-vault");
  const result = parseWorkspaceManifest(source.join("\n"), {
    relativePath: "inherited/.wikiwiz/config.yaml",
  });
  assert.equal(result.manifest, null);
  assert.equal(result.diagnostics[0]?.relativePath, "inherited/.wikiwiz/config.yaml");
});

/* -------------------------------------------------------------------------------------------- */
/* `D012` boundary fields & deterministic serializer (`WOS-78` / `WOS-80`)                        */
/* -------------------------------------------------------------------------------------------- */

/** Inserts extra `workspace:` YAML lines immediately above `nodes_dir`. */
function withWorkspaceLines(extra: readonly string[]): string {
  return withReplacedLine(
    BASE_MANIFEST_LINES,
    "  nodes_dir: wiki",
    [...extra, "  nodes_dir: wiki"].join("\n"),
  ).join("\n");
}

test("D012 boundary fields are optional and pre-D012 manifests keep resolving by inference", () => {
  const baseline = parseWorkspaceManifest(BASE_MANIFEST_LINES.join("\n"));
  assert.deepEqual(baseline.diagnostics, []);
  assert.ok(baseline.manifest !== null);
  assert.equal(baseline.manifest.workspace.boundaryMode, undefined);
  assert.equal(baseline.manifest.workspace.siloId, undefined);
  assert.equal(baseline.manifest.workspace.collectionId, undefined);
  assert.equal(baseline.manifest.workspace.peers, undefined);
  assert.equal(resolveEffectiveBoundaryMode(baseline.manifest.workspace), "walled-garden");

  const inheritsOnly = parseWorkspaceManifest(
    withWorkspaceLines(["  inherits_from: ~/vaults/org-wiki"]),
  );
  assert.deepEqual(inheritsOnly.diagnostics, []);
  assert.ok(inheritsOnly.manifest !== null);
  assert.equal(inheritsOnly.manifest.workspace.inheritsFrom, "~/vaults/org-wiki");
  assert.equal(resolveEffectiveBoundaryMode(inheritsOnly.manifest.workspace), "inherits");

  const peersOnly = parseWorkspaceManifest(
    withWorkspaceLines(["  peers:", "    - /vaults/school", "    - ~/vaults/work"]),
  );
  assert.deepEqual(peersOnly.diagnostics, []);
  assert.ok(peersOnly.manifest !== null);
  assert.deepEqual(peersOnly.manifest.workspace.peers, ["/vaults/school", "~/vaults/work"]);
  assert.equal(resolveEffectiveBoundaryMode(peersOnly.manifest.workspace), "peers");

  const full = parseWorkspaceManifest(
    withWorkspaceLines([
      "  boundary_mode: peers",
      "  silo_id: school",
      "  collection_id: thesis-2026",
      "  inherits_from: ~/vaults/org-wiki",
      "  peers:",
      "    - /vaults/work",
    ]),
  );
  assert.deepEqual(full.diagnostics, []);
  assert.ok(full.manifest !== null);
  assert.deepEqual(full.manifest.workspace, {
    id: "test-vault",
    name: "Test Vault",
    role: "product-workspace",
    boundaryMode: "peers",
    siloId: "school",
    collectionId: "thesis-2026",
    inheritsFrom: "~/vaults/org-wiki",
    peers: ["/vaults/work"],
    nodesDir: "wiki",
  });
  assert.equal(resolveEffectiveBoundaryMode(full.manifest.workspace), "peers");

  // An explicit `walled-garden` wins even when inheritance/peer paths are configured.
  const walled = parseWorkspaceManifest(
    withWorkspaceLines([
      "  boundary_mode: walled-garden",
      "  inherits_from: ~/vaults/org-wiki",
      "  peers:",
      "    - /vaults/work",
    ]),
  );
  assert.ok(walled.manifest !== null);
  assert.equal(resolveEffectiveBoundaryMode(walled.manifest.workspace), "walled-garden");

  // An empty peers list is equivalent to omitting it and never changes the boundary mode.
  const emptyPeers = parseWorkspaceManifest(withWorkspaceLines(["  peers: []"]));
  assert.deepEqual(emptyPeers.diagnostics, []);
  assert.ok(emptyPeers.manifest !== null);
  assert.equal(emptyPeers.manifest.workspace.peers, undefined);
  assert.equal(resolveEffectiveBoundaryMode(emptyPeers.manifest.workspace), "walled-garden");
});

test("D012 rejects malformed boundary fields loudly with a line-accurate path", () => {
  const cases: readonly {
    readonly extra: readonly string[];
    readonly expectedPath: string;
    readonly expectedPattern: RegExp;
  }[] = [
    {
      extra: ["  boundary_mode: sideways"],
      expectedPath: "workspace.boundary_mode",
      expectedPattern: /workspace\.boundary_mode.*walled-garden, inherits, peers/,
    },
    {
      extra: ["  silo_id: \"\""],
      expectedPath: "workspace.silo_id",
      expectedPattern: /workspace\.silo_id.*non-empty string/,
    },
    {
      extra: ["  collection_id: \"   \""],
      expectedPath: "workspace.collection_id",
      expectedPattern: /workspace\.collection_id.*non-empty string/,
    },
    {
      extra: ["  peers: /vaults/not-a-list"],
      expectedPath: "workspace.peers",
      expectedPattern: /workspace\.peers.*array/,
    },
    {
      extra: ["  peers:", "    - \"\"", "    - /vaults/work"],
      expectedPath: "workspace.peers[0]",
      expectedPattern: /workspace\.peers.*non-empty strings/,
    },
  ];

  for (const testCase of cases) {
    const result = parseWorkspaceManifest(withWorkspaceLines(testCase.extra));
    assert.equal(result.manifest, null, `expected rejection for ${testCase.expectedPath}`);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => diagnostic.code),
      ["INVALID_MANIFEST"],
    );
    assert.equal(result.diagnostics[0]?.line !== undefined, true);
    assert.match(result.diagnostics[0]?.message ?? "", testCase.expectedPattern);
  }
});

test("serializer round-trips a full D012 manifest byte-identically", () => {
  const manifest: WorkspaceManifest = {
    schemaVersion: "0.1.0",
    workspace: {
      id: "school-notes",
      name: "School Notes",
      role: "product-workspace",
      boundaryMode: "peers",
      siloId: "school",
      collectionId: "thesis-2026",
      inheritsFrom: "~/vaults/org-wiki",
      peers: ["/vaults/work", "~/vaults/personal", "../sibling-vault"],
      nodesDir: "wiki",
    },
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
    },
    ontology: { packs: ["wizos-core-v1"] },
    modelTiers: {
      frontier: { posture: "Ambiguity resolution, architecture" },
      economy: { posture: "Spec-locked execution" },
    },
  };

  const serialized = serializeWorkspaceManifest(manifest);
  assert.equal(serializeWorkspaceManifest(manifest), serialized, "serialization must be deterministic");

  const reparsed = parseWorkspaceManifest(serialized);
  assert.deepEqual(reparsed.diagnostics, []);
  assert.ok(reparsed.manifest !== null);
  assert.deepEqual(reparsed.manifest, manifest);
  assert.equal(serializeWorkspaceManifest(reparsed.manifest), serialized);

  // Clean, human-readable YAML: one canonical key per line and a trailing newline.
  assert.ok(serialized.endsWith("\n"));
  assert.match(serialized, /^schema_version: 0\.1\.0\nworkspace:\n {2}id: school-notes\n/);
  assert.match(serialized, /\n {2}boundary_mode: peers\n/);
  assert.match(serialized, /\n {2}peers:\n {4}- \/vaults\/work\n {4}- "~\/vaults\/personal"\n/);
});

test("serializer quotes only scalars YAML could mistype and round-trips them exactly", () => {
  const hostile: WorkspaceManifest = {
    ...CUT1_FIXTURE_MANIFEST,
    workspace: {
      ...CUT1_FIXTURE_MANIFEST.workspace,
      id: "true",
      name: 'T #1 "quoted" or 123',
      siloId: "work: personal",
      collectionId: "- dash-led",
      peers: ["~/vaults/org", "/abs/path with space", "null"],
      inheritsFrom: "relative/../vault",
    },
    modelTiers: {
      frontier: { posture: "line one\nline two\ttabbed" },
      economy: { posture: "~" },
    },
  };

  const serialized = serializeWorkspaceManifest(hostile);
  const reparsed = parseWorkspaceManifest(serialized);
  assert.deepEqual(reparsed.diagnostics, []);
  assert.ok(reparsed.manifest !== null);
  assert.deepEqual(reparsed.manifest, hostile);
  assert.match(serialized, /\n {2}name: "T #1 \\"quoted\\" or 123"\n/);
  assert.match(serialized, /\n {2}silo_id: "work: personal"\n/);
  assert.match(serialized, /\n {2}id: "true"\n/);
  assert.match(serialized, /posture: "line one\\nline two\\ttabbed"/);
});

test("serializer reproduces this repository's real manifest exactly", (t) => {
  const dogfoodRoot = findDogfoodRoot();
  if (dogfoodRoot === null) {
    t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
    return;
  }
  const configPath = path.join(dogfoodRoot, ".wikiwiz", "config.yaml");
  const parsedOnce = parseWorkspaceManifest(fs.readFileSync(configPath, "utf8"));
  assert.ok(parsedOnce.manifest !== null);

  const serialized = serializeWorkspaceManifest(parsedOnce.manifest);
  const parsedTwice = parseWorkspaceManifest(serialized);
  assert.deepEqual(parsedTwice.diagnostics, []);
  assert.deepEqual(parsedTwice.manifest, parsedOnce.manifest);
});

/* -------------------------------------------------------------------------------------------- */
/* `D018` storage, `D019` approvals & `D021`/`D024` connections (`WOS-135`)                     */
/* -------------------------------------------------------------------------------------------- */

test("parses and round-trips D018 storage, D019 approvals, and D021/D024 connections cleanly", () => {
  const manifest: WorkspaceManifest = {
    schemaVersion: "0.1.0",
    workspace: {
      id: "mobile-app",
      name: "Mobile App",
      role: "product-workspace",
      boundaryMode: "peers",
      inheritsFrom: "../org-root",
      peers: ["../acme-org"],
      nodesDir: "wiki",
    },
    storage: {
      canonicalRef: "refs/heads/main",
      derivedIndex: ".wikiwiz/index.sqlite",
      stagingStore: ".wikiwiz/staging.sqlite",
      telemetryStore: ".wikiwiz/telemetry.sqlite",
      ratificationCommitMode: "commit-on-ratify",
      mode: "managed-separate",
      inRepoHistoryMode: "auto-background",
      managedVaultPath: "/tmp/wikiwiz-home/vaults/mobile-app",
      pendingGitInitChoice: false,
      backup: {
        enabled: true,
        scope: "unified",
        remoteUrl: "git@example.com:user/vaults.git",
        branch: "main",
        vaultSlug: "mobile-app-1234",
      },
    },
    ontology: { packs: ["wizos-core-v1"] },
    approvals: {
      preset: "balanced",
      categoryOverrides: {
        housekeeping: "auto-save",
        "core-governance": "inbox",
      },
    },
    connections: [
      {
        targetWorkspaceId: "acme-org",
        targetWorkspacePath: "/tmp/acme-org",
        targetWorkspaceName: "Acme Org",
        activeReadsPeer: true,
        peerReadsActive: false,
      },
      {
        targetWorkspaceId: "web-portal",
        targetWorkspacePath: "/tmp/web-portal",
        targetWorkspaceName: "Web Portal",
        activeReadsPeer: false,
        peerReadsActive: true,
      },
    ],
    modelTiers: {
      frontier: { posture: "Ambiguity resolution" },
      economy: { posture: "Spec-locked execution" },
    },
  };

  const serialized = serializeWorkspaceManifest(manifest);
  assert.equal(serializeWorkspaceManifest(manifest), serialized);

  const reparsed = parseWorkspaceManifest(serialized);
  assert.deepEqual(reparsed.diagnostics, []);
  assert.deepEqual(reparsed.manifest, manifest);
  assert.equal(serializeWorkspaceManifest(reparsed.manifest!), serialized);
});

test("supports storage.commit_mode alias and rejects invalid D018/D019/D021 manifest fields", () => {
  const aliasSource = withReplacedLine(
    BASE_MANIFEST_LINES,
    "  telemetry_store: .wikiwiz/telemetry.sqlite",
    "  telemetry_store: .wikiwiz/telemetry.sqlite\n  commit_mode: wiki-branch",
  ).join("\n");
  const aliasParsed = parseWorkspaceManifest(aliasSource);
  assert.deepEqual(aliasParsed.diagnostics, []);
  assert.equal(aliasParsed.manifest?.storage.ratificationCommitMode, "wiki-branch");

  const invalidCases: readonly { readonly lines: readonly string[]; readonly pattern: RegExp }[] = [
    {
      lines: withReplacedLine(
        BASE_MANIFEST_LINES,
        "  telemetry_store: .wikiwiz/telemetry.sqlite",
        "  telemetry_store: .wikiwiz/telemetry.sqlite\n  mode: cloud-magic",
      ),
      pattern: /storage\.mode/,
    },
    {
      lines: withReplacedLine(
        BASE_MANIFEST_LINES,
        "  telemetry_store: .wikiwiz/telemetry.sqlite",
        "  telemetry_store: .wikiwiz/telemetry.sqlite\n  in_repo_history_mode: manual",
      ),
      pattern: /storage\.in_repo_history_mode/,
    },
    {
      lines: withReplacedLine(
        BASE_MANIFEST_LINES,
        "  telemetry_store: .wikiwiz/telemetry.sqlite",
        "  telemetry_store: .wikiwiz/telemetry.sqlite\n  backup:\n    enabled: yes\n    scope: unified",
      ),
      pattern: /storage\.backup\.enabled/,
    },
    {
      lines: [...BASE_MANIFEST_LINES, "approvals:", "  preset: chaotic"],
      pattern: /approvals\.preset/,
    },
    {
      lines: [
        ...BASE_MANIFEST_LINES,
        "approvals:",
        "  preset: strict",
        "  category_overrides:",
        "    housekeeping: auto-delete",
      ],
      pattern: /approvals\.category_overrides\.housekeeping/,
    },
    {
      lines: [
        ...BASE_MANIFEST_LINES,
        "connections:",
        "  acme:",
        "    active_reads_peer: maybe",
      ],
      pattern: /connections\.acme\.active_reads_peer/,
    },
  ];

  for (const testCase of invalidCases) {
    const res = parseWorkspaceManifest(testCase.lines.join("\n"));
    assert.equal(res.manifest, null);
    assert.equal(res.diagnostics[0]?.code, "INVALID_MANIFEST");
    assert.match(res.diagnostics[0]?.message ?? "", testCase.pattern);
  }
});
