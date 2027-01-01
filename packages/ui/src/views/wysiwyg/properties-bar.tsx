/**
 * Structured Document Properties Header (`D006`, `WOS-38`).
 *
 * Replaces Sprint 1's raw `---` YAML fence with calm, human controls for *Title*, *Short sidebar
 * title* (`nav_title`), *Topic folder* (`topic`), *Document type*, *Trust status* (`status`),
 * *Delivery*, and *Scopes* chips. Nothing here ever renders a `---` fence: the raw Markdown stays
 * byte-preserved behind the separate `Markdown source` toggle (`raw_yaml_hidden_by_default`).
 *
 * The `data-atlas-editor-field` hooks on the type / status / scopes controls are the stable,
 * already-shipped `AtlasEditorPane` contract (`WOS-22`), so `D003` governance keeps working
 * unchanged wherever the properties header is mounted.
 */

import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import {
  DELIVERY_STATES,
  EPISTEMIC_STATUSES,
  NODE_TYPES,
  isDeliveryState,
  isEpistemicStatus,
  isNodeType,
  isScopeSelector,
} from "@wikiwiz/core/contracts/ontology.js";
import type {
  DeliveryState,
  EpistemicStatus,
  NodeType,
  ScopeSelector,
} from "@wikiwiz/core/contracts/ontology.js";
import {
  CustomDropdown,
  type CustomDropdownOption,
  describeCertification,
  describeDelivery,
  formatNodeTypeLabel,
  isImeComposingEvent,
} from "../../design-system/index.js";
import type { WikiWizTranslateFn } from "../../contracts.js";
import type { NodeCatalogItem } from "../../contracts.js";
import type { WysiwygDocumentProperties } from "../../contracts.js";
import { wysiwygText } from "./text.js";

export interface WysiwygPropertiesBarProps {
  readonly properties: WysiwygDocumentProperties;
  readonly onChange: (next: WysiwygDocumentProperties) => void;
  readonly catalogItems?: readonly NodeCatalogItem[];
  readonly readOnly?: boolean;
  readonly t?: WikiWizTranslateFn;
  /** Optional identity fields (Document ID & Project file path) tucked into the unified drawer. */
  readonly nodeId?: string;
  readonly onChangeNodeId?: (next: string) => void;
  readonly targetRelativePath?: string;
  readonly onChangeTargetRelativePath?: (next: string) => void;
  /** Controls whether the properties drawer starts expanded (defaults to `false`). */
  readonly defaultExpanded?: boolean;
  /** Optional controlled expansion state for parent validation flows. */
  readonly expanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
}

function parseScopeLines(raw: string): {
  readonly selectors: readonly ScopeSelector[];
  readonly invalid: readonly string[];
} {
  const selectors: ScopeSelector[] = [];
  const invalid: string[] = [];
  for (const part of raw.split(/[\n,]+/u)) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (isScopeSelector(trimmed)) {
      selectors.push(trimmed);
    } else {
      invalid.push(trimmed);
    }
  }
  return { selectors, invalid };
}

function formatScopeChipLabel(scope: string): string {
  if (scope.startsWith("path:")) {
    const stripped = scope
      .slice("path:".length)
      .replace(/\/\*+$/, "")
      .replace(/\/+$/, "");
    return stripped || scope;
  }
  if (scope.startsWith("domain:")) {
    return scope.slice("domain:".length) || scope;
  }
  return scope;
}

export function WysiwygPropertiesBar({
  properties,
  onChange,
  catalogItems,
  readOnly = false,
  t,
  nodeId,
  onChangeNodeId,
  targetRelativePath,
  onChangeTargetRelativePath,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onExpandedChange,
}: WysiwygPropertiesBarProps): JSX.Element {
  const scopeSignature = properties.scopes.join("\n");
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState<boolean>(defaultExpanded);
  const [scopesDraft, setScopesDraft] = useState<string>(scopeSignature);
  const [scopeDraft, setScopeDraft] = useState<string>("");
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [showScopeText, setShowScopeText] = useState<boolean>(false);
  const lastEmittedScopes = useRef<string>(scopeSignature);

  const isExpanded = controlledExpanded ?? uncontrolledExpanded;
  const setExpanded = (next: boolean): void => {
    if (controlledExpanded === undefined) {
      setUncontrolledExpanded(next);
    }
    onExpandedChange?.(next);
  };

  useEffect(() => {
    if (scopeSignature !== lastEmittedScopes.current) {
      lastEmittedScopes.current = scopeSignature;
      setScopesDraft(scopeSignature);
    }
  }, [scopeSignature]);

  const knownTopics = useMemo(() => {
    const topics = new Set<string>();
    for (const item of catalogItems ?? []) {
      const topic = item.topic?.trim();
      if (topic !== undefined && topic.length > 0) {
        topics.add(topic);
      }
    }
    return [...topics].sort((left, right) => left.localeCompare(right));
  }, [catalogItems]);

  const commitScopes = (selectors: readonly ScopeSelector[]): void => {
    if (selectors.length === properties.scopes.length && scopeSignature === selectors.join("\n")) {
      return;
    }
    lastEmittedScopes.current = selectors.join("\n");
    onChange({ ...properties, scopes: selectors });
  };

  const addScope = (raw: string): void => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      setScopeError(null);
      return;
    }
    if (!isScopeSelector(trimmed)) {
      setScopeError(wysiwygText(t, "propertiesInvalidScope"));
      return;
    }
    if (properties.scopes.includes(trimmed)) {
      setScopeError(null);
      setScopeDraft("");
      return;
    }
    setScopeError(null);
    setScopeDraft("");
    commitScopes([...properties.scopes, trimmed]);
  };

  const deliveryLabel = describeDelivery(properties.delivery);
  const summaryParts: string[] = [
    formatNodeTypeLabel(properties.type),
    describeCertification(properties.status).label,
  ];
  const trimmedTopic = properties.topic?.trim();
  if (trimmedTopic && trimmedTopic.length > 0) {
    summaryParts.push(trimmedTopic);
  }
  if (properties.scopes.length > 0) {
    summaryParts.push(
      wysiwygText(
        t,
        properties.scopes.length === 1 ? "propertiesScopeCountOne" : "propertiesScopeCountMany",
        { count: properties.scopes.length },
      ),
    );
  }
  const hasIdentityFields = Boolean(onChangeNodeId || onChangeTargetRelativePath);

  const typeOptions = useMemo<readonly CustomDropdownOption<NodeType>[]>(
    () =>
      NODE_TYPES.map((type) => ({
        value: type,
        label: formatNodeTypeLabel(type),
      })),
    [],
  );

  const statusOptions = useMemo<readonly CustomDropdownOption<EpistemicStatus>[]>(
    () =>
      EPISTEMIC_STATUSES.map((status) => ({
        value: status,
        label: describeCertification(status).label,
      })),
    [],
  );

  const deliveryOptions = useMemo<readonly CustomDropdownOption<DeliveryState | "">[]>(
    () => [
      { value: "", label: wysiwygText(t, "propertiesDeliveryUnset") },
      ...DELIVERY_STATES.map((state) => ({
        value: state,
        label: describeDelivery(state)?.label ?? state,
      })),
    ],
    [t],
  );

  return (
    <section
      className="ww-wy-props"
      data-wysiwyg-properties="true"
      data-wysiwyg-properties-expanded={isExpanded ? "true" : "false"}
      aria-label={wysiwygText(t, "propertiesLabel")}
    >
      <div className="ww-wy-title-row">
        <input
          className="ww-wy-title-input"
          data-wysiwyg-field="title"
          aria-label={wysiwygText(t, "propertiesTitle")}
          placeholder={wysiwygText(t, "propertiesTitlePlaceholder")}
          value={properties.title}
          readOnly={readOnly}
          onChange={(event) => onChange({ ...properties, title: event.currentTarget.value })}
        />
        <span className="ww-wy-prop-field" data-wysiwyg-properties-badge="certification" hidden>
          {describeCertification(properties.status).label}
        </span>
        {deliveryLabel !== null ? (
          <span className="ww-wy-prop-field" data-wysiwyg-properties-badge="delivery" hidden>
            {deliveryLabel.label}
          </span>
        ) : null}
      </div>

      <div className="ww-wy-props-strip" data-wysiwyg-properties-summary="true">
        <span className="ww-wy-props-summary-text">{summaryParts.join(" · ")}</span>
        <button
          type="button"
          className="ww-wy-props-toggle"
          data-wysiwyg-properties-toggle="true"
          aria-expanded={isExpanded ? "true" : "false"}
          onClick={() => setExpanded(!isExpanded)}
        >
          {wysiwygText(t, isExpanded ? "propertiesToggleClose" : "propertiesToggleOpen")}
        </button>
      </div>

      <div
        className="ww-wy-props-drawer"
        data-wysiwyg-properties-drawer={isExpanded ? "open" : "closed"}
        hidden={!isExpanded}
      >
        <div className="ww-wy-props-grid">
          <div
            className="ww-wy-prop-field"
            data-atlas-editor-field="candidateNodeType"
            data-wysiwyg-field="type"
          >
            <span>{wysiwygText(t, "propertiesType")}</span>
            <CustomDropdown<NodeType>
              value={properties.type}
              options={typeOptions}
              disabled={readOnly}
              aria-label={wysiwygText(t, "propertiesType")}
              data-testid="wysiwyg-type"
              onChange={(value) => {
                if (isNodeType(value)) {
                  onChange({ ...properties, type: value });
                }
              }}
            />
          </div>

          <div
            className="ww-wy-prop-field"
            data-atlas-editor-field="candidateEpistemicStatus"
            data-wysiwyg-field="status"
          >
            <span>{wysiwygText(t, "propertiesStatus")}</span>
            <CustomDropdown<EpistemicStatus>
              value={properties.status}
              options={statusOptions}
              disabled={readOnly}
              aria-label={wysiwygText(t, "propertiesStatus")}
              data-testid="wysiwyg-status"
              onChange={(value) => {
                if (isEpistemicStatus(value)) {
                  onChange({ ...properties, status: value });
                }
              }}
            />
          </div>

          <div className="ww-wy-prop-field" data-wysiwyg-field="delivery">
            <span>{wysiwygText(t, "propertiesDelivery")}</span>
            <CustomDropdown<DeliveryState | "">
              value={properties.delivery ?? ""}
              options={deliveryOptions}
              disabled={readOnly}
              aria-label={wysiwygText(t, "propertiesDelivery")}
              data-testid="wysiwyg-delivery"
              onChange={(value) => {
                const next = { ...properties };
                if (isDeliveryState(value)) {
                  onChange({ ...next, delivery: value });
                } else {
                  onChange({ ...next, delivery: undefined });
                }
              }}
            />
          </div>

          <label className="ww-wy-prop-field">
            <span>{wysiwygText(t, "propertiesTopic")}</span>
            <input
              className="ww-input"
              data-wysiwyg-field="topic"
              placeholder={knownTopics[0] ?? wysiwygText(t, "propertiesTopicPlaceholder")}
              value={properties.topic ?? ""}
              readOnly={readOnly}
              onChange={(event) => {
                const value = event.currentTarget.value;
                const next = { ...properties };
                if (value.length > 0) {
                  onChange({ ...next, topic: value });
                } else {
                  onChange({ ...next, topic: undefined });
                }
              }}
            />
          </label>

          <label className="ww-wy-prop-field">
            <span>{wysiwygText(t, "propertiesNavTitle")}</span>
            <input
              className="ww-input"
              data-wysiwyg-field="navTitle"
              placeholder={wysiwygText(t, "propertiesNavTitlePlaceholder")}
              value={properties.navTitle ?? ""}
              readOnly={readOnly}
              onChange={(event) => {
                const value = event.currentTarget.value;
                const next = { ...properties };
                if (value.length > 0) {
                  onChange({ ...next, navTitle: value });
                } else {
                  onChange({ ...next, navTitle: undefined });
                }
              }}
            />
          </label>
        </div>

        <div className="ww-wy-prop-field" data-wysiwyg-properties-group="scopes">
          <span>{wysiwygText(t, "propertiesScopes")}</span>
          <div className="ww-wy-chips">
            {properties.scopes.map((scope) => (
              <button
                key={scope}
                type="button"
                className="ww-wy-chip"
                data-wysiwyg-scope-chip={scope}
                aria-label={wysiwygText(t, "propertiesRemoveScope", { scope })}
                disabled={readOnly}
                onClick={() =>
                  commitScopes(properties.scopes.filter((current) => current !== scope))
                }
              >
                <span className="ww-wy-chip-label">{formatScopeChipLabel(scope)}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
          <div className="ww-wy-scope-add">
            <input
              className="ww-input"
              data-wysiwyg-field="scopeDraft"
              aria-label={wysiwygText(t, "propertiesAddScope")}
              placeholder={wysiwygText(t, "propertiesScopesPlaceholder")}
              value={scopeDraft}
              readOnly={readOnly}
              onChange={(event) => setScopeDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (isImeComposingEvent(event)) {
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault?.();
                  addScope(scopeDraft);
                }
              }}
            />
            <button
              type="button"
              className="ww-btn"
              data-wysiwyg-action="add-scope"
              disabled={readOnly}
              onClick={() => addScope(scopeDraft)}
            >
              {wysiwygText(t, "propertiesAddScope")}
            </button>
            <button
              type="button"
              className="ww-wy-inline-link"
              data-wysiwyg-action="toggle-scope-text"
              aria-pressed={showScopeText ? "true" : "false"}
              onClick={() => setShowScopeText((current) => !current)}
            >
              {showScopeText
                ? wysiwygText(t, "propertiesHideScopesText")
                : wysiwygText(t, "propertiesEditScopesAsText")}
            </button>
          </div>
          {scopeError !== null ? (
            <p className="ww-wy-source-hint" role="alert" data-wysiwyg-scope-error="true">
              {scopeError}
            </p>
          ) : null}
          <div
            className="ww-wy-source"
            data-wysiwyg-scope-text={showScopeText ? "open" : "closed"}
            hidden={!showScopeText}
          >
            <textarea
              className="ww-wy-source-textarea"
              dir="ltr"
              data-atlas-editor-field="scopes"
              aria-label={wysiwygText(t, "propertiesScopes")}
              rows={3}
              value={scopesDraft}
              readOnly={readOnly}
              onChange={(event) => {
                const raw = event.currentTarget.value;
                setScopesDraft(raw);
                const { selectors, invalid } = parseScopeLines(raw);
                setScopeError(
                  invalid.length > 0 ? wysiwygText(t, "propertiesInvalidScope") : null,
                );
                if (invalid.length === 0) {
                  commitScopes(selectors);
                }
              }}
            />
          </div>
        </div>

        {hasIdentityFields ? (
          <div
            className="ww-wy-props-advanced"
            data-wysiwyg-properties-group="identity"
          >
            {onChangeNodeId ? (
              <label className="ww-wy-prop-field">
                <span>{wysiwygText(t, "propertiesNodeId")}</span>
                <input
                  className="ww-input"
                  data-atlas-editor-field="nodeId"
                  placeholder={wysiwygText(t, "propertiesNodeIdPlaceholder")}
                  value={nodeId ?? ""}
                  readOnly={readOnly}
                  onChange={(event) => onChangeNodeId(event.currentTarget.value)}
                />
              </label>
            ) : null}

            {onChangeTargetRelativePath ? (
              <label className="ww-wy-prop-field">
                <span>{wysiwygText(t, "propertiesFilePath")}</span>
                <input
                  className="ww-input"
                  data-atlas-editor-field="targetRelativePath"
                  placeholder={wysiwygText(t, "propertiesFilePathPlaceholder")}
                  value={targetRelativePath ?? ""}
                  readOnly={readOnly}
                  onChange={(event) => onChangeTargetRelativePath(event.currentTarget.value)}
                />
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
