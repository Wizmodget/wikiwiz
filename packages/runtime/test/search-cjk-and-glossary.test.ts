/**
 * Live `wikiwiz_search` integration tests for `WOS-213`:
 * - zero-DDL CJK FTS5 search (unspaced Chinese, mixed English+Chinese, single-char);
 * - phrase-aware multi-word and hyphenated glossary alias expansion;
 * - adversarial punctuation/quote safety;
 * - zero regression on English authority ranking and retired filtering.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  createDefaultHostToolDependencies,
  createWikiWizToolDefinitions,
  findWikiWizToolDefinition,
} from "../src/index.js";
import type { WikiWizSearchToolOutput } from "../src/index.js";
import { seedVault } from "./support/vault-fixture.js";

function searchTool() {
  const definitions = createWikiWizToolDefinitions(createDefaultHostToolDependencies());
  const tool = findWikiWizToolDefinition(definitions, "wikiwiz_search");
  assert.ok(tool !== null, "expected wikiwiz_search tool");
  return tool;
}

test("WOS-213: wikiwiz_search finds unspaced CJK, mixed English+CJK, single-char CJK, and multi-word glossary aliases", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "spec-db-pool-cjk",
        title: "SQLite 连接池配置",
        type: "spec",
        status: "active-truth",
        body: "数据库连接池配置与超时策略，适用于 SQLite 并发读取场景。",
        scopes: ["domain:storage"],
      },
      {
        id: "spec-mixed-unspaced",
        title: "混合脚本说明",
        type: "spec",
        status: "active-truth",
        body: "采用SQLite连接池管理并发事务。",
        scopes: ["domain:storage"],
      },
      {
        id: "spec-en-db-pool",
        title: "DB pool sizing",
        type: "spec",
        status: "active-truth",
        body: "Configures DB pool limits for read replicas.",
        scopes: ["domain:storage"],
      },
      {
        id: "spec-auth-flow",
        title: "Authentication gateway",
        type: "spec",
        status: "active-truth",
        body: "Handles token authentication and session verification for local clients.",
        scopes: ["domain:auth"],
      },
      {
        id: "spec-pull-first",
        title: "Pull-First Context protocol",
        type: "spec",
        status: "active-truth",
        body: "Always verify governing truth before editing files.",
        scopes: ["domain:governance"],
      },
      {
        id: "glossary-terms",
        title: "Glossary: Core terms",
        type: "glossary",
        status: "active-truth",
        body: [
          "- **Authentication** (sign-in flow, login-flow): Verifying user identity.",
          "- **Pull-First Context** (context check): Read governing decisions before acting.",
          "- **DB pool** (连接池): Shared database connection pool.",
        ].join("\n"),
        scopes: ["domain:docs"],
      },
      {
        id: "D100-old-pool",
        title: "旧版连接池方案",
        type: "decision",
        status: "superseded",
        body: "旧版连接池超时策略已被替代。",
        scopes: ["domain:storage"],
      },
      {
        id: "D200-new-pool",
        title: "新版连接池方案",
        type: "decision",
        status: "ratified-decision",
        body: "采用只读并发连接池配置。",
        scopes: ["domain:storage"],
        links: { supersedes: ["D100-old-pool"] },
      },
    ] as never,
  });

  const tool = searchTool();
  const context = { workspacePath: vault.dir, signal: new AbortController().signal };

  // 1. Unspaced Chinese multi-char substring, mixed English+Chinese, and single-char queries.
  for (const query of ["连接池", "超时策略", "SQLite 连接池", "SQLite连接池", "池"]) {
    const result = (
      await tool.execute({ query, workspace_path: vault.dir }, context)
    ).value as WikiWizSearchToolOutput;
    assert.ok(
      result.hits.some((hit) => hit.nodeId === "spec-db-pool-cjk"),
      `expected spec-db-pool-cjk for query "${query}", got: ${result.hits.map((h) => h.nodeId).join(", ")}`,
    );
    assert.equal(
      result.hits.some((hit) => hit.nodeId === "D100-old-pool"),
      false,
      `superseded node must stay excluded by default for query "${query}"`,
    );
    // CJK rendered output must never leak synthetic space-separated unigram/bigram soup.
    assert.equal(result.renderedText.includes("数据 据库"), false);
    assert.equal(result.renderedText.includes("数 据 库"), false);
  }

  // Unspaced mixed-script body `采用SQLite连接池管理` matches both `"SQLite"` and `"SQLite 连接池"`.
  for (const query of ["SQLite", "SQLite 连接池"]) {
    const result = (
      await tool.execute({ query, workspace_path: vault.dir }, context)
    ).value as WikiWizSearchToolOutput;
    assert.ok(
      result.hits.some((hit) => hit.nodeId === "spec-mixed-unspaced"),
      `expected spec-mixed-unspaced for mixed query "${query}"`,
    );
  }

  // CJK glossary alias expands bidirectionally (`DB pool` <-> `连接池`).
  const dbPoolResult = (
    await tool.execute({ query: "DB pool", workspace_path: vault.dir }, context)
  ).value as WikiWizSearchToolOutput;
  assert.ok(
    dbPoolResult.hits.some((hit) => hit.nodeId === "spec-db-pool-cjk"),
    "expected DB pool to expand to CJK alias 连接池",
  );
  const cjkPoolResult = (
    await tool.execute({ query: "连接池", workspace_path: vault.dir }, context)
  ).value as WikiWizSearchToolOutput;
  assert.ok(
    cjkPoolResult.hits.some((hit) => hit.nodeId === "spec-en-db-pool"),
    "expected 连接池 to expand to English canonical term DB pool",
  );

  // 2. Multi-word & hyphenated glossary aliases expand end-to-end.
  for (const query of ["sign-in flow", "login-flow", "sign in flow"]) {
    const result = (
      await tool.execute({ query, workspace_path: vault.dir }, context)
    ).value as WikiWizSearchToolOutput;
    assert.ok(
      result.hits.some((hit) => hit.nodeId === "spec-auth-flow"),
      `expected spec-auth-flow for glossary query "${query}", got: ${result.hits.map((h) => h.nodeId).join(", ")}`,
    );
  }

  const pullFirstResult = (
    await tool.execute({ query: "context check", workspace_path: vault.dir }, context)
  ).value as WikiWizSearchToolOutput;
  assert.ok(
    pullFirstResult.hits.some((hit) => hit.nodeId === "spec-pull-first"),
    "expected spec-pull-first for multi-word glossary alias",
  );

  // 3. Adversarial punctuation/quotes with CJK & glossary phrases never throw FTS5 syntax errors.
  const hostile = (
    await tool.execute(
      { query: `('sign-in flow'\"*); -- DROP TABLE nodes; 连接池`, workspace_path: vault.dir },
      context,
    )
  ).value as WikiWizSearchToolOutput;
  assert.ok(Array.isArray(hostile.hits));
});

test("Multilingual wikiwiz_search: Hindi, Spanish, French, Arabic, German, Japanese, Korean, and Vietnamese end-to-end", async (t) => {
  const vault = seedVault(t, {
    nodes: [
      {
        id: "spec-hi-cache",
        title: "हिंदी डेटाबेस कैश नीति",
        type: "spec",
        status: "active-truth",
        body: "स्थानीय SQLite कनेक्शन पूल और कॉन्फ़िगरेशन सीमा यहाँ दर्ज हैं।",
        scopes: ["domain:i18n"],
      },
      {
        id: "spec-es-auth",
        title: "Configuración de autenticación",
        type: "spec",
        status: "active-truth",
        body: "Autenticación local rápida con verificación de sesiones y caché.",
        scopes: ["domain:i18n"],
      },
      {
        id: "spec-fr-core",
        title: "Résilience côté serveur",
        type: "spec",
        status: "active-truth",
        body: "Architecture au cœur de l'authentification et mise en œuvre locale.",
        scopes: ["domain:i18n"],
      },
      {
        id: "spec-ar-settings",
        title: "الإعدادات الأولية للمستودع",
        type: "spec",
        status: "active-truth",
        body: "تخزن مُجَمَّع اتصالات قاعدة البيانات محلياً بدون خادم سحابي.",
        scopes: ["domain:i18n"],
      },
      {
        id: "spec-de-pool",
        title: "Verbindungspool-Übersicht",
        type: "spec",
        status: "active-truth",
        body: "Legt die maximale Größe und Straße-Konventionen für lokale Speicher fest.",
        scopes: ["domain:i18n"],
      },
      {
        id: "spec-ja-pool",
        title: "SQLite接続プール設定",
        type: "spec",
        status: "active-truth",
        body: "データベース接続プールとタイムアウト方針を規定します。",
        scopes: ["domain:i18n"],
      },
      {
        id: "spec-ko-pool",
        title: "데이터베이스 연결 풀",
        type: "spec",
        status: "active-truth",
        body: "데이터베이스를 로컬에서 인덱싱하고 타임아웃 정책을 적용합니다.",
        scopes: ["domain:i18n"],
      },
      {
        id: "spec-vi-pool",
        title: "Cấu hình cơ sở dữ liệu",
        type: "spec",
        status: "active-truth",
        body: "Định nghĩa nhóm kết nối cơ sở dữ liệu tiếng Việt và giới hạn bộ đệm.",
        scopes: ["domain:i18n"],
      },
    ] as never,
  });

  const tool = searchTool();
  const context = { workspacePath: vault.dir, signal: new AbortController().signal };

  const cases: Array<readonly [string, string]> = [
    ["कनेक्शन पूल कॉन्फ़िगरेशन", "spec-hi-cache"],
    ["configuracion autenticacion", "spec-es-auth"],
    ["coeur oeuvre resilience", "spec-fr-core"],
    ["الاعدادات مجمع قاعدة البيانات", "spec-ar-settings"],
    ["Groesse Uebersicht Strasse", "spec-de-pool"],
    ["タイムアウト方針", "spec-ja-pool"],
    ["데이터베이스 타임아웃", "spec-ko-pool"],
    ["dinh nghia du lieu tieng Viet", "spec-vi-pool"],
    ["định nghĩa dữ liệu tiếng Việt", "spec-vi-pool"],
  ];

  for (const [query, expectedId] of cases) {
    const result = (
      await tool.execute({ query, workspace_path: vault.dir }, context)
    ).value as WikiWizSearchToolOutput;
    assert.ok(
      result.hits.some((hit) => hit.nodeId === expectedId),
      `expected ${expectedId} for query "${query}", got: ${result.hits.map((h) => h.nodeId).join(", ")}`,
    );
  }
});
