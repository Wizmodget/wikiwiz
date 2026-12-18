/**
 * `wikiwiz workspace` — host-neutral workspace registry management (`D012`, `D016`, `WOS-115`).
 *
 * Subcommands:
 * - `wikiwiz workspace add <path> [--silo <id>] [--name <label>] [--json]`
 *   Registers an existing WikiWiz vault or an uninitialized project folder in
 *   `$WIKIWIZ_HOME/registry.json` (`D012`) with zero `$DSH_HOME` coupling and zero SQLite sidecars.
 * - `wikiwiz workspace list [--silo <id>] [--json]`
 *   Lists registered workspaces from `$WIKIWIZ_HOME/registry.json` with live initialization status.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";

import {
  hasOnboardingWorkspaceManifest,
  listSiloSummaries,
  readWorkspaceRegistry,
  workspaceRegister,
  workspaceRename,
  workspaceUnregister,
} from "@wikiwiz/runtime";
import type {
  WikiWizSiloSummary,
  WorkspaceRegisterResult,
  WorkspaceRenameResult,
  WorkspaceUnregisterResult,
} from "@wikiwiz/runtime";

import {
  CliUsageError,
  parseWorkspaceAddArgs,
  parseWorkspaceListArgs,
} from "../args.js";
import { jsonDocument } from "../output.js";
import type { CliStreams } from "../streams.js";

export const WORKSPACE_USAGE = `Usage: wikiwiz workspace <subcommand> [options]

Manage host-neutral WikiWiz workspaces registered in ~/.wikiwiz/registry.json ($WIKIWIZ_HOME).

Subcommands:
  add <path>           Register an existing vault or uninitialized project folder for onboarding
  list                 List registered workspaces and their initialization state
  rename <target>      Rename a workspace display label without changing workspace.id
  remove <target>      Unlist a workspace from WikiWiz without deleting project or wiki files
  unregister <target>  Alias for "remove"

Run "wikiwiz workspace <subcommand> --help" for subcommand-specific options.
`;

export const WORKSPACE_ADD_USAGE = `Usage: wikiwiz workspace add <path> [options]

Registers an existing WikiWiz vault or adds an uninitialized folder for onboarding in
$WIKIWIZ_HOME/registry.json (defaults to ~/.wikiwiz/registry.json).

Options:
  --silo <id>         Life Silo id for this workspace (defaults to "default")
  --name <label>      Optional display label override
  --collection <id>   Optional collection id membership
  --registry <file>   Override the registry.json file path
  --json              Print exactly one WorkspaceRegisterResult JSON document
  -h, --help          Show this help

Exit codes: 0 registered / 1 runtime error (e.g. missing path) / 2 invalid arguments.
`;

export const WORKSPACE_LIST_USAGE = `Usage: wikiwiz workspace list [options]

Lists all workspaces registered in $WIKIWIZ_HOME/registry.json (defaults to ~/.wikiwiz/registry.json).

Options:
  --silo <id>         Filter workspaces to one Life Silo id
  --registry <file>   Override the registry.json file path
  --json              Print exactly one JSON document
  -h, --help          Show this help

Exit codes: 0 success / 2 invalid arguments.
`;

export const WORKSPACE_RENAME_USAGE = `Usage: wikiwiz workspace rename <path-or-id> --name <label> [options]

Renames a workspace display label in $WIKIWIZ_HOME/registry.json and .wikiwiz/config.yaml
while keeping canonical workspace.id intact.

Options:
  --name <label>      New human-readable display name
  --id <workspaceId>  Identify target workspace by canonical workspace.id
  --registry <file>   Override the registry.json file path
  --json              Print exactly one WorkspaceRenameResult JSON document
  -h, --help          Show this help

Exit codes: 0 renamed / 1 runtime error (e.g. not found) / 2 invalid arguments.
`;

export const WORKSPACE_REMOVE_USAGE = `Usage: wikiwiz workspace remove <path-or-id> [options]

Unlists a workspace from $WIKIWIZ_HOME/registry.json and cleans up connection edges
referencing it. Strictly non-destructive: never deletes project or wiki files.

Options:
  --id <workspaceId>  Identify target workspace by canonical workspace.id
  --registry <file>   Override the registry.json file path
  --json              Print exactly one WorkspaceUnregisterResult JSON document
  -h, --help          Show this help

Exit codes: 0 removed / 1 runtime error / 2 invalid arguments.
`;

export interface ListedWorkspaceItem {
  readonly workspaceId: string;
  readonly name: string;
  readonly workspacePath: string;
  readonly siloId: string;
  readonly collectionId?: string;
  readonly initialized: boolean;
  readonly exists: boolean;
  readonly updatedAt: string;
}

export interface WorkspaceListJsonResult {
  readonly registryPath: string;
  readonly silos: readonly WikiWizSiloSummary[];
  readonly workspaces: readonly ListedWorkspaceItem[];
}

function formatAddReport(result: WorkspaceRegisterResult): string {
  const statusLabel = result.alreadyInitialized
    ? "initialized vault"
    : "uninitialized folder (ready for onboarding)";
  const lines = [
    `wikiwiz workspace: registered "${result.workspace.name}" (${result.workspace.workspacePath})`,
    `  status: ${statusLabel}`,
    `  silo: ${result.workspace.siloId ?? "default"}`,
    `  registry: ${result.registryPath}`,
    "",
  ];
  return lines.join("\n");
}

function formatListReport(result: WorkspaceListJsonResult, siloFilter?: string): string {
  if (result.workspaces.length === 0) {
    const scopeHint = siloFilter !== undefined ? ` in silo "${siloFilter}"` : "";
    return `wikiwiz workspace: no registered workspaces${scopeHint} (registry: ${result.registryPath})\n`;
  }
  const lines: string[] = [
    `wikiwiz workspace: ${result.workspaces.length} registered workspace${result.workspaces.length === 1 ? "" : "s"} (registry: ${result.registryPath})`,
  ];
  for (const ws of result.workspaces) {
    const status = !ws.exists
      ? "missing"
      : ws.initialized
        ? "initialized"
        : "uninitialized";
    lines.push(`  - ${ws.name} [${status}] (silo: ${ws.siloId}) — ${ws.workspacePath}`);
  }
  lines.push("");
  return lines.join("\n");
}

function formatRenameReport(result: WorkspaceRenameResult): string {
  const lines = [
    `wikiwiz workspace: renamed "${result.previousName}" -> "${result.name}" (id: ${result.workspaceId})`,
    `  path: ${result.workspace.workspacePath}`,
    `  registry: ${result.registryPath}`,
    "",
  ];
  return lines.join("\n");
}

function formatRemoveReport(result: WorkspaceUnregisterResult): string {
  const status = result.unregistered ? "removed from WikiWiz registry" : "was not registered";
  const lines = [
    `wikiwiz workspace: ${status} (${result.workspaceId} — ${result.workspacePath})`,
    "  files deleted: none (non-destructive)",
    `  registry: ${result.registryPath}`,
    "",
  ];
  return lines.join("\n");
}

function resolveTargetFromCli(
  target: string | undefined,
  explicitId: string | undefined,
  cwd: string,
): { readonly workspacePath?: string; readonly workspaceId?: string } {
  if (explicitId !== undefined) {
    return { workspaceId: explicitId };
  }
  if (target === undefined) {
    return {};
  }
  const trimmed = target.trim();
  const looksLikePath =
    trimmed === "." ||
    trimmed === ".." ||
    trimmed === "~" ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("~\\") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    path.isAbsolute(trimmed);
  if (looksLikePath) {
    const resolved =
      trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? trimmed
        : path.resolve(cwd, trimmed);
    return { workspacePath: resolved };
  }
  const candidatePath = path.resolve(cwd, trimmed);
  if (fs.existsSync(candidatePath)) {
    return { workspacePath: candidatePath };
  }
  return { workspaceId: trimmed };
}

/** Executes `wikiwiz workspace <add|list|rename|remove|unregister>` and returns its process exit code. */
export async function runWorkspaceCommand(
  argv: readonly string[],
  io: CliStreams,
): Promise<number> {
  const [subcommand, ...rest] = argv;
  if (subcommand === undefined) {
    throw new CliUsageError("workspace requires a subcommand (add, list, rename, remove)");
  }
  if (subcommand === "help" || subcommand === "-h" || subcommand === "--help") {
    io.stdout.write(WORKSPACE_USAGE);
    return 0;
  }

  switch (subcommand) {
    case "add": {
      const args = parseWorkspaceAddArgs(rest, io.cwd);
      if (args.help) {
        io.stdout.write(WORKSPACE_ADD_USAGE);
        return 0;
      }
      const result = workspaceRegister(
        {
          workspacePath: args.workspacePath ?? "",
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.siloId !== undefined ? { siloId: args.siloId } : {}),
          ...(args.collectionId !== undefined ? { collectionId: args.collectionId } : {}),
        },
        undefined,
        args.registryPath !== undefined ? { registryPath: args.registryPath } : undefined,
      );
      if (args.json) {
        io.stdout.write(jsonDocument(result));
        return 0;
      }
      io.stdout.write(formatAddReport(result));
      return 0;
    }

    case "list": {
      const args = parseWorkspaceListArgs(rest, io.cwd);
      if (args.help) {
        io.stdout.write(WORKSPACE_LIST_USAGE);
        return 0;
      }
      const read = readWorkspaceRegistry(args.registryPath);
      const filtered =
        args.siloId !== undefined
          ? read.registry.workspaces.filter((ws) => ws.siloId === args.siloId)
          : read.registry.workspaces;
      const workspaces: ListedWorkspaceItem[] = filtered.map((ws) => ({
        workspaceId: ws.workspaceId,
        name: ws.name ?? ws.workspaceId,
        workspacePath: ws.workspacePath,
        siloId: ws.siloId,
        ...(ws.collectionId !== undefined ? { collectionId: ws.collectionId } : {}),
        initialized: hasOnboardingWorkspaceManifest(ws.workspacePath),
        exists: fs.existsSync(ws.workspacePath),
        updatedAt: ws.updatedAt,
      }));
      const payload: WorkspaceListJsonResult = {
        registryPath: read.registryPath,
        silos: listSiloSummaries(read.registry),
        workspaces,
      };
      if (args.json) {
        io.stdout.write(jsonDocument(payload));
        return 0;
      }
      io.stdout.write(formatListReport(payload, args.siloId));
      return 0;
    }

    case "rename": {
      let values: Record<string, string | boolean | undefined>;
      let positionals: string[];
      try {
        const parsed = parseArgs({
          args: [...rest],
          options: {
            name: { type: "string" },
            id: { type: "string" },
            registry: { type: "string" },
            json: { type: "boolean" },
            help: { type: "boolean", short: "h" },
          },
          allowPositionals: true,
          strict: true,
        });
        values = parsed.values as Record<string, string | boolean | undefined>;
        positionals = parsed.positionals;
      } catch (error) {
        throw new CliUsageError(
          `invalid arguments: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      if (values["help"] === true) {
        io.stdout.write(WORKSPACE_RENAME_USAGE);
        return 0;
      }
      const explicitId =
        typeof values["id"] === "string" && values["id"].trim().length > 0
          ? values["id"].trim()
          : undefined;
      if (typeof values["id"] === "string" && values["id"].trim().length === 0) {
        throw new CliUsageError("--id requires a non-empty workspace id");
      }
      const rawName =
        typeof values["name"] === "string" ? values["name"] : positionals[explicitId ? 0 : 1];
      const newName = rawName?.trim() ?? "";
      if (newName.length === 0) {
        throw new CliUsageError(
          'workspace rename requires --name <label>: wikiwiz workspace rename <path-or-id> --name "<label>"',
        );
      }
      const targetToken = explicitId !== undefined ? undefined : positionals[0];
      if (explicitId === undefined && (targetToken === undefined || targetToken.trim().length === 0)) {
        throw new CliUsageError(
          "workspace rename requires a workspace path or id: wikiwiz workspace rename <path-or-id> --name <label>",
        );
      }
      const maxPositional = explicitId !== undefined ? (typeof values["name"] === "string" ? 0 : 1) : typeof values["name"] === "string" ? 1 : 2;
      if (positionals.length > maxPositional) {
        throw new CliUsageError(`workspace rename received unexpected positional arguments`);
      }
      const registryRaw = typeof values["registry"] === "string" ? values["registry"].trim() : undefined;
      if (typeof values["registry"] === "string" && (registryRaw ?? "").length === 0) {
        throw new CliUsageError("--registry requires a non-empty file path");
      }
      const registryPath = registryRaw !== undefined ? path.resolve(io.cwd, registryRaw) : undefined;
      const target = resolveTargetFromCli(targetToken, explicitId, io.cwd);
      const result = workspaceRename(
        {
          ...target,
          name: newName,
        },
        undefined,
        registryPath !== undefined ? { registryPath } : undefined,
      );
      if (values["json"] === true) {
        io.stdout.write(jsonDocument(result));
        return 0;
      }
      io.stdout.write(formatRenameReport(result));
      return 0;
    }

    case "remove":
    case "unregister": {
      let values: Record<string, string | boolean | undefined>;
      let positionals: string[];
      try {
        const parsed = parseArgs({
          args: [...rest],
          options: {
            id: { type: "string" },
            registry: { type: "string" },
            json: { type: "boolean" },
            help: { type: "boolean", short: "h" },
          },
          allowPositionals: true,
          strict: true,
        });
        values = parsed.values as Record<string, string | boolean | undefined>;
        positionals = parsed.positionals;
      } catch (error) {
        throw new CliUsageError(
          `invalid arguments: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      if (values["help"] === true) {
        io.stdout.write(WORKSPACE_REMOVE_USAGE);
        return 0;
      }
      const explicitId =
        typeof values["id"] === "string" && values["id"].trim().length > 0
          ? values["id"].trim()
          : undefined;
      if (typeof values["id"] === "string" && values["id"].trim().length === 0) {
        throw new CliUsageError("--id requires a non-empty workspace id");
      }
      if (explicitId === undefined && positionals.length === 0) {
        throw new CliUsageError(
          `workspace ${subcommand} requires a workspace path or id: wikiwiz workspace ${subcommand} <path-or-id>`,
        );
      }
      if (positionals.length > (explicitId !== undefined ? 0 : 1)) {
        throw new CliUsageError(`workspace ${subcommand} accepts at most one target`);
      }
      const registryRaw = typeof values["registry"] === "string" ? values["registry"].trim() : undefined;
      if (typeof values["registry"] === "string" && (registryRaw ?? "").length === 0) {
        throw new CliUsageError("--registry requires a non-empty file path");
      }
      const registryPath = registryRaw !== undefined ? path.resolve(io.cwd, registryRaw) : undefined;
      const target = resolveTargetFromCli(positionals[0], explicitId, io.cwd);
      const result = workspaceUnregister(
        target,
        undefined,
        registryPath !== undefined ? { registryPath } : undefined,
      );
      if (values["json"] === true) {
        io.stdout.write(jsonDocument(result));
        return 0;
      }
      io.stdout.write(formatRemoveReport(result));
      return 0;
    }

    default:
      throw new CliUsageError(
        `unknown workspace subcommand "${subcommand}"; expected "add", "list", "rename", or "remove"`,
      );
  }
}
