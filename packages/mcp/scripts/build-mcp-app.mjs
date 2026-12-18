#!/usr/bin/env node
/**
 * Self-Contained `SEP-1865` MCP App Bundler (`D013`, `WOS-96`).
 *
 * Compiles `src/app/main.ts` and the whole `@wikiwiz/ui` graph into one zero-external-module
 * browser IIFE (`dist/mcp-app.js`), aliasing `react` and `react/jsx-runtime` onto
 * `@wikiwiz/ui/standalone/*` so `./Scripts/verify.sh` remains 100% offline with zero external
 * npm runtime dependencies (`zero_new_npm_runtime_dependencies=true`).
 *
 * Re-parses the emitted bundle with TypeScript's AST parser and rejects ESM syntax, `require(`,
 * `node:*` built-in specifiers, dynamic `import(`, `XMLHttpRequest`, `WebSocket`, `process`, and
 * `navigator.sendBeacon`.
 */

import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(HERE, "..");
export const PACKAGES_ROOT = path.resolve(PACKAGE_ROOT, "..");

export const MCP_APP_ENTRY_PATH = path.join(PACKAGE_ROOT, "src", "app", "main.ts");
export const MCP_APP_OUT_PATH = path.join(PACKAGE_ROOT, "dist", "mcp-app.js");

export const MCP_APP_REACT_ALIASES = new Map([
  ["react", "@wikiwiz/ui/standalone/react"],
  ["react/jsx-runtime", "@wikiwiz/ui/standalone/jsx-runtime"],
  ["react/jsx-dev-runtime", "@wikiwiz/ui/standalone/jsx-runtime"],
]);

export const MCP_APP_REQUIRED_SYMBOLS = [
  "mountStandaloneWikiWeb",
  "createWikiWizRpcClient",
  "ui/initialize",
  "ui/notifications/initialized",
  "wikiwiz_ui_query",
  "wikiwiz_ui_mutate",
];

const NODE_BUILTIN_CANONICAL = new Map(
  builtinModules.flatMap((mod) => {
    const bare = mod.startsWith("node:") ? mod.slice(5) : mod;
    const prefixed = `node:${bare}`;
    return [
      [bare, prefixed],
      [prefixed, prefixed],
    ];
  }),
);

const BUNDLED_WORKSPACE_PACKAGES = Object.freeze({
  "@wikiwiz/core": "core",
  "@wikiwiz/runtime": "runtime",
  "@wikiwiz/ui": "ui",
  "@wikiwiz/mcp": "mcp",
});

function isFile(candidate) {
  return fs.existsSync(candidate) && fs.statSync(candidate).isFile();
}

function tryResolveFile(candidateBase) {
  const candidates = [candidateBase];
  const ext = path.extname(candidateBase);

  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    const stem = candidateBase.slice(0, -ext.length);
    candidates.unshift(`${stem}.ts`, `${stem}.tsx`);
  } else if (ext === ".jsx") {
    const stem = candidateBase.slice(0, -ext.length);
    candidates.unshift(`${stem}.tsx`, `${stem}.ts`);
  } else if (ext === "") {
    candidates.push(
      `${candidateBase}.ts`,
      `${candidateBase}.tsx`,
      `${candidateBase}.js`,
      `${candidateBase}.json`,
      path.join(candidateBase, "index.ts"),
      path.join(candidateBase, "index.tsx"),
      path.join(candidateBase, "index.js"),
    );
  }

  for (const candidate of candidates) {
    if (isFile(candidate)) {
      return fs.realpathSync(candidate);
    }
  }
  return null;
}

function resolveSpecifier(specifier, importerFilePath, packagesRoot = PACKAGES_ROOT) {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const base = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(path.dirname(importerFilePath), specifier);
    return tryResolveFile(base);
  }
  for (const [pkgName, pkgDir] of Object.entries(BUNDLED_WORKSPACE_PACKAGES)) {
    if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) {
      const sub = specifier === pkgName ? "index.js" : specifier.slice(`${pkgName}/`.length);
      return tryResolveFile(path.resolve(packagesRoot, pkgDir, "src", sub));
    }
  }
  return null;
}

function toModuleId(absFilePath, packagesRoot = PACKAGES_ROOT) {
  const rel = path.relative(packagesRoot, absFilePath).split(path.sep).join("/");
  return rel.startsWith("..") ? path.basename(absFilePath) : rel;
}

function transpileModuleToCjs({ absFilePath, sourceText, packagesRoot, aliasMap }) {
  if (absFilePath.endsWith(".json")) {
    JSON.parse(sourceText);
    return { code: `module.exports = ${sourceText.trim()};\n`, localDeps: [], externals: [] };
  }

  const preparedSource = sourceText.replace(/\bimport\.meta\.url\b/g, '"mcp-app://bundle"');
  const transpiled = ts.transpileModule(preparedSource, {
    fileName: absFilePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
      verbatimModuleSyntax: false,
      removeComments: false,
    },
    reportDiagnostics: true,
  });

  if (transpiled.diagnostics && transpiled.diagnostics.length > 0) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(transpiled.diagnostics, {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => PACKAGE_ROOT,
      getNewLine: () => "\n",
    });
    throw new Error(`@wikiwiz/mcp bundler: transpile error in ${absFilePath}:\n${formatted}`);
  }

  const cjsText = transpiled.outputText;
  const ast = ts.createSourceFile(
    `${absFilePath}.cjs`,
    cjsText,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );

  const edits = [];
  const localDeps = [];
  const externals = new Set();

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    ) {
      if (node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0])) {
        throw new Error(`@wikiwiz/mcp bundler: dynamic require() forbidden (${absFilePath})`);
      }
      const rawSpecifier = node.arguments[0].text;
      const specifier = aliasMap.get(rawSpecifier) ?? rawSpecifier;
      const builtin = NODE_BUILTIN_CANONICAL.get(specifier);
      if (builtin !== undefined) {
        externals.add(builtin);
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__externalRequire(${JSON.stringify(builtin)})`,
        });
        return;
      }
      const resolvedPath = resolveSpecifier(specifier, absFilePath, packagesRoot);
      if (resolvedPath === null) {
        externals.add(specifier);
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__externalRequire(${JSON.stringify(specifier)})`,
        });
        return;
      }
      const depModuleId = toModuleId(resolvedPath, packagesRoot);
      localDeps.push({ moduleId: depModuleId, absFilePath: resolvedPath });
      edits.push({
        start: node.getStart(ast),
        end: node.getEnd(),
        replacement: `__localRequire(${JSON.stringify(depModuleId)})`,
      });
    }
    ts.forEachChild(node, visit);
  };

  visit(ast);
  edits.sort((a, b) => b.start - a.start);
  let code = cjsText;
  for (const edit of edits) {
    code = code.slice(0, edit.start) + edit.replacement + code.slice(edit.end);
  }
  return { code, localDeps, externals: [...externals] };
}

function bundleGraph(entryFilePath) {
  const realEntry = fs.realpathSync(entryFilePath);
  const entryModuleId = toModuleId(realEntry);
  const visited = new Map();
  const queue = [realEntry];

  while (queue.length > 0) {
    const currentFile = queue.shift();
    const moduleId = toModuleId(currentFile);
    if (visited.has(moduleId)) {
      continue;
    }
    const sourceText = fs.readFileSync(currentFile, "utf8");
    const compiled = transpileModuleToCjs({
      absFilePath: currentFile,
      sourceText,
      packagesRoot: PACKAGES_ROOT,
      aliasMap: MCP_APP_REACT_ALIASES,
    });
    if (compiled.externals.length > 0) {
      throw new Error(
        `@wikiwiz/mcp bundler: disallowed external module(s) [${compiled.externals.join(", ")}] imported from ${currentFile}`,
      );
    }
    visited.set(moduleId, compiled.code);
    for (const dep of compiled.localDeps) {
      if (!visited.has(dep.moduleId)) {
        queue.push(dep.absFilePath);
      }
    }
  }

  return {
    entryModuleId,
    modules: [...visited.entries()].sort(([a], [b]) => a.localeCompare(b)),
  };
}

const BANNER = `/**
 * WikiWiz SEP-1865 MCP App Bundle (generated by packages/mcp/scripts/build-mcp-app.mjs).
 *
 * Zero external modules: @wikiwiz/ui is mounted via mountStandaloneWikiWeb with react aliased
 * onto @wikiwiz/ui/standalone/*. Runs inside default-src 'none' MCP App iframes with zero network.
 * Do not edit: rebuild with "pnpm --filter @wikiwiz/mcp build".
 */`;

export function verifyMcpAppBundle(bundleText) {
  const ast = ts.createSourceFile(
    "dist/mcp-app.js",
    bundleText,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );

  for (const statement of ast.statements) {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement)
    ) {
      throw new Error("mcp-app bundle verification failed: ESM syntax found in dist/mcp-app.js");
    }
  }

  const forbiddenIdentifiers = new Set([
    "require",
    "__ModuleLoader__",
    "XMLHttpRequest",
    "WebSocket",
    "process",
  ]);
  const violations = [];
  const visit = (node) => {
    if (ts.isIdentifier(node) && forbiddenIdentifiers.has(node.text)) {
      violations.push(`identifier "${node.text}"`);
    }
    if (ts.isStringLiteralLike(node) && /^node:/u.test(node.text)) {
      violations.push(`node built-in specifier "${node.text}"`);
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      violations.push("dynamic import()");
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (violations.length > 0) {
    throw new Error(
      `mcp-app bundle verification failed: ${[...new Set(violations)].join(", ")}`,
    );
  }
  if (/\bsendBeacon\s*\(/u.test(bundleText)) {
    throw new Error("mcp-app bundle verification failed: contains navigator.sendBeacon");
  }
  for (const symbol of MCP_APP_REQUIRED_SYMBOLS) {
    if (!bundleText.includes(symbol)) {
      throw new Error(`mcp-app bundle verification failed: missing required symbol "${symbol}"`);
    }
  }
  // Must stay comfortably inside Antigravity's 10 MiB HTML resource ceiling (< 2 MiB budget).
  const bytes = Buffer.byteLength(bundleText, "utf8");
  if (bytes > 2 * 1024 * 1024) {
    throw new Error(`mcp-app bundle verification failed: bundle size ${bytes} exceeds 2 MiB`);
  }
}

export function buildMcpAppBundle() {
  const graph = bundleGraph(MCP_APP_ENTRY_PATH);
  const moduleTable = graph.modules
    .map(
      ([moduleId, code]) =>
        `  ${JSON.stringify(moduleId)}: function(module, exports, __localRequire, __externalRequire) {\n${code}\n  }`,
    )
    .join(",\n");

  const bundleText = `${BANNER}
(function () {
"use strict";

function __externalRequire(specifier) {
  throw new Error("WikiWiz MCP App bundle: external module forbidden in sandbox: " + specifier);
}

const __modules = {
${moduleTable}
};

const __cache = Object.create(null);

function __localRequire(moduleId) {
  const cached = __cache[moduleId];
  if (cached !== undefined) {
    return cached.exports;
  }
  const factoryFn = __modules[moduleId];
  if (typeof factoryFn !== "function") {
    throw new Error("WikiWiz MCP App bundle: missing bundled module: " + moduleId);
  }
  const mod = { exports: {} };
  __cache[moduleId] = mod;
  factoryFn(mod, mod.exports, __localRequire, __externalRequire);
  return mod.exports;
}

__localRequire(${JSON.stringify(graph.entryModuleId)});
})();
`;

  verifyMcpAppBundle(bundleText);

  fs.mkdirSync(path.dirname(MCP_APP_OUT_PATH), { recursive: true });
  fs.writeFileSync(MCP_APP_OUT_PATH, bundleText, "utf8");

  return {
    bundleText,
    outPath: MCP_APP_OUT_PATH,
    entryModuleId: graph.entryModuleId,
    moduleCount: graph.modules.length,
    byteLength: Buffer.byteLength(bundleText, "utf8"),
  };
}

const isMain =
  process.argv[1] !== undefined &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));

if (isMain) {
  const built = buildMcpAppBundle();
  console.log(
    `built ${path.relative(PACKAGE_ROOT, built.outPath)} (${built.moduleCount} modules, ${built.byteLength} bytes, zero externals)`,
  );
}
