/**
 * In-memory MCP client used by the offline integration suite.
 *
 * It drives the **real** server over a `PassThrough` pair, so framing, dispatch, notification
 * handling, and response correlation are exercised exactly as they are over the process pipes the
 * spawned-child test uses. Nothing is stubbed except the transport itself.
 */

import { PassThrough } from "node:stream";

import type { JsonRpcResponse } from "../../src/index.js";
import type { WikiWizMcpServer } from "../../src/index.js";

/** A live in-memory JSON-RPC client bound to one server instance. */
export interface McpTestClient {
  /** Next JSON-RPC request id this client will use. */
  nextId(): number;
  /** Sends a request frame and resolves with the matching response frame. */
  request(method: string, params?: unknown): Promise<JsonRpcResponse>;
  /** Sends a notification frame (no response is expected or awaited). */
  notify(method: string, params?: unknown): void;
  /** Writes an arbitrary raw string (used for malformed-frame tests). */
  sendRaw(raw: string): void;
  /** Resolves with an already-received or future frame matching `predicate`. */
  waitForFrame(predicate: (frame: JsonRpcResponse) => boolean): Promise<JsonRpcResponse>;
  /** Every raw stdout line the server produced, in arrival order. */
  readonly rawLines: readonly string[];
  /** Every parsed frame the server produced, in arrival order. */
  readonly received: readonly JsonRpcResponse[];
  /** Stops the stream connection (does not close the server). */
  close(): Promise<void>;
}

/** Waits `ms` in real time (used only to assert that *no* frame is written). */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function connectClient(server: WikiWizMcpServer): McpTestClient {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const connection = server.connect(toServer, toClient);

  const rawLines: string[] = [];
  const received: JsonRpcResponse[] = [];
  const waiters: Array<{
    readonly predicate: (frame: JsonRpcResponse) => boolean;
    readonly resolve: (frame: JsonRpcResponse) => void;
  }> = [];
  let buffer = "";
  let id = 0;

  toClient.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      newlineIndex = buffer.indexOf("\n");
      if (line.trim().length === 0) {
        continue;
      }
      rawLines.push(line);
      const parsed = JSON.parse(line) as JsonRpcResponse;
      received.push(parsed);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(parsed)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(parsed);
        }
      }
    }
  });

  function waitForFrame(
    predicate: (frame: JsonRpcResponse) => boolean,
  ): Promise<JsonRpcResponse> {
    const existing = received.find(predicate);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    return new Promise<JsonRpcResponse>((resolve) => {
      waiters.push({ predicate, resolve });
    });
  }

  return {
    nextId(): number {
      id += 1;
      return id;
    },
    request(method: string, params?: unknown): Promise<JsonRpcResponse> {
      const requestId = this.nextId();
      const frame = {
        jsonrpc: "2.0",
        id: requestId,
        method,
        ...(params !== undefined ? { params } : {}),
      };
      toServer.write(`${JSON.stringify(frame)}\n`);
      return waitForFrame(
        (candidate) => (candidate as { readonly id?: unknown }).id === requestId,
      );
    },
    notify(method: string, params?: unknown): void {
      toServer.write(
        `${JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) })}\n`,
      );
    },
    sendRaw(raw: string): void {
      toServer.write(raw);
    },
    waitForFrame,
    get rawLines(): readonly string[] {
      return rawLines;
    },
    get received(): readonly JsonRpcResponse[] {
      return received;
    },
    async close(): Promise<void> {
      await connection.close();
      toServer.destroy();
      toClient.destroy();
    },
  };
}
