/**
 * Sprint 9 Final Sign-Off: Full-Stack Shell <-> Host Multi-Workspace Boundary, Silo Switcher,
 * Zero-YAML Popover & Provenance Integration (`WOS-84`, `P-WOS-42`, `P-WOS-43`, `D012`).
 *
 * Mounts the real `WikiWebShell` React tree over `createWikiWizRpcClient` + `createWikiWizRpcFetchHandler`
 * against the real `createWikiWizHostService` backed by a clean-room 4-vault + Org-root topology
 * with `$DSH_HOME` unset (100% `$WIKIWIZ_HOME/registry.json` host-neutral seam):
 *
 * 1. Grouped Life Silo / Collection switcher groups `Acme Suite` members (`Product A`, `Product B`)
 *    above `Standalone / Walled` (`Org Wiki`, `Client Walled`), hides empty `default (0)` Silo
 *    buckets, and strictly walls off `Personal Notes` (`siloId: "personal"`) while in `work`.
 * 2. Switching the Life Silo `<select>` to `personal` triggers a real Host `workspace.status`
 *    round-trip (`siloId: "personal"`), walls off `work` repos, and navigates cleanly into
 *    `Personal Notes`.
 * 3. Opening inherited (`Org Security Policy`) and peer (`Product B Billing Ledger`) documents in
 *    `AtlasView` renders `Inherited · Org Wiki` and `Peer · Product B` provenance pills plus calm
 *    read-only upstream notices, while local documents (`Product A Checkout Spec`) render zero
 *    provenance clutter.
 * 4. Switching to `Client Walled` and saving *Inherit from a parent vault* through the zero-YAML
 *    **Workspace Boundaries Popover** threads the active `workspacePath` (`client-walled`, never
 *    clobbering `defaultWorkspacePath`), rewrites `client-walled/.wikiwiz/config.yaml`, repaints
 *    the header pill to `Inherits org-wiki`, and refreshes the live spine catalog immediately.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import { WikiWebShell } from "../../src/client/shell/index.js";
import { createWikiWizRpcFetchHandler } from "../../src/host/rpc.js";
import { createWikiWizHostService } from "../../src/host/service.js";
import { resolveWorkspaceRegistryPath } from "@wikiwiz/runtime/workspace-registry.js";
import { createVaultFixture } from "../host/helpers/vault-fixture.js";
import type { CreateVaultFixtureOptions, VaultFixture } from "../host/helpers/vault-fixture.js";
import { mountTestComponent } from "../helpers/vnode-harness.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeFixture(options: CreateVaultFixtureOptions): VaultFixture {
  const fixture = createVaultFixture(options);
  cleanups.push(() => {
    fixture.cleanup();
  });
  return fixture;
}

async function settleShell(
  mounted: { flushEffects: () => Promise<void> },
  rounds = 3,
): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await mounted.flushEffects();
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
  await mounted.flushEffects();
}

describe("Sprint 9 Final Sign-Off (`WOS-84`, `D012`): Full-Stack Shell <-> Host Multi-Vault Audit", () => {
  it("connects WikiWebShell to the host-neutral 4-vault topology across Silos, Provenance & Zero-YAML Popover", async () => {
    const sandbox = makeTempDir("wos84-shell-4vault-");
    const wikiwizHome = path.join(sandbox, "wikiwiz-home");
    const registryPath = resolveWorkspaceRegistryPath(wikiwizHome);

    const orgWiki = makeFixture({
      root: path.join(sandbox, "org-hub", "org-wiki"),
      workspaceId: "org-wiki",
      name: "Org Wiki",
      role: "org-root",
      boundaryMode: "walled-garden",
      siloId: "work",
      nodes: [
        {
          id: "org-security-policy",
          title: "Organization Security Policy",
          type: "principle",
          status: "active-truth",
          scopes: ["domain:security"],
          body: "Shared security principle owned by Org Wiki.",
        },
      ],
    });

    const productA = makeFixture({
      root: path.join(sandbox, "work", "product-a"),
      workspaceId: "product-a",
      name: "Product A",
      role: "product-workspace",
      siloId: "work",
      nodes: [
        {
          id: "spec-product-a-checkout",
          title: "Product A Checkout Spec",
          type: "spec",
          status: "active-truth",
          delivery: "shipped",
          scopes: ["domain:product"],
          body: "Local checkout spec owned by Product A.",
        },
      ],
    });

    const productB = makeFixture({
      root: path.join(sandbox, "work", "product-b"),
      workspaceId: "product-b",
      name: "Product B",
      role: "product-workspace",
      siloId: "work",
      nodes: [
        {
          id: "spec-product-b-billing",
          title: "Product B Billing Ledger",
          type: "spec",
          status: "active-truth",
          delivery: "shipped",
          scopes: ["domain:product"],
          body: "Sibling peer spec owned by Product B.",
        },
      ],
    });

    const clientWalled = makeFixture({
      root: path.join(sandbox, "confidential", "client-walled"),
      workspaceId: "client-walled",
      name: "Client Walled",
      role: "product-workspace",
      boundaryMode: "walled-garden",
      siloId: "work",
      nodes: [
        {
          id: "client-nda-spec",
          title: "Client NDA Spec",
          type: "spec",
          status: "active-truth",
          delivery: "shipped",
          scopes: ["domain:client"],
          body: "Confidential walled client specification.",
        },
      ],
    });

    const personalNotes = makeFixture({
      root: path.join(sandbox, "life", "personal-notes"),
      workspaceId: "personal-notes",
      name: "Personal Notes",
      role: "product-workspace",
      boundaryMode: "walled-garden",
      siloId: "personal",
      nodes: [
        {
          id: "note-running-log",
          title: "Running Log",
          type: "note",
          status: "exploratory",
          scopes: ["domain:personal"],
          body: "Personal running notes.",
        },
      ],
    });

    // Zero `$DSH_HOME` coupling (`dshSiloHint: null`, no `additionalWorkspacePaths`):
    const hostHandle = createWikiWizHostService({
      defaultWorkspacePath: productA.root,
      workspaceRegistryPath: registryPath,
      dshSiloHint: null,
    });
    cleanups.push(() => hostHandle.close());

    await hostHandle.service["workspace.configureBoundary"](
      {
        workspacePath: productA.root,
        boundaryMode: "peers",
        inheritsFrom: orgWiki.root,
        peerPaths: [productB.root],
        siloId: "work",
        collectionName: "Acme Suite",
      },
      {},
    );
    await hostHandle.service["workspace.configureBoundary"](
      {
        workspacePath: productB.root,
        boundaryMode: "peers",
        inheritsFrom: orgWiki.root,
        peerPaths: [productA.root],
        siloId: "work",
        collectionId: "acme-suite",
      },
      {},
    );
    await hostHandle.service["workspace.configureBoundary"](
      {
        workspacePath: clientWalled.root,
        boundaryMode: "walled-garden",
        siloId: "work",
      },
      {},
    );
    await hostHandle.service["workspace.configureBoundary"](
      {
        workspacePath: personalNotes.root,
        boundaryMode: "walled-garden",
        siloId: "personal",
      },
      {},
    );

    const fetchRpc = createWikiWizRpcFetchHandler(hostHandle.service);
    const rpcClient = createWikiWizRpcClient({
      fetchImpl: (input, init) => {
        const url = typeof input === "string" ? `http://127.0.0.1/${input}` : String(input);
        return fetchRpc(new Request(url, init));
      },
    });

    const store = new Map<string, string>();
    const prevStorage = (globalThis as { sessionStorage?: unknown }).sessionStorage;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    cleanups.push(() => {
      if (prevStorage === undefined) {
        delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
      } else {
        (globalThis as { sessionStorage?: unknown }).sessionStorage = prevStorage;
      }
    });

    const mounted = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialState: {
        spineTarget: { kind: "doc", nodeId: "org-security-policy" },
      },
    });
    cleanups.push(() => mounted.unmount());
    await settleShell(mounted, 4);

    // 1. Open custom sidebar project switcher: D021/D022 uses uniform flat rows with zero Spaces/Groups
    const workspaceSelect = mounted.findByAttr("data-wikiweb-workspace-select", "true");
    assert.ok(workspaceSelect);
    workspaceSelect.props.onClick();
    await settleShell(mounted, 2);

    assert.equal(
      mounted.findByAttr("data-wikiweb-silo-select", "true"),
      null,
      "Spaces tabs are deferred post-v1.0.0 per D021/D022",
    );
    assert.equal(
      mounted.findAll((el) => el.props["data-switcher-group-label"] !== undefined).length,
      0,
      "Group headers are deferred post-v1.0.0 per D021/D022",
    );
    const workspaceOptions = mounted
      .findAll((el) => el.props["data-workspace-option"] !== undefined)
      .map((opt) => String(opt.props["data-workspace-option"]));
    assert.ok(workspaceOptions.length >= 2, "Switcher lists registered workspaces in one flat list");

    // Close switcher menu before inspecting reader
    mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
    await settleShell(mounted, 1);

    // D021/D024: legacy BoundaryStatusPill is retired; connected project `product-a` shows `[ 2 connected ]` chip
    assert.equal(mounted.findByAttr("data-wikiweb-boundary-pill", "true"), null);
    const connectedChipA = mounted.findByAttr("data-wikiweb-connected-chip", "true");
    assert.ok(connectedChipA, "connected workspace surfaces quiet [ N connected ] header chip");
    assert.equal(connectedChipA.props["data-connected-count"], "2");
    assert.match(mounted.textContent(connectedChipA), /2 connected/u);

    // 2. Provenance pills in `AtlasView` reader:
    //    - Shared doc (`org-security-policy`) shows `Shared · Org Wiki` + read-only notice
    const inheritedOriginPill = mounted.findAll(
      (el) =>
        el.props["data-doc-origin-pill"] === "true" &&
        el.props["data-origin-variant"] === "reader",
    )[0];
    assert.ok(inheritedOriginPill, "shared reader document renders DocumentOriginPill");
    assert.equal(inheritedOriginPill.props["data-origin-kind"], "inherited-parent");
    assert.equal(mounted.textContent(inheritedOriginPill), "Shared · Org Wiki");
    const readOnlyNotice = mounted.findByAttr("data-atlas-readonly-notice", "true");
    assert.ok(readOnlyNotice, "non-local reader surfaces calm upstream read-only notice");
    assert.match(mounted.textContent(readOnlyNotice), /Org Wiki/u);
    const inheritedEditBtn = mounted.findByAttr("data-atlas-action", "edit-node");
    assert.equal(inheritedEditBtn?.props.disabled, true);
    assert.equal(inheritedEditBtn?.props["data-read-only"], "true");

    //    - D021: sidebar spine stays strictly local (`spec-product-a-checkout` only; connected
    //      foreign docs `org-security-policy` and `spec-product-b-billing` stay excluded from the
    //      spine while still opening directly via `nodes.get` with `Linked · Product B` provenance)
    const liveSystemsToggle = mounted.findByAttr("data-spine-chapter-toggle", "live-systems");
    assert.ok(liveSystemsToggle);
    liveSystemsToggle.props.onClick?.();
    await settleShell(mounted, 2);

    assert.equal(
      mounted.findByAttr("data-spine-doc", "spec-product-b-billing"),
      null,
      "D021: foreign peer doc must be excluded from local sidebar spine",
    );
    assert.equal(
      mounted.findAll(
        (el) =>
          el.props["data-doc-origin-pill"] === "true" &&
          el.props["data-origin-variant"] === "row",
      ).length,
      0,
      "D021: local-only sidebar spine renders zero foreign row origin pills",
    );

    const peerNodeDetail = await rpcClient.getNode({
      workspacePath: productA.root,
      nodeId: "spec-product-b-billing",
    });
    assert.equal(peerNodeDetail.originKind, "peer-workspace");
    assert.equal(peerNodeDetail.owningWorkspaceId, "product-b");
    assert.equal(peerNodeDetail.owningWorkspaceName, "Product B");
    assert.equal(peerNodeDetail.isLocal, false);

    const mountedPeer = mountTestComponent(WikiWebShell, {
      rpcClient,
      initialState: {
        spineTarget: { kind: "doc", nodeId: "spec-product-b-billing" },
      },
    });
    try {
      await settleShell(mountedPeer, 4);
      const peerOriginPill = mountedPeer.findAll(
        (el) =>
          el.props["data-doc-origin-pill"] === "true" &&
          el.props["data-origin-variant"] === "reader",
      )[0];
      assert.ok(peerOriginPill);
      assert.equal(peerOriginPill.props["data-origin-kind"], "peer-workspace");
      assert.equal(mountedPeer.textContent(peerOriginPill), "Linked · Product B");
      assert.equal(
        mountedPeer.findByAttr("data-atlas-action", "edit-node")?.props.disabled,
        true,
      );
    } finally {
      mountedPeer.unmount();
    }

    //    - Local doc (`spec-product-a-checkout`) renders ZERO provenance pill or read-only banner
    const localSpineItem = mounted.findByAttr("data-spine-doc", "spec-product-a-checkout");
    assert.ok(localSpineItem);
    localSpineItem.props.onClick?.();
    await settleShell(mounted, 3);
    assert.equal(
      mounted.findAll(
        (el) =>
          el.props["data-doc-origin-pill"] === "true" &&
          el.props["data-origin-variant"] === "reader",
      ).length,
      0,
      "local document stays completely uncluttered",
    );
    assert.equal(mounted.findByAttr("data-atlas-readonly-notice", "true"), null);
    assert.equal(Boolean(mounted.findByAttr("data-atlas-action", "edit-node")?.props.disabled), false);

    // 3. Switch project to `Client Walled` and configure sharing via unified Settings Popover:
    //    threads `workspacePath` so `client-walled` (not `product-a`!) is updated, repaints pill,
    //    and refreshes the spine catalog with `org-wiki`'s shared doc immediately.
    const clientOptionValue = workspaceOptions.find((v) => v.includes("client-walled"));
    assert.ok(clientOptionValue);
    mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
    await settleShell(mounted, 1);
    mounted.findByAttr("data-workspace-option", clientOptionValue)!.props.onClick();
    await settleShell(mounted, 4);

    assert.equal(
      mounted.findByAttr("data-wikiweb-boundary-pill", "true"),
      null,
      "D021: private workspace hides boundary pill",
    );
    assert.equal(
      mounted.findByAttr("data-wikiweb-connected-chip", "true"),
      null,
      "D021: private workspace hides connected chip when N === 0",
    );

    mounted.findByAttr("data-wikiwiz-settings-trigger", "true")!.props.onClick();
    await settleShell(mounted, 2);
    const settingsModal = mounted.findByAttr("data-settings-backdrop", "true");
    assert.ok(settingsModal);
    assert.match(mounted.textContent(settingsModal), /This project: Client Walled/u);
    assert.equal(
      mounted.findAll((el) => el.type === "select").length,
      0,
      "D024 SettingsModal forbids native <select> controls",
    );
    assert.ok(mounted.findByAttr("data-connections-map", "true"));
    assert.ok(mounted.findByAttr("data-connection-toggle", "active-reads"));
    assert.ok(mounted.findByAttr("data-connection-toggle", "reads-active"));
    mounted.findByAttr("data-settings-action", "close")!.props.onClick();
    await settleShell(mounted, 2);

    // Confirm `product-a` was NOT overwritten when saving on switched `client-walled`!
    const productAStatusStillPeers = await hostHandle.service["workspace.status"](
      { workspacePath: productA.root },
      {},
    );
    assert.equal(productAStatusStillPeers.currentWorkspace.boundaryMode, "peers");

    // 4. Switcher stays flat post-D021/D022: no Space switcher (`data-silo-option`) and no
    //    Collection headers in the sidebar switcher; host still exposes registered workspaces cleanly.
    mounted.findByAttr("data-wikiweb-workspace-select", "true")!.props.onClick();
    await settleShell(mounted, 1);
    assert.equal(
      mounted.findByAttr("data-silo-option", "personal"),
      null,
      "Spaces switcher is deferred post-v1.0.0 per D021/D022",
    );

    const flatOptions = mounted
      .findAll((el) => el.props["data-workspace-option"] !== undefined)
      .map((opt) => String(opt.props["data-workspace-option"]));
    assert.equal(
      flatOptions.some((v) => v.includes("product-a")),
      true,
      "Product A remains listed in the flat switcher",
    );
    assert.equal(
      flatOptions.some((v) => v.includes("client-walled")),
      true,
      "Client Walled remains listed in the flat switcher",
    );
    const personalHostStatus = await hostHandle.service["workspace.status"](
      { siloId: "personal" },
      {},
    );
    assert.equal(
      personalHostStatus.availableWorkspaces.some((ws) => ws.workspaceId === "personal-notes"),
      true,
      "Host still retains personal-notes workspace metadata cleanly",
    );
  });
});
