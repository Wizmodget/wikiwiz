/**
 * Atlas resilience / shell-compat suites (`WOS-6`): every host RPC failure degrades to a
 * role=alert banner while the root `data-wikiweb-view="atlas"` section keeps rendering the
 * selected node id (the DSH `main` slot must never blank).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AtlasView } from "@wikiwiz/ui/views/atlas";
import { WikiWizRpcClientError } from "../../../src/contracts/views.js";
import { mountTestComponent } from "../../helpers/vnode-harness.js";
import {
  makeAtlasProps,
  makeMockRpc,
  makeNodeGetResult,
  makeWikiNode,
  settle,
} from "./fixtures.js";

const SELECTED_NODE_ID = "D004-spine-first-left-sidebar-surface";

describe("Atlas resilience & shell compatibility", () => {
  it("maps UNIMPLEMENTED host errors to alerts without unmounting the view", async () => {
    const unimplemented = () =>
      new WikiWizRpcClientError(
        { code: "UNIMPLEMENTED", message: "Awaiting host engine" },
        501,
      );
    const mock = makeMockRpc({
      listNodes: () => {
        throw unimplemented();
      },
      getNode: () => {
        throw unimplemented();
      },
    });

    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({ rpc: mock.rpc, selectedNodeId: SELECTED_NODE_ID }),
    );
    await settle(mounted);

    const catalogAlert = mounted.findByAttr("data-atlas-alert", "catalog");
    assert.ok(catalogAlert);
    assert.equal(catalogAlert.props.role, "alert");
    assert.match(mounted.textContent(catalogAlert), /offline/i);

    const readerAlert = mounted.findByAttr("data-atlas-alert", "reader");
    assert.ok(readerAlert);
    assert.equal(readerAlert.props.role, "alert");
    assert.match(mounted.textContent(readerAlert), /offline/i);

    const section = mounted.findByAttr("data-wikiweb-view", "atlas");
    assert.ok(section);
    assert.match(mounted.textContent(section), new RegExp(SELECTED_NODE_ID));

    mounted.unmount();
  });

  it("maps NOT_FOUND and generic thrown Errors to alerts while keeping the section", async () => {
    const notFoundMock = makeMockRpc({
      getNode: () => {
        throw new WikiWizRpcClientError(
          { code: "NOT_FOUND", message: "Node missing from canonical ref" },
          404,
        );
      },
    });
    const notFoundMounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({ rpc: notFoundMock.rpc, selectedNodeId: "missing-node" }),
    );
    await settle(notFoundMounted);
    const notFoundAlert = notFoundMounted.findByAttr("data-atlas-alert", "reader");
    assert.ok(notFoundAlert);
    assert.match(notFoundMounted.textContent(notFoundAlert), /not found/i);
    assert.match(
      notFoundMounted.textContent(
        notFoundMounted.findByAttr("data-wikiweb-view", "atlas"),
      ),
      /missing-node/,
    );
    notFoundMounted.unmount();

    const throwingMock = makeMockRpc({
      listNodes: () => {
        throw new Error("Unexpected method: nodes.list");
      },
      getNode: () => {
        throw new Error("Unexpected method: nodes.get");
      },
    });
    const throwingMounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({ rpc: throwingMock.rpc, selectedNodeId: SELECTED_NODE_ID }),
    );
    await settle(throwingMounted);

    const catalogAlert = throwingMounted.findByAttr("data-atlas-alert", "catalog");
    assert.ok(catalogAlert);
    assert.match(
      throwingMounted.textContent(catalogAlert),
      /Unexpected method: nodes\.list/,
    );

    const section = throwingMounted.findByAttr("data-wikiweb-view", "atlas");
    assert.ok(section);
    assert.match(throwingMounted.textContent(section), new RegExp(SELECTED_NODE_ID));
    throwingMounted.unmount();
  });

  it("maps save CONFLICT / GOVERNANCE_VIOLATION / VALIDATION_ERROR to role=alert banners", async () => {
    const cases: ReadonlyArray<{ code: "CONFLICT" | "GOVERNANCE_VIOLATION" | "VALIDATION_ERROR"; pattern: RegExp }> = [
      { code: "CONFLICT", pattern: /changed since you opened it/i },
      { code: "GOVERNANCE_VIOLATION", pattern: /project review rules/i },
      { code: "VALIDATION_ERROR", pattern: /check the entered details/i },
    ];

    for (const testCase of cases) {
      const node = makeWikiNode({ id: "note-atlas", status: "exploratory" });
      const mock = makeMockRpc({
        getNode: () => makeNodeGetResult({ node, digest: null }),
        saveAtlasNode: () => {
          throw new WikiWizRpcClientError(
            { code: testCase.code, message: `${testCase.code} from host` },
            409,
          );
        },
      });
      const mounted = mountTestComponent(
        AtlasView,
        makeAtlasProps({ rpc: mock.rpc, selectedNodeId: node.id }),
      );
      await settle(mounted);

      const editButton = mounted.findByAttr("data-atlas-action", "edit-node");
      assert.ok(editButton);
      editButton.props.onClick();

      const saveButton = mounted.findByAttr("data-atlas-save", "default");
      assert.ok(saveButton);
      saveButton.props.onClick();
      await settle(mounted);

      const alert = mounted.findByAttr("data-atlas-alert", "save");
      assert.ok(alert, `expected a save alert for ${testCase.code}`);
      assert.equal(alert.props.role, "alert");
      assert.match(mounted.textContent(alert), testCase.pattern);

      // The editor and the atlas section stay mounted after the failure.
      assert.ok(mounted.findByAttr("data-atlas-editor", "true"));
      assert.ok(mounted.findByAttr("data-wikiweb-view", "atlas"));
      mounted.unmount();
    }
  });

  it("blocks save with a validation alert when required fields are missing", async () => {
    const node = makeWikiNode({ id: "note-atlas", status: "exploratory" });
    const mock = makeMockRpc({
      getNode: () => makeNodeGetResult({ node, digest: null }),
      saveAtlasNode: () => {
        throw new Error("save must not be dispatched");
      },
    });
    const mounted = mountTestComponent(
      AtlasView,
      makeAtlasProps({ rpc: mock.rpc, selectedNodeId: node.id }),
    );
    await settle(mounted);
    mounted.findByAttr("data-atlas-action", "edit-node")!.props.onClick();

    mounted
      .findByAttr("data-atlas-editor-field", "nodeId")!
      .props.onChange({ currentTarget: { value: "   " } });
    mounted
      .findByAttr("data-atlas-save", "default")!
      .props.onClick();
    await settle(mounted);

    assert.equal(mock.calls.saveAtlasNode.length, 0);
    const alert = mounted.findByAttr("data-atlas-alert", "save");
    assert.ok(alert);
    assert.match(mounted.textContent(alert), /document id is required/i);

    mounted.unmount();
  });
});
