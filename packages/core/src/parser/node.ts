/**
 * Canonical WikiWiz Markdown node parser (`WOS-9`).
 *
 * Turns one `<id>.md` UTF-8 document (YAML frontmatter + Markdown body) into a
 * locked `WikiNode` contract value, plus line-accurate structural diagnostics.
 * The parser is pure and deterministic: it never throws, never touches the
 * filesystem, and never depends on Git.
 *
 * Anatomy enforced (`spec-node-anatomy-and-ontology` §1):
 * - frontmatter is the leading `--- ... ---` fence; **no fence** => `MISSING_FRONTMATTER`
 * - `id` is required and (for `.md` paths) must match the file basename
 * - `type`/`status` default to `note`/`exploratory`; `delivery` is optional
 * - `owners`/`scopes`/`invariants`/`links` are validated against `wizos-core-v1`;
 *   `owners` must be a non-empty array (the `verifyGraph` invariant, reported here too)
 * - `needs_review` is a strict YAML boolean (`true`/`false`); any other YAML type is
 *   a `YAML_SYNTAX_ERROR` and the field is dropped rather than coerced
 * - `title` falls back to `id`, `wikilinks` are prose `[[id]]` links outside code
 * - `contentSha256` hashes the raw document bytes exactly as received
 */

import { createHash } from "node:crypto";

import {
  MAX_NAV_TITLE_CHARS,
  MAX_TOPIC_CHARS,
  isDeliveryState,
  isEpistemicStatus,
  isLinkVerb,
  isNodeType,
  parseScopeSelector,
} from "../contracts/index.js";
import type {
  DeliveryState,
  EpistemicStatus,
  InvariantScalar,
  InvariantValue,
  LinkVerb,
  NodeDiagnostic,
  NodeDiagnosticCode,
  NodeInvariants,
  NodeLinks,
  NodeType,
  ScopeSelector,
  WikiNode,
} from "../contracts/index.js";
import type {
  ParseWikiNodeInput,
  ParseWikiNodeResult,
  YamlMapping,
  YamlValue,
} from "./types.js";
import { parseYamlDocument } from "./yaml.js";

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;
const TITLE_PATTERN = /^#\s+(.+?)\s*$/;
const WIKILINK_PATTERN = /\[\[([a-zA-Z0-9_./:-]+)\]\]/g;

function stripLeadingBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

function isYamlMapping(value: YamlValue): value is YamlMapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isYamlArray(value: YamlValue): value is readonly YamlValue[] {
  return Array.isArray(value);
}

function readField(mapping: YamlMapping, key: string): YamlValue | undefined {
  return Object.prototype.hasOwnProperty.call(mapping, key) ? mapping[key] : undefined;
}

function isInvariantScalar(value: YamlValue): value is InvariantScalar {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  return false;
}

function isInvariantValue(value: YamlValue): value is InvariantValue {
  if (isYamlArray(value)) return value.every((entry) => isInvariantScalar(entry));
  return isInvariantScalar(value);
}

/**
 * Extracts the node title from the body's **leading** Markdown H1 (`# ...`).
 *
 * Only the first non-blank body line is eligible: a body that opens with prose is
 * not retitled by a later heading, matching `spec-node-anatomy-and-ontology` §1
 * ("leading `# Heading` titles"). Falls back to `id` at the call site when this
 * returns `null`.
 */
export function extractNodeTitle(bodyMarkdown: string): string | null {
  for (const line of bodyMarkdown.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const match = TITLE_PATTERN.exec(line);
    return match !== null ? (match[1] ?? "").trim() : null;
  }
  return null;
}

/**
 * Removes fenced code blocks (``` or ~~~ fences, any run length >= 3) and inline
 * code spans (backtick runs matched by equal-length closing runs) before wikilink
 * extraction, so code samples never leak prose links.
 *
 * Indented (4-space) code blocks are intentionally out of scope: the ticket requires
 * fenced/inline code exclusion, and `Scripts/check-wiki-graph.sh` shares that
 * assumption.
 */
function stripMarkdownCode(markdown: string): string {
  const keptLines: string[] = [];
  let openFence: { readonly marker: "`" | "~"; readonly length: number } | null = null;

  for (const rawLine of markdown.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const fence = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (openFence === null) {
      if (fence !== null) {
        const markerRun = fence[2] ?? "";
        const infoString = fence[3] ?? "";
        const marker = markerRun.charAt(0);
        // CommonMark: a backtick info string may not contain a backtick.
        if (marker === "`" && infoString.includes("`")) {
          keptLines.push(line);
          continue;
        }
        openFence = { marker: marker === "~" ? "~" : "`", length: markerRun.length };
        continue;
      }
      keptLines.push(line);
      continue;
    }
    // Inside a fence: every line is code (including the closing fence line).
    if (fence !== null) {
      const markerRun = fence[2] ?? "";
      const remainder = (fence[3] ?? "").trim();
      if (
        markerRun.charAt(0) === openFence.marker &&
        markerRun.length >= openFence.length &&
        remainder === ""
      ) {
        openFence = null;
      }
    }
  }

  const text = keptLines.join("\n");
  let result = "";
  let cursor = 0;
  while (cursor < text.length) {
    const character = text.charAt(cursor);
    if (character !== "`") {
      result += character;
      cursor += 1;
      continue;
    }
    let runEnd = cursor;
    while (runEnd < text.length && text.charAt(runEnd) === "`") {
      runEnd += 1;
    }
    const runLength = runEnd - cursor;
    const nextNewline = text.indexOf("\n", runEnd);
    const lineEnd = nextNewline === -1 ? text.length : nextNewline;
    let matchEnd = -1;
    let probe = runEnd;
    while (probe < lineEnd) {
      if (text.charAt(probe) !== "`") {
        probe += 1;
        continue;
      }
      let probeEnd = probe;
      while (probeEnd < lineEnd && text.charAt(probeEnd) === "`") {
        probeEnd += 1;
      }
      if (probeEnd - probe === runLength) {
        matchEnd = probeEnd;
        break;
      }
      probe = probeEnd;
    }
    if (matchEnd === -1) {
      // Unmatched backtick run cannot open a code span; keep it as prose.
      result += text.slice(cursor, runEnd);
      cursor = runEnd;
      continue;
    }
    cursor = matchEnd;
  }
  return result;
}

/**
 * Extracts deduplicated prose `[[target]]` wikilinks, ignoring fenced code blocks
 * (``` and ~~~, closed or still being authored) and inline code spans.
 * First-occurrence order wins.
 */
export function extractWikilinks(bodyMarkdown: string): readonly string[] {
  const withoutCode = stripMarkdownCode(bodyMarkdown);
  const seen = new Set<string>();
  const wikilinks: string[] = [];
  for (const match of withoutCode.matchAll(WIKILINK_PATTERN)) {
    const target = match[1];
    if (target === undefined || seen.has(target)) continue;
    seen.add(target);
    wikilinks.push(target);
  }
  return wikilinks;
}

/** Lowercase 64-char hex SHA-256 of the raw UTF-8 Markdown bytes. */
export function computeContentSha256(rawMarkdown: string): string {
  return createHash("sha256").update(rawMarkdown, "utf8").digest("hex");
}

/**
 * Parses one canonical WikiWiz Markdown node.
 *
 * Returns `node: null` only when the document has no frontmatter fence or no
 * usable `id`; all other schema violations recover to documented defaults and are
 * reported as diagnostics so a single malformed file cannot break a vault load.
 */
export function parseWikiNode(input: ParseWikiNodeInput): ParseWikiNodeResult {
  const rawMarkdown = input.rawMarkdown;
  const frontmatterMatch = FRONTMATTER_PATTERN.exec(stripLeadingBom(rawMarkdown));
  if (frontmatterMatch === null) {
    return {
      node: null,
      diagnostics: [
        {
          code: "MISSING_FRONTMATTER",
          severity: "error",
          message: 'missing YAML frontmatter block delimited by "---" fences',
          relativePath: input.relativePath,
          line: 1,
        },
      ],
    };
  }

  const frontmatterText = frontmatterMatch[1] ?? "";
  const body = (frontmatterMatch[2] ?? "").trimStart();
  const yaml = parseYamlDocument(frontmatterText, {
    relativePath: input.relativePath,
    lineOffset: 1,
  });
  const keyLines = yaml.keyLines;
  const diagnostics: NodeDiagnostic[] = [...yaml.diagnostics];

  const report = (code: NodeDiagnosticCode, message: string, line?: number): void => {
    diagnostics.push({
      code,
      severity: "error",
      message,
      ...(line !== undefined ? { line } : {}),
      relativePath: input.relativePath,
    });
  };
  const lineOf = (path: string): number | undefined => keyLines.get(path);
  const elementLineOf = (basePath: string, elementPath: string): number | undefined =>
    keyLines.get(elementPath) ?? keyLines.get(basePath);

  const frontmatter = yaml.value;

  const rawId = readField(frontmatter, "id");
  const id = typeof rawId === "string" && rawId.trim().length > 0 ? rawId : undefined;
  if (id === undefined) {
    report(
      "MISSING_NODE_ID",
      'frontmatter must declare a non-empty string "id"',
      lineOf("id"),
    );
    return { node: null, diagnostics };
  }

  if (input.relativePath.endsWith(".md")) {
    const pathStart = input.relativePath.lastIndexOf("/") + 1;
    const basename = input.relativePath.slice(pathStart, input.relativePath.length - 3);
    if (basename !== id) {
      report(
        "FILENAME_ID_MISMATCH",
        `frontmatter id "${id}" does not match filename "${basename}.md"`,
        lineOf("id"),
      );
    }
  }

  const rawType = readField(frontmatter, "type");
  let type: NodeType = "note";
  if (rawType !== undefined) {
    if (typeof rawType === "string" && isNodeType(rawType)) {
      type = rawType;
    } else {
      report(
        "INVALID_NODE_TYPE",
        `invalid node type ${JSON.stringify(rawType)}; falling back to "note"`,
        lineOf("type"),
      );
    }
  }

  const rawStatus = readField(frontmatter, "status");
  let status: EpistemicStatus = "exploratory";
  if (rawStatus !== undefined) {
    if (typeof rawStatus === "string" && isEpistemicStatus(rawStatus)) {
      status = rawStatus;
    } else {
      report(
        "INVALID_EPISTEMIC_STATUS",
        `invalid epistemic status ${JSON.stringify(rawStatus)}; falling back to "exploratory"`,
        lineOf("status"),
      );
    }
  }

  const rawDelivery = readField(frontmatter, "delivery");
  let delivery: DeliveryState | undefined;
  if (rawDelivery !== undefined) {
    if (typeof rawDelivery === "string" && isDeliveryState(rawDelivery)) {
      delivery = rawDelivery;
    } else {
      report(
        "INVALID_DELIVERY_STATE",
        `invalid delivery state ${JSON.stringify(rawDelivery)}; dropping the field`,
        lineOf("delivery"),
      );
    }
  }

  const rawNavTitle = readField(frontmatter, "nav_title");
  let navTitle: string | undefined;
  if (rawNavTitle !== undefined) {
    if (typeof rawNavTitle !== "string") {
      report(
        "INVALID_NAV_TITLE",
        `"nav_title" must be a non-empty string <= ${MAX_NAV_TITLE_CHARS} chars, got ${JSON.stringify(rawNavTitle)}; dropping the field`,
        lineOf("nav_title"),
      );
    } else {
      const trimmedNav = rawNavTitle.trim();
      if (trimmedNav.length === 0 || /[\r\n]/u.test(trimmedNav)) {
        report(
          "INVALID_NAV_TITLE",
          '"nav_title" must be a non-empty single-line string; dropping the field',
          lineOf("nav_title"),
        );
      } else if (trimmedNav.length > MAX_NAV_TITLE_CHARS) {
        report(
          "INVALID_NAV_TITLE",
          `"nav_title" exceeds ${MAX_NAV_TITLE_CHARS} characters (${trimmedNav.length} chars): ${JSON.stringify(trimmedNav)}; dropping the field`,
          lineOf("nav_title"),
        );
      } else {
        navTitle = trimmedNav;
      }
    }
  }

  const rawTopic = readField(frontmatter, "topic");
  let topic: string | undefined;
  if (rawTopic !== undefined) {
    if (typeof rawTopic !== "string") {
      report(
        "INVALID_TOPIC",
        `"topic" must be a non-empty string <= ${MAX_TOPIC_CHARS} chars, got ${JSON.stringify(rawTopic)}; dropping the field`,
        lineOf("topic"),
      );
    } else {
      const trimmedTopic = rawTopic.trim();
      if (trimmedTopic.length === 0 || /[\r\n]/u.test(trimmedTopic)) {
        report(
          "INVALID_TOPIC",
          '"topic" must be a non-empty single-line string; dropping the field',
          lineOf("topic"),
        );
      } else if (trimmedTopic.length > MAX_TOPIC_CHARS) {
        report(
          "INVALID_TOPIC",
          `"topic" exceeds ${MAX_TOPIC_CHARS} characters (${trimmedTopic.length} chars): ${JSON.stringify(trimmedTopic)}; dropping the field`,
          lineOf("topic"),
        );
      } else {
        topic = trimmedTopic;
      }
    }
  }

  const rawOwners = readField(frontmatter, "owners");
  const owners: string[] = [];
  if (rawOwners === undefined) {
    report(
      "INVALID_OWNERS",
      'frontmatter must declare "owners" as an array of non-empty strings',
      lineOf("owners"),
    );
  } else if (!isYamlArray(rawOwners)) {
    report(
      "INVALID_OWNERS",
      '"owners" must be an array of non-empty strings',
      lineOf("owners"),
    );
  } else if (rawOwners.length === 0) {
    // `verifyGraph`'s `isValidOwners` requires a non-empty array; report the same
    // invariant at parse time (with a line) and let `verifyGraph` suppress its
    // byte-identical graph-level duplicate via its load-diagnostic dedupe.
    report(
      "INVALID_OWNERS",
      '"owners" must declare at least one owner; an empty array is invalid',
      lineOf("owners"),
    );
  } else {
    let hasInvalidEntry = false;
    let firstInvalidLine: number | undefined;
    for (let i = 0; i < rawOwners.length; i += 1) {
      const entry = rawOwners[i];
      if (typeof entry === "string" && entry.trim().length > 0) {
        owners.push(entry);
      } else if (!hasInvalidEntry) {
        hasInvalidEntry = true;
        firstInvalidLine = elementLineOf("owners", `owners[${i}]`);
      }
    }
    if (hasInvalidEntry) {
      report(
        "INVALID_OWNERS",
        '"owners" entries must be non-empty strings; invalid entries were dropped',
        firstInvalidLine ?? lineOf("owners"),
      );
    }
  }

  const rawScopes = readField(frontmatter, "scopes");
  const scopes: ScopeSelector[] = [];
  if (rawScopes !== undefined) {
    if (!isYamlArray(rawScopes)) {
      report(
        "INVALID_SCOPE_SELECTOR",
        '"scopes" must be an array of "<namespace>:<pattern>" selectors',
        lineOf("scopes"),
      );
    } else {
      for (let i = 0; i < rawScopes.length; i += 1) {
        const entry = rawScopes[i];
        const parsed = typeof entry === "string" ? parseScopeSelector(entry) : null;
        if (parsed === null) {
          report(
            "INVALID_SCOPE_SELECTOR",
            `invalid scope selector ${JSON.stringify(entry)}; dropping it`,
            elementLineOf("scopes", `scopes[${i}]`),
          );
        } else {
          scopes.push(parsed.raw);
        }
      }
    }
  }

  const rawInvariants = readField(frontmatter, "invariants");
  const invariants: Record<string, InvariantValue> = {};
  if (rawInvariants !== undefined) {
    if (!isYamlMapping(rawInvariants)) {
      report(
        "INVALID_INVARIANTS",
        '"invariants" must be a mapping of scalar or scalar-array values',
        lineOf("invariants"),
      );
    } else {
      for (const invariantKey of Object.keys(rawInvariants)) {
        const value = rawInvariants[invariantKey];
        if (value !== undefined && isInvariantValue(value)) {
          invariants[invariantKey] = value;
        } else {
          report(
            "INVALID_INVARIANTS",
            `invalid invariant value for "${invariantKey}"; dropping it`,
            lineOf(`invariants.${invariantKey}`) ?? lineOf("invariants"),
          );
        }
      }
    }
  }

  const rawLinks = readField(frontmatter, "links");
  const links: Partial<Record<LinkVerb, readonly string[]>> = {};
  if (rawLinks !== undefined) {
    if (!isYamlMapping(rawLinks)) {
      report("INVALID_LINK_TARGET", '"links" must be a mapping of verbs to targets', lineOf("links"));
    } else {
      for (const verbKey of Object.keys(rawLinks)) {
        if (!isLinkVerb(verbKey)) {
          report(
            "UNKNOWN_LINK_VERB",
            `unknown link verb "${verbKey}"; dropping it`,
            lineOf(`links.${verbKey}`) ?? lineOf("links"),
          );
          continue;
        }
        const rawTargets = rawLinks[verbKey];
        if (rawTargets === undefined || !isYamlArray(rawTargets)) {
          report(
            "INVALID_LINK_TARGET",
            `"links.${verbKey}" must be an array of non-empty strings`,
            lineOf(`links.${verbKey}`) ?? lineOf("links"),
          );
          continue;
        }
        const targets: string[] = [];
        let hasInvalidTarget = false;
        let firstInvalidLine: number | undefined;
        for (let i = 0; i < rawTargets.length; i += 1) {
          const target = rawTargets[i];
          if (typeof target === "string" && target.trim().length > 0) {
            targets.push(target);
          } else if (!hasInvalidTarget) {
            hasInvalidTarget = true;
            firstInvalidLine =
              keyLines.get(`links.${verbKey}[${i}]`) ?? lineOf(`links.${verbKey}`);
          }
        }
        if (hasInvalidTarget) {
          report(
            "INVALID_LINK_TARGET",
            `"links.${verbKey}" entries must be non-empty strings; invalid entries were dropped`,
            firstInvalidLine ?? lineOf(`links.${verbKey}`),
          );
        }
        links[verbKey] = targets;
      }
    }
  }

  const rawNeedsReview = readField(frontmatter, "needs_review");
  let needsReview = false;
  if (rawNeedsReview !== undefined) {
    if (typeof rawNeedsReview === "boolean") {
      needsReview = rawNeedsReview;
    } else {
      // `needs_review` is a boolean contract field: `"true"`, `1`, `null`, arrays, and
      // mappings must never silently coerce to a review flag (or silently drop it).
      report(
        "YAML_SYNTAX_ERROR",
        `"needs_review" must be a YAML boolean (true or false), got ${JSON.stringify(rawNeedsReview)}; dropping the field`,
        lineOf("needs_review"),
      );
    }
  }

  const title = extractNodeTitle(body) ?? id;
  const node: WikiNode = {
    id,
    type,
    status,
    ...(delivery !== undefined ? { delivery } : {}),
    ...(navTitle !== undefined ? { navTitle } : {}),
    ...(topic !== undefined ? { topic } : {}),
    owners,
    scopes,
    invariants: invariants as NodeInvariants,
    links: links as NodeLinks,
    ...(needsReview ? { needsReview: true } : {}),
    title,
    body,
    rawMarkdown,
    wikilinks: extractWikilinks(body),
    provenance: {
      workspaceId: input.workspaceId,
      vaultRole: input.vaultRole,
      inherited: input.inherited,
      ...(input.originKind !== undefined ? { originKind: input.originKind } : {}),
      ...(input.originWorkspaceId !== undefined
        ? { originWorkspaceId: input.originWorkspaceId }
        : {}),
      ...(input.originWorkspaceName !== undefined
        ? { originWorkspaceName: input.originWorkspaceName }
        : {}),
      sourceRef: input.sourceRef,
      commitSha: input.commitSha,
      blobSha: input.blobSha,
      contentSha256: computeContentSha256(rawMarkdown),
      relativePath: input.relativePath,
    },
  };

  return { node, diagnostics };
}
