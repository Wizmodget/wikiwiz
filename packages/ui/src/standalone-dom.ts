/**
 * Zero-Dependency Standalone Browser Mount (`D013`, `WOS-88`).
 *
 * `mountStandaloneWikiWeb(container, options)` is the harness entry point for environments that
 * cannot (or must not) supply npm React: Code-OSS Webviews (`@wikiwiz/vscode`, `WOS-91`) under a
 * strict `default-src 'none'` nonce CSP, and MCP Apps inline frames.
 *
 * It renders the exact same `WikiWebShell` tree as DSH via the self-contained reconciler in
 * `./standalone/runtime.js`, so there is one UI implementation and two renderers — never two forks.
 *
 * ```ts
 * const handle = mountStandaloneWikiWeb(document.getElementById("root"), {
 *   rpc: createPostMessageRpcClient(bridge, { timeoutMs: 30_000 }),
 *   host: { surface: "sidebar", locale: navigator.language },
 * });
 * bridge.subscribe((message) => {
 *   if (message.type === "ww:focus-target") handle.focusTarget(message.target, message.canvasMode);
 *   if (message.type === "ww:theme-sync") handle.setColorScheme(message.colorScheme);
 * });
 * ```
 *
 * Style sheets are injected into the container's own document (host CSS variables `--dsw-alias-*` /
 * `--dsh-*` are supplied by the harness theme, exactly as in DSH), and every injected `<style>` is
 * removed by `unmount()`.
 */

import type {
  StandaloneMountHandle,
  StandaloneMountOptions,
  WikiWebColorScheme,
  WikiWebShellHostAdapter,
  WikiWizSpineTarget,
  WikiWizCanvasMode,
} from "./contracts.js";
import { createStandaloneRoot, jsx } from "./standalone/runtime.js";
import { WikiWebShell } from "./shell/WikiWebShell.js";
import { mountWikiWebStyles } from "./shell/styles.js";

export { flushPendingWork } from "./standalone/runtime.js";
export { createStandaloneRoot } from "./standalone/runtime.js";

type ContainerLike = Node & {
  readonly ownerDocument?: Document | null;
  setAttribute?(name: string, value: string): void;
};

function resolveDocument(container: ContainerLike): Document {
  const ownerDocument = container.ownerDocument;
  if (ownerDocument) {
    return ownerDocument;
  }
  const globalDocument = (globalThis as { document?: Document }).document;
  if (globalDocument) {
    return globalDocument;
  }
  throw new Error(
    "mountStandaloneWikiWeb: no Document available from container.ownerDocument or globalThis.document",
  );
}

/**
 * Mounts `WikiWebShell` into `container` using the zero-dependency reconciler.
 *
 * Returns an imperative handle mirroring the locked `StandaloneMountHandle` contract: `update`,
 * `focusTarget`, `setColorScheme`, and `unmount`.
 */
export function mountStandaloneWikiWeb(
  container: Node,
  options: StandaloneMountOptions,
): StandaloneMountHandle {
  if (!container) {
    throw new Error("mountStandaloneWikiWeb: a container node is required");
  }
  if (!options || !options.rpc) {
    throw new Error("mountStandaloneWikiWeb: options.rpc is required");
  }

  const containerLike = container as ContainerLike;
  const documentRef = resolveDocument(containerLike);

  let currentOptions: StandaloneMountOptions = options;
  let colorScheme: WikiWebColorScheme | undefined = options.host?.colorScheme;
  let focusNonce = 0;
  let focusRequest: { target: WikiWizSpineTarget; canvasMode?: WikiWizCanvasMode; nonce: number } | undefined;

  const disposeStyles = mountWikiWebStyles(documentRef);
  const root = createStandaloneRoot(container, documentRef);

  const applyColorSchemeAttribute = () => {
    if (colorScheme === undefined || typeof containerLike.setAttribute !== "function") {
      return;
    }
    containerLike.setAttribute("data-ww-color-scheme", colorScheme);
  };

  const buildHost = (): WikiWebShellHostAdapter | undefined => {
    const baseHost = currentOptions.host;
    if (!baseHost && colorScheme === undefined) {
      return undefined;
    }
    return {
      ...(baseHost ?? {}),
      ...(colorScheme !== undefined ? { colorScheme } : {}),
    };
  };

  const render = () => {
    applyColorSchemeAttribute();
    const host = buildHost();
    root.render(
      jsx(WikiWebShell, {
        rpcClient: currentOptions.rpc,
        ...(host !== undefined ? { host } : {}),
        ...(currentOptions.initialWorkspacePath !== undefined
          ? { initialState: { workspacePath: currentOptions.initialWorkspacePath } }
          : {}),
        ...(currentOptions.initialTarget !== undefined ||
        currentOptions.initialCanvasMode !== undefined
          ? {
              initialState: {
                ...(currentOptions.initialWorkspacePath !== undefined
                  ? { workspacePath: currentOptions.initialWorkspacePath }
                  : {}),
                ...(currentOptions.initialTarget !== undefined
                  ? { spineTarget: currentOptions.initialTarget }
                  : {}),
                ...(currentOptions.initialCanvasMode !== undefined
                  ? { canvasMode: currentOptions.initialCanvasMode }
                  : {}),
              },
            }
          : {}),
        ...(focusRequest !== undefined ? { focusRequest } : {}),
      }),
    );
  };

  render();

  return {
    update(nextOptions) {
      currentOptions = {
        ...currentOptions,
        ...nextOptions,
        ...(nextOptions.host !== undefined
          ? { host: { ...(currentOptions.host ?? {}), ...nextOptions.host } }
          : {}),
      };
      if (typeof nextOptions.rpc !== "undefined") {
        currentOptions = { ...currentOptions, rpc: nextOptions.rpc };
      }
      render();
    },
    focusTarget(target, canvasMode) {
      focusNonce += 1;
      focusRequest = {
        target,
        ...(canvasMode !== undefined ? { canvasMode } : {}),
        nonce: focusNonce,
      };
      render();
    },
    setColorScheme(nextColorScheme) {
      colorScheme = nextColorScheme;
      render();
    },
    unmount() {
      root.unmount();
      disposeStyles();
    },
  };
}
