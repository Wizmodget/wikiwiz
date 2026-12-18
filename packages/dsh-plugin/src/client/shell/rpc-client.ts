/**
 * DSH Browser RPC Client wrapper over `@wikiwiz/ui` (`D013`, `WOS-89`).
 *
 * Enforces `landmine-dsh-electron-ipc-vs-webserver-routes`:
 * - Defaults to the document-relative `WIKIWIZ_RPC_CLIENT_PATH` (`'api/wikiwiz/rpc'`, no leading `/`).
 * - Resolves `(globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch)` inside
 *   `@wikiwiz/ui`'s `createFetchRpcClient` so Electron Desktop IPC and Web HTTP share parity.
 */

import { createFetchRpcClient } from "@wikiwiz/ui";
import type { CreateFetchRpcClientOptions, WikiWizRpcClient } from "@wikiwiz/ui";
import { WIKIWIZ_RPC_CLIENT_PATH } from "../../contracts/dsh-sdk.js";

export type CreateWikiWizRpcClientOptions = CreateFetchRpcClientOptions;

export function createWikiWizRpcClient(
  options: CreateWikiWizRpcClientOptions = {},
): WikiWizRpcClient {
  return createFetchRpcClient({
    endpoint: options.endpoint ?? WIKIWIZ_RPC_CLIENT_PATH,
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  });
}
