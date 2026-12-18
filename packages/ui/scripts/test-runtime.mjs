/**
 * Offline Test Module Runtime Hook (`node --import ./scripts/test-runtime.mjs --test ...`).
 *
 * `@wikiwiz/ui` has **zero npm runtime dependencies** (`D013`: `zero_new_npm_runtime_dependencies`),
 * so there is no `react` package on disk and `node --test` cannot resolve the bare `react`,
 * `react/jsx-runtime`, or `react/jsx-dev-runtime` specifiers that every view imports.
 *
 * Instead of shimming React with no-op hooks, the test runtime aliases those three specifiers to
 * `@wikiwiz/ui`'s own reconciler (`src/standalone/react.ts` + `src/standalone/jsx-runtime.ts`). Tests
 * therefore exercise the *real* hook and DOM implementation that ships to Code-OSS Webviews — the
 * exact renderer `@wikiwiz/vscode` aliases in production. No fake hook dispatcher, no jsdom.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * `tsconfig.test.json` compiles `src/**` and `test/**` into `dist/__tests__`, so the reconciler is
 * emitted at `dist/__tests__/src/standalone/*.js` for tests. Fall back to the package build output
 * so the hook also works when only `tsc -b` has run.
 */
function resolveEmittedStandaloneModule(basename) {
  const candidates = [
    path.join(packageRoot, "dist", "__tests__", "src", "standalone", basename),
    path.join(packageRoot, "dist", "standalone", basename),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  throw new Error(
    `test-runtime: could not locate a compiled standalone module "${basename}". ` +
      `Run "tsc -p ./tsconfig.test.json" (or "tsc -b") first. Looked in:\n  ${candidates.join("\n  ")}`,
  );
}

const REACT_ALIASES = new Map([
  ["react", () => resolveEmittedStandaloneModule("react.js")],
  ["react/jsx-runtime", () => resolveEmittedStandaloneModule("jsx-runtime.js")],
  ["react/jsx-dev-runtime", () => resolveEmittedStandaloneModule("jsx-runtime.js")],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolveAlias = REACT_ALIASES.get(specifier);
    if (resolveAlias) {
      return {
        shortCircuit: true,
        url: resolveAlias(),
      };
    }
    return nextResolve(specifier, context);
  },
});
