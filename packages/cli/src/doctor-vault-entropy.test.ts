/**
 * CLI integration test: `wikiwiz doctor` surfaces Vault Entropy & Code-over-Doc metrics
 * in both `--json` and human-readable output (`WOS-208`).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { CODE_OVER_DOC_FRICTION_THRESHOLD, openTelemetryStore } from "@wikiwiz/core";
import { recordLandmineFrictionHit } from "@wikiwiz/core/gardener/drift-audit.js";

import { runDoctorCommand } from "./commands/doctor.js";
import type { DoctorReport } from "./commands/doctor.js";

function createStreams(cwd: string): {
  readonly cwd: string;
  readonly stdout: { write(chunk: string): boolean };
  readonly stderr: { write(chunk: string): boolean };
  readonly readStdout: () => string;
  readonly readStderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    cwd,
    stdout: {
      write(chunk: string): boolean {
        out += chunk;
        return true;
      },
    },
    stderr: {
      write(chunk: string): boolean {
        err += chunk;
        return true;
      },
    },
    readStdout: () => out,
    readStderr: () => err,
  };
}

describe("wikiwiz doctor Vault Entropy & Code-over-Doc output (WOS-208)", () => {
  it("reports micro-landmine clusters, amendment chains, and code-over-doc candidates in JSON and text", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-doctor-entropy-"));
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-doctor-home-"));
    try {
      fs.mkdirSync(path.join(dir, ".wikiwiz"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, ".wikiwiz", "config.yaml"),
        [
          "schema_version: 0.1.0",
          "workspace:",
          "  id: doctor-entropy-test",
          "  name: Doctor Entropy Test",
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
          "    posture: Frontier",
          "  economy:",
          "    posture: Economy",
        ].join("\n") + "\n",
        "utf8",
      );

      for (let i = 1; i <= 4; i += 1) {
        const lmDir = path.join(dir, "wiki", "landmines");
        fs.mkdirSync(lmDir, { recursive: true });
        fs.writeFileSync(
          path.join(lmDir, `lm-${i}.md`),
          [
            "---",
            `id: lm-${i}`,
            "type: landmine",
            "status: active-truth",
            "owners: [team]",
            "scopes:",
            "  - path:packages/runtime/src/guardrail.ts",
            "---",
            "",
            `# Landmine ${i}`,
            "",
            `Trap ${i}.`,
            "",
          ].join("\n"),
          "utf8",
        );
      }

      const decDir = path.join(dir, "wiki", "decisions");
      fs.mkdirSync(decDir, { recursive: true });
      fs.writeFileSync(
        path.join(decDir, "D001-v1.md"),
        "---\nid: D001-v1\ntype: decision\nstatus: superseded\nowners: [team]\nscopes:\n  - domain:core\n---\n\n# D1\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(decDir, "D002-v2.md"),
        "---\nid: D002-v2\ntype: decision\nstatus: superseded\nowners: [team]\nscopes:\n  - domain:core\nlinks:\n  supersedes:\n    - D001-v1\n---\n\n# D2\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(decDir, "D003-v3.md"),
        "---\nid: D003-v3\ntype: decision\nstatus: ratified-decision\nowners: [team]\nscopes:\n  - domain:core\nlinks:\n  supersedes:\n    - D002-v2\n---\n\n# D3\n",
        "utf8",
      );

      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "chore: seed vault"], { cwd: dir });

      const telemetry = openTelemetryStore(path.join(dir, ".wikiwiz", "telemetry.sqlite"));
      try {
        for (let hit = 0; hit < CODE_OVER_DOC_FRICTION_THRESHOLD; hit += 1) {
          recordLandmineFrictionHit(telemetry, "doctor-entropy-test", "lm-1", `hit-${hit}`);
        }
      } finally {
        telemetry.close();
      }

      const jsonStreams = createStreams(dir);
      await runDoctorCommand(["--workspace", dir, "--harness", "claude-code", "--json"], jsonStreams, {
        homeDir,
        env: { WIKIWIZ_HOME: path.join(homeDir, ".wikiwiz") },
      });
      const parsed = JSON.parse(jsonStreams.readStdout()) as DoctorReport;
      assert.ok(parsed.vaultEntropy !== null);
      assert.equal(parsed.vaultEntropy.metrics.microLandmineClusters, 1);
      assert.equal(parsed.vaultEntropy.metrics.amendmentChains, 1);
      assert.equal(parsed.vaultEntropy.metrics.codeOverDocCandidates, 1);

      const textStreams = createStreams(dir);
      await runDoctorCommand(["--workspace", dir, "--harness", "claude-code"], textStreams, {
        homeDir,
        env: { WIKIWIZ_HOME: path.join(homeDir, ".wikiwiz") },
      });
      const text = textStreams.readStdout();
      assert.match(text, /Vault Entropy & Code-over-Doc:/u);
      assert.match(text, /micro-landmine-cluster/u);
      assert.match(text, /amendment-chain/u);
      assert.match(text, /code-over-doc/u);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });
});
