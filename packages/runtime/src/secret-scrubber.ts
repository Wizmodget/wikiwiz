/**
 * Deterministic, pure, zero-network inline secret & credential scrubber (`WOS-202`, `D014`, `D023`).
 *
 * Replaces high-precision credential tokens, PEM private-key blocks, `Authorization` headers, and
 * non-placeholder inline `*_API_KEY` / `*_SECRET` / `*_TOKEN` / `*_PASSWORD` assignments with
 * `[REDACTED_SECRET]` while preserving key names and header prefixes so Markdown/YAML stays readable
 * and valid.
 */

export const REDACTED_SECRET_PLACEHOLDER = "[REDACTED_SECRET]" as const;

export interface SecretScrubResult {
  readonly text: string;
  readonly redactedCount: number;
  readonly matchedKinds: readonly string[];
}

interface TokenPattern {
  readonly kind: string;
  readonly pattern: RegExp;
}

/**
 * High-precision credential patterns ordered most-specific first so e.g. `sk-ant-...` is classified
 * as Anthropic rather than generic OpenAI `sk-...`, and multiline PEM blocks are stripped before
 * any line/token rule inspects their body.
 */
const SECRET_TOKEN_PATTERNS: readonly TokenPattern[] = [
  {
    kind: "pem-private-key",
    pattern: /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END \1-----/gu,
  },
  {
    kind: "anthropic-api-key",
    pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "openai-api-key",
    pattern: /(?<![A-Za-z0-9_-])sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "stripe-api-key",
    pattern: /(?<![A-Za-z0-9_-])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "github-token",
    pattern: /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{22,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "github-token",
    pattern: /(?<![A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9]{20,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "gitlab-token",
    pattern: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "npm-token",
    pattern: /(?<![A-Za-z0-9_-])npm_[A-Za-z0-9]{20,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "linear-api-key",
    pattern: /(?<![A-Za-z0-9_-])lin_api_[A-Za-z0-9]{20,}(?![A-Za-z0-9_-])/gu,
  },
  {
    kind: "aws-access-key",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  },
  {
    kind: "slack-token",
    pattern: /(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]{16,}(?![A-Za-z0-9_-])/gu,
  },
];

const AUTHORIZATION_HEADER_PATTERN =
  /(Authorization\s*:\s*(?:Bearer|Basic)\s+)(\[REDACTED_SECRET\]|[^\s"'`,;)\]]+)/giu;

const INLINE_ENV_ASSIGNMENT_PATTERN =
  /\b([A-Za-z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*)(?:"([^"\n]+)"|'([^'\n]+)'|(\[REDACTED_SECRET\]|[^\s"'`,;)\]#]+))/giu;

const PLACEHOLDER_EXACT_VALUES = new Set([
  "example",
  "dummy",
  "placeholder",
  "changeme",
  "change_me",
  "change-me",
  "replace_me",
  "replace-me",
  "redacted",
  "sample",
  "fake",
  "mock",
  "test",
  "todo",
  "tbd",
  "none",
  "null",
  "undefined",
  "true",
  "false",
  "your_api_key",
  "your-api-key",
  "your_token",
  "your-token",
  "your_secret",
  "your-secret",
  "your_password",
  "your-password",
  "your_key",
  "your-key",
  "insert_here",
  "insert-here",
]);

const PLACEHOLDER_PREFIXES = [
  "your_",
  "your-",
  "example_",
  "example-",
  "dummy_",
  "dummy-",
  "placeholder_",
  "placeholder-",
  "mock_",
  "mock-",
  "fake_",
  "fake-",
  "sample_",
  "sample-",
  "test_",
  "test-",
  "replace_",
  "replace-",
  "process.env.",
];

const REPEATED_PLACEHOLDER_CHAR_PATTERN = /^([xX*._-])\1{2,}$/u;
const ENV_INTERPOLATION_PATTERN = /^(?:\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*|\{\{[^}]+\}\})$/u;

function isObviousPlaceholder(rawValue: string): boolean {
  const value = rawValue.trim();
  if (value.length === 0) {
    return true;
  }
  if (value === REDACTED_SECRET_PLACEHOLDER) {
    return true;
  }
  // Angle-bracket placeholders: <TOKEN>, <YOUR_API_KEY>, <secret>
  if (value.startsWith("<") && value.endsWith(">")) {
    return true;
  }
  // Template / environment-variable references: ${ENV_VAR}, $TOKEN, {{SECRET}}
  if (ENV_INTERPOLATION_PATTERN.test(value)) {
    return true;
  }
  // Repeated placeholder glyphs: xxxx, XXXX, ****, ...., ----
  if (REPEATED_PLACEHOLDER_CHAR_PATTERN.test(value)) {
    return true;
  }
  const lower = value.toLowerCase();
  if (PLACEHOLDER_EXACT_VALUES.has(lower)) {
    return true;
  }
  if (PLACEHOLDER_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  if (
    lower.includes("placeholder") ||
    lower.includes("changeme") ||
    lower.includes("your_api_key") ||
    lower.includes("your-api-key")
  ) {
    return true;
  }
  return false;
}

/**
 * Scrubs inline secrets and credentials from free-form Markdown or prose text.
 * Pure, deterministic, offline, and idempotent: scrubbing already-scrubbed text yields
 * `redactedCount: 0` and an identical string.
 */
export function scrubInlineSecrets(text: string): SecretScrubResult {
  if (text.length === 0) {
    return { text, redactedCount: 0, matchedKinds: [] };
  }

  let current = text;
  let redactedCount = 0;
  const matchedKinds: string[] = [];
  const seenKinds = new Set<string>();

  const recordKind = (kind: string): void => {
    redactedCount += 1;
    if (!seenKinds.has(kind)) {
      seenKinds.add(kind);
      matchedKinds.push(kind);
    }
  };

  for (const { kind, pattern } of SECRET_TOKEN_PATTERNS) {
    pattern.lastIndex = 0;
    current = current.replace(pattern, () => {
      recordKind(kind);
      return REDACTED_SECRET_PLACEHOLDER;
    });
  }

  AUTHORIZATION_HEADER_PATTERN.lastIndex = 0;
  current = current.replace(
    AUTHORIZATION_HEADER_PATTERN,
    (fullMatch: string, prefix: string, value: string) => {
      if (isObviousPlaceholder(value)) {
        return fullMatch;
      }
      recordKind("authorization-header");
      return `${prefix}${REDACTED_SECRET_PLACEHOLDER}`;
    },
  );

  INLINE_ENV_ASSIGNMENT_PATTERN.lastIndex = 0;
  current = current.replace(
    INLINE_ENV_ASSIGNMENT_PATTERN,
    (
      fullMatch: string,
      prefix: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      unquoted: string | undefined,
    ) => {
      const quote = doubleQuoted !== undefined ? '"' : singleQuoted !== undefined ? "'" : "";
      const rawValue = doubleQuoted ?? singleQuoted ?? unquoted ?? "";
      if (rawValue.length < 6 || isObviousPlaceholder(rawValue)) {
        return fullMatch;
      }
      recordKind("env-secret-assignment");
      return `${prefix}${quote}${REDACTED_SECRET_PLACEHOLDER}${quote}`;
    },
  );

  return { text: current, redactedCount, matchedKinds };
}

/**
 * Formats a concise 1-line notice for proposal `rationale` metadata when inline secrets were
 * caught and redacted. Never appended to canonical Markdown bodies (`D010`).
 */
export function formatSecretRedactionNotice(
  redactedCount: number,
  matchedKinds: readonly string[],
): string {
  const noun = redactedCount === 1 ? "secret" : "secrets";
  const kindsLabel = matchedKinds.length > 0 ? `: ${matchedKinds.join(", ")}` : "";
  return `(Redacted ${redactedCount} inline ${noun}${kindsLabel}.)`;
}
