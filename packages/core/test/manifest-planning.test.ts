/**
 * `planning` manifest section parsing & deterministic serialization (`D016`, `WOS-111`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_WORKSPACE_PLANNING_MODE,
  WORKSPACE_PLANNING_MODES,
  WORKSPACE_PLANNING_PRESETS,
  parseWorkspaceManifest,
  serializeWorkspaceManifest,
} from "@wikiwiz/core";

function manifestYaml(extraLines: readonly string[] = []): string {
  return [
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
    ...extraLines,
    "model_tiers:",
    "  frontier:",
    "    posture: Frontier posture",
    "  economy:",
    "    posture: Economy posture",
  ].join("\n");
}

describe("WorkspaceManifest planning section", () => {
  it("preserves full backward compatibility when planning is omitted", () => {
    const parsed = parseWorkspaceManifest(manifestYaml());
    assert.equal(parsed.diagnostics.length, 0);
    assert.ok(parsed.manifest !== null);
    assert.equal(parsed.manifest.planning, undefined);

    const serialized = serializeWorkspaceManifest(parsed.manifest);
    assert.doesNotMatch(serialized, /^planning:/mu);
    assert.deepEqual(parseWorkspaceManifest(serialized).manifest, parsed.manifest);
  });

  it("round-trips a full external-tracker planning section cleanly", () => {
    const yaml = manifestYaml([
      "planning:",
      "  mode: external-tracker",
      "  preset: github-issues",
      '  tracker_label: "GitHub Issues"',
      "  uri_schemes:",
      "    - github",
      "    - https",
      "  issue_key_prefixes:",
      "    - ENG",
      "    - OPS",
      "  team_key: ENG",
      "  mcp_create_tools:",
      "    - mcp__github__issue_write",
      "    - mcp__jira__create_issue",
      "  adapter: none",
    ]);

    const parsed = parseWorkspaceManifest(yaml);
    assert.equal(parsed.diagnostics.length, 0);
    assert.ok(parsed.manifest !== null);
    assert.deepEqual(parsed.manifest.planning, {
      mode: "external-tracker",
      preset: "github-issues",
      trackerLabel: "GitHub Issues",
      uriSchemes: ["github", "https"],
      issueKeyPrefixes: ["ENG", "OPS"],
      teamKey: "ENG",
      mcpCreateTools: ["mcp__github__issue_write", "mcp__jira__create_issue"],
      adapter: "none",
    });

    const serialized = serializeWorkspaceManifest(parsed.manifest);
    const reparsed = parseWorkspaceManifest(serialized);
    assert.equal(reparsed.diagnostics.length, 0);
    assert.deepEqual(reparsed.manifest, parsed.manifest);
    assert.equal(serializeWorkspaceManifest(reparsed.manifest!), serialized);
  });

  it("round-trips knowledge-only mode and accepts all locked modes and presets", () => {
    for (const mode of WORKSPACE_PLANNING_MODES) {
      for (const preset of WORKSPACE_PLANNING_PRESETS) {
        const parsed = parseWorkspaceManifest(
          manifestYaml(["planning:", `  mode: ${mode}`, `  preset: ${preset}`]),
        );
        assert.equal(parsed.diagnostics.length, 0, `${mode}/${preset}`);
        assert.equal(parsed.manifest?.planning?.mode, mode);
        assert.equal(parsed.manifest?.planning?.preset, preset);
        const serialized = serializeWorkspaceManifest(parsed.manifest!);
        assert.deepEqual(parseWorkspaceManifest(serialized).manifest, parsed.manifest);
      }
    }
  });

  it("defaults planning.mode to external-tracker when planning mapping omits mode", () => {
    const parsed = parseWorkspaceManifest(
      manifestYaml(["planning:", "  preset: jira", "  tracker_label: Jira"]),
    );
    assert.equal(parsed.diagnostics.length, 0);
    assert.equal(parsed.manifest?.planning?.mode, DEFAULT_WORKSPACE_PLANNING_MODE);
    assert.equal(parsed.manifest?.planning?.preset, "jira");
    assert.equal(parsed.manifest?.planning?.trackerLabel, "Jira");
  });

  it("normalizes empty planning arrays to absent", () => {
    const parsed = parseWorkspaceManifest(
      manifestYaml([
        "planning:",
        "  mode: knowledge-only",
        "  uri_schemes: []",
        "  issue_key_prefixes: []",
        "  mcp_create_tools: []",
      ]),
    );
    assert.equal(parsed.diagnostics.length, 0);
    assert.deepEqual(parsed.manifest?.planning, { mode: "knowledge-only" });
  });

  it("rejects invalid planning values loudly with INVALID_MANIFEST", () => {
    const cases: ReadonlyArray<{ readonly lines: readonly string[]; readonly expected: RegExp }> = [
      { lines: ["planning: linear"], expected: /"planning" must be a mapping/u },
      { lines: ["planning:", "  mode: wiki-lightweight"], expected: /planning\.mode/u },
      { lines: ["planning:", "  mode: external-tracker", "  preset: trello"], expected: /planning\.preset/u },
      { lines: ["planning:", "  mode: external-tracker", '  tracker_label: ""'], expected: /planning\.tracker_label/u },
      { lines: ["planning:", "  mode: external-tracker", "  uri_schemes: github"], expected: /planning\.uri_schemes/u },
      { lines: ["planning:", "  mode: external-tracker", "  uri_schemes:", '    - ""'], expected: /planning\.uri_schemes/u },
      { lines: ["planning:", "  mode: external-tracker", "  issue_key_prefixes: ENG"], expected: /planning\.issue_key_prefixes/u },
      { lines: ["planning:", "  mode: external-tracker", '  team_key: "   "'], expected: /planning\.team_key/u },
      { lines: ["planning:", "  mode: external-tracker", "  mcp_create_tools: tool"], expected: /planning\.mcp_create_tools/u },
      { lines: ["planning:", "  mode: external-tracker", '  adapter: ""'], expected: /planning\.adapter/u },
    ];

    for (const testCase of cases) {
      const parsed = parseWorkspaceManifest(manifestYaml(testCase.lines));
      assert.equal(parsed.manifest, null, `expected rejection for ${testCase.expected}`);
      assert.ok(
        parsed.diagnostics.some(
          (d) => d.code === "INVALID_MANIFEST" && testCase.expected.test(d.message),
        ),
        `expected INVALID_MANIFEST matching ${testCase.expected}, got ${JSON.stringify(parsed.diagnostics)}`,
      );
    }
  });
});
