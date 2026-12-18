/**
 * Pillar 3 — Multi-workspace discovery and switcher.
 *
 * `SessionStart` is where a harness learns *which* project it is in. `D015` moved the Turn-1
 * Tripwire Map off the DSH `agent/pre-step` seam and onto each external harness's own session-start
 * hook, so this suite asserts the cross-harness contract end to end:
 *
 * 1. Every hook harness emits its **native** envelope carrying a bounded, index-only map.
 * 2. The map names guardrail IDs but never a canonical document body (`D008`).
 * 3. Outside a vault every harness emits exactly `{}` (calm brownfield, `D011`).
 * 4. Two vaults in the same process get two different maps (per-project scoping, `D012`).
 * 5. `dsh` is deliberately **not** a `wikiwiz hook --harness` value: the DSH host runs the
 *    guardrail engine in-process through `wikiwiz-dsh-plugin`, so the CLI must reject it loudly
 *    instead of silently pretending to support a fifth on-disk layout.
 *
 * Every process is spawned through `./harness.ts`, which fully isolates `HOME`, `WIKIWIZ_HOME`,
 * `LINEAR_API_KEY`, and every `WIKIWIZ_BYOK_*` variable. Zero network calls, zero API keys.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";

import {
  HOOK_HARNESSES,
  assertTripwireMap,
  extractTripwireMarkdown,
  nodeMarkdown,
  parseJson,
  runHook,
  seedVault,
  sessionStartPayload,
} from "./harness.js";
import type { VaultFixture } from "./harness.js";

/**
 * A sentence that exists **only** in a canonical document body. The tripwire map is an index of
 * IDs and counts, so this string must never reach the injected context (`D008`).
 */
const BODY_SENTINEL = "SENTINEL-WOS103-L2-BODY-MUST-NEVER-BE-INJECTED";

interface TripwireVaultInput {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly landmineId: string;
  readonly decisionId: string;
}

/** Seeds a small vault with exactly one live landmine and one ratified decision. */
function seedTripwireVault(t: TestContext, input: TripwireVaultInput): VaultFixture {
  return seedVault(t, {
    workspaceId: input.workspaceId,
    workspaceName: input.workspaceName,
    nodes: {
      "wiki/landmines/landmine-wos103-tripwire.md": nodeMarkdown({
        id: input.landmineId,
        type: "landmine",
        title: "Tripwire maps index guardrails and never inject bodies",
        scopes: ["path:packages/cli/**"],
        body: `${BODY_SENTINEL} This canonical landmine body is deliberately distinctive.`,
      }),
      "wiki/decisions/D103-conformance.md": nodeMarkdown({
        id: input.decisionId,
        type: "decision",
        status: "ratified-decision",
        title: "SessionStart injects an index-only tripwire map",
        scopes: ["domain:context-management"],
        body: "Ratified decision body for the conformance fixture.",
      }),
    },
  });
}

/** Creates a disposable directory that is not inside any WikiWiz vault. */
function makeNonVaultDir(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos103-outside-vault-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("Pillar 3 — SessionStart tripwire injection", () => {
  for (const harness of HOOK_HARNESSES) {
    it(`injects a bounded index-only Tripwire Map in the ${harness} envelope`, (t) => {
      const fixture = seedTripwireVault(t, {
        workspaceId: "wos103-tripwire",
        workspaceName: "WOS-103 Tripwire",
        landmineId: "LM-WOS103-TRIPWIRE-INDEX",
        decisionId: "D103-TRIPWIRE-INDEX",
      });
      const sessionId = `session-start-${harness}`;
      const run = runHook(
        fixture,
        "session-start",
        harness,
        sessionStartPayload(harness, fixture.dir, sessionId),
      );

      assert.equal(run.status, 0, `${harness}: session-start must exit 0 (stderr: ${run.stderr})`);
      const envelope = parseJson(run.stdout, `${harness} session-start envelope`);
      const markdown = extractTripwireMarkdown(harness, envelope);

      // Reused shared contract: header, the pull/verify/submit loop, and the <= 250-token ceiling.
      assertTripwireMap(markdown, harness);
      assert.ok(
        markdown.includes("LM-WOS103-TRIPWIRE-INDEX"),
        `${harness}: the map must name the live landmine ID; got ${JSON.stringify(markdown)}`,
      );
      assert.ok(
        markdown.includes("D103-TRIPWIRE-INDEX"),
        `${harness}: the map must name the ratified decision ID; got ${JSON.stringify(markdown)}`,
      );
      // D008: the map is an index, not a document dump.
      assert.equal(
        markdown.includes(BODY_SENTINEL),
        false,
        `${harness}: the canonical body sentinel leaked into the injected map`,
      );
    });
  }

  it("emits exactly {} outside a WikiWiz vault for every hook harness", (t) => {
    // The seeded vault supplies an isolated HOME; the hook itself runs in a separate, non-vault cwd.
    const fixture = seedVault(t, {
      workspaceId: "wos103-home-only",
      workspaceName: "WOS-103 Home Only",
    });
    const outsideDir = makeNonVaultDir(t);
    const outside: VaultFixture = { dir: outsideDir, home: fixture.home, baseSha: "" };

    for (const harness of HOOK_HARNESSES) {
      const run = runHook(
        outside,
        "session-start",
        harness,
        sessionStartPayload(harness, outsideDir, `outside-${harness}`),
      );
      assert.equal(run.status, 0, `${harness}: outside a vault must still exit 0 (stderr: ${run.stderr})`);
      // The CLI writes "{}\n"; trim the trailing newline so the assertion is about content, not framing.
      assert.equal(
        run.stdout.trim(),
        "{}",
        `${harness}: outside a vault stdout must be exactly {} (got ${JSON.stringify(run.stdout)})`,
      );
    }
  });

  it("scopes the injected map to the project: vault B never names vault A's landmine", (t) => {
    const vaultA = seedTripwireVault(t, {
      workspaceId: "wos103-project-a",
      workspaceName: "Project A Vault",
      landmineId: "LM-WOS103-PROJECT-A",
      decisionId: "D103-PROJECT-A",
    });
    const vaultB = seedTripwireVault(t, {
      workspaceId: "wos103-project-b",
      workspaceName: "Project B Vault",
      landmineId: "LM-WOS103-PROJECT-B",
      decisionId: "D103-PROJECT-B",
    });

    const run = runHook(
      vaultB,
      "session-start",
      "claude-code",
      sessionStartPayload("claude-code", vaultB.dir, "project-scope-b"),
    );
    assert.equal(run.status, 0, `project-scoped session-start must exit 0 (stderr: ${run.stderr})`);
    const markdown = extractTripwireMarkdown(
      "claude-code",
      parseJson(run.stdout, "project-scoped session-start envelope"),
    );

    assert.ok(markdown.includes("Project B Vault"), "the map must be labeled with vault B");
    assert.ok(markdown.includes("LM-WOS103-PROJECT-B"), "the map must name vault B's landmine");
    assert.equal(markdown.includes("LM-WOS103-PROJECT-A"), false, "vault A's landmine leaked into vault B");
    assert.equal(markdown.includes("Project A Vault"), false, "vault A's workspace name leaked into vault B");
  });

  it("rejects the dsh hook harness as a usage error: DSH is the in-process plugin engine", (t) => {
    // The DSH host runs `wikiwiz-dsh-plugin` in-process (the `agent/pre-step` and
    // `tools/pre-execute` seams), not `wikiwiz hook`. `dsh` is therefore a transcript id for
    // `distill`/`doctor`, never a `--harness` value for the hook bridge.
    const fixture = seedTripwireVault(t, {
      workspaceId: "wos103-dsh-in-process",
      workspaceName: "WOS-103 DSH In Process",
      landmineId: "LM-WOS103-DSH",
      decisionId: "D103-DSH",
    });

    const run = runHook(
      fixture,
      "session-start",
      "dsh",
      sessionStartPayload("claude-code", fixture.dir, "dsh-session"),
      {},
    );

    assert.equal(run.status, 2, "an invalid --harness value must be a usage error (exit 2)");
    assert.match(run.stderr, /invalid --harness "dsh"/u);
    assert.match(
      run.stderr,
      /expected one of auto, claude-code, cursor, codex, antigravity/u,
    );
    assert.equal(run.stdout.trim(), "", "a usage error must not emit a hook envelope");
  });
});
