/**
 * `app.checkUpdate`, `app.updateSettings`, and `update.apply` RPC handlers
 * (`D014` §1a, `D016`, `WOS-112`, `WOS-200`, `WOS-209`).
 *
 * Thin validation & delegation layer over `../update-check.ts`:
 * - `app.checkUpdate`: privacy-respecting passive release check (plain zero-identifier `GET` to
 *   `registry.npmjs.org/wikiwiz/latest`, 4-hour cache in `$WIKIWIZ_HOME/update-check.json`,
 *   fail-open offline behavior, `force: true` manual check path, install provenance metadata).
 * - `app.updateSettings`: reads or persists `updateCheckEnabled` in `$WIKIWIZ_HOME/preferences.json`.
 * - `update.apply`: provenance-aware, user-initiated one-click self-update & host delegation.
 */

import { UPDATE_CHECK_HOST_CHANNELS } from "../contracts.js";
import type {
  AppCheckUpdateParams,
  AppCheckUpdateResult,
  AppUpdateSettingsParams,
  AppUpdateSettingsResult,
  UpdateApplyParams,
  UpdateApplyResult,
  UpdateCheckHostChannel,
} from "../contracts.js";
import { validationError } from "../errors.js";
import {
  applySelfUpdate,
  checkForUpdates,
  getUpdateCheckSettings,
  writeUpdateCheckPreferences,
} from "../update-check.js";
import type {
  ApplySelfUpdateOptions,
  CheckForUpdatesOptions,
} from "../update-check.js";

/** Host-level injectable options forwarded to `app.checkUpdate`, `app.updateSettings`, and `update.apply`. */
export type UpdateCheckServiceOptions = Omit<
  CheckForUpdatesOptions,
  "force" | "hostChannel" | "signal"
> &
  Pick<
    ApplySelfUpdateOptions,
    "execFileImpl" | "applyUpdate" | "refreshInstalledHarnesses" | "readFileSync"
  > & {
    /** Default host channel when a caller omits `params.hostChannel`. */
    readonly defaultHostChannel?: UpdateCheckHostChannel;
  };

function assertOptionalBoolean(
  value: unknown,
  methodName: string,
  field: string,
): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw validationError(`${methodName} \`${field}\` must be a boolean.`, { [field]: value });
  }
  return value;
}

function assertOptionalHostChannel(value: unknown): UpdateCheckHostChannel | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== "string" ||
    !(UPDATE_CHECK_HOST_CHANNELS as readonly string[]).includes(value)
  ) {
    throw validationError(
      `app.checkUpdate \`hostChannel\` must be one of ${UPDATE_CHECK_HOST_CHANNELS.join(", ")}.`,
      { hostChannel: value },
    );
  }
  return value as UpdateCheckHostChannel;
}

/** Handles `app.checkUpdate`. */
export async function appCheckUpdate(
  params: AppCheckUpdateParams | undefined,
  signal: AbortSignal | undefined,
  options: UpdateCheckServiceOptions = {},
): Promise<AppCheckUpdateResult> {
  const input = params ?? ({} as AppCheckUpdateParams);
  const force = assertOptionalBoolean(input.force, "app.checkUpdate", "force");
  const hostChannel =
    assertOptionalHostChannel(input.hostChannel) ?? options.defaultHostChannel ?? "cli";

  return checkForUpdates({
    ...options,
    ...(force !== undefined ? { force } : {}),
    hostChannel,
    ...(signal !== undefined ? { signal } : {}),
  });
}

/** Handles `app.updateSettings` (reads current settings when `updateCheckEnabled` is omitted). */
export async function appUpdateSettings(
  params: AppUpdateSettingsParams | undefined,
  options: UpdateCheckServiceOptions = {},
): Promise<AppUpdateSettingsResult> {
  const input = params ?? ({} as AppUpdateSettingsParams);
  const updateCheckEnabled = assertOptionalBoolean(
    input.updateCheckEnabled,
    "app.updateSettings",
    "updateCheckEnabled",
  );
  if (updateCheckEnabled === undefined) {
    return getUpdateCheckSettings(options);
  }
  return writeUpdateCheckPreferences(updateCheckEnabled, options);
}

/**
 * Handles `update.apply` — provenance-aware, user-initiated one-click self-update (`WOS-209`).
 */
export async function appApplyUpdate(
  params: UpdateApplyParams | undefined,
  signal: AbortSignal | undefined,
  options: UpdateCheckServiceOptions = {},
): Promise<UpdateApplyResult> {
  const input = params ?? ({} as UpdateApplyParams);
  const hostChannel =
    assertOptionalHostChannel(input.hostChannel) ?? options.defaultHostChannel ?? "cli";
  const targetVersion =
    typeof input.targetVersion === "string" && input.targetVersion.trim().length > 0
      ? input.targetVersion.trim()
      : undefined;

  return applySelfUpdate({
    ...options,
    hostChannel,
    ...(targetVersion !== undefined ? { targetVersion } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });
}
