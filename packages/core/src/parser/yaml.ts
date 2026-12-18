/**
 * Deterministic, zero-dependency YAML subset parser (`WOS-9`).
 *
 * Scope is intentionally narrow and locked to the shapes WikiWiz actually stores
 * in `.wikiwiz/config.yaml` and node frontmatter:
 *
 * - mappings (`key: value`) nested by indentation, with dotted-path `keyLines`
 * - block sequences (`- <scalar|inline-array>`) under a key
 * - inline arrays (`[a, b]`) of scalar members
 * - single-quoted (literal, `''` escapes) and double-quoted (JSON-ish escapes) scalars
 * - unquoted scalars: trimmed strings, `true`/`false`, `null`/`~`, finite YAML numbers
 * - `#` comments at start-of-line or after whitespace, outside quotes
 * - LF and CRLF line endings, optional leading UTF-8 BOM
 *
 * Deliberately unsupported (reported as `YAML_SYNTAX_ERROR`, never thrown):
 * block scalars (`|`, `>`), flow mappings (`{...}`), document markers (`---`, `...`),
 * tab characters used for indentation, and duplicate keys within one mapping.
 *
 * Recovery is line-oriented: one diagnostic per malformed line/construct, the
 * offending entry is dropped (or preserved as `null` for explicitly unsupported
 * constructs), already-parsed siblings are retained, and parsing continues. Duplicate
 * keys keep YAML's last-wins recovery but are reported at the duplicate's own line.
 */

import type { NodeDiagnostic } from "../contracts/index.js";
import type {
  ParseYamlOptions,
  YamlDocument,
  YamlMapping,
  YamlScalar,
  YamlValue,
} from "./types.js";

const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const BLOCK_SCALAR_INDICATOR = /^[|>](?:[+-]?\d*|\d+[+-])$/;
const DOCUMENT_MARKER = /^(?:---|\.\.\.)(?:\s|$)/;
const LEADING_WHITESPACE = /^[ \t]*/;
const MAPPING_ENTRY = /^([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/;
const NESTED_MAPPING_IN_SEQUENCE = /^[A-Za-z0-9_.-]+:(?:[ \t]|$)/;

interface MappingFrame {
  readonly kind: "map";
  readonly indent: number;
  readonly path: string;
  readonly map: Record<string, YamlValue>;
  /**
   * Keys already declared in this exact mapping (YAML forbids duplicates). Scoped to
   * the frame so identical keys in sibling/nested mappings remain legal.
   */
  readonly seenKeys: Set<string>;
  pendingKey?: string;
  pendingKeyPath?: string;
}

interface SequenceFrame {
  readonly kind: "seq";
  readonly indent: number;
  readonly path: string;
  readonly items: YamlValue[];
}

type Frame = MappingFrame | SequenceFrame;

interface QuotedParse {
  readonly value: string;
  readonly end: number;
}

interface ValueParseSuccess {
  readonly ok: true;
  readonly value: YamlValue;
}

interface ValueParseFailure {
  readonly ok: false;
  readonly unsupported: boolean;
  readonly blockScalar: boolean;
}

type ValueParseResult = ValueParseSuccess | ValueParseFailure;

const FAILURE: ValueParseFailure = { ok: false, unsupported: false, blockScalar: false };

function parsePlainScalar(text: string): YamlScalar {
  if (text === "") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null" || text === "~") return null;
  if (NUMBER_PATTERN.test(text)) return Number(text);
  return text;
}

/** Cuts a trailing `# comment` that starts a comment token (start-of-line or after whitespace). */
function stripTrailingComment(text: string): string {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (ch !== "#" || i === 0) continue;
    const previous = text.charAt(i - 1);
    if (previous === " " || previous === "\t") return text.slice(0, i);
  }
  return text;
}

function parseYamlDocument(
  source: string,
  options?: ParseYamlOptions,
): YamlDocument {
  const relativePath = options?.relativePath;
  const lineOffset = options?.lineOffset ?? 0;
  const diagnostics: NodeDiagnostic[] = [];
  const keyLines = new Map<string, number>();

  const report = (lineIndex: number, message: string): void => {
    diagnostics.push({
      code: "YAML_SYNTAX_ERROR",
      severity: "error",
      message,
      ...(relativePath !== undefined ? { relativePath } : {}),
      line: lineOffset + lineIndex + 1,
    });
  };
  const lineNumber = (lineIndex: number): number => lineOffset + lineIndex + 1;

  const text = source.startsWith("\uFEFF") ? source.slice(1) : source;
  const lines = text.split("\n");

  const skipIndentedBlock = (start: number, parentIndent: number): number => {
    let cursor = start;
    while (cursor < lines.length) {
      const raw = lines[cursor];
      if (raw === undefined) break;
      const current = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (current.trim() === "") {
        cursor += 1;
        continue;
      }
      const currentIndent = (LEADING_WHITESPACE.exec(current)?.[0] ?? "").length;
      if (currentIndent <= parentIndent) break;
      cursor += 1;
    }
    return cursor;
  };

  const parseDoubleQuotedAt = (
    valueText: string,
    start: number,
    lineIndex: number,
  ): QuotedParse | null => {
    let value = "";
    let cursor = start + 1;
    while (cursor < valueText.length) {
      const ch = valueText.charAt(cursor);
      if (ch === '"') return { value, end: cursor + 1 };
      if (ch === "\\") {
        const escaped = valueText.charAt(cursor + 1);
        switch (escaped) {
          case "\\":
            value += "\\";
            cursor += 2;
            break;
          case '"':
            value += '"';
            cursor += 2;
            break;
          case "n":
            value += "\n";
            cursor += 2;
            break;
          case "r":
            value += "\r";
            cursor += 2;
            break;
          case "t":
            value += "\t";
            cursor += 2;
            break;
          case "u": {
            const hex = valueText.slice(cursor + 2, cursor + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              report(lineIndex, "invalid \\u escape in double-quoted scalar");
              return null;
            }
            value += String.fromCharCode(parseInt(hex, 16));
            cursor += 6;
            break;
          }
          default:
            report(lineIndex, "invalid escape sequence in double-quoted scalar");
            return null;
        }
        continue;
      }
      value += ch;
      cursor += 1;
    }
    report(lineIndex, "unterminated double-quoted scalar");
    return null;
  };

  const parseSingleQuotedAt = (
    valueText: string,
    start: number,
    lineIndex: number,
  ): QuotedParse | null => {
    let value = "";
    let cursor = start + 1;
    while (cursor < valueText.length) {
      const ch = valueText.charAt(cursor);
      if (ch === "'") {
        if (valueText.charAt(cursor + 1) === "'") {
          value += "'";
          cursor += 2;
          continue;
        }
        return { value, end: cursor + 1 };
      }
      value += ch;
      cursor += 1;
    }
    report(lineIndex, "unterminated single-quoted scalar");
    return null;
  };

  const parseFlowArray = (valueText: string, lineIndex: number): YamlValue[] | null => {
    const items: YamlValue[] = [];
    let cursor = 1;

    const skipSpaces = (): void => {
      while (cursor < valueText.length) {
        const ch = valueText.charAt(cursor);
        if (ch !== " " && ch !== "\t") return;
        cursor += 1;
      }
    };
    const checkTrailing = (): boolean => {
      const trailing = valueText.slice(cursor).trim();
      if (trailing === "" || trailing.startsWith("#")) return true;
      report(lineIndex, "unexpected trailing characters after inline array");
      return false;
    };

    skipSpaces();
    if (valueText.charAt(cursor) === "]") {
      cursor += 1;
      return checkTrailing() ? items : null;
    }

    while (cursor < valueText.length) {
      skipSpaces();
      const ch = valueText.charAt(cursor);
      if (ch === "") {
        report(lineIndex, "unterminated inline array (missing ']')");
        return null;
      }
      if (ch === "]") {
        report(lineIndex, "empty inline array element");
        return null;
      }

      let value: YamlScalar;
      if (ch === '"' || ch === "'") {
        const quoted =
          ch === '"'
            ? parseDoubleQuotedAt(valueText, cursor, lineIndex)
            : parseSingleQuotedAt(valueText, cursor, lineIndex);
        if (quoted === null) return null;
        value = quoted.value;
        cursor = quoted.end;
      } else if (ch === "[" || ch === "{") {
        report(lineIndex, "nested flow collections are not supported");
        return null;
      } else {
        const start = cursor;
        while (cursor < valueText.length) {
          const current = valueText.charAt(cursor);
          if (current === "," || current === "]") break;
          cursor += 1;
        }
        const raw = valueText.slice(start, cursor).trim();
        if (raw === "") {
          report(lineIndex, "empty inline array element");
          return null;
        }
        value = parsePlainScalar(raw);
      }
      items.push(value);
      skipSpaces();
      const separator = valueText.charAt(cursor);
      if (separator === ",") {
        cursor += 1;
        continue;
      }
      if (separator === "]") {
        cursor += 1;
        return checkTrailing() ? items : null;
      }
      if (separator === "") {
        report(lineIndex, "unterminated inline array (missing ']')");
        return null;
      }
      report(lineIndex, "unexpected character in inline array");
      return null;
    }
    report(lineIndex, "unterminated inline array (missing ']')");
    return null;
  };

  const parseValue = (rawText: string, lineIndex: number): ValueParseResult => {
    const valueText = rawText.trim();
    if (valueText === "") return { ok: true, value: null };

    const first = valueText.charAt(0);
    if (first === '"' || first === "'") {
      const quoted =
        first === '"'
          ? parseDoubleQuotedAt(valueText, 0, lineIndex)
          : parseSingleQuotedAt(valueText, 0, lineIndex);
      if (quoted === null) return FAILURE;
      const trailing = valueText.slice(quoted.end).trim();
      if (trailing !== "" && !trailing.startsWith("#")) {
        report(lineIndex, "unexpected trailing characters after quoted scalar");
        return FAILURE;
      }
      return { ok: true, value: quoted.value };
    }
    if (first === "[") {
      const items = parseFlowArray(valueText, lineIndex);
      if (items === null) return FAILURE;
      return { ok: true, value: items };
    }
    if (first === "{") {
      report(lineIndex, "flow mappings ({ ... }) are not supported");
      return { ok: false, unsupported: true, blockScalar: false };
    }
    const unquoted = stripTrailingComment(valueText).trim();
    if (BLOCK_SCALAR_INDICATOR.test(unquoted)) {
      report(lineIndex, "block scalars (| or >) are not supported");
      return { ok: false, unsupported: true, blockScalar: true };
    }
    return { ok: true, value: parsePlainScalar(unquoted) };
  };

  const root: MappingFrame = { kind: "map", indent: 0, path: "", map: {}, seenKeys: new Set() };
  const frames: Frame[] = [root];

  let index = 0;
  while (index < lines.length) {
    const lineIndex = index;
    index += 1;
    const rawLine = lines[lineIndex];
    if (rawLine === undefined) continue;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim() === "") continue;

    const indentation = LEADING_WHITESPACE.exec(line)?.[0] ?? "";
    if (indentation.includes("\t")) {
      report(lineIndex, "tab characters are not allowed for indentation");
      continue;
    }
    const indent = indentation.length;
    const content = line.slice(indent);
    if (content.startsWith("#")) continue;
    if (DOCUMENT_MARKER.test(content.trim())) {
      report(lineIndex, "document markers (--- / ...) are not supported");
      continue;
    }

    const isSequenceItem = /^-(?:[ \t]|$)/.test(content);
    let top = frames[frames.length - 1];
    if (top === undefined) break;

    if (top.kind === "map" && top.pendingKey !== undefined) {
      const pendingKey = top.pendingKey;
      const pendingKeyPath = top.pendingKeyPath ?? pendingKey;
      if (indent > top.indent) {
        if (isSequenceItem) {
          const sequence: SequenceFrame = {
            kind: "seq",
            indent,
            path: pendingKeyPath,
            items: [],
          };
          top.map[pendingKey] = sequence.items;
          delete top.pendingKey;
          delete top.pendingKeyPath;
          frames.push(sequence);
          top = sequence;
        } else {
          const child: MappingFrame = {
            kind: "map",
            indent,
            path: pendingKeyPath,
            map: {},
            seenKeys: new Set(),
          };
          top.map[pendingKey] = child.map;
          delete top.pendingKey;
          delete top.pendingKeyPath;
          frames.push(child);
          top = child;
        }
      } else {
        top.map[pendingKey] = null;
        delete top.pendingKey;
        delete top.pendingKeyPath;
      }
    }

    while (frames.length > 1 && top.indent > indent) {
      frames.pop();
      const next = frames[frames.length - 1];
      if (next === undefined) break;
      top = next;
    }
    if (top.indent !== indent) {
      report(
        lineIndex,
        `inconsistent indentation: expected ${top.indent} space(s), found ${indent}`,
      );
      continue;
    }

    if (top.kind === "seq") {
      if (!isSequenceItem) {
        report(
          lineIndex,
          "mixed mapping entry inside block sequence (only scalars and inline arrays are supported)",
        );
        continue;
      }
      const itemText = content === "-" ? "" : content.slice(1);
      const itemTrimmed = itemText.trim();
      if (
        itemTrimmed !== "" &&
        !itemTrimmed.startsWith('"') &&
        !itemTrimmed.startsWith("'") &&
        !itemTrimmed.startsWith("[") &&
        NESTED_MAPPING_IN_SEQUENCE.test(itemTrimmed)
      ) {
        report(lineIndex, "nested mapping entries inside block sequences are not supported");
        continue;
      }
      const itemPath = `${top.path}[${top.items.length}]`;
      // YAML: a block-sequence item that contains only a comment is an empty (null)
      // item, never the literal comment text (e.g. `- # placeholder`).
      if (itemTrimmed.startsWith("#")) {
        keyLines.set(itemPath, lineNumber(lineIndex));
        top.items.push(null);
        continue;
      }
      const parsed = parseValue(itemText, lineIndex);
      if (!parsed.ok) {
        if (parsed.unsupported) {
          keyLines.set(itemPath, lineNumber(lineIndex));
          top.items.push(null);
        }
        if (parsed.blockScalar) index = skipIndentedBlock(index, indent);
        continue;
      }
      keyLines.set(itemPath, lineNumber(lineIndex));
      top.items.push(parsed.value);
      if (Array.isArray(parsed.value)) {
        for (let itemIndex = 0; itemIndex < parsed.value.length; itemIndex += 1) {
          keyLines.set(`${itemPath}[${itemIndex}]`, lineNumber(lineIndex));
        }
      }
      continue;
    }

    if (isSequenceItem) {
      report(lineIndex, "sequence item is not allowed here (expected a mapping entry)");
      continue;
    }

    const entry = MAPPING_ENTRY.exec(content);
    if (entry === null) {
      report(lineIndex, 'expected a "key: value" mapping entry');
      continue;
    }
    const key = entry[1] ?? "";
    const keyPath = top.path === "" ? key : `${top.path}.${key}`;
    // YAML mappings forbid duplicate keys: report the duplicate at its own line, then
    // keep parsing (last value wins) so an indented child block below the duplicate
    // still opens its own frame and outer frames never lose alignment.
    if (top.seenKeys.has(key)) {
      report(
        lineIndex,
        `duplicate mapping key "${keyPath}" in the same mapping; the later declaration wins`,
      );
    }
    top.seenKeys.add(key);
    keyLines.set(keyPath, lineNumber(lineIndex));

    const rest = entry[2];
    if (rest === undefined || rest.trim() === "" || rest.trimStart().startsWith("#")) {
      top.pendingKey = key;
      top.pendingKeyPath = keyPath;
      continue;
    }

    const parsed = parseValue(rest, lineIndex);
    if (!parsed.ok) {
      if (parsed.unsupported) top.map[key] = null;
      if (parsed.blockScalar) index = skipIndentedBlock(index, indent);
      continue;
    }
    top.map[key] = parsed.value;
    if (Array.isArray(parsed.value)) {
      for (let itemIndex = 0; itemIndex < parsed.value.length; itemIndex += 1) {
        keyLines.set(`${keyPath}[${itemIndex}]`, lineNumber(lineIndex));
      }
    }
  }

  const lastFrame = frames[frames.length - 1];
  if (lastFrame !== undefined && lastFrame.kind === "map" && lastFrame.pendingKey !== undefined) {
    lastFrame.map[lastFrame.pendingKey] = null;
    delete lastFrame.pendingKey;
    delete lastFrame.pendingKeyPath;
  }

  return { value: root.map, keyLines, diagnostics };
}

export { parseYamlDocument };
