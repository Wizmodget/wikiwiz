/**
 * Shared offline test support for `packages/core/src/storage/*.test.ts`.
 *
 * Temporary file-backed workspaces mirror `<workspaceRoot>/.wikiwiz/<sidecar>` so tests exercise
 * real `.wikiwiz/` parent-directory creation, WAL files, and on-disk reopen/rebuild behavior.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { SidecarName } from "../contracts/storage.js";

export interface TempWorkspace {
  /** Absolute temporary workspace root (contains `.wikiwiz/`). */
  readonly root: string;
  /** Absolute `<root>/.wikiwiz` sidecar directory. */
  readonly sidecarDir: string;
  /** Absolute path for a named sidecar database. */
  sidecarPath(sidecar: SidecarName): string;
  /** Recursively removes the temporary directory (idempotent). */
  cleanup(): void;
}

/** Creates a unique temporary workspace root; callers must call `cleanup()` in test teardown. */
export function createTempWorkspace(prefix = "wikiwiz-storage-"): TempWorkspace {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const sidecarDir = path.join(root, ".wikiwiz");
  let cleaned = false;
  return {
    root,
    sidecarDir,
    sidecarPath(sidecar: SidecarName): string {
      return path.join(sidecarDir, sidecar);
    },
    cleanup(): void {
      if (cleaned) {
        return;
      }
      cleaned = true;
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
