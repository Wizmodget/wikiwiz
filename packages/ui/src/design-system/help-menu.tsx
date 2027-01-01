/**
 * Reworked Plain-English `?` Help Menu (`D024` §4, `WOS-139`).
 *
 * Aligns with `wizmodget.com/wikiwiz` and `D018`–`D024`:
 * - Dual-surface subtitle ("One living wiki, plus the tools your AI needs to search, verify, and keep it current.")
 * - 4 concise scannable rows covering human + AI duality, pre-edit rule verification, self-maintenance
 *   with Inbox for major calls, and local-first privacy across AI tools (`D018` separate/in-project + backup).
 * - Collapsible Keyboard shortcuts section (collapsed by default) listing only verified live shortcuts
 *   (omitting retired `⌘K`).
 * - Calm footer with quiet version/update status on the left (`v1.0.0 · Up to date` or clickable amber
 *   `Update available: vX.Y.Z →` jumping to `Settings -> Updates` via `onOpenUpdates`) and
 *   `Submit feedback ↗` on the right — zero duplicate `Check for updates` button and zero duplicate `Settings` link.
 *
 * Hook discipline (`hooks-after-early-returns-bypass-naive-vnode-harness`): every React hook is
 * declared unconditionally before any early `return`.
 */

import { type JSX, type MouseEvent, useEffect, useRef, useState } from "react";
import type {
  AppCheckUpdateResult,
  WikiWizTranslateFn,
  WikiWizTranslateParams,
} from "../contracts.js";
import { containsDomNode } from "./custom-dropdown.js";

/** Single UI version fallback aligned with the active release cut (`D016`, `WOS-97`). */
export const WIKIWIZ_UI_VERSION = "1.2.0" as const;

/** Public GitHub Issues URL for quiet user feedback (`D016` §4). */
export const WIKIWIZ_FEEDBACK_URL = "https://github.com/wizmodget/wikiwiz/issues" as const;

function interpolateFallback(template: string, params?: WikiWizTranslateParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/gu, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

function detectZhLocale(t: WikiWizTranslateFn | undefined, locale: string | undefined): boolean {
  if (typeof locale === "string" && locale.toLowerCase().startsWith("zh")) {
    return true;
  }
  if (typeof t === "function") {
    const probe = t("helpMenuTitle") || t("helpSubmitFeedback") || "";
    if (/[\u4e00-\u9fff]/u.test(probe)) {
      return true;
    }
  }
  return false;
}

function helpText(
  t: WikiWizTranslateFn | undefined,
  key: string,
  fallback: string,
  params?: WikiWizTranslateParams,
): string {
  if (typeof t === "function") {
    const resolved = t(key, params);
    if (resolved && resolved !== key) {
      return interpolateFallback(resolved, params);
    }
  }
  return interpolateFallback(fallback, params);
}

function helpBilingual(
  t: WikiWizTranslateFn | undefined,
  isZh: boolean,
  key: string,
  enFallback: string,
  zhFallback: string,
  params?: WikiWizTranslateParams,
): string {
  if (typeof t === "function") {
    const resolved = t(key, params);
    if (resolved && resolved !== key) {
      return interpolateFallback(resolved, params);
    }
  }
  return interpolateParamsSafe(isZh ? zhFallback : enFallback, params);
}

function interpolateParamsSafe(template: string, params?: WikiWizTranslateParams): string {
  return interpolateFallback(template, params);
}

function isInsideHelpTrigger(target: unknown): boolean {
  let cursor: { getAttribute?: (name: string) => string | null; parentNode?: unknown } | null =
    target as { getAttribute?: (name: string) => string | null; parentNode?: unknown } | null;
  while (cursor) {
    if (
      typeof cursor.getAttribute === "function" &&
      cursor.getAttribute("data-wikiwiz-help-trigger") === "true"
    ) {
      return true;
    }
    cursor =
      (cursor.parentNode as {
        getAttribute?: (name: string) => string | null;
        parentNode?: unknown;
      } | null | undefined) ?? null;
  }
  return false;
}

export interface HelpMenuButtonProps {
  readonly open: boolean;
  readonly t?: WikiWizTranslateFn;
  readonly onToggle: () => void;
}

/** Discreet `?` toolbar trigger for the plain-English Help menu (`D016`, `D024`). */
export function HelpMenuButton({ open, t, onToggle }: HelpMenuButtonProps): JSX.Element {
  const label = helpText(t, "helpButtonLabel", "Help and how WikiWiz works");
  return (
    <button
      type="button"
      className="ww-help-trigger"
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open ? "true" : "false"}
      data-wikiwiz-help-trigger="true"
      data-help-open={open ? "true" : "false"}
      onClick={onToggle}
    >
      ?
    </button>
  );
}

export interface HelpMenuPopoverProps {
  readonly open: boolean;
  readonly t?: WikiWizTranslateFn;
  readonly locale?: string;
  readonly updateResult?: AppCheckUpdateResult | null;
  /** Retained for caller prop compatibility until `WOS-144`. */
  readonly updateChecking?: boolean;
  /** Retained for caller prop compatibility until `WOS-144`. */
  readonly updateError?: string | null;
  /** Retained for caller prop compatibility until `WOS-144`. */
  readonly updateCheckSupported?: boolean;
  /** Retained for caller prop compatibility until `WOS-144`. */
  readonly onCheckUpdate?: () => void | Promise<void>;
  /** Jumps directly to `Settings -> Updates` when an update is available (`D024` §4). */
  readonly onOpenUpdates?: () => void;
  readonly openExternalUrl?: (url: string) => void | Promise<void>;
  readonly onClose: () => void;
}

/**
 * Reworked plain-English `?` Help popover with click-outside and `Escape` dismissal (`D024` §4).
 */
export function HelpMenuPopover({
  open,
  t,
  locale,
  updateResult = null,
  onOpenUpdates,
  openExternalUrl,
  onClose,
}: HelpMenuPopoverProps): JSX.Element | null {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const isZh = detectZhLocale(t, locale);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const win = typeof globalThis.window !== "undefined" ? globalThis.window : undefined;
    if (!win || typeof win.addEventListener !== "function") {
      return undefined;
    }
    const handleKeyDown = (event: { key?: unknown }): void => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    const handleMouseDown = (event: { target?: unknown }): void => {
      const target = event.target;
      if (!target || !popoverRef.current) {
        return;
      }
      if (containsDomNode(popoverRef.current, target)) {
        return;
      }
      if (isInsideHelpTrigger(target)) {
        return;
      }
      onClose();
    };
    win.addEventListener("keydown", handleKeyDown as EventListener);
    win.addEventListener("mousedown", handleMouseDown as EventListener);
    return () => {
      win.removeEventListener("keydown", handleKeyDown as EventListener);
      win.removeEventListener("mousedown", handleMouseDown as EventListener);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const currentVersion =
    typeof updateResult?.currentVersion === "string" &&
    updateResult.currentVersion.trim().length > 0
      ? updateResult.currentVersion.trim()
      : WIKIWIZ_UI_VERSION;

  const hasUpdateAvailable =
    updateResult?.status === "update-available" &&
    typeof updateResult.latestVersion === "string" &&
    updateResult.latestVersion.trim().length > 0;

  const handleFeedbackClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (typeof openExternalUrl === "function") {
      event.preventDefault();
      void openExternalUrl(WIKIWIZ_FEEDBACK_URL);
    }
  };

  const rows: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly body: string;
  }> = [
    {
      id: "1",
      title: helpBilingual(
        t,
        isZh,
        "helpV2Row1Title",
        "Built for both you and your AI",
        "既适合你，也适合你的 AI",
      ),
      body: helpBilingual(
        t,
        isZh,
        "helpV2Row1Body",
        "Readable docs for your team, plus instant search and rule checks so every AI assistant stays aligned with how you work.",
        "既为团队提供清晰可读的文档，也为 AI 助手提供即时检索与规则校验，让每次协作始终一致。",
      ),
    },
    {
      id: "2",
      title: helpBilingual(
        t,
        isZh,
        "helpV2Row2Title",
        "Agents verify against your rules before editing",
        "AI 在修改前先核对你的规则",
      ),
      body: helpBilingual(
        t,
        isZh,
        "helpV2Row2Body",
        "Before changing code or configs, AI tools check relevant decisions and known pitfalls so past mistakes stay solved.",
        "在改动代码或配置前，AI 会先查阅相关决策与已知陷阱，避免重复踩坑。",
      ),
    },
    {
      id: "3",
      title: helpBilingual(
        t,
        isZh,
        "helpV2Row3Title",
        "Maintains itself, with Inbox for big calls",
        "日常自动维护，重大改动入收件箱",
      ),
      body: helpBilingual(
        t,
        isZh,
        "helpV2Row3Body",
        "Routine updates save quietly with 1-click Undo, Sweeper spots drift and duplicates, and major changes wait in Inbox for your OK.",
        "常规更新静默保存并支持一键撤销，清扫器自动发现漂移与重复，重大修改留在收件箱等待你拍板。",
      ),
    },
    {
      id: "4",
      title: helpBilingual(
        t,
        isZh,
        "helpV2Row4Title",
        "Private on your computer, across every AI tool",
        "本地私密存储，跨工具通用",
      ),
      body: helpBilingual(
        t,
        isZh,
        "helpV2Row4Body",
        "Plain Markdown kept separate from your project files or inside your project folder, with optional private backup across devices.",
        "纯 Markdown 可独立存放或留在项目文件夹内，并支持可选的私有跨设备备份。",
      ),
    },
  ];

  const shortcutRows: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly keys: readonly string[];
  }> = [
    {
      id: "search-ask",
      label: isZh ? "搜索或提问" : "Search or ask",
      keys: ["/", "⌘⇧K"],
    },
    {
      id: "inline-draft",
      label: isZh ? "批准内联草稿 · 撤销上次批准" : "Approve inline draft · Undo last approval",
      keys: ["⌘↵", "⌘Z"],
    },
    {
      id: "inbox-triage",
      label: isZh ? "收件箱导航与处理" : "Inbox navigation & triage",
      keys: ["j", "k", "a", "e", "d"],
    },
    {
      id: "editor-format",
      label: isZh ? "编辑器格式" : "Editor formatting",
      keys: ["⌘B", "⌘I", "⌘E"],
    },
    {
      id: "close",
      label: isZh ? "关闭菜单或搜索" : "Close menu or search",
      keys: ["Esc"],
    },
  ];

  return (
    <div
      ref={popoverRef}
      className="ww-help-popover"
      role="dialog"
      aria-label={helpText(t, "helpMenuTitle", "How WikiWiz works")}
      data-wikiwiz-help-popover="true"
    >
      <div className="ww-help-header">
        <div className="ww-help-header-copy">
          <h2 className="ww-help-title">
            {helpText(t, "helpMenuTitle", "How WikiWiz works")}
          </h2>
          <p className="ww-help-subtitle" data-wikiwiz-help-subtitle="true">
            {helpBilingual(
              t,
              isZh,
              "helpV2Subtitle",
              "One living wiki, plus the tools your AI needs to search, verify, and keep it current.",
              "一个活的知识库，加上你的 AI 用于检索、校验和持续维护的工具。",
            )}
          </p>
        </div>
        <button
          type="button"
          className="ww-help-close"
          aria-label={helpText(t, "helpClose", "Close")}
          data-wikiwiz-help-action="close"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="ww-help-rows" data-wikiwiz-help-rows="true">
        {rows.map((row) => (
          <div key={row.id} className="ww-help-row" data-wikiwiz-help-row={row.id}>
            <div className="ww-help-row-title">{row.title}</div>
            <div className="ww-help-row-body">{row.body}</div>
          </div>
        ))}
      </div>

      <div className="ww-help-shortcuts" data-wikiwiz-help-shortcuts="true">
        <button
          type="button"
          className="ww-help-shortcuts-toggle"
          aria-expanded={shortcutsOpen ? "true" : "false"}
          data-wikiwiz-help-action="toggle-shortcuts"
          onClick={() => setShortcutsOpen((prev) => !prev)}
        >
          <span>{isZh ? "键盘快捷键" : "Keyboard shortcuts"}</span>
          <span aria-hidden="true">{shortcutsOpen ? "▾" : "▸"}</span>
        </button>

        {shortcutsOpen ? (
          <div className="ww-help-shortcuts-list" data-wikiwiz-help-shortcuts-list="true">
            {shortcutRows.map((item) => (
              <div
                key={item.id}
                className="ww-help-shortcut-row"
                data-wikiwiz-help-shortcut={item.id}
              >
                <span className="ww-help-shortcut-label">{item.label}</span>
                <span className="ww-help-shortcut-keys">
                  {item.keys.map((keyLabel) => (
                    <kbd key={keyLabel} className="ww-help-kbd">
                      {keyLabel}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <footer className="ww-help-footer" data-wikiwiz-help-footer="true">
        <div className="ww-help-footer-status">
          {hasUpdateAvailable ? (
            <button
              type="button"
              className="ww-help-update-available"
              data-wikiwiz-help-action="open-updates"
              onClick={() => {
                onOpenUpdates?.();
                onClose();
              }}
            >
              {isZh
                ? `发现新版本：v${updateResult.latestVersion} →`
                : `Update available: v${updateResult.latestVersion} →`}
            </button>
          ) : (
            <span
              className="ww-help-version"
              data-wikiwiz-help-version={currentVersion}
            >
              {updateResult?.status === "offline"
                ? `v${currentVersion} · ${isZh ? "离线" : "Offline"}`
                : updateResult?.status === "disabled"
                  ? `v${currentVersion} · ${isZh ? "自动检查已关闭" : "Automatic checks off"}`
                  : updateResult?.status === "error"
                    ? `v${currentVersion} · ${isZh ? "检查失败" : "Check failed"}`
                    : `v${currentVersion} · ${isZh ? "已是最新" : "Up to date"}`}
            </span>
          )}
        </div>

        <a
          className="ww-help-feedback-link"
          href={WIKIWIZ_FEEDBACK_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-wikiwiz-help-action="submit-feedback"
          onClick={handleFeedbackClick}
        >
          {helpText(t, "helpSubmitFeedback", "Submit feedback")} ↗
        </a>
      </footer>
    </div>
  );
}
