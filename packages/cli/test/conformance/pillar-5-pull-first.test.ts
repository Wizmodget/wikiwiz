/**
 * Pillar 5 — Pull-first tools and live primary-vault overlay (`D008`, `D015`).
 *
 * "Pull-first" is two promises at once:
 *
 * 1. **The model is taught the protocol** by a single canonical `wikiwiz` skill, and every host
 *    ships that skill unchanged (the CLI installer writes `CANONICAL_WIKIWIZ_SKILL_MD` verbatim;
 *    the DSH plugin bundle carries the same canonical core plus a DSH-host appendix).
 * 2. **The tools are actually there** — MCP advertises all seven pull-first tools even from a
 *    non-vault cwd — and they read canonical truth plus the primary vault's **uncommitted** `wiki/`
 *    overlay, so a save is visible before anyone commits (`D008`).
 *
 * The overlay test deliberately leaves the working tree dirty and proves it afterwards, so the
 * passing search cannot have been served by the seed commit.
 *
 * Fully offline: MCP processes run under the harness's isolated `HOME`, scrubbed API keys, and an
 * explicit `--workspace`, so no network or external provider is touched.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { CANONICAL_WIKIWIZ_SKILL_MD, WIKIWIZ_SKILL_MAX_CHARS } from "@wikiwiz/runtime";

import {
  gitStatusPorcelain,
  isolatedEnv,
  nodeMarkdown,
  runMcpTool,
  runMcpToolsList,
  seedVault,
  writeRepoFile,
} from "./harness.js";

/**
 * Repo root, resolved from the compiled test location
 * (`packages/cli/test/conformance/dist/`), so the DSH plugin bundle can be compared byte for byte.
 */
const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const DSH_SKILL_PATH = path.join(REPO_ROOT, "packages", "dsh-plugin", "skills", "wikiwiz", "SKILL.md");

/** The seven model-facing pull-first tools (`D015`). */
const PULL_FIRST_TOOLS = [
  "wikiwiz_search",
  "node_read",
  "wikiwiz_check",
  "wikiwiz_capture",
  "proposals_submit",
  "graph_impact",
  "context_compile",
] as const;

/** Unique token that exists only in the uncommitted overlay copy of the fixture doc. */
const OVERLAY_TOKEN = "ZQXJ-OVERLAY-TOKEN";

/** Creates a disposable directory that is not inside any WikiWiz vault. */
function makeNonVaultDir(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wos103-pillar5-outside-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Asserts the skill's YAML frontmatter contract without adding a YAML dependency: a leading
 * `---` fence, a closing `---`, a `name: wikiwiz` line, a non-empty `description:` (inline or a
 * `>-` block), and no tab indentation (which is invalid YAML).
 */
function assertSkillFrontmatter(skill: string, label: string): void {
  assert.ok(skill.startsWith("---\n"), `${label} must start with a YAML frontmatter fence`);
  const closingIndex = skill.indexOf("\n---\n", 4);
  assert.ok(closingIndex > 4, `${label} must close its frontmatter with a --- line`);
  const frontmatter = skill.slice(4, closingIndex);

  assert.match(frontmatter, /^name: wikiwiz$/mu, `${label} frontmatter must declare name: wikiwiz`);
  const descriptionLine = /^description:(.*)$/mu.exec(frontmatter);
  assert.ok(descriptionLine !== null, `${label} frontmatter must declare a description: key`);

  const inlineDescription = (descriptionLine[1] ?? "").trim();
  if (inlineDescription.length === 0) {
    const lines = frontmatter.split("\n");
    const index = lines.findIndex((line) => line.startsWith("description:"));
    const indentedBlock = lines.slice(index + 1).some((line) => /^\s+\S/u.test(line));
    assert.ok(indentedBlock, `${label} description: must be inline or an indented YAML block`);
  }
  assert.equal(/\t/u.test(frontmatter), false, `${label} frontmatter must not use tab indentation`);
}

/** The pull-first protocol is only useful if the skill actually names its tools. */
function assertSkillTeachesPullFirst(skill: string, label: string): void {
  for (const tool of PULL_FIRST_TOOLS) {
    assert.ok(skill.includes(tool), `${label} must teach ${tool}`);
  }
}

describe("Pillar 5 — canonical skill and pull-first tooling", () => {
  it("ships the canonical skill with valid frontmatter under the 7,500-character ceiling", () => {
    assert.equal(WIKIWIZ_SKILL_MAX_CHARS, 7500, "the locked skill budget is 7,500 characters");
    assertSkillFrontmatter(CANONICAL_WIKIWIZ_SKILL_MD, "CANONICAL_WIKIWIZ_SKILL_MD");
    assertSkillTeachesPullFirst(CANONICAL_WIKIWIZ_SKILL_MD, "CANONICAL_WIKIWIZ_SKILL_MD");
    const bytes = Buffer.byteLength(CANONICAL_WIKIWIZ_SKILL_MD, "utf8");
    assert.ok(
      bytes < WIKIWIZ_SKILL_MAX_CHARS,
      `CANONICAL_WIKIWIZ_SKILL_MD is ${bytes} bytes; must stay < ${WIKIWIZ_SKILL_MAX_CHARS}`,
    );
  });

  it("ships the identical canonical skill core in the DSH plugin bundle", () => {
    const dshSkill = fs.readFileSync(DSH_SKILL_PATH, "utf8");
    assertSkillFrontmatter(dshSkill, "packages/dsh-plugin/skills/wikiwiz/SKILL.md");
    assertSkillTeachesPullFirst(dshSkill, "packages/dsh-plugin/skills/wikiwiz/SKILL.md");
    const bytes = Buffer.byteLength(dshSkill, "utf8");
    assert.ok(
      bytes < WIKIWIZ_SKILL_MAX_CHARS,
      `the DSH SKILL.md is ${bytes} bytes; must stay < ${WIKIWIZ_SKILL_MAX_CHARS}`,
    );

    // Empirically verified at 4ba10f5: the DSH copy is NOT byte-equal to the canonical constant.
    // WOS-101 intentionally appended a DSH-host-specific section (`## 6. DSH host specifics`)
    // after the canonical protocol, so the true invariant is prefix parity: every byte of the
    // canonical skill is preserved verbatim at the head of the DSH copy. Canonical is 4,402
    // chars; the DSH bundle is 6,502 chars. Asserting byte equality here would fail honestly,
    // but it would encode a contract the repository does not hold; prefix parity is the
    // strongest contract the shipped bundle actually satisfies.
    assert.ok(
      dshSkill.startsWith(CANONICAL_WIKIWIZ_SKILL_MD),
      "the DSH skill must preserve CANONICAL_WIKIWIZ_SKILL_MD verbatim as its prefix",
    );
  });

  it("advertises all seven pull-first MCP tools from a non-vault cwd", (t) => {
    // A non-vault cwd must not suppress tool advertisement: the protocol is the same everywhere.
    const fixture = seedVault(t, {
      workspaceId: "wos103-pillar5-tools",
      workspaceName: "WOS-103 Pillar 5 Tools",
    });
    const nonVaultDir = makeNonVaultDir(t);

    const tools = runMcpToolsList(nonVaultDir, isolatedEnv(fixture));
    assert.equal(tools.length, 7, `MCP must advertise exactly 7 tools; got ${JSON.stringify(tools)}`);
    assert.deepEqual(
      [...tools].sort(),
      [...PULL_FIRST_TOOLS].sort(),
      `MCP must advertise the seven pull-first tools; got ${JSON.stringify(tools)}`,
    );
  });

  it("serves an uncommitted primary-vault wiki/ save immediately (D008 live overlay)", (t) => {
    const relativeDocPath = "wiki/notes/overlay-doc.md";
    const fixture = seedVault(t, {
      workspaceId: "wos103-pillar5-overlay",
      workspaceName: "WOS-103 Pillar 5 Overlay",
      nodes: {
        [relativeDocPath]: nodeMarkdown({
          id: "NOTE-WOS103-OVERLAY",
          type: "note",
          title: "Live overlay fixture",
          scopes: ["domain:context-management"],
          body: "The committed body deliberately omits the search token.",
        }),
      },
    });
    const committed = fs.readFileSync(path.join(fixture.dir, relativeDocPath), "utf8");
    assert.equal(committed.includes(OVERLAY_TOKEN), false, "the seed commit must not contain the token");

    // Overwrite on disk WITHOUT committing: only the D008 dirty overlay can make this findable.
    writeRepoFile(
      fixture.dir,
      relativeDocPath,
      nodeMarkdown({
        id: "NOTE-WOS103-OVERLAY",
        type: "note",
        title: "Live overlay fixture",
        scopes: ["domain:context-management"],
        body: `Uncommitted overlay body containing ${OVERLAY_TOKEN}.`,
      }),
    );

    const run = runMcpTool(fixture, "conformance-overlay", "wikiwiz_search", {
      query: OVERLAY_TOKEN,
    });
    assert.equal(run.status, 0, `overlay search must exit 0 (stderr: ${run.stderr})`);
    assert.ok(run.result !== null, "overlay search must return a result frame");
    assert.ok(
      run.text.includes("NOTE-WOS103-OVERLAY"),
      `the live overlay must expose the edited node; got ${JSON.stringify(run.text)}`,
    );

    // Prove the assertion really exercised the overlay: the file is still uncommitted.
    const dirty = gitStatusPorcelain(fixture.dir);
    assert.match(
      dirty,
      /wiki\/notes\/overlay-doc\.md/u,
      `the overlay doc must still be dirty after the search; git status was ${JSON.stringify(dirty)}`,
    );
  });
});
