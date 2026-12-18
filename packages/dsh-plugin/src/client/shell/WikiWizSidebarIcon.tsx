/**
 * Left-Sidebar `sidebar.panellist` Icon Component (`WikiWizSidebarIcon`).
 *
 * Rendered by `@deepseek-ai/dsh-client-ui-sidebar` with `{ size: wide ? 16 : 18, active }`.
 * Uses `currentColor` so it inherits DSH's active/idle sidebar rail contrast tokens automatically.
 */

import type { JSX } from "react";
import type { DshSidebarIconProps } from "../../contracts/dsh-sdk.js";

export function WikiWizSidebarIcon({
  size = 16,
  active = false,
}: DshSidebarIconProps): JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-wikiwiz-icon={active ? "active" : "idle"}
    >
      <rect
        x="2.75"
        y="2.75"
        width="18.5"
        height="18.5"
        rx="4.75"
        stroke="currentColor"
        strokeWidth={active ? "2" : "1.7"}
      />
      <circle cx="8.25" cy="8.5" r="1.75" fill="currentColor" />
      <circle cx="15.75" cy="8.5" r="1.75" fill="currentColor" />
      <circle cx="12" cy="15.75" r="2" fill="currentColor" />
      <path
        d="M9.6 9.8L11.15 14M14.4 9.8L12.85 14M10.1 8.5H13.9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
