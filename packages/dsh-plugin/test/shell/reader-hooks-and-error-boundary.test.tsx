/**
 * Regression Suite: `AtlasReaderPane` Rules-of-Hooks Stability, `vnode-harness` Hook Enforcement,
 * and `WikiWizErrorBoundary` Stage / `sessionStorage` Recovery.
 *
 * Guards against the exact bug class where clicking `"Existing-project onboarding"`
 * (`bet-brownfield-project-onboarding`) or switching documents transitioned `AtlasReaderPane`
 * from `loading` -> `ready` across an early `return`, invoking an extra `useMemo` hook that
 * crashed React to a blank screen and trapped `sessionStorage` until DSH restarted.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import React, { useMemo, useState } from "react";

import { createWikiWizRpcClient } from "../../src/client/shell/rpc-client.js";
import {
  readPersistedShellState,
  WIKIWEB_SHELL_STORAGE_KEY,
  writePersistedShellState,
} from "@wikiwiz/ui/shell/state-persistence.js";
import { WikiWizErrorBoundary } from "@wikiwiz/ui/shell/error-boundary.js";
import { WikiWebShell } from "../../src/client/shell/index.js";
import type { DshHostContext } from "../../src/contracts/dsh-sdk.js";
import { apply as applyHostPlugin } from "../../src/host/index.js";
import { mountTestComponent } from "../helpers/vnode-harness.js";

function createMemorySessionStorage(): Storage & { readonly store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function resolveRepoRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 10; i += 1) {
    if (fs.existsSync(path.join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error(`Could not find pnpm-workspace.yaml from ${startDir}`);
}

async function settleMountedTree(
  mounted: { flushEffects(): Promise<void> },
  predicate?: () => boolean,
  maxRounds = 40,
): Promise<void> {
  for (let i = 0; i < maxRounds; i += 1) {
    await mounted.flushEffects();
    if (predicate && predicate()) {
      await mounted.flushEffects();
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
  await mounted.flushEffects();
}

describe("Rules-of-Hooks enforcement, Existing-project onboarding reader transition, and ErrorBoundary recovery", () => {
  it("vnode-harness rejects components that call extra or fewer hooks across early returns", () => {
    function BrokenHookAfterEarlyReturn(props: { readonly loading: boolean }) {
      const [label] = useState("doc");
      if (props.loading) {
        return React.createElement("p", null, "Loading...");
      }
      const cleaned = useMemo(() => label.trim(), [label]);
      return React.createElement("article", null, cleaned);
    }

    const mounted = mountTestComponent(BrokenHookAfterEarlyReturn, { loading: true });
    assert.equal(mounted.textContent(), "Loading...");
    assert.throws(
      () => mounted.rerender({ loading: false }),
      /Rendered more hooks than during the previous render/,
    );
    mounted.unmount();

    const mountedReady = mountTestComponent(BrokenHookAfterEarlyReturn, { loading: false });
    assert.equal(mountedReady.textContent(), "doc");
    assert.throws(
      () => mountedReady.rerender({ loading: true }),
      /Rendered fewer hooks than expected/,
    );
    mountedReady.unmount();
  });

  it("opens 'Existing-project onboarding' (bet-brownfield-project-onboarding) and switches documents in the dogfooded repo without hook mismatches", async (t) => {
    const override = process.env.WIKIWIZ_DOGFOOD_ROOT?.trim();
    const detectedRoot = resolveRepoRoot(import.meta.dirname);
    const repoRoot =
      override && fs.existsSync(path.join(override, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(override, "wiki"))
        ? override
        : fs.existsSync(path.join(detectedRoot, ".wikiwiz", "config.yaml")) && fs.existsSync(path.join(detectedRoot, "wiki"))
          ? detectedRoot
          : null;
    if (repoRoot === null) {
      t.skip("private dogfood wiki not present (set WIKIWIZ_DOGFOOD_ROOT to run)");
      return;
    }
    let registeredFetch: ((request: Request) => Response | Promise<Response>) | null = null;
    const prevEnv = process.env.WIKIWIZ_WORKSPACE;
    process.env.WIKIWIZ_WORKSPACE = repoRoot;

    const ctx: DshHostContext = {
      tools: { register: () => () => {} },
      skills: { register: () => () => {}, registerProvider: () => () => {} },
      connection: {
        fetch: {
          register(route) {
            registeredFetch = route.fetch;
            return () => {
              registeredFetch = null;
            };
          },
        },
      },
      get: () => undefined,
      on: () => () => {},
    };

    const disposeHost = applyHostPlugin(ctx);
    if (prevEnv === undefined) {
      delete process.env.WIKIWIZ_WORKSPACE;
    } else {
      process.env.WIKIWIZ_WORKSPACE = prevEnv;
    }

    try {
      const rpcClient = createWikiWizRpcClient({
        fetchImpl: async (_input, init) => {
          assert.ok(registeredFetch !== null);
          return await registeredFetch(
            new Request("http://dsh.local/api/wikiwiz/rpc", {
              method: init?.method ?? "POST",
              headers: { "content-type": "application/json" },
              body: typeof init?.body === "string" ? init.body : "{}",
            }),
          );
        },
      });

      const mounted = mountTestComponent(WikiWebShell, {
        rpcClient,
        initialState: { workspacePath: repoRoot },
      });
      await settleMountedTree(
        mounted,
        () => mounted.findByAttr("data-spine-chapter-toggle", "future-direction") !== null,
      );

      // Expand "Future direction" to expose "Existing-project onboarding" (`bet-brownfield-project-onboarding`)
      mounted.findByAttr("data-spine-chapter-toggle", "future-direction")!.props.onClick();
      await settleMountedTree(
        mounted,
        () => mounted.findByAttr("data-spine-doc", "bet-brownfield-project-onboarding") !== null,
      );

      const onboardingRow = mounted.findByAttr(
        "data-spine-doc",
        "bet-brownfield-project-onboarding",
      );
      assert.ok(onboardingRow, "expected Existing-project onboarding row in Future direction");

      // Click into Existing-project onboarding (loading -> ready transition)
      onboardingRow.props.onClick();
      await settleMountedTree(
        mounted,
        () => mounted.findByAttr("data-atlas-node-title", "true") !== null,
      );

      assert.equal(
        mounted.findByAttr("data-wikiwiz-error-boundary", "stage"),
        null,
        "stage error boundary must not trip when opening Existing-project onboarding",
      );
      const articleHeading = mounted.findByAttr("data-atlas-node-title", "true");
      assert.ok(articleHeading, "expected rendered Atlas headline for Existing-project onboarding");
      assert.match(
        mounted.textContent(articleHeading),
        /Guided Onboarding for Existing Unstructured Project Folders/,
      );

      // Switch directly from ready doc A -> loading/ready doc B ("Vision & goals" in Foundations)
      const visionRow = mounted.findByAttr("data-spine-doc", "vision-wikiwiz");
      assert.ok(visionRow, "expected Vision & goals row in Foundations");
      visionRow.props.onClick();
      await settleMountedTree(
        mounted,
        () => {
          const titleNode = mounted.findByAttr("data-atlas-node-title", "true");
          return titleNode !== null && !mounted.textContent(titleNode).includes("Onboarding");
        },
      );

      assert.equal(mounted.findByAttr("data-wikiwiz-error-boundary", "stage"), null);
      assert.ok(mounted.findByAttr("data-atlas-node-title", "true") !== null);

      mounted.unmount();
    } finally {
      disposeHost();
    }
  });

  it("WikiWizErrorBoundary catches stage crashes, keeps the sidebar alive, and clears poisoned sessionStorage on Return to Home", async () => {
    const prevStorage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
    const fakeStorage = createMemorySessionStorage();
    (globalThis as { sessionStorage?: Storage }).sessionStorage = fakeStorage;

    try {
      // Simulate a poisoned sessionStorage pointing at a crashing custom component inside stage boundary
      writePersistedShellState(
        {
          ...readPersistedShellState(fakeStorage),
          canvasMode: "read",
          spineTarget: { kind: "doc", nodeId: "broken-doc" },
          activeView: "atlas",
          selectedNodeId: "broken-doc",
        },
        fakeStorage,
      );

      function StageCrashHarness(props: { readonly targetKey: string; readonly shouldThrow: boolean }) {
        const [activeKey, setActiveKey] = useState(props.targetKey);
        return React.createElement(
          "div",
          { "data-shell": "true" },
          React.createElement(
            "button",
            {
              type: "button",
              "data-nav-safe": "true",
              onClick: () => setActiveKey("safe-doc"),
            },
            "Safe doc",
          ),
          React.createElement(
            WikiWizErrorBoundary,
            {
              boundaryId: "stage",
              resetKey: activeKey,
              title: "Unable to display this view",
              description: "Select another document or return to Home.",
              returnHomeLabel: "Return to Home",
              retryLabel: "Try again",
              onReturnHome: () => {
                const persisted = readPersistedShellState(fakeStorage);
                writePersistedShellState(
                  {
                    ...persisted,
                    spineTarget: { kind: "primer" },
                    selectedNodeId: null,
                    activeView: "overview",
                  },
                  fakeStorage,
                );
                setActiveKey("primer");
              },
            },
            activeKey === "broken-doc" && props.shouldThrow
              ? React.createElement(() => {
                  throw new Error("Synthetic render failure");
                }, null)
              : React.createElement("article", { "data-healthy-stage": activeKey }, `Healthy:${activeKey}`),
          ),
        );
      }

      const mounted = mountTestComponent(StageCrashHarness, {
        targetKey: "broken-doc",
        shouldThrow: true,
      });

      // 1. Sidebar stays alive while stage shows calm recovery card (never a blank screen)
      assert.ok(mounted.findByAttr("data-nav-safe", "true") !== null);
      const alertBox = mounted.findByAttr("data-wikiwiz-error-boundary", "stage");
      assert.ok(alertBox, "expected recoverable error boundary alert");
      assert.match(mounted.textContent(alertBox), /Synthetic render failure/);

      // 2. Clicking Return to Home heals both the live view AND sessionStorage
      const returnHomeBtn = mounted.findByAttr("data-wikiwiz-error-action", "return-home")!;
      returnHomeBtn.props.onClick();

      assert.equal(mounted.findByAttr("data-wikiwiz-error-boundary", "stage"), null);
      assert.equal(
        mounted.textContent(mounted.findByAttr("data-healthy-stage", "primer")),
        "Healthy:primer",
      );
      const healedState = readPersistedShellState(fakeStorage);
      assert.deepEqual(healedState.spineTarget, { kind: "primer" });
      assert.equal(healedState.selectedNodeId, null);
      assert.ok(fakeStorage.getItem(WIKIWEB_SHELL_STORAGE_KEY) !== null);

      mounted.unmount();
    } finally {
      if (prevStorage === undefined) {
        delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
      } else {
        (globalThis as { sessionStorage?: Storage }).sessionStorage = prevStorage;
      }
    }
  });
});
