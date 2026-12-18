import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CUT1_FIXTURE_NODES } from "../contracts/index.js";
import {
  computeContentSha256,
  extractNodeTitle,
  extractWikilinks,
  parseWikiNode,
} from "./node.js";
import type { ParseWikiNodeInput } from "./types.js";

const DEFAULT_INPUT: Omit<ParseWikiNodeInput, "rawMarkdown" | "relativePath"> = {
  workspaceId: "wikiwiz",
  vaultRole: "product-workspace",
  inherited: false,
  sourceRef: "worktree",
  commitSha: null,
  blobSha: null,
};

function makeInput(
  rawMarkdown: string,
  relativePath: string,
  overrides?: Partial<ParseWikiNodeInput>,
): ParseWikiNodeInput {
  return { ...DEFAULT_INPUT, rawMarkdown, relativePath, ...overrides };
}

function nodeMarkdown(
  frontmatterLines: readonly string[],
  bodyLines: readonly string[] = [],
): string {
  return ["---", ...frontmatterLines, "---", "", ...bodyLines].join("\n");
}

function diagnosticCodes(result: ReturnType<typeof parseWikiNode>): string[] {
  return result.diagnostics.map((diagnostic) => diagnostic.code);
}

function findDogfoodRoot(): string | null {
  const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
  if (override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))) {
    return override;
  }
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(directory, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(directory, "wiki"))) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

function walkMarkdownFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkMarkdownFiles(fullPath));
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(fullPath);
  }
  return files.sort();
}

for (const fixture of CUT1_FIXTURE_NODES) {
  test(`re-parses CUT1 fixture ${fixture.id} byte-for-byte`, () => {
    const result = parseWikiNode(
      makeInput(fixture.rawMarkdown, fixture.provenance.relativePath, {
        workspaceId: fixture.provenance.workspaceId,
        vaultRole: fixture.provenance.vaultRole,
        inherited: fixture.provenance.inherited,
        sourceRef: fixture.provenance.sourceRef,
        commitSha: fixture.provenance.commitSha,
        blobSha: fixture.provenance.blobSha,
      }),
    );
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.node, fixture);
  });
}

test("defaults type to note and status to exploratory", () => {
  const raw = nodeMarkdown(["id: defaults-node", "owners: [agent-harvester]"]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/defaults-node.md"));
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.node !== null);
  assert.equal(result.node.type, "note");
  assert.equal(result.node.status, "exploratory");
  assert.deepEqual(result.node.owners, ["agent-harvester"]);
  assert.deepEqual(result.node.scopes, []);
  assert.deepEqual(result.node.invariants, {});
  assert.deepEqual(result.node.links, {});
  assert.equal("delivery" in result.node, false);
  assert.equal("needsReview" in result.node, false);
});

test("body is the post-frontmatter remainder with leading whitespace trimmed", () => {
  const raw = ["---", "id: body-node", "owners: [agent]", "---", "", "", "", "# Title", "", "Text"].join(
    "\n",
  );
  const result = parseWikiNode(makeInput(raw, "wiki/notes/body-node.md"));
  assert.ok(result.node !== null);
  assert.equal(result.node.body, "# Title\n\nText");
  assert.equal(result.node.rawMarkdown, raw);
  assert.equal(result.node.title, "Title");
});

test("missing frontmatter yields node null and MISSING_FRONTMATTER on line 1", () => {
  const result = parseWikiNode(makeInput("# Just a body\n", "wiki/notes/no-fence.md"));
  assert.equal(result.node, null);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0]?.code, "MISSING_FRONTMATTER");
  assert.equal(result.diagnostics[0]?.line, 1);
  assert.equal(result.diagnostics[0]?.relativePath, "wiki/notes/no-fence.md");
});

test("missing id yields node null and MISSING_NODE_ID", () => {
  const result = parseWikiNode(makeInput(nodeMarkdown(["type: note"]), "wiki/notes/missing-id.md"));
  assert.equal(result.node, null);
  assert.deepEqual(diagnosticCodes(result), ["MISSING_NODE_ID"]);
});

test("filename/id mismatch keeps the parsed node and reports FILENAME_ID_MISMATCH", () => {
  const raw = nodeMarkdown(["id: actual-id", "type: note", "owners: [agent]"]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/different-id.md"));
  assert.ok(result.node !== null);
  assert.equal(result.node.id, "actual-id");
  assert.deepEqual(diagnosticCodes(result), ["FILENAME_ID_MISMATCH"]);
  assert.equal(result.diagnostics[0]?.line, 2);
});

test("invalid type falls back to note and reports INVALID_NODE_TYPE at its line", () => {
  const raw = nodeMarkdown(["id: bad-type", "type: nonsense", "owners: [agent]"]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/bad-type.md"));
  assert.ok(result.node !== null);
  assert.equal(result.node.type, "note");
  assert.deepEqual(diagnosticCodes(result), ["INVALID_NODE_TYPE"]);
  assert.equal(result.diagnostics[0]?.line, 3);
});

test("invalid status falls back to exploratory and reports INVALID_EPISTEMIC_STATUS", () => {
  const raw = nodeMarkdown(["id: bad-status", "status: probably-true", "owners: [agent]"]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/bad-status.md"));
  assert.ok(result.node !== null);
  assert.equal(result.node.status, "exploratory");
  assert.deepEqual(diagnosticCodes(result), ["INVALID_EPISTEMIC_STATUS"]);
  assert.equal(result.diagnostics[0]?.line, 3);
});

test("invalid delivery is dropped and reported", () => {
  const raw = nodeMarkdown(["id: bad-delivery", "owners: [agent]", "delivery: nonsense"]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/bad-delivery.md"));
  assert.ok(result.node !== null);
  assert.equal("delivery" in result.node, false);
  assert.deepEqual(diagnosticCodes(result), ["INVALID_DELIVERY_STATE"]);
});

test("missing owners reports INVALID_OWNERS and defaults to an empty array", () => {
  const result = parseWikiNode(
    makeInput(nodeMarkdown(["id: no-owners"]), "wiki/notes/no-owners.md"),
  );
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.owners, []);
  assert.deepEqual(diagnosticCodes(result), ["INVALID_OWNERS"]);
});

test("invalid owners entries are dropped with a single INVALID_OWNERS error", () => {
  const raw = nodeMarkdown(["id: bad-owners", "owners: [valid, 42]"]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/bad-owners.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.owners, ["valid"]);
  assert.deepEqual(diagnosticCodes(result), ["INVALID_OWNERS"]);
  assert.equal(result.diagnostics[0]?.line, 3);
});

test("empty owners array reports INVALID_OWNERS at parse time", () => {
  const raw = nodeMarkdown(["id: no-owner", "owners: []"]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/no-owner.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.owners, []);
  assert.deepEqual(diagnosticCodes(result), ["INVALID_OWNERS"]);
  assert.equal(result.diagnostics[0]?.line, 3);
});

test("invalid scope selectors are dropped and reported per entry", () => {
  const raw = nodeMarkdown([
    "id: bad-scopes",
    "owners: [agent]",
    "scopes:",
    "  - not-a-selector",
    "  - domain:monetization",
    "  - 42",
  ]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/bad-scopes.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.scopes, ["domain:monetization"]);
  assert.deepEqual(diagnosticCodes(result), ["INVALID_SCOPE_SELECTOR", "INVALID_SCOPE_SELECTOR"]);
});

test("invalid invariant values are dropped and reported", () => {
  const raw = nodeMarkdown([
    "id: bad-invariants",
    "owners: [agent]",
    "invariants:",
    "  good: 1",
    "  bad:",
    "    nested: 2",
    "  non_finite: 1e999",
  ]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/bad-invariants.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.invariants, { good: 1 });
  assert.deepEqual(diagnosticCodes(result), ["INVALID_INVARIANTS", "INVALID_INVARIANTS"]);
});

test("unknown link verbs and invalid targets are dropped and reported", () => {
  const raw = nodeMarkdown([
    "id: bad-links",
    "owners: [agent]",
    "links:",
    "  bogus-verb:",
    "    - somewhere",
    "  derives-from: not-an-array",
    "  constrains:",
    "    - good-target",
    "    - 42",
  ]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/bad-links.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.links, { constrains: ["good-target"] });
  assert.deepEqual(diagnosticCodes(result), [
    "UNKNOWN_LINK_VERB",
    "INVALID_LINK_TARGET",
    "INVALID_LINK_TARGET",
  ]);
});

test("needs_review accepts only YAML booleans and reports other types", () => {
  const flagged = parseWikiNode(
    makeInput(
      nodeMarkdown(["id: flagged", "owners: [agent]", "needs_review: true"]),
      "wiki/notes/flagged.md",
    ),
  );
  assert.ok(flagged.node !== null);
  assert.equal(flagged.node.needsReview, true);
  assert.deepEqual(diagnosticCodes(flagged), []);

  const disabled = parseWikiNode(
    makeInput(
      nodeMarkdown(["id: flagged", "owners: [agent]", "needs_review: false"]),
      "wiki/notes/flagged.md",
    ),
  );
  assert.ok(disabled.node !== null);
  assert.equal("needsReview" in disabled.node, false);
  assert.deepEqual(diagnosticCodes(disabled), []);

  for (const source of [
    'needs_review: "true"',
    'needs_review: "false"',
    "needs_review: 1",
    "needs_review: 0",
    "needs_review: null",
  ]) {
    const result = parseWikiNode(
      makeInput(
        nodeMarkdown(["id: flagged", "owners: [agent]", source]),
        "wiki/notes/flagged.md",
      ),
    );
    assert.ok(result.node !== null, source);
    assert.equal("needsReview" in result.node, false, source);
    assert.deepEqual(diagnosticCodes(result), ["YAML_SYNTAX_ERROR"], source);
    assert.equal(result.diagnostics[0]?.line, 4, source);
  }
});

test("wikilinks inside fenced and inline code are excluded and duplicates deduped", () => {
  const body = [
    "# Link Test",
    "",
    "Visible [[alpha-link]] and `[[inline-link]]`.",
    "",
    "```",
    "[[fenced-link]]",
    "```",
    "",
    "Again [[alpha-link]] and [[beta-link]].",
  ];
  const raw = nodeMarkdown(["id: link-node", "owners: [agent]"], body);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/link-node.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.wikilinks, ["alpha-link", "beta-link"]);
});

test("tilde fences and multi-backtick inline code also hide wikilinks", () => {
  const body = [
    "# Title",
    "",
    "~~~markdown",
    "[[inside-tilde-fence]]",
    "~~~",
    "",
    "Inline ``[[inside-double-backtick]]`` and `[[inside-single-backtick]]`.",
    "",
    "~~~",
    "[[inside-unclosed-tilde-fence]]",
  ].join("\n");
  const raw = nodeMarkdown(["id: code-node", "owners: [agent]"], body.split("\n"));
  const result = parseWikiNode(makeInput(raw, "wiki/notes/code-node.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.wikilinks, []);

  assert.deepEqual(extractWikilinks("~~~\n[[hidden]]\n~~~\n[[visible]]"), ["visible"]);
  assert.deepEqual(extractWikilinks("``[[hidden]]`` and [[visible]]"), ["visible"]);
  // An unmatched backtick run cannot open a code span, so both links stay prose.
  assert.deepEqual(extractWikilinks("``[[hidden]]` and [[visible]]"), ["hidden", "visible"]);
  // A longer backtick run opens a span only closed by an equal-length run.
  assert.deepEqual(extractWikilinks("`` [[hidden]] `` [[visible]]"), ["visible"]);
});

test("an unclosed code fence hides wikilinks to the end of the document", () => {
  const raw = nodeMarkdown(["id: fence-node", "owners: [agent]"], [
    "# Fence",
    "",
    "Visible [[before-fence]].",
    "",
    "```text",
    "[[inside-unclosed-fence]]",
  ]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/fence-node.md"));
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.wikilinks, ["before-fence"]);
});

test("title falls back to id when the body has no H1 heading", () => {
  const raw = nodeMarkdown(["id: no-title", "owners: [agent]"], ["A plain paragraph."]);
  const result = parseWikiNode(makeInput(raw, "wiki/notes/no-title.md"));
  assert.ok(result.node !== null);
  assert.equal(result.node.title, "no-title");
});

test("title comes only from the leading H1; later headings cannot retitle prose-first bodies", () => {
  const raw = nodeMarkdown(
    ["id: prose-first", "owners: [agent]"],
    ["Intro prose before any heading.", "", "# Later Heading"],
  );
  const result = parseWikiNode(makeInput(raw, "wiki/notes/prose-first.md"));
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.node !== null);
  assert.equal(result.node.title, "prose-first");
  assert.equal(extractNodeTitle("Intro prose.\n\n# Later Heading"), null);
  assert.equal(extractNodeTitle("\n  \n# Leading Heading\n\nprose"), "Leading Heading");
});

test("parses CRLF node documents", () => {
  const raw = [
    "---",
    "id: crlf-node",
    "owners: [agent]",
    "---",
    "",
    "# CRLF Node",
    "",
    "Body line.",
  ].join("\r\n");
  const result = parseWikiNode(makeInput(raw, "wiki/notes/crlf-node.md"));
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.node !== null);
  assert.equal(result.node.title, "CRLF Node");
  assert.equal(result.node.body, "# CRLF Node\r\n\r\nBody line.");
  assert.equal(result.node.rawMarkdown, raw);
});

test("extractNodeTitle returns null when there is no H1", () => {
  assert.equal(extractNodeTitle(""), null);
  assert.equal(extractNodeTitle("\n\nplain text\n"), null);
  assert.equal(extractNodeTitle("\n\n# Trimmed Title  \n"), "Trimmed Title");
});

test("extractWikilinks dedupes in first-occurrence order", () => {
  assert.deepEqual(extractWikilinks("[[a]] [[b]] [[a]] [[c]]"), ["a", "b", "c"]);
});

test("computeContentSha256 matches the known sha256('abc') vector", () => {
  assert.equal(
    computeContentSha256("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("provenance hashes the raw document exactly and preserves refs", () => {
  const raw = nodeMarkdown(["id: provenance-node", "owners: [agent]"], ["# Provenance"]);
  const relativePath = "wiki/notes/provenance-node.md";
  const commitSha = "1111111111111111111111111111111111111111";
  const blobSha = "2222222222222222222222222222222222222222";
  const result = parseWikiNode(
    makeInput(raw, relativePath, {
      workspaceId: "wizos",
      vaultRole: "org-root",
      inherited: true,
      sourceRef: "refs/heads/main",
      commitSha,
      blobSha,
    }),
  );
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.node !== null);
  assert.deepEqual(result.node.provenance, {
    workspaceId: "wizos",
    vaultRole: "org-root",
    inherited: true,
    sourceRef: "refs/heads/main",
    commitSha,
    blobSha,
    contentSha256: computeContentSha256(raw),
    relativePath,
  });
});

test("dogfood: parses every live wiki/**/*.md node with zero diagnostics", (t) => {
  const repoRoot = findDogfoodRoot();
  if (repoRoot === null) {
    t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
    return;
  }
  const files = walkMarkdownFiles(path.join(repoRoot, "wiki"));
  assert.ok(files.length > 0, "expected at least one wiki node to dogfood");

  const seenIds = new Set<string>();
  for (const file of files) {
    const relativePath = path.relative(repoRoot, file).split(path.sep).join("/");
    const rawMarkdown = fs.readFileSync(file, "utf8");
    const result = parseWikiNode(makeInput(rawMarkdown, relativePath));

    assert.deepEqual(result.diagnostics, [], `${relativePath} produced diagnostics`);
    assert.ok(result.node !== null, `${relativePath} produced no node`);

    const node = result.node;
    assert.ok(!seenIds.has(node.id), `${relativePath} duplicates node id "${node.id}"`);
    seenIds.add(node.id);

    const expectedId = path.basename(file, ".md");
    assert.equal(node.id, expectedId, `${relativePath} id/filename parity`);
    assert.ok(node.title.length > 0, `${relativePath} has an empty title`);
  }
});

test("Sprint 3 (`WOS-33`): parses optional nav_title (<= 42 chars) and topic frontmatter and rejects invalid values", () => {
  const valid42 = "D006 · Markdown-backed WYSIWYG rich editor"; // exactly 42 chars
  assert.equal(valid42.length, 42);

  const validRaw = nodeMarkdown(
    [
      "id: D006-sample",
      "type: decision",
      "status: ratified-decision",
      `nav_title: "${valid42}"`,
      'topic: "DSH plugin & UI"',
      "owners: [john]",
    ],
    ["# D006: Full Verbose Decision Title", "", "Body text."],
  );
  const validResult = parseWikiNode(makeInput(validRaw, "wiki/decisions/D006-sample.md"));
  assert.deepEqual(validResult.diagnostics, []);
  assert.ok(validResult.node !== null);
  assert.equal(validResult.node.navTitle, valid42);
  assert.equal(validResult.node.topic, "DSH plugin & UI");

  // 43-char nav_title emits INVALID_NAV_TITLE and drops the invalid field
  const tooLongNav = "x".repeat(43);
  const overLimitResult = parseWikiNode(
    makeInput(
      nodeMarkdown(
        ["id: nav-over", "owners: [john]", `nav_title: "${tooLongNav}"`],
        ["# Heading"],
      ),
      "wiki/notes/nav-over.md",
    ),
  );
  assert.ok(overLimitResult.node !== null);
  assert.equal("navTitle" in overLimitResult.node, false);
  assert.deepEqual(diagnosticCodes(overLimitResult), ["INVALID_NAV_TITLE"]);
  assert.equal(overLimitResult.diagnostics[0]?.line, 4);

  // Empty or non-string nav_title and topic emit INVALID_NAV_TITLE / INVALID_TOPIC
  const malformedResult = parseWikiNode(
    makeInput(
      nodeMarkdown(
        ["id: nav-bad", "owners: [john]", 'nav_title: "   "', "topic: 42"],
        ["# Heading"],
      ),
      "wiki/notes/nav-bad.md",
    ),
  );
  assert.ok(malformedResult.node !== null);
  assert.equal("navTitle" in malformedResult.node, false);
  assert.equal("topic" in malformedResult.node, false);
  assert.deepEqual(diagnosticCodes(malformedResult), ["INVALID_NAV_TITLE", "INVALID_TOPIC"]);
});
