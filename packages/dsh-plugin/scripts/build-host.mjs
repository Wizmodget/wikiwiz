#!/usr/bin/env node
/**
 * Standalone Zero-External-Dependency Host ESM Bundler for `wikiwiz-dsh-plugin` (`WOS-16`).
 *
 * Bundles `src/index.ts` and its transitive `@wikiwiz/core` dependency graph into
 * `dist/host-bundle.js` (and re-exports it from `dist/index.js`) with ONLY `node:*` built-in
 * runtime imports. This allows `dsh-plugin-manager` (`pnpm add link:<path>` or local directory
 * installs inside `~/.dsh/profiles/<profile>`) to install `wikiwiz-dsh-plugin` 100% offline
 * without failing on monorepo-only `"@wikiwiz/core": "workspace:*"` dependencies.
 */

import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, "..");
export const PACKAGES_ROOT = path.resolve(PLUGIN_ROOT, "..");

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

function tryResolveFile(candidateBase) {
  const exactCandidates = [candidateBase];
  const ext = path.extname(candidateBase);

  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    const stem = candidateBase.slice(0, -ext.length);
    exactCandidates.unshift(`${stem}.ts`, `${stem}.tsx`);
  } else if (ext === "") {
    exactCandidates.push(
      `${candidateBase}.ts`,
      `${candidateBase}.tsx`,
      `${candidateBase}.js`,
      `${candidateBase}.json`,
      path.join(candidateBase, "index.ts"),
      path.join(candidateBase, "index.tsx"),
      path.join(candidateBase, "index.js"),
    );
  }

  for (const candidate of exactCandidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return fs.realpathSync(candidate);
    }
  }
  return null;
}

const BUNDLED_WORKSPACE_PACKAGES = Object.freeze({
  "@wikiwiz/core": "core",
  "@wikiwiz/runtime": "runtime",
  "@wikiwiz/ui": "ui",
});

export function resolveBundledSpecifier(specifier, importerFilePath, packagesRoot) {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const base = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(path.dirname(importerFilePath), specifier);
    const resolved = tryResolveFile(base);
    if (!resolved) {
      throw new Error(
        `host bundler: unable to resolve "${specifier}" imported from ${importerFilePath}`,
      );
    }
    return resolved;
  }

  for (const [pkgName, pkgDir] of Object.entries(BUNDLED_WORKSPACE_PACKAGES)) {
    if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) {
      const sub = specifier === pkgName ? "index.js" : specifier.slice(`${pkgName}/`.length);
      const candidate = path.resolve(packagesRoot, pkgDir, "src", sub);
      const resolved = tryResolveFile(candidate);
      if (!resolved) {
        throw new Error(
          `host bundler: unable to resolve workspace specifier "${specifier}" (checked ${candidate}) from ${importerFilePath}`,
        );
      }
      return resolved;
    }
  }

  return null;
}

function toModuleId(absFilePath, packagesRoot) {
  const rel = path.relative(packagesRoot, absFilePath).split(path.sep).join("/");
  return rel.startsWith("..") ? path.basename(absFilePath) : rel;
}

function transpileAndRewriteHostModule({ absFilePath, sourceText, packagesRoot }) {
  if (absFilePath.endsWith(".json")) {
    JSON.parse(sourceText);
    return {
      code: `module.exports = ${sourceText.trim()};\n`,
      localDeps: [],
      nodeBuiltins: [],
    };
  }

  const rewrittenImportMeta = sourceText.replace(/\bimport\.meta\.url\b/g, "__BUNDLE_IMPORT_META_URL");

  const transpiled = ts.transpileModule(rewrittenImportMeta, {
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
      getCurrentDirectory: () => PLUGIN_ROOT,
      getNewLine: () => "\n",
    });
    throw new Error(`host bundler: TypeScript transpile error in ${absFilePath}:\n${formatted}`);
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
  const nodeBuiltins = new Set();

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    ) {
      if (node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0])) {
        throw new Error(
          `host bundler: dynamic or invalid require() is forbidden in standalone Host bundle (${absFilePath})`,
        );
      }
      const specifier = node.arguments[0].text;
      const canonicalBuiltin = NODE_BUILTIN_CANONICAL.get(specifier);
      if (canonicalBuiltin !== undefined) {
        nodeBuiltins.add(canonicalBuiltin);
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__nodeRequire(${JSON.stringify(canonicalBuiltin)})`,
        });
      } else {
        const resolvedPath = resolveBundledSpecifier(specifier, absFilePath, packagesRoot);
        if (!resolvedPath) {
          throw new Error(
            `host bundler: disallowed external npm dependency "${specifier}" in ${absFilePath}; Host bundle must remain zero-dependency (node:* built-ins only) for standalone DSH profile installation`,
          );
        }
        const depModuleId = toModuleId(resolvedPath, packagesRoot);
        localDeps.push({ moduleId: depModuleId, absFilePath: resolvedPath });
        edits.push({
          start: node.getStart(ast),
          end: node.getEnd(),
          replacement: `__localRequire(${JSON.stringify(depModuleId)})`,
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(ast);

  edits.sort((a, b) => b.start - a.start);
  let rewritten = cjsText;
  for (const edit of edits) {
    rewritten = rewritten.slice(0, edit.start) + edit.replacement + rewritten.slice(edit.end);
  }

  return {
    code: rewritten,
    localDeps,
    nodeBuiltins: [...nodeBuiltins],
  };
}

export function bundleHostEntry({ entryFilePath, packagesRoot = PACKAGES_ROOT }) {
  const realEntry = fs.realpathSync(entryFilePath);
  const entryModuleId = toModuleId(realEntry, packagesRoot);

  const visited = new Map();
  const queue = [realEntry];
  const allNodeBuiltins = new Set();

  while (queue.length > 0) {
    const currentFile = queue.shift();
    const moduleId = toModuleId(currentFile, packagesRoot);
    if (visited.has(moduleId)) {
      continue;
    }
    const sourceText = fs.readFileSync(currentFile, "utf8");
    const compiled = transpileAndRewriteHostModule({
      absFilePath: currentFile,
      sourceText,
      packagesRoot,
    });
    visited.set(moduleId, compiled.code);
    for (const builtin of compiled.nodeBuiltins) {
      allNodeBuiltins.add(builtin);
    }
    for (const dep of compiled.localDeps) {
      if (!visited.has(dep.moduleId)) {
        queue.push(dep.absFilePath);
      }
    }
  }

  const sortedEntries = [...visited.entries()].sort(([a], [b]) => a.localeCompare(b));
  const moduleTableSource = sortedEntries
    .map(
      ([modId, modCode]) =>
        `  ${JSON.stringify(modId)}: function(module, exports, __localRequire, __nodeRequire, __BUNDLE_IMPORT_META_URL) {\n${modCode}\n  }`,
    )
    .join(",\n");

  const bundleText = `import { createRequire as __createNodeRequire } from "node:module";

const __BUNDLE_IMPORT_META_URL = import.meta.url;
const __nodeRequire = __createNodeRequire(__BUNDLE_IMPORT_META_URL);

const __modules = {
${moduleTableSource}
};

const __cache = Object.create(null);

function __localRequire(moduleId) {
  const cached = __cache[moduleId];
  if (cached !== undefined) {
    return cached.exports;
  }
  const factoryFn = __modules[moduleId];
  if (typeof factoryFn !== "function") {
    throw new Error("wikiwiz-dsh-plugin host: missing bundled module: " + moduleId);
  }
  const mod = { exports: {} };
  __cache[moduleId] = mod;
  factoryFn(mod, mod.exports, __localRequire, __nodeRequire, __BUNDLE_IMPORT_META_URL);
  return mod.exports;
}

const __entry = __localRequire(${JSON.stringify(entryModuleId)});
export const name = __entry.name;
export const inject = __entry.inject;
export const apply = __entry.apply;
`;

  return {
    bundleText,
    entryModuleId,
    bundledModuleIds: sortedEntries.map(([id]) => id),
    nodeBuiltins: [...allNodeBuiltins].sort(),
  };
}

export function buildPluginHostBundle() {
  const entryFilePath = path.join(PLUGIN_ROOT, "src", "index.ts");
  const distDir = path.join(PLUGIN_ROOT, "dist");
  const outBundlePath = path.join(distDir, "host-bundle.js");
  const outIndexPath = path.join(distDir, "index.js");

  const result = bundleHostEntry({
    entryFilePath,
    packagesRoot: PACKAGES_ROOT,
  });

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(outBundlePath, result.bundleText, "utf8");
  fs.writeFileSync(outIndexPath, 'export * from "./host-bundle.js";\n', "utf8");

  return {
    ...result,
    outBundlePath,
    outIndexPath,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);

if (isMain) {
  const built = buildPluginHostBundle();
  console.log(
    `built ${path.relative(PLUGIN_ROOT, built.outBundlePath)} (${built.bundledModuleIds.length} modules, builtins: [${built.nodeBuiltins.join(", ")}])`,
  );
}
