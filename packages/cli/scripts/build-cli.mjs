#!/usr/bin/env node
/**
 * Standalone Zero-External-Dependency ESM Bundler for the `wikiwiz` CLI (`WOS-97`, `D013`, `D014`).
 *
 * Bundles `src/cli.ts` and its transitive `@wikiwiz/{core,runtime,ui,mcp}` dependency graph into
 * `dist/cli-bundle.mjs`, copies the standalone SEP-1865 MCP App bundle (`dist/mcp-app.js`) beside
 * it so `new URL("./mcp-app.js", import.meta.url)` resolves without monorepo siblings, and writes
 * the executable `dist/index.js` entrypoint (`#!/usr/bin/env node`).
 *
 * Runtime imports are strictly limited to Node.js built-ins (`node:*`), so `npm install -g wikiwiz`
 * ships with zero npm runtime dependencies and zero `postinstall` scripts (`D014`).
 */

import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const CLI_ROOT = path.resolve(__dirname, "..");
export const PACKAGES_ROOT = path.resolve(CLI_ROOT, "..");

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

export function resolveBundledSpecifier(specifier, importerFilePath, packagesRoot) {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const base = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(path.dirname(importerFilePath), specifier);
    const resolved = tryResolveFile(base);
    if (!resolved) {
      throw new Error(
        `cli bundler: unable to resolve "${specifier}" imported from ${importerFilePath}`,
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
          `cli bundler: unable to resolve workspace specifier "${specifier}" (checked ${candidate}) from ${importerFilePath}`,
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

function transpileAndRewriteCliModule({ absFilePath, sourceText, packagesRoot }) {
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
      getCurrentDirectory: () => CLI_ROOT,
      getNewLine: () => "\n",
    });
    throw new Error(`cli bundler: TypeScript transpile error in ${absFilePath}:\n${formatted}`);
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
          `cli bundler: dynamic or invalid require() is forbidden in standalone CLI bundle (${absFilePath})`,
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
            `cli bundler: disallowed external npm dependency "${specifier}" in ${absFilePath}; standalone wikiwiz CLI must remain zero-dependency (node:* built-ins only)`,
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

export function bundleCliEntry({ entryFilePath, packagesRoot = PACKAGES_ROOT }) {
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
    const compiled = transpileAndRewriteCliModule({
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
    throw new Error("wikiwiz cli: missing bundled module: " + moduleId);
  }
  const mod = { exports: {} };
  __cache[moduleId] = mod;
  factoryFn(mod, mod.exports, __localRequire, __nodeRequire, __BUNDLE_IMPORT_META_URL);
  return mod.exports;
}

const __entry = __localRequire(${JSON.stringify(entryModuleId)});
export const USAGE = __entry.USAGE;
export const runCli = __entry.runCli;
`;

  return {
    bundleText,
    entryModuleId,
    bundledModuleIds: sortedEntries.map(([id]) => id),
    nodeBuiltins: [...allNodeBuiltins].sort(),
  };
}

const INDEX_SHIM_SOURCE = `#!/usr/bin/env node
import { runCli } from "./cli-bundle.mjs";

const exitCode = await runCli(process.argv.slice(2), {
  stdout: { write: (chunk) => process.stdout.write(chunk) },
  stderr: { write: (chunk) => process.stderr.write(chunk) },
  cwd: process.cwd(),
});

process.exitCode = exitCode;
`;

export async function buildStandaloneCliBundle() {
  const entryFilePath = path.join(CLI_ROOT, "src", "cli.ts");
  const distDir = path.join(CLI_ROOT, "dist");
  const outBundlePath = path.join(distDir, "cli-bundle.mjs");
  const outIndexPath = path.join(distDir, "index.js");
  const outMcpAppPath = path.join(distDir, "mcp-app.js");

  const mcpAppSource = path.join(PACKAGES_ROOT, "mcp", "dist", "mcp-app.js");
  if (!fs.existsSync(mcpAppSource)) {
    const mcpBuilderUrl = new URL("../../mcp/scripts/build-mcp-app.mjs", import.meta.url);
    const { buildMcpAppBundle } = await import(mcpBuilderUrl.href);
    buildMcpAppBundle();
  }
  if (!fs.existsSync(mcpAppSource)) {
    throw new Error(
      `cli bundler: missing ${path.relative(PACKAGES_ROOT, mcpAppSource)}; run packages/mcp/scripts/build-mcp-app.mjs first`,
    );
  }

  const result = bundleCliEntry({
    entryFilePath,
    packagesRoot: PACKAGES_ROOT,
  });

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(outBundlePath, result.bundleText, "utf8");
  fs.writeFileSync(outIndexPath, INDEX_SHIM_SOURCE, "utf8");
  fs.chmodSync(outIndexPath, 0o755);
  fs.copyFileSync(mcpAppSource, outMcpAppPath);

  return {
    ...result,
    outBundlePath,
    outIndexPath,
    outMcpAppPath,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);

if (isMain) {
  const built = await buildStandaloneCliBundle();
  console.log(
    `built ${path.relative(CLI_ROOT, built.outBundlePath)} (${built.bundledModuleIds.length} modules, builtins: [${built.nodeBuiltins.join(", ")}]) + dist/mcp-app.js`,
  );
}
