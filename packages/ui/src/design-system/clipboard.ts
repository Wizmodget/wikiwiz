/**
 * Shared Honest 4-Tier Clipboard Copy Utility (`WOS-212`).
 *
 * Replaces ad-hoc `navigator.clipboard?.writeText(...)` calls that silently failed inside
 * sandboxed MCP App iframes (`ui://wikiwiz/workspace`) and restricted Code-OSS Webviews while
 * optimistically flipping buttons to `"Copied"`.
 *
 * Cascade order:
 * 1. If `preferHostFirst === true` and `hostCopyText` is supplied (e.g. VS Code's native
 *    `vscode.env.clipboard.writeText` bridge), try `hostCopyText(text)` first.
 * 2. Browser Async Clipboard API (`navigator.clipboard.writeText(text)`).
 * 3. Synchronous DOM fallback (`document.execCommand("copy")` via a temporary off-screen
 *    read-only `<textarea>`, restoring prior focus & selection cleanly in `finally`).
 * 4. If `hostCopyText` is supplied and was not tried in step 1 (e.g. MCP App / DSH local
 *    `app.copyText` RPC -> `pbcopy`/`clip`/`wl-copy`/`xclip`/`xsel`), try `hostCopyText(text)`.
 * 5. If every automated tier fails, select `fallbackSelectElement`'s text so the user can
 *    immediately press `Cmd+C`/`Ctrl+C`, and return `false` so callers never falsely show `"Copied"`.
 *
 * Browser-pure: zero `node:*` imports, zero React imports, zero network calls.
 */

export type HostCopyTextFn = (text: string) => Promise<boolean> | boolean;

export interface CopyTextToClipboardOptions {
  /** Optional host-native or host-RPC clipboard bridge returning `true` only on confirmed write. */
  readonly hostCopyText?: HostCopyTextFn | undefined;
  /** Try `hostCopyText` before browser Clipboard APIs (recommended for Code-OSS Webviews). */
  readonly preferHostFirst?: boolean | undefined;
  /** Optional element whose text is selected when every automated copy tier fails. */
  readonly fallbackSelectElement?: Element | null | undefined;
}

interface ClipboardNavigatorLike {
  readonly clipboard?: {
    readonly writeText?: (value: string) => Promise<void>;
  };
}

interface SelectionLike {
  readonly rangeCount?: number;
  getRangeAt?(index: number): Range;
  removeAllRanges?(): void;
  addRange?(range: Range): void;
}

interface DocumentWithClipboardLike {
  readonly body?: {
    appendChild?(node: Node): Node;
    removeChild?(node: Node): Node;
  } | null;
  readonly activeElement?: {
    focus?(options?: { preventScroll?: boolean }): void;
  } | null;
  readonly defaultView?: {
    getSelection?(): SelectionLike | null;
  } | null;
  createElement?(tagName: string): HTMLElement;
  createRange?(): Range;
  execCommand?(commandId: string): boolean;
}

function resolveDocumentForElement(
  el?: Element | null,
): DocumentWithClipboardLike | undefined {
  const ownerDoc = (
    el as { readonly ownerDocument?: DocumentWithClipboardLike | null } | null | undefined
  )?.ownerDocument;
  if (ownerDoc) {
    return ownerDoc;
  }
  return (globalThis as { readonly document?: DocumentWithClipboardLike }).document;
}

function resolveGetSelection(
  doc?: DocumentWithClipboardLike,
): (() => SelectionLike | null) | undefined {
  if (typeof doc?.defaultView?.getSelection === "function") {
    return () => doc.defaultView!.getSelection!();
  }
  const globalGetSelection = (
    globalThis as { readonly getSelection?: () => SelectionLike | null }
  ).getSelection;
  return typeof globalGetSelection === "function" ? globalGetSelection : undefined;
}

/**
 * Selects the full contents of `el` so a human can immediately press `Cmd+C` / `Ctrl+C` when
 * every programmatic clipboard tier is unavailable. Returns `true` if a selection was applied.
 */
export function selectElementText(el: Element | null | undefined): boolean {
  if (!el) {
    return false;
  }
  const doc = resolveDocumentForElement(el);
  const getSelection = resolveGetSelection(doc);
  if (!doc || typeof doc.createRange !== "function" || typeof getSelection !== "function") {
    return false;
  }
  try {
    const selection = getSelection();
    if (!selection || typeof selection.removeAllRanges !== "function" || typeof selection.addRange !== "function") {
      return false;
    }
    const range = doc.createRange();
    if (!range || typeof range.selectNodeContents !== "function") {
      return false;
    }
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  } catch {
    return false;
  }
}

async function tryHostCopy(
  text: string,
  hostCopyText: HostCopyTextFn | undefined,
): Promise<boolean> {
  if (typeof hostCopyText !== "function") {
    return false;
  }
  try {
    return (await hostCopyText(text)) === true;
  } catch {
    return false;
  }
}

async function tryAsyncClipboard(text: string): Promise<boolean> {
  try {
    const nav = (globalThis as { readonly navigator?: ClipboardNavigatorLike }).navigator;
    if (typeof nav?.clipboard?.writeText === "function") {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Sandboxed iframes & webviews frequently reject with NotAllowedError / SecurityError.
  }
  return false;
}

function tryExecCommandCopy(text: string): boolean {
  const doc = (globalThis as { readonly document?: DocumentWithClipboardLike }).document;
  if (
    !doc ||
    typeof doc.createElement !== "function" ||
    typeof doc.execCommand !== "function" ||
    !doc.body ||
    typeof doc.body.appendChild !== "function"
  ) {
    return false;
  }

  const previousActive = doc.activeElement ?? null;
  const getSelection = resolveGetSelection(doc);
  const selection = typeof getSelection === "function" ? getSelection() : null;
  const savedRanges: Range[] = [];
  if (
    selection &&
    typeof selection.rangeCount === "number" &&
    typeof selection.getRangeAt === "function"
  ) {
    for (let i = 0; i < selection.rangeCount; i += 1) {
      try {
        savedRanges.push(selection.getRangeAt(i));
      } catch {
        // Ignore synthetic/detached selection ranges.
      }
    }
  }

  const textarea = doc.createElement("textarea") as unknown as HTMLTextAreaElement & {
    remove?(): void;
  };
  textarea.value = text;
  if (typeof textarea.setAttribute === "function") {
    textarea.setAttribute("readonly", "");
    textarea.setAttribute("aria-hidden", "true");
    textarea.setAttribute("tabindex", "-1");
  }
  if (textarea.style) {
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
  }

  let copied = false;
  try {
    doc.body.appendChild(textarea as unknown as Node);
    if (typeof textarea.focus === "function") {
      textarea.focus({ preventScroll: true });
    }
    if (typeof textarea.select === "function") {
      textarea.select();
    }
    if (typeof textarea.setSelectionRange === "function") {
      textarea.setSelectionRange(0, text.length);
    }
    copied = doc.execCommand("copy") === true;
  } catch {
    copied = false;
  } finally {
    try {
      if (textarea.parentNode && typeof textarea.parentNode.removeChild === "function") {
        textarea.parentNode.removeChild(textarea);
      } else if (typeof textarea.remove === "function") {
        textarea.remove();
      }
    } catch {
      // Best-effort DOM cleanup.
    }
    if (selection && savedRanges.length > 0 && typeof selection.removeAllRanges === "function") {
      try {
        selection.removeAllRanges();
        if (typeof selection.addRange === "function") {
          for (const range of savedRanges) {
            selection.addRange(range);
          }
        }
      } catch {
        // Ignore range restoration errors in detached documents.
      }
    }
    if (previousActive && typeof previousActive.focus === "function") {
      try {
        previousActive.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration errors.
      }
    }
  }

  return copied;
}

/**
 * Copies `text` to the OS clipboard using the 4-tier cascade. Resolves `true` ONLY when a tier
 * confirmed the write; resolves `false` (and selects `fallbackSelectElement` if supplied) when
 * every tier is blocked or unavailable.
 */
export async function copyTextToClipboard(
  text: string,
  options: CopyTextToClipboardOptions = {},
): Promise<boolean> {
  if (typeof text !== "string" || text.length === 0) {
    return false;
  }

  const { hostCopyText, preferHostFirst = false, fallbackSelectElement } = options;

  // Tier 1 (optional): Host-native clipboard first (e.g. VS Code `vscode.env.clipboard.writeText`).
  if (preferHostFirst && (await tryHostCopy(text, hostCopyText))) {
    return true;
  }

  // Tier 2: Standard Async Clipboard API.
  if (await tryAsyncClipboard(text)) {
    return true;
  }

  // Tier 3: Synchronous `document.execCommand("copy")` via temporary off-screen `<textarea>`.
  if (tryExecCommandCopy(text)) {
    return true;
  }

  // Tier 4: Host-side clipboard bridge fallback (e.g. MCP App / DSH `app.copyText` RPC).
  if (!preferHostFirst && (await tryHostCopy(text, hostCopyText))) {
    return true;
  }

  // All tiers failed: select visible target text for immediate manual Cmd+C/Ctrl+C and stay honest.
  if (fallbackSelectElement) {
    selectElementText(fallbackSelectElement);
  }
  return false;
}
