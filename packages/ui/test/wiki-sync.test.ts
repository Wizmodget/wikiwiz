/**
 * Calm uncommitted-`wiki/` sync presentation helpers (`D015`, `WOS-101`).
 *
 * The pill must stay hidden at `0` files, count ratified/edited docs separately from exploratory
 * notes, and hand `workspace.commitWiki` exactly the snapshot the reader reviewed.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { UncommittedWikiFile } from "../src/contracts.js";
import {
  EMPTY_WIKI_SYNC_SUMMARY,
  isWikiSyncPillVisible,
  previewWikiSyncFiles,
  selectWikiSyncCommitPaths,
  selectWikiSyncVisibleFiles,
  summarizeUncommittedWikiFiles,
} from "../src/shell/wiki-sync.js";

function file(
  relativePath: string,
  category: UncommittedWikiFile["category"],
): UncommittedWikiFile {
  return {
    relativePath,
    gitStatus: category === "exploratory-note" ? "??" : " M",
    category,
    nodeId: null,
    nodeType: null,
    epistemicStatus: null,
  };
}

const FILES: readonly UncommittedWikiFile[] = [
  file("wiki/decisions/D015.md", "ratified-or-edited"),
  file("wiki/spec-context.md", "ratified-or-edited"),
  file("wiki/notes/idea.md", "exploratory-note"),
];

test("counts ratified and exploratory changes separately", () => {
  assert.deepEqual(summarizeUncommittedWikiFiles(FILES), {
    total: 3,
    ratified: 2,
    exploratory: 1,
  });
});

test("treats missing categories as ratified so a canonical edit can never hide", () => {
  const partial = [
    { relativePath: "wiki/unknown.md", gitStatus: " M" },
  ] as unknown as readonly UncommittedWikiFile[];
  assert.deepEqual(summarizeUncommittedWikiFiles(partial), {
    total: 1,
    ratified: 1,
    exploratory: 0,
  });
});

test("the pill is hidden at zero files and shown above zero", () => {
  assert.deepEqual(summarizeUncommittedWikiFiles([]), EMPTY_WIKI_SYNC_SUMMARY);
  assert.equal(isWikiSyncPillVisible(EMPTY_WIKI_SYNC_SUMMARY), false);
  assert.equal(isWikiSyncPillVisible(summarizeUncommittedWikiFiles(FILES)), true);
  assert.equal(isWikiSyncPillVisible(summarizeUncommittedWikiFiles(undefined)), false);
});

test("the exploratory toggle filters visible files and commit paths together", () => {
  assert.deepEqual(
    selectWikiSyncVisibleFiles(FILES, true).map((entry) => entry.relativePath),
    ["wiki/decisions/D015.md", "wiki/spec-context.md", "wiki/notes/idea.md"],
  );
  assert.deepEqual(selectWikiSyncCommitPaths(FILES, false), [
    "wiki/decisions/D015.md",
    "wiki/spec-context.md",
  ]);
  assert.deepEqual(selectWikiSyncCommitPaths(FILES, true), [
    "wiki/decisions/D015.md",
    "wiki/spec-context.md",
    "wiki/notes/idea.md",
  ]);
});

test("the preview keeps the list bounded and reports a calm overflow count", () => {
  const many = Array.from({ length: 9 }, (_, index) =>
    file(`wiki/notes/note-${index}.md`, "exploratory-note"),
  );
  const preview = previewWikiSyncFiles(many, 6);
  assert.equal(preview.shown.length, 6);
  assert.equal(preview.overflowCount, 3);
  assert.deepEqual(previewWikiSyncFiles(FILES, 2).overflowCount, 1);
});
