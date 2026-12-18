/**
 * Sprint 8 autonomous exploratory-capture coalescing suite (`D011`, `WOS-72` / `WOS-75`).
 *
 * Offline coverage for `src/host/capture.ts`:
 *
 * 1. A near-duplicate autonomous observation coalesces into the existing `status: exploratory`
 *    note of the same type/chapter instead of allocating a second `<slug>.md`.
 * 2. A replayed/retried capture (same title and summary) never spawns a `-<digest>` duplicate.
 * 3. Distinct observations still get their own files, and a different candidate type never
 *    coalesces across chapters.
 * 4. Governance holds: `active-truth` notes are never rewritten, and merged prose stays free of the
 *    retired `Captured live via wikiwiz_capture (...)` footer (`D010`).
 * 5. Items captured in one pass against a single stale snapshot coalesce through the pass memory.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { ExploratoryCaptureCandidateNode } from "../../src/contracts/host-prompts.js";
import type { WikiWizCaptureToolOutput } from "../../src/contracts/rpc.js";
import { captureKnowledge } from "@wikiwiz/runtime/capture.js";
import type { CaptureKnowledgeInput } from "@wikiwiz/runtime/capture.js";
import { openWorkspaceRuntime } from "@wikiwiz/runtime/runtime.js";
import { createVaultFixture, relativeVaultPath } from "./helpers/vault-fixture.js";
import type { FixtureNode, VaultFixture } from "./helpers/vault-fixture.js";

const PRUNER_SCOPE = "path:packages/dsh-plugin/src/host/**";
const PRUNER_TITLE = "Guard the pruner budget when rendering checklists";
const PRUNER_SUMMARY =
  "Checklist output must stay under the 8,192-character pruner ceiling so later turns keep the whole denial.";
const NOCAPTURE = /Captured live via/iu;

function makeFixture(nodes: readonly FixtureNode[] = []): VaultFixture {
  return createVaultFixture({
    workspaceId: "sprint8-capture-fixture",
    name: "Sprint 8 Capture Fixture",
    nodes,
  });
}

/** Runs one capture through a freshly prepared runtime, exactly like the model-facing tool. */
function captureWithNewRuntime(
  fixture: VaultFixture,
  input: CaptureKnowledgeInput,
): WikiWizCaptureToolOutput {
  const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "worktree" });
  try {
    return captureKnowledge(runtime, input);
  } finally {
    runtime.close();
  }
}

function noteFiles(fixture: VaultFixture): readonly string[] {
  const directory = path.join(fixture.root, "wiki", "notes");
  return fs.existsSync(directory) ? fs.readdirSync(directory).filter((name) => name.endsWith(".md")) : [];
}

describe("autonomous capture coalescing (D011)", () => {
  it("coalesces a near-duplicate observation in place instead of spawning a second note", () => {
    const fixture = makeFixture();
    try {
      const first = captureWithNewRuntime(fixture, {
        title: PRUNER_TITLE,
        summary: PRUNER_SUMMARY,
        kind: "design-research",
        candidateNodeType: "note",
        scopes: [PRUNER_SCOPE],
      });
      assert.equal(first.outcome, "saved-exploratory-note");
      assert.equal(first.status, "exploratory");
      assert.match(first.relativePath, /^wiki\/notes\/.+\.md$/u);
      assert.match(first.summaryLine, /Saved/u);

      const second = captureWithNewRuntime(fixture, {
        title: "Guard the pruner budget when rendering wikiwiz checklists",
        summary:
          "Later turns drop the middle of long denial text, so a retry must not re-emit the observation as a new file.",
        kind: "design-research",
        candidateNodeType: "note",
        scopes: ["domain:dsh-plugin"],
      });

      assert.equal(second.nodeId, first.nodeId, "the existing exploratory node is reused");
      assert.equal(second.relativePath, first.relativePath);
      assert.match(second.summaryLine, /Coalesced into existing/u);

      assert.deepEqual(noteFiles(fixture), [path.basename(first.relativePath)]);

      const merged = fixture.read(first.relativePath);
      assert.match(merged, /^---/u);
      assert.match(merged, /status: exploratory/u);
      assert.ok(merged.includes(PRUNER_SCOPE), "the original scope survives");
      assert.ok(merged.includes("domain:dsh-plugin"), "the unique new scope is merged");
      assert.equal(
        (merged.match(/domain:dsh-plugin/gu) ?? []).length,
        1,
        "scopes are merged without duplicates",
      );
      assert.ok(merged.includes("Later turns drop the middle"), "novel detail is appended");
    } finally {
      fixture.cleanup();
    }
  });

  it("collapses a literal retry into the same file instead of a `-<digest>` duplicate", () => {
    const fixture = makeFixture();
    try {
      const input: CaptureKnowledgeInput = {
        title: PRUNER_TITLE,
        summary: PRUNER_SUMMARY,
        kind: "working-note",
        candidateNodeType: "note",
        scopes: [PRUNER_SCOPE],
      };
      const first = captureWithNewRuntime(fixture, input);
      const retry = captureWithNewRuntime(fixture, input);

      assert.equal(retry.relativePath, first.relativePath);
      assert.equal(noteFiles(fixture).length, 1);

      const merged = fixture.read(first.relativePath);
      assert.ok(
        (merged.match(/Checklist output must stay under the 8,192-character pruner ceiling/gu) ?? [])
          .length <= 1,
        "the identical summary is not appended twice",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("keeps genuinely distinct observations in separate notes", () => {
    const fixture = makeFixture();
    try {
      const pruner = captureWithNewRuntime(fixture, {
        title: PRUNER_TITLE,
        summary: PRUNER_SUMMARY,
        kind: "design-research",
        candidateNodeType: "note",
      });
      const incognito = captureWithNewRuntime(fixture, {
        title: "Incognito chats never persist transcripts",
        summary: "A private chat must leave no session JSONL or distilled exploratory note behind.",
        kind: "design-research",
        candidateNodeType: "note",
      });

      assert.notEqual(incognito.relativePath, pruner.relativePath);
      assert.equal(noteFiles(fixture).length, 2);
    } finally {
      fixture.cleanup();
    }
  });

  it("never coalesces across candidate types even in the same chapter", () => {
    const fixture = makeFixture();
    try {
      const note = captureWithNewRuntime(fixture, {
        title: PRUNER_TITLE,
        summary: PRUNER_SUMMARY,
        kind: "working-note",
        candidateNodeType: "note",
      });
      const evidence = captureWithNewRuntime(fixture, {
        title: "Guard the pruner budget when rendering checklists",
        summary: PRUNER_SUMMARY,
        kind: "design-research",
        candidateNodeType: "evidence",
      });
      const landmine = captureWithNewRuntime(fixture, {
        title: "Guard the pruner budget when rendering checklists",
        summary: PRUNER_SUMMARY,
        kind: "landmine-trap",
      });

      assert.equal(note.outcome, "saved-exploratory-note");
      assert.equal(evidence.outcome, "saved-exploratory-note");
      assert.notEqual(evidence.relativePath, note.relativePath);
      assert.equal(landmine.outcome, "staged-proposal");
      assert.notEqual(landmine.relativePath, note.relativePath);
      assert.match(landmine.relativePath, /^wiki\/landmines\//u);
    } finally {
      fixture.cleanup();
    }
  });

  it("never rewrites an active-truth note, even with a near-identical title", () => {
    const canonical: FixtureNode = {
      id: "note-canonical-pruner-budget",
      type: "note",
      status: "active-truth",
      scopes: ["domain:dsh-plugin"],
      relativePath: "wiki/notes/note-canonical-pruner-budget.md",
      body: "Canonical, human-ratified pruner rule that autonomous capture must never rewrite.",
    };
    const fixture = makeFixture([canonical]);
    try {
      const before = fixture.read("wiki/notes/note-canonical-pruner-budget.md");
      const captured = captureWithNewRuntime(fixture, {
        title: "Canonical pruner rule for budget checklists",
        summary: "Autonomous observation that resembles the canonical rule but is not a ruling.",
        kind: "design-research",
        candidateNodeType: "note",
      });

      assert.equal(captured.outcome, "saved-exploratory-note");
      assert.notEqual(captured.relativePath, "wiki/notes/note-canonical-pruner-budget.md");
      assert.equal(
        fixture.read("wiki/notes/note-canonical-pruner-budget.md"),
        before,
        "active-truth Markdown is byte-identical after the capture",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("heals a legacy provenance footer while coalescing (D010)", () => {
    const legacy: FixtureNode = {
      id: "evidence-pruner-budget",
      type: "evidence",
      status: "exploratory",
      title: "Checklist renderers must stay under the pruner ceiling",
      scopes: ["path:packages/dsh-plugin/**"],
      relativePath: "wiki/notes/evidence-pruner-budget.md",
      body: "Checklist renderers must stay under the pruner ceiling.\n\nCaptured live via wikiwiz_capture (producer: legacy-host).",
    };
    const fixture = makeFixture([legacy]);
    try {
      const captured = captureWithNewRuntime(fixture, {
        title: "Checklist renderers and the pruner ceiling",
        summary: "The denial must name the exact wikiwiz_check call so the agent can retry once.",
        kind: "design-research",
        candidateNodeType: "evidence",
      });

      assert.equal(captured.relativePath, "wiki/notes/evidence-pruner-budget.md");
      const merged = fixture.read(captured.relativePath);
      assert.doesNotMatch(merged, NOCAPTURE, "coalescing strips the retired tool tag");
      assert.ok(merged.includes("The denial must name the exact wikiwiz_check call"));
    } finally {
      fixture.cleanup();
    }
  });

  it("coalesces duplicate items inside one pass through the pass memory", () => {
    const fixture = makeFixture();
    const runtime = openWorkspaceRuntime({ workspacePath: fixture.root, mode: "worktree" });
    try {
      // One shared snapshot for the whole batch: the second item cannot see the first on disk.
      const prepared = runtime.prepare();
      const passMemory: ExploratoryCaptureCandidateNode[] = [];
      const first = captureKnowledge(
        runtime,
        {
          title: PRUNER_TITLE,
          summary: PRUNER_SUMMARY,
          kind: "working-note",
          candidateNodeType: "note",
          scopes: [PRUNER_SCOPE],
        },
        undefined,
        prepared,
        passMemory,
      );
      assert.equal(passMemory.length, 1);

      const second = captureKnowledge(
        runtime,
        {
          title: "Guard the pruner budget when rendering wikiwiz checklists",
          summary: "A second item in the same batch repeats the same observation with one new detail.",
          kind: "working-note",
          candidateNodeType: "note",
          scopes: ["domain:dsh-plugin"],
        },
        undefined,
        prepared,
        passMemory,
      );

      assert.equal(second.nodeId, first.nodeId);
      assert.match(second.summaryLine, /Coalesced into existing/u);
      assert.equal(noteFiles(fixture).length, 1);
    } finally {
      runtime.close();
      fixture.cleanup();
    }
  });

  it("never coalesces into an inherited parent-vault exploratory note", () => {
    const parent = createVaultFixture({
      workspaceId: "org-root-parent",
      name: "Org Root Parent",
      role: "org-root",
      nodes: [
        {
          id: "note-parent-pruner-budget",
          type: "note",
          status: "exploratory",
          title: PRUNER_TITLE,
          relativePath: "wiki/notes/note-parent-pruner-budget.md",
          scopes: ["domain:dsh-plugin"],
          body: "Parent-vault observation that the child must not clone.",
        },
      ],
    });
    const childRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wikiwiz-sprint8-child-"));
    const child = createVaultFixture({
      root: childRoot,
      workspaceId: "child-workspace",
      name: "Child Workspace",
      role: "product-workspace",
      inheritsFrom: relativeVaultPath(childRoot, parent.root),
    });
    try {
      const parentBefore = parent.read("wiki/notes/note-parent-pruner-budget.md");
      const captured = captureWithNewRuntime(child, {
        title: "Guard the pruner budget when rendering checklists",
        summary: "Child-vault observation that overlaps the inherited note.",
        kind: "working-note",
        candidateNodeType: "note",
      });

      assert.equal(captured.outcome, "saved-exploratory-note");
      assert.notEqual(captured.nodeId, "note-parent-pruner-budget");
      assert.notEqual(captured.relativePath, "wiki/notes/note-parent-pruner-budget.md");
      assert.equal(
        parent.read("wiki/notes/note-parent-pruner-budget.md"),
        parentBefore,
        "the parent vault note is never rewritten",
      );
    } finally {
      child.cleanup();
      parent.cleanup();
    }
  });
});
