/**
 * Reader regression & `readNode` L1 alias suite (`WOS-39` — `reader.test.tsx`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AtlasReaderPane } from "@wikiwiz/ui/views/atlas";
import type { NodeGetParams, NodeGetResult } from "../../../src/contracts/rpc.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  makeDigest,
  makeMockRpc,
  makeNodeGetResult,
  makeWikiNode,
  settle,
} from "./fixtures.js";

describe("AtlasReaderPane L1 readNode alias & Escape dismissal (`WOS-39`)", () => {
  it("supports rpc.readNode({ nodeId, resolution: 'L1' }) fallback when target is absent from catalogIndex", async () => {
    const hostNode = makeWikiNode({
      id: "arch-dsh-plugin-contracts",
      title: "Architecture: DSH Plugin Contracts",
      type: "architecture",
      status: "active-truth",
      body: "# Architecture: DSH Plugin Contracts\n\n## Overview\n\nReferences [[D006-markdown-backed-wysiwyg-editor]] inline.\n",
    });
    const d006Node = makeWikiNode({
      id: "D006-markdown-backed-wysiwyg-editor",
      title: "D006: Markdown-Backed WYSIWYG Document Editor",
      type: "decision",
      status: "ratified-decision",
      body: "# D006: Markdown-Backed WYSIWYG Document Editor\n\nProvides visual editing with lossless CommonMark round-tripping.\n",
    });
    const d006Digest = makeDigest(d006Node, {
      l1Digest:
        "# D006: Markdown-Backed WYSIWYG Document Editor\n\nProvides visual editing with lossless CommonMark round-tripping.",
    });

    const readNodeCalls: NodeGetParams[] = [];
    const baseMock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node: hostNode }),
    });
    const rpcWithReadNode = Object.assign({}, baseMock.rpc, {
      readNode: async (params: NodeGetParams): Promise<NodeGetResult> => {
        readNodeCalls.push(params);
        return makeNodeGetResult({ node: d006Node, digest: d006Digest });
      },
    });

    const mounted = mountTestComponent(AtlasReaderPane, {
      rpc: rpcWithReadNode,
      scope: { mode: "unified-wizos", workspaceSummary: null },
      selectedNodeId: "arch-dsh-plugin-contracts",
      onSelectNode: () => {},
    });
    await settle(mounted);

    mounted
      .findByAttr("data-atlas-wikilink", "D006-markdown-backed-wysiwyg-editor")!
      .props.onClick();
    await settle(mounted);

    assert.equal(readNodeCalls.length, 1);
    assert.deepEqual(readNodeCalls[0], {
      nodeId: "D006-markdown-backed-wysiwyg-editor",
      resolution: "L1",
      scopeMode: "unified-wizos",
    });
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-peek-title", "true")),
      "D006: Markdown-Backed WYSIWYG Document Editor",
    );
    assert.equal(
      mounted.textContent(mounted.findByAttr("data-atlas-peek-thesis", "true")),
      "Provides visual editing with lossless CommonMark round-tripping.",
    );

    mounted.unmount();
  });
});
