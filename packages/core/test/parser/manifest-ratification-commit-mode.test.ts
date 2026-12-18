/**
 * `storage.ratification_commit_mode` manifest parsing (`D015`, `WOS-99`).
 *
 * Acceptance criteria:
 * 1. Absent mode defaults to `"manual"` (`DEFAULT_RATIFICATION_COMMIT_MODE`), and the parsed
 *    manifest omits the optional key so pre-`D015` configs stay byte-identical.
 * 2. Every locked value (`"manual" | "commit-on-ratify" | "wiki-branch"`) parses.
 * 3. An invalid value is rejected with one `INVALID_MANIFEST` diagnostic — never silently
 *    downgraded to `manual`.
 * 4. Non-default modes serialize to `ratification_commit_mode:` and round-trip deep-equal.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_RATIFICATION_COMMIT_MODE,
  RATIFICATION_COMMIT_MODES,
  parseWorkspaceManifest,
  serializeWorkspaceManifest,
} from "@wikiwiz/core";

function manifestYaml(extraStorageLines: readonly string[] = []): string {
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
    ...extraStorageLines,
    "ontology:",
    "  packs:",
    "    - wizos-core-v1",
    "model_tiers:",
    "  frontier:",
    "    posture: Frontier posture",
    "  economy:",
    "    posture: Economy posture",
  ].join("\n");
}

describe("storage.ratification_commit_mode", () => {
  it("defaults to manual when absent and omits the optional key", () => {
    const result = parseWorkspaceManifest(manifestYaml());
    assert.equal(result.manifest?.storage.ratificationCommitMode, undefined);
    assert.equal(DEFAULT_RATIFICATION_COMMIT_MODE, "manual");
    assert.equal(result.diagnostics.length, 0);
  });

  it("accepts every locked value", () => {
    for (const mode of RATIFICATION_COMMIT_MODES) {
      const result = parseWorkspaceManifest(
        manifestYaml([`  ratification_commit_mode: ${mode}`]),
      );
      // `manual` is the materialized default, so it is intentionally omitted from the object.
      assert.equal(
        result.manifest?.storage.ratificationCommitMode ?? DEFAULT_RATIFICATION_COMMIT_MODE,
        mode,
      );
      assert.equal(result.diagnostics.length, 0, mode);
    }
  });

  it("rejects an invalid value loudly without falling back", () => {
    const result = parseWorkspaceManifest(
      manifestYaml(["  ratification_commit_mode: auto-push"]),
    );
    assert.equal(result.manifest, null);
    const errors = result.diagnostics.filter((diagnostic) =>
      diagnostic.message.includes("storage.ratification_commit_mode"),
    );
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.severity, "error");
    assert.match(errors[0]?.message ?? "", /storage\.ratification_commit_mode/u);
  });

  it("serializes non-default modes and round-trips deep-equal", () => {
    const parsed = parseWorkspaceManifest(
      manifestYaml(["  ratification_commit_mode: wiki-branch"]),
    );
    assert.ok(parsed.manifest !== null);
    const serialized = serializeWorkspaceManifest(parsed.manifest);
    assert.match(serialized, /^ {2}ratification_commit_mode: wiki-branch$/mu);

    const reparsed = parseWorkspaceManifest(serialized);
    assert.deepEqual(reparsed.manifest, parsed.manifest);
    assert.equal(reparsed.diagnostics.length, 0);
    assert.equal(serializeWorkspaceManifest(reparsed.manifest!), serialized);
  });

  it("does not emit the default mode, keeping legacy manifests byte-identical", () => {
    const parsed = parseWorkspaceManifest(manifestYaml(["  ratification_commit_mode: manual"]));
    assert.ok(parsed.manifest !== null);
    // Explicit `manual` is the default, so the optional key is not materialized...
    assert.equal(parsed.manifest.storage.ratificationCommitMode, undefined);
    // ...and serialization matches the same manifest parsed without the key.
    const withoutKey = parseWorkspaceManifest(manifestYaml());
    assert.equal(
      serializeWorkspaceManifest(parsed.manifest),
      serializeWorkspaceManifest(withoutKey.manifest!),
    );
  });
});
