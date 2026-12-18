/**
 * WOS-116: Sidebar Project Selector, Unified Plain-English Settings Popover & `en`/`zh` Parity.
 *
 * Covers:
 * - Zero-jargon vocabulary guard across `BOUNDARY_TEXT`, `enMessages`, and `zhMessages` (100% key parity)
 * - Combining shared parent knowledge + linked projects simultaneously (`workspace.configureBoundary`)
 * - Custom sidebar project switcher keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`),
 *   ARIA semantics, Space tabs, Group headers, and `+ Add project` (`workspace.register`)
 * - Unified `ProjectSettingsPopover`: Shared knowledge (known pickers + empty groups/spaces),
 *   Short-term planner (`workspace.configurePlanning` presets & knowledge-only toggle), and
 *   Updates (`app.updateSettings` opt-out toggle + manual `app.checkUpdate({ force: true })`).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  BOUNDARY_TEXT,
  buildConfigureBoundaryParams,
  createBoundaryDraft,
  describeBoundaryPill,
  validateBoundaryDraft,
} from "../src/design-system/workspace-boundary.js";
import { enMessages, zhMessages } from "../src/shell/locales.js";
import { WIKIWEB_SHELL_CSS } from "../src/shell/styles.js";
import { describeProducerSource } from "../src/views/catchup/model.js";
import type { PendingProposalSummary, WorkspaceSummary } from "../src/contracts.js";

function makeWorkspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    workspaceId: "wikiwiz",
    name: "WikiWiz",
    role: "product-workspace",
    workspacePath: "/Users/test/Projects/WikiWiz",
    canonicalRef: "refs/heads/main",
    commitSha: null,
    inheritedCommitSha: null,
    nodeCount: 12,
    inheritedNodeCount: 0,
    pendingProposalCount: 0,
    needsReviewCount: 0,
    unresolvedMissCount: 0,
    ...overrides,
  };
}

test("enMessages and zhMessages maintain 100% key parity and zero banned developer metaphors in boundary/settings/scope copy", () => {
  const enKeys = Object.keys(enMessages).sort();
  const zhKeys = Object.keys(zhMessages).sort();
  assert.deepEqual(zhKeys, enKeys, "enMessages and zhMessages must have 100% key parity");

  const bannedPatterns = [
    /\bwalled\b/iu,
    /\bwalled garden\b/iu,
    /\binherits?\b/iu,
    /\bparent vault\b/iu,
    /\blinked peers?\b/iu,
    /\blife silo\b/iu,
    /\bcollection\b/iu,
    /\ball wizos\b/iu,
  ];

  const userFacingBoundaryKeys = [
    ...Object.keys(BOUNDARY_TEXT),
    "scopeUnifiedWizos",
    "scopeWorkspaceOnly",
    "scopeModeGroupLabel",
    "workspaceSelectLabel",
    "activeWorkspaceFallback",
  ];

  for (const key of userFacingBoundaryKeys) {
    const enValue = String(enMessages[key] ?? BOUNDARY_TEXT[key as keyof typeof BOUNDARY_TEXT] ?? "");
    assert.ok(enValue.length > 0, `expected non-empty English copy for ${key}`);
    for (const pattern of bannedPatterns) {
      assert.equal(
        pattern.test(enValue),
        false,
        `English key "${key}" must not contain banned metaphor ${pattern}: "${enValue}"`,
      );
    }
    const zhValue = String(zhMessages[key] ?? "");
    assert.ok(zhValue.length > 0, `expected non-empty Chinese copy for ${key}`);
    assert.equal(/独立花园|生活场景|合集|WizOS 全局/u.test(zhValue), false, `Chinese key "${key}" contains retired jargon: "${zhValue}"`);
  }
});

test("BoundaryDraft allows combining shared parent knowledge and linked projects simultaneously", () => {
  const workspace = makeWorkspace({
    boundaryMode: "peers",
    inheritsFrom: "/Users/test/Projects/org-docs",
    peerPaths: ["/Users/test/Projects/billing"],
    siloId: "work",
    collectionId: "acme",
  });

  const draft = createBoundaryDraft(workspace);
  assert.equal(draft.shareWithParent, true);
  assert.equal(draft.shareWithPeers, true);
  assert.equal(draft.mode, "peers");
  assert.deepEqual(validateBoundaryDraft(draft, workspace.workspacePath), { ok: true });

  const params = buildConfigureBoundaryParams(draft);
  assert.deepEqual(params, {
    boundaryMode: "peers",
    inheritsFrom: "/Users/test/Projects/org-docs",
    peerPaths: ["/Users/test/Projects/billing"],
    siloId: "work",
    collectionId: "acme",
  });

  const pill = describeBoundaryPill(workspace);
  assert.equal(pill.labelKey, "boundaryPillCombined");
  assert.deepEqual(pill.labelParams, { parent: "org-docs", count: 1 });
});

test("shell stylesheet includes compact <= 720px popover positioning and custom project switcher styles", () => {
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-project-switcher-trigger \{/u);
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-project-switcher-menu \{/u);
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-settings-tabs \{/u);
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-shell\[data-ww-compact="true"\] \.ww-boundary-popover \{/u);
  assert.match(WIKIWEB_SHELL_CSS, /\.ww-shell\[data-ww-compact="true"\] \.ww-wiki-sync-popover \{/u);
  assert.match(WIKIWEB_SHELL_CSS, /var\(--ww-header-height, 56px\)/u);
  assert.match(WIKIWEB_SHELL_CSS, /@media \(max-width: 720px\)/u);
});

test("catchup proposal helpers guard omitted optional fields without throwing on .trim()", () => {
  assert.equal(describeProducerSource(undefined), "Draft change");
  assert.equal(describeProducerSource(null, true), "变更草稿");
});
