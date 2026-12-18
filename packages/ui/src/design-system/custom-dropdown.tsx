/**
 * Zero-Dependency Custom Dropdown Primitive (`D024`, `WOS-139`).
 *
 * Replaces all remaining native select elements across Settings and the sidebar so dropdowns
 * match WikiWiz's Arc-grade concentric radii, soft tonal borders, and Light/Dark tokens across
 * DSH Web/Electron, Code-OSS `.vsix`, and Antigravity MCP Apps.
 *
 * Supports:
 * - Flat `options` and/or grouped `groups` (`role="group"`).
 * - Optional `description`, `badge`, and `disabled` per option.
 * - Full keyboard navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Space`/`Escape`).
 * - Click-outside dismissal using a `parentNode`-walk fallback safe for `FakeElement` (`WOS-127`).
 * - Explicit stringified ARIA booleans (`"true"` / `"false"`) for standalone reconciler parity.
 */

import { type JSX, useEffect, useId, useMemo, useRef, useState } from "react";

export interface CustomDropdownOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  readonly badge?: string;
  readonly disabled?: boolean;
}

export interface CustomDropdownGroup<T extends string = string> {
  readonly id?: string;
  readonly label: string;
  readonly options: readonly CustomDropdownOption<T>[];
}

export interface CustomDropdownProps<T extends string = string> {
  readonly value: T | "" | null | undefined;
  readonly options?: readonly CustomDropdownOption<T>[];
  readonly groups?: readonly CustomDropdownGroup<T>[];
  readonly onChange: (value: T) => void;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly size?: "sm" | "md";
  readonly className?: string;
  readonly id?: string;
  readonly triggerPrefix?: string;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
  readonly "data-testid"?: string;
}

/**
 * Reconciler- and FakeDOM-safe containment check (`WOS-127`): uses native `.contains()` when
 * available and falls back to walking `.parentNode` when running under minimal fake DOM nodes.
 */
export function containsDomNode(container: unknown, target: unknown): boolean {
  if (!container || !target || typeof target !== "object") {
    return false;
  }
  const maybeContainer = container as { contains?: (node: unknown) => boolean };
  if (typeof maybeContainer.contains === "function") {
    try {
      return maybeContainer.contains(target);
    } catch {
      // Fall through to parentNode walk.
    }
  }
  let cursor: { parentNode?: unknown } | null = target as { parentNode?: unknown };
  while (cursor) {
    if (cursor === container) {
      return true;
    }
    cursor = (cursor.parentNode as { parentNode?: unknown } | null | undefined) ?? null;
  }
  return false;
}

function DropdownChevron({ expanded }: { readonly expanded: boolean }): JSX.Element {
  return (
    <svg
      className="ww-dropdown-chevron"
      data-expanded={expanded ? "true" : "false"}
      viewBox="0 0 12 12"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 4.5 L6 7.5 L9 4.5" />
    </svg>
  );
}

function findNextEnabledIndex<T extends string>(
  items: readonly CustomDropdownOption<T>[],
  startIndex: number,
  direction: 1 | -1,
): number {
  if (items.length === 0) {
    return -1;
  }
  for (let step = 0; step < items.length; step += 1) {
    const idx = (startIndex + step * direction + items.length) % items.length;
    if (!items[idx]?.disabled) {
      return idx;
    }
  }
  return -1;
}

/**
 * Accessible, zero-dependency custom dropdown primitive (`D024`, `WOS-139`).
 */
export function CustomDropdown<T extends string = string>({
  value,
  options,
  groups,
  onChange,
  placeholder = "Select…",
  disabled = false,
  size = "md",
  className,
  id,
  triggerPrefix,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "data-testid": dataTestId,
}: CustomDropdownProps<T>): JSX.Element {
  const reactId = useId();
  const listboxId = `ww-dropdown-listbox-${reactId.replace(/[^a-zA-Z0-9_-]/gu, "")}`;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState<boolean>(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);

  const normalizedGroups = useMemo<readonly CustomDropdownGroup<T>[]>(() => {
    const list: CustomDropdownGroup<T>[] = [];
    if (options && options.length > 0) {
      list.push({ id: "__ungrouped__", label: "", options });
    }
    if (groups && groups.length > 0) {
      for (const group of groups) {
        if (group.options.length > 0) {
          list.push(group);
        }
      }
    }
    return list;
  }, [options, groups]);

  const flatOptions = useMemo<readonly CustomDropdownOption<T>[]>(() => {
    const out: CustomDropdownOption<T>[] = [];
    for (const group of normalizedGroups) {
      for (const opt of group.options) {
        out.push(opt);
      }
    }
    return out;
  }, [normalizedGroups]);

  const selectedOption = useMemo(
    () => flatOptions.find((opt) => opt.value === value) ?? null,
    [flatOptions, value],
  );

  // Close on outside mousedown/click when open.
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const win = typeof globalThis.window !== "undefined" ? globalThis.window : undefined;
    const ownerDoc = (
      containerRef.current as unknown as { ownerDocument?: Document } | null
    )?.ownerDocument;
    const targetListenerHost =
      win && typeof win.addEventListener === "function"
        ? win
        : ownerDoc && typeof ownerDoc.addEventListener === "function"
          ? ownerDoc
          : null;
    if (!targetListenerHost) {
      return undefined;
    }
    const handleMouseDown = (event: { target?: unknown }): void => {
      if (!containsDomNode(containerRef.current, event.target)) {
        setOpen(false);
      }
    };
    const handleWindowKeyDown = (event: { key?: unknown; stopPropagation?: () => void }): void => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    targetListenerHost.addEventListener("mousedown", handleMouseDown as EventListener);
    targetListenerHost.addEventListener("keydown", handleWindowKeyDown as EventListener);
    return () => {
      targetListenerHost.removeEventListener("mousedown", handleMouseDown as EventListener);
      targetListenerHost.removeEventListener("keydown", handleWindowKeyDown as EventListener);
    };
  }, [open]);

  const openAtSelected = (): void => {
    if (disabled) {
      return;
    }
    const selectedIdx = flatOptions.findIndex((opt) => opt.value === value && !opt.disabled);
    const firstEnabled = findNextEnabledIndex(flatOptions, 0, 1);
    setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : firstEnabled >= 0 ? firstEnabled : 0);
    setOpen(true);
  };

  const selectOption = (opt: CustomDropdownOption<T>): void => {
    if (opt.disabled) {
      return;
    }
    setOpen(false);
    if (opt.value !== value) {
      onChange(opt.value);
    }
  };

  const handleKeyDown = (event: {
    key?: unknown;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): void => {
    if (disabled) {
      return;
    }
    const key = typeof event.key === "string" ? event.key : "";
    if (!open) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") {
        event.preventDefault?.();
        openAtSelected();
      }
      return;
    }

    if (key === "Escape") {
      event.preventDefault?.();
      event.stopPropagation?.();
      setOpen(false);
      return;
    }
    if (key === "Tab") {
      setOpen(false);
      return;
    }
    if (flatOptions.length === 0) {
      return;
    }
    if (key === "ArrowDown") {
      event.preventDefault?.();
      const next = findNextEnabledIndex(flatOptions, highlightedIndex + 1, 1);
      if (next >= 0) {
        setHighlightedIndex(next);
      }
      return;
    }
    if (key === "ArrowUp") {
      event.preventDefault?.();
      const prev = findNextEnabledIndex(flatOptions, highlightedIndex - 1, -1);
      if (prev >= 0) {
        setHighlightedIndex(prev);
      }
      return;
    }
    if (key === "Home") {
      event.preventDefault?.();
      const first = findNextEnabledIndex(flatOptions, 0, 1);
      if (first >= 0) {
        setHighlightedIndex(first);
      }
      return;
    }
    if (key === "End") {
      event.preventDefault?.();
      const last = findNextEnabledIndex(flatOptions, flatOptions.length - 1, -1);
      if (last >= 0) {
        setHighlightedIndex(last);
      }
      return;
    }
    if (key === "Enter" || key === " ") {
      event.preventDefault?.();
      const candidate = flatOptions[highlightedIndex];
      if (candidate && !candidate.disabled) {
        selectOption(candidate);
      }
    }
  };

  const rootClassName = ["ww-dropdown", size === "sm" ? "ww-dropdown-sm" : "ww-dropdown-md", className]
    .filter(Boolean)
    .join(" ");

  let optionRunningIndex = 0;

  return (
    <div
      ref={containerRef}
      className={rootClassName}
      data-ww-dropdown="true"
      data-open={open ? "true" : "false"}
      data-disabled={disabled ? "true" : "false"}
      data-testid={dataTestId}
      onKeyDown={handleKeyDown}
    >
      <button
        id={id}
        type="button"
        role="combobox"
        className="ww-dropdown-trigger"
        aria-haspopup="listbox"
        aria-expanded={open ? "true" : "false"}
        aria-controls={listboxId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        data-ww-dropdown-trigger="true"
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            openAtSelected();
          }
        }}
      >
        <span className="ww-dropdown-trigger-value">
          {triggerPrefix ? <span className="ww-dropdown-trigger-prefix">{triggerPrefix}</span> : null}
          <span
            className={
              selectedOption ? "ww-dropdown-trigger-label" : "ww-dropdown-trigger-placeholder"
            }
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        {selectedOption?.badge ? (
          <span className="ww-dropdown-trigger-badge">{selectedOption.badge}</span>
        ) : null}
        <span className="ww-dropdown-trigger-caret" aria-hidden="true">
          <DropdownChevron expanded={open} />
        </span>
      </button>

      {open ? (
        <div
          id={listboxId}
          role="listbox"
          className="ww-dropdown-menu"
          aria-label={ariaLabel}
          data-ww-dropdown-menu="true"
        >
          {normalizedGroups.map((group, groupIndex) => {
            const hasVisibleGroupLabel = group.label.trim().length > 0;
            const groupKey = group.id ?? `${group.label}-${groupIndex}`;
            const optionsNodes = group.options.map((opt) => {
              const currentIndex = optionRunningIndex;
              optionRunningIndex += 1;
              const isSelected = opt.value === value;
              const isHighlighted = currentIndex === highlightedIndex;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  className="ww-dropdown-option"
                  aria-selected={isSelected ? "true" : "false"}
                  aria-disabled={opt.disabled ? "true" : undefined}
                  disabled={opt.disabled}
                  data-ww-dropdown-option={opt.value}
                  data-selected={isSelected ? "true" : "false"}
                  data-highlighted={isHighlighted ? "true" : "false"}
                  onMouseEnter={() => {
                    if (!opt.disabled) {
                      setHighlightedIndex(currentIndex);
                    }
                  }}
                  onClick={() => selectOption(opt)}
                >
                  <span className="ww-dropdown-option-row">
                    <span className="ww-dropdown-option-label">{opt.label}</span>
                    <span className="ww-dropdown-option-meta">
                      {opt.badge ? <span className="ww-dropdown-option-badge">{opt.badge}</span> : null}
                      {isSelected ? (
                        <span className="ww-dropdown-option-check" aria-hidden="true">
                          ✓
                        </span>
                      ) : null}
                    </span>
                  </span>
                  {opt.description ? (
                    <span className="ww-dropdown-option-desc">{opt.description}</span>
                  ) : null}
                </button>
              );
            });

            if (hasVisibleGroupLabel) {
              return (
                <div
                  key={groupKey}
                  className="ww-dropdown-group"
                  role="group"
                  aria-label={group.label}
                  data-ww-dropdown-group={group.label}
                >
                  <div className="ww-dropdown-group-label">{group.label}</div>
                  {optionsNodes}
                </div>
              );
            }
            return (
              <div key={groupKey} className="ww-dropdown-group">
                {optionsNodes}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
