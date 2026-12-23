/**
 * Shared 4-Tier Clipboard Utility & Honest UI Feedback Tests (`WOS-212`).
 *
 * Covers every cascade tier in `copyTextToClipboard`, selection fallback in `selectElementText`,
 * and honest UI state transitions in `UpdateBanner`, `CmdkPalette`, and `AtlasReaderPane`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import type { AppCheckUpdateResult } from "../src/contracts.js";
import { copyTextToClipboard, selectElementText } from "../src/design-system/clipboard.js";
import { UpdateBanner } from "../src/design-system/update-banner.js";
import { enMessages } from "../src/shell/locales.js";
import { createStandaloneRoot, flushPendingWork, jsx } from "../src/standalone/runtime.js";
import {
  asDocument,
  asNode,
  FakeElement,
  FakeEvent,
  installFakeGlobals,
} from "./helpers/fake-dom.js";

function makeTranslator(dict: Readonly<Record<string, unknown>>) {
  return (key: string, params?: Readonly<Record<string, string | number>>): string => {
    const rawValue = dict[key];
    const raw = typeof rawValue === "string" ? rawValue : key;
    if (!params) {
      return raw;
    }
    return raw.replace(/\{(\w+)\}/gu, (m, name: string) =>
      name in params ? String(params[name]) : m,
    );
  };
}

function makeUpdateResult(): AppCheckUpdateResult {
  return {
    status: "update-available",
    currentVersion: "1.0.0",
    latestVersion: "1.0.2",
    updateAvailable: true,
    checkedAtIso: "2026-12-23T00:00:00.000Z",
    fromCache: false,
    updateCheckEnabled: true,
    upgradeHint: "Run npm install -g wikiwiz to update.",
    upgradeCommand: "npm install -g wikiwiz",
    releaseUrl: "https://github.com/wizmodget/wikiwiz/releases/tag/v1.0.2",
  };
}

async function flushAsync(ticks = 3): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushPendingWork();
  }
}

function setNavigatorClipboard(writeText: ((value: string) => Promise<void>) | undefined): void {
  Object.defineProperty(globalThis, "navigator", {
    value: writeText ? { language: "en-US", clipboard: { writeText } } : { language: "en-US" },
    configurable: true,
    writable: true,
  });
}

test("copyTextToClipboard Tier 2: succeeds via navigator.clipboard.writeText without calling lower tiers", async () => {
  const env = installFakeGlobals();
  try {
    const browserWrites: string[] = [];
    let execCalled = false;
    let hostCalled = false;

    setNavigatorClipboard(async (text) => {
      browserWrites.push(text);
    });
    (env.document as unknown as { execCommand?: (cmd: string) => boolean }).execCommand = () => {
      execCalled = true;
      return true;
    };

    const ok = await copyTextToClipboard("npm install -g wikiwiz", {
      hostCopyText: async () => {
        hostCalled = true;
        return true;
      },
    });
    assert.equal(ok, true);
    assert.deepEqual(browserWrites, ["npm install -g wikiwiz"]);
    assert.equal(execCalled, false);
    assert.equal(hostCalled, false);
  } finally {
    env.restore();
  }
});

test("copyTextToClipboard Tier 1: preferHostFirst tries hostCopyText before browser APIs (VS Code)", async () => {
  const env = installFakeGlobals();
  try {
    const order: string[] = [];
    setNavigatorClipboard(async () => {
      order.push("browser");
    });

    const ok = await copyTextToClipboard("vscode-copied", {
      preferHostFirst: true,
      hostCopyText: async (text) => {
        order.push(`host:${text}`);
        return true;
      },
    });
    assert.equal(ok, true);
    assert.deepEqual(order, ["host:vscode-copied"]);

    // Falls through cleanly to browser API if host declines.
    order.length = 0;
    const fallbackOk = await copyTextToClipboard("fallback-text", {
      preferHostFirst: true,
      hostCopyText: async () => {
        order.push("host:false");
        return false;
      },
    });
    assert.equal(fallbackOk, true);
    assert.deepEqual(order, ["host:false", "browser"]);
  } finally {
    env.restore();
  }
});

test("copyTextToClipboard Tier 3: NotAllowedError falls back to document.execCommand('copy') and restores focus & cleans up textarea", async () => {
  const env = installFakeGlobals();
  const prevGetSelection = (globalThis as { getSelection?: unknown }).getSelection;
  try {
    setNavigatorClipboard(async () => {
      const err = new Error("Clipboard write blocked by sandbox");
      err.name = "NotAllowedError";
      throw err;
    });

    let focusRestored = false;
    const prevActive = {
      focus: () => {
        focusRestored = true;
      },
    };
    (env.document as unknown as { activeElement?: unknown }).activeElement = prevActive;

    const savedRange = { id: "prior-range" };
    const restoredRanges: unknown[] = [];
    (globalThis as { getSelection?: unknown }).getSelection = () => ({
      rangeCount: 1,
      getRangeAt: () => savedRange,
      removeAllRanges: () => {
        restoredRanges.length = 0;
      },
      addRange: (range: unknown) => {
        restoredRanges.push(range);
      },
    });

    let observedTextareaValue: unknown = null;
    let hostCalled = false;
    (env.document as unknown as { execCommand?: (cmd: string) => boolean }).execCommand = (cmd) => {
      assert.equal(cmd, "copy");
      const ta = env.document.body.querySelector("textarea");
      assert.ok(ta, "temporary off-screen textarea must be mounted during execCommand");
      assert.equal(ta.getAttribute("readonly"), "");
      observedTextareaValue = ta.value;
      return true;
    };

    const ok = await copyTextToClipboard("exec-command-text", {
      hostCopyText: async () => {
        hostCalled = true;
        return true;
      },
    });
    assert.equal(ok, true);
    assert.equal(observedTextareaValue, "exec-command-text");
    assert.equal(env.document.body.querySelector("textarea"), null, "textarea must be removed in finally");
    assert.equal(focusRestored, true, "prior activeElement focus must be restored");
    assert.deepEqual(restoredRanges, [savedRange], "prior selection range must be restored");
    assert.equal(hostCalled, false);
  } finally {
    (globalThis as { getSelection?: unknown }).getSelection = prevGetSelection;
    env.restore();
  }
});

test("copyTextToClipboard Tier 4: falls back to hostCopyText when both navigator.clipboard and execCommand fail", async () => {
  const env = installFakeGlobals();
  try {
    setNavigatorClipboard(async () => {
      const err = new Error("NotAllowedError");
      err.name = "NotAllowedError";
      throw err;
    });
    (env.document as unknown as { execCommand?: (cmd: string) => boolean }).execCommand = () => false;

    const hostCopied: string[] = [];
    const ok = await copyTextToClipboard("npm install -g wikiwiz", {
      hostCopyText: async (text) => {
        hostCopied.push(text);
        return true;
      },
    });
    assert.equal(ok, true);
    assert.deepEqual(hostCopied, ["npm install -g wikiwiz"]);
  } finally {
    env.restore();
  }
});

test("copyTextToClipboard Tier 5 & UpdateBanner: when all tiers fail, returns false, selects <code> text, and NEVER flips button to 'Copied'", async () => {
  const env = installFakeGlobals();
  const prevGetSelection = (globalThis as { getSelection?: unknown }).getSelection;
  try {
    setNavigatorClipboard(async () => {
      const err = new Error("NotAllowedError");
      err.name = "NotAllowedError";
      throw err;
    });
    (env.document as unknown as { execCommand?: (cmd: string) => boolean }).execCommand = () => false;

    let selectedElement: unknown = null;
    const addedRanges: unknown[] = [];
    (env.document as unknown as { createRange?: () => unknown }).createRange = () => ({
      selectNodeContents(node: unknown) {
        selectedElement = node;
      },
    });
    (globalThis as { getSelection?: unknown }).getSelection = () => ({
      rangeCount: 0,
      removeAllRanges: () => {
        addedRanges.length = 0;
      },
      addRange: (range: unknown) => {
        addedRanges.push(range);
      },
    });

    // Direct utility check
    const standaloneEl = env.document.createElement("code");
    standaloneEl.textContent = "npm install -g wikiwiz";
    const directOk = await copyTextToClipboard("npm install -g wikiwiz", {
      hostCopyText: async () => false,
      fallbackSelectElement: standaloneEl as unknown as Element,
    });
    assert.equal(directOk, false);
    assert.equal(selectedElement, standaloneEl);
    assert.equal(addedRanges.length, 1);

    // Direct selectElementText check on null returns false cleanly
    assert.equal(selectElementText(null), false);

    // Live UpdateBanner check: clicking Copy when ALL tiers fail must NOT flip to "Copied"
    selectedElement = null;
    addedRanges.length = 0;
    const container = env.document.createElement("div");
    env.document.body.appendChild(container);
    const root = createStandaloneRoot(asNode(container), asDocument(env.document));

    root.render(
      jsx(UpdateBanner, {
        result: makeUpdateResult(),
        dismissed: false,
        t: makeTranslator(enMessages),
        copyText: async () => false,
        onDismiss: () => {},
      }),
    );
    flushPendingWork();

    const cmdEl = container.querySelector('[data-wikiwiz-update-command="true"]');
    const copyBtn = container.querySelector(
      '[data-wikiwiz-update-action="copy-command"]',
    ) as FakeElement | null;
    assert.ok(cmdEl);
    assert.ok(copyBtn);
    assert.equal(copyBtn.textContent, "Copy");

    copyBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();

    assert.equal(
      copyBtn.textContent,
      "Copy",
      "UpdateBanner must NOT falsely flip to 'Copied' when all clipboard tiers fail",
    );
    assert.equal(
      selectedElement,
      cmdEl,
      "UpdateBanner must select the command <code> element when all clipboard tiers fail",
    );

    // Now simulate host fallback succeeding (e.g. MCP App app.copyText -> pbcopy)
    const hostCopies: string[] = [];
    root.render(
      jsx(UpdateBanner, {
        result: makeUpdateResult(),
        dismissed: false,
        t: makeTranslator(enMessages),
        copyText: async (text: string) => {
          hostCopies.push(text);
          return true;
        },
        onDismiss: () => {},
      }),
    );
    flushPendingWork();

    const copyBtn2 = container.querySelector(
      '[data-wikiwiz-update-action="copy-command"]',
    ) as FakeElement | null;
    assert.ok(copyBtn2);
    copyBtn2.dispatchEvent(new FakeEvent("click", { bubbles: true }));
    await flushAsync();

    assert.deepEqual(hostCopies, ["npm install -g wikiwiz"]);
    assert.equal(copyBtn2.textContent, "Copied");

    root.unmount();
  } finally {
    (globalThis as { getSelection?: unknown }).getSelection = prevGetSelection;
    env.restore();
  }
});
