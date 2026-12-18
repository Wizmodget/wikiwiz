/**
 * `app.checkUpdate` and `app.updateSettings` RPC handlers (`D014` §1a, `D016`, `WOS-112`).
 *
 * Thin validation & delegation layer over `../update-check.ts`:
 * - `app.checkUpdate`: privacy-respecting passive release check (plain zero-identifier `GET` to
 *   `registry.npmjs.org/wikiwiz/latest`, 24-hour cache in `$WIKIWIZ_HOME/update-check.json`,
 *   fail-open offline behavior, `force: true` manual check path).
 * - `app.updateSettings`: reads or persists `updateCheckEnabled` in `$WIKIWIZ_HOME/preferences.json`.
 */

import { UPDATE_CHECK_HOST_CHANNELS } from "../contracts.js";
import type {
  AppCheckUpdateParams,
  AppCheckUpdateResult,
  AppUpdateSettingsParams,
  AppUpdateSettingsResult,
  UpdateCheckHostChannel,
} from "../contracts.js";
import { validationError } from "../errors.js";
import {
  checkForUpdates,
  getUpdateCheckSettings,
  writeUpdateCheckPreferences,
} from "../update-check.js";
import type { CheckForUpdatesOptions } from "../update-check.js";

/** Host-level injectable options forwarded to `app.checkUpdate` and `app.updateSettings`. */
export type UpdateCheckServiceOptions = Omit<
  CheckForUpdatesOptions,
  "force" | "hostChannel" | "signal"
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
