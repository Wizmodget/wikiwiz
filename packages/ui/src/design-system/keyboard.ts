/**
 * Host-Safe Keyboard & IME Composition Helpers (`WOS-215`).
 *
 * Pure, React-free utilities that work identically with React SyntheticEvents (DSH) and thin
 * delegated native events in WikiWiz's standalone reconciler (Antigravity MCP Apps & VS Code
 * `.vsix`, where `nativeEvent` may be absent).
 */

export interface ImeKeyboardEventLike {
  readonly isComposing?: boolean;
  readonly key?: string | unknown;
  readonly keyCode?: number;
  readonly nativeEvent?: {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
  } | null;
}

/**
 * Returns `true` when a keydown event is part of an active CJK / Pinyin IME composition session
 * (including Safari/WebKit's `keyCode === 229` composition-confirm edge case).
 */
export function isImeComposingEvent(event: ImeKeyboardEventLike | null | undefined): boolean {
  if (!event || typeof event !== "object") {
    return false;
  }
  if (event.isComposing === true) {
    return true;
  }
  if (event.nativeEvent?.isComposing === true) {
    return true;
  }
  if (event.key === "Process") {
    return true;
  }
  if (event.keyCode === 229 || event.nativeEvent?.keyCode === 229) {
    return true;
  }
  return false;
}
