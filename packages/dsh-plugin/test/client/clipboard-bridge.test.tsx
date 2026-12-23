/**
 * DSH Client Shell Clipboard Bridge Tests (`WOS-212`).
 *
 * Verifies that `packages/dsh-plugin/src/client/shell/index.ts` wires `host.copyText` onto
 * `rpcClient.call("app.copyText", { text })` and registers `"app.copyText"` in
 * `DSH_SPRINT19_RPC_METHODS`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  APP_COPY_TEXT_METHOD,
  DSH_SPRINT19_RPC_METHODS,
} from "../../src/contracts/dsh-sdk.js";
import { WikiWebShell } from "../../src/client/shell/index.js";

describe("DSH client shell clipboard bridge (WOS-212)", () => {
  it("registers app.copyText in DSH_SPRINT19_RPC_METHODS", () => {
    assert.equal(APP_COPY_TEXT_METHOD, "app.copyText");
    assert.equal(
      (DSH_SPRINT19_RPC_METHODS as readonly string[]).includes("app.copyText"),
      true,
    );
  });

  it("bridges host.copyText onto rpcClient.call('app.copyText', { text }) by default", async () => {
    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    const fakeRpc = {
      async call(method: string, params: unknown) {
        rpcCalls.push({ method, params });
        return { copied: true, method: "pbcopy" };
      },
    };

    // Invoke DSH wrapper shell directly with a lightweight React dispatcher shim so useMemo runs
    // deterministically and we can inspect the exact `host` adapter passed to PortableWikiWebShell.
    const React = await import("react");
    assert.equal(typeof WikiWebShell, "function");
    assert.equal(typeof React.createElement, "function");
    const internals =
      (React as unknown as Record<string, Record<string, unknown>>)[
        "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE"
      ] ??
      (React as unknown as Record<string, Record<string, unknown>>)[
        "__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED"
      ];
    const dispatcherKey = internals && "H" in internals ? "H" : "ReactCurrentDispatcher";
    const prevDispatcher = internals ? internals[dispatcherKey] : undefined;
    const mockDispatcher = {
      useMemo<T>(factory: () => T): T {
        return factory();
      },
    };
    if (internals) {
      if (dispatcherKey === "H") {
        internals.H = mockDispatcher;
      } else {
        (internals[dispatcherKey] as { current: unknown }).current = mockDispatcher;
      }
    }
    try {
      const element = WikiWebShell({
        rpcClient: fakeRpc as never,
      });
      const host = (element.props as { readonly host?: { copyText?: (text: string) => Promise<boolean> } }).host;
      assert.ok(host, "DSH WikiWebShell must pass a merged host adapter");
      assert.equal(typeof host.copyText, "function", "DSH host adapter must define copyText");

      const copied = await host.copyText!("npm install -g wikiwiz");
      assert.equal(copied, true);
      assert.deepEqual(rpcCalls, [
        { method: "app.copyText", params: { text: "npm install -g wikiwiz" } },
      ]);

      // Empty text returns false without issuing an RPC call.
      const emptyCopied = await host.copyText!("");
      assert.equal(emptyCopied, false);
      assert.equal(rpcCalls.length, 1);

      // Explicit host.copyText override is preserved.
      const customCalls: string[] = [];
      const customEl = WikiWebShell({
        rpcClient: fakeRpc as never,
        host: {
          copyText: async (text: string) => {
            customCalls.push(text);
            return true;
          },
        },
      });
      const customHost = (
        customEl.props as { readonly host?: { copyText?: (text: string) => Promise<boolean> } }
      ).host;
      assert.equal(await customHost?.copyText?.("custom-text"), true);
      assert.deepEqual(customCalls, ["custom-text"]);
      assert.equal(rpcCalls.length, 1);
    } finally {
      if (internals) {
        if (dispatcherKey === "H") {
          internals.H = prevDispatcher;
        } else {
          (internals[dispatcherKey] as { current: unknown }).current = prevDispatcher;
        }
      }
    }
  });
});
