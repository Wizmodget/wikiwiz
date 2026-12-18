import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSideBySideRows,
  DEFAULT_DIFF_MAX_LINES,
  diffMarkdownLines,
  formatFrontmatterValue,
  parseFrontmatter,
  parseProposedDelivery,
  parseProposedInvariants,
  parseProposedScopes,
  summarizeFrontmatterChanges,
  summarizeHumanPropertyDeltas,
} from "@wikiwiz/ui/views/inbox/diff.js";

describe("Review Queue diff, frontmatter & plain-English property delta helpers", () => {
  it("parses YAML frontmatter fields and body without touching Markdown content", () => {
    const document = parseFrontmatter(
      [
        "---",
        "id: node-1",
        "status: active-truth",
        "owners:",
        "  - john",
        "  - agent",
        "---",
        "",
        "# Body",
        "text",
      ].join("\n"),
    );
    assert.equal(document.raw?.split("\n").length, 5);
    assert.equal(document.fields.id, "node-1");
    assert.equal(document.fields.status, "active-truth");
    assert.equal(document.fields.owners, "- john\n- agent");
    assert.equal(document.body, "\n# Body\ntext");
    assert.equal(document.bodyStartLine, 8);
  });

  it("treats missing or unterminated frontmatter as plain Markdown (never throws)", () => {
    const plain = parseFrontmatter("# Title\n\nBody");
    assert.equal(plain.raw, null);
    assert.deepEqual(plain.fields, {});
    assert.equal(plain.body, "# Title\n\nBody");
    assert.equal(plain.bodyStartLine, 1);

    const unterminated = parseFrontmatter("---\nid: nope\n# Body");
    assert.equal(unterminated.raw, null);
    assert.equal(unterminated.body, "---\nid: nope\n# Body");
  });

  it("normalizes CRLF and does not emit a phantom trailing line", () => {
    const document = parseFrontmatter("---\r\nid: n1\r\n---\r\nbody\r\n");
    assert.equal(document.fields.id, "n1");
    assert.equal(document.body, "body\n");
    const diff = diffMarkdownLines("a\r\nb\r\n", "a\nb\n");
    assert.equal(diff.lines.length, 2);
    assert.equal(diff.addedCount, 0);
    assert.equal(diff.removedCount, 0);
  });

  it("extracts proposed delivery, scopes, and typed invariants for Proposed version", () => {
    const doc = parseFrontmatter(
      [
        "---",
        "id: spec-human-ui",
        "type: spec",
        "status: active-truth",
        "delivery: in-progress",
        "scopes:",
        "  - domain:design",
        "  - surface:dsh-web-gui",
        "invariants:",
        "  prose_max_measure_ch: 68",
        "  require_live_browser_visual_check: true",
        "  primary_human_tabs: [overview, atlas, inbox, lineage]",
        "  nested_items:",
        "    - alpha",
        "    - 42",
        "---",
        "",
        "# Spec",
      ].join("\n"),
    );

    assert.equal(parseProposedDelivery(doc), "in-progress");
    assert.deepEqual(parseProposedScopes(doc), ["domain:design", "surface:dsh-web-gui"]);
    assert.deepEqual(parseProposedInvariants(doc), {
      prose_max_measure_ch: 68,
      require_live_browser_visual_check: true,
      primary_human_tabs: ["overview", "atlas", "inbox", "lineage"],
      nested_items: ["alpha", 42],
    });
  });

  it("translates frontmatter modifications into plain-English property delta badges", () => {
    const before = parseFrontmatter(
      [
        "---",
        "id: spec-compiler",
        "type: note",
        "status: exploratory",
        "delivery: in-progress",
        "owners: [john]",
        "needs_review: false",
        "---",
        "# Title",
      ].join("\n"),
    );
    const after = parseFrontmatter(
      [
        "---",
        "id: spec-compiler",
        "type: spec",
        "status: active-truth",
        "delivery: shipped",
        "owners: [john, agent]",
        "needs_review: true",
        "---",
        "# Title",
      ].join("\n"),
    );

    const deltas = summarizeHumanPropertyDeltas(before, after);
    assert.deepEqual(
      deltas.map((d) => d.summary),
      [
        "Type: Working note → Specification",
        "Status: Draft → Active truth",
        "Delivery: In progress → Shipped",
        "Owners: john → john, agent",
        "Review flag: Clear → Flagged for review",
      ],
    );

    // Net-new create-node omits internal `id` slug and empty `{}` placeholders
    const createdDeltas = summarizeHumanPropertyDeltas(
      parseFrontmatter(""),
      parseFrontmatter(
        [
          "---",
          "id: landmine-sqlite-dqs",
          "type: landmine",
          "status: active-truth",
          "invariants: {}",
          "---",
          "# SQLite Trap",
        ].join("\n"),
      ),
      { isCreate: true },
    );
    assert.deepEqual(
      createdDeltas.map((d) => d.summary),
      ["Type: Known pitfall", "Status: Active truth"],
    );
  });

  it("produces a deterministic LCS line diff with line numbers", () => {
    const diff = diffMarkdownLines("alpha\nbeta\ngamma", "alpha\nBETA\ngamma\ndelta");
    assert.equal(diff.truncated, false);
    assert.equal(diff.addedCount, 2);
    assert.equal(diff.removedCount, 1);

    const kinds = diff.lines.map((line) => line.kind);
    assert.deepEqual(kinds, ["context", "removed", "added", "context", "added"]);
    assert.deepEqual(
      diff.lines.map((line) => line.text),
      ["alpha", "beta", "BETA", "gamma", "delta"],
    );
    const removed = diff.lines.find((line) => line.kind === "removed");
    assert.deepEqual(removed && { old: removed.oldLineNumber, next: removed.newLineNumber }, {
      old: 2,
      next: null,
    });
    const added = diff.lines.find((line) => line.kind === "added");
    assert.deepEqual(added && { old: added.oldLineNumber, next: added.newLineNumber }, {
      old: null,
      next: 2,
    });
  });

  it("renders a net-new node as pure additions and an identical node as context", () => {
    const created = diffMarkdownLines("", "line one\nline two");
    assert.equal(created.removedCount, 0);
    assert.equal(created.addedCount, 2);
    assert.ok(created.lines.every((line) => line.kind === "added"));

    const unchanged = diffMarkdownLines("same\ntext", "same\ntext");
    assert.equal(unchanged.addedCount, 0);
    assert.equal(unchanged.removedCount, 0);
    assert.ok(unchanged.lines.every((line) => line.kind === "context"));
  });

  it("pairs removals and additions into side-by-side rows", () => {
    const diff = diffMarkdownLines("keep\nold-a\nold-b\nkeep-2", "keep\nnew-a\nkeep-2");
    const rows = buildSideBySideRows(diff.lines);
    assert.equal(rows.length, 4);
    assert.equal(rows[0]?.left?.kind, "context");
    assert.equal(rows[0]?.right?.kind, "context");
    assert.equal(rows[1]?.left?.kind, "removed");
    assert.equal(rows[1]?.right?.kind, "added");
    assert.equal(rows[2]?.left?.kind, "removed");
    assert.equal(rows[2]?.right, null);
    assert.equal(rows[3]?.left?.kind, "context");
  });

  it("bounds pathological diffs and flags truncation", () => {
    const before = Array.from(
      { length: DEFAULT_DIFF_MAX_LINES + 40 },
      (_, index) => `line-${index}`,
    ).join("\n");
    const after = Array.from(
      { length: DEFAULT_DIFF_MAX_LINES + 40 },
      (_, index) => `line-${index}`,
    ).join("\n");
    const diff = diffMarkdownLines(before, after, { maxLines: 25 });
    assert.equal(diff.truncated, true);
    assert.ok(diff.lines.length <= 25);
  });

  it("summarizes frontmatter additions, removals, and changes deterministically", () => {
    const before = parseFrontmatter("---\nid: n1\nstatus: active-truth\nobsolete: yes\n---\nbody");
    const after = parseFrontmatter(
      "---\nid: n1\nstatus: ratified-decision\nadded: yes\n---\nbody",
    );
    const changes = summarizeFrontmatterChanges(before, after);

    assert.deepEqual(
      changes.map((change) => [change.key, change.kind]),
      [
        ["status", "changed"],
        ["obsolete", "removed"],
        ["added", "added"],
      ],
    );
    assert.equal(changes[0]?.before, "active-truth");
    assert.equal(changes[0]?.after, "ratified-decision");
    assert.equal(changes[1]?.after, null);
    assert.equal(changes[2]?.before, null);
  });

  it("returns no frontmatter changes when metadata is identical", () => {
    const before = parseFrontmatter("---\nid: n1\n---\nold body");
    const after = parseFrontmatter("---\nid: n1\n---\nnew body");
    assert.deepEqual(summarizeFrontmatterChanges(before, after), []);
  });

  it("folds multi-line frontmatter values into one display line", () => {
    assert.equal(formatFrontmatterValue("- john\n  - agent"), "- john - agent");
    assert.equal(formatFrontmatterValue(null), "");
    assert.equal(formatFrontmatterValue("single"), "single");
  });
});
