/**
 * Offline unit tests for FTS5 query escaping.
 *
 * Caller query text (natural language + `<namespace>:<pattern>` scope selectors) must never
 * reach FTS5 as an operator, and must never reach SQL as a string literal.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  FTS5_QUERY_TOKEN_LIMIT,
  augmentCjkForFtsIndex,
  augmentMultilingualForFtsIndex,
  buildExpandedFts5MatchQuery,
  buildFts5MatchQuery,
  buildGlossarySynonymMap,
  containsArabic,
  containsCjk,
  escapeFts5Query,
  extractGlossaryEntries,
  foldLatinToAscii,
  formatFts5TokenClause,
  needsMultilingualFtsProjection,
  normalizeArabicToken,
  quoteFts5Token,
  resolveFts5QueryTerms,
  tokenizeFts5Query,
} from "./fts-query.js";

const QUOTED_TERM = /^"[^"]*"$/u;

function assertSafeMatchExpression(expression: string): void {
  for (const term of expression.split(/ AND | OR /u)) {
    assert.match(term, QUOTED_TERM, `unescaped FTS5 fragment: ${term}`);
  }
  for (const forbidden of [";", "*", "(", ")", ":", "/", "\\"]) {
    assert.equal(
      expression.includes(forbidden),
      false,
      `FTS5 MATCH expression must not contain ${forbidden}: ${expression}`,
    );
  }
}

test("tokenizeFts5Query splits punctuation, colons, and slashes into alphanumeric terms", () => {
  assert.deepEqual(tokenizeFts5Query("path:App/AdBanner.swift"), [
    "path",
    "App",
    "AdBanner",
    "swift",
  ]);
  assert.deepEqual(tokenizeFts5Query("snapshot layout verification"), [
    "snapshot",
    "layout",
    "verification",
  ]);
  assert.deepEqual(tokenizeFts5Query("  ---  "), []);
  assert.deepEqual(tokenizeFts5Query(""), []);
});

test("tokenizeFts5Query deduplicates case-insensitively and caps the term count", () => {
  assert.deepEqual(tokenizeFts5Query("Storage storage STORAGE"), ["Storage"]);
  const manyTerms = Array.from({ length: 100 }, (_value, index) => `term${index}`).join(" ");
  assert.equal(tokenizeFts5Query(manyTerms).length, FTS5_QUERY_TOKEN_LIMIT);
});

test("quoteFts5Token wraps terms as FTS5 string literals and doubles embedded quotes", () => {
  assert.equal(quoteFts5Token("snapshot"), '"snapshot"');
  assert.equal(quoteFts5Token('quo"te'), '"quo""te"');
});

test("buildFts5MatchQuery yields null for unsearchable input and joins terms safely", () => {
  assert.equal(escapeFts5Query(""), null);
  assert.equal(escapeFts5Query("   ... --- /// :::   "), null);
  assert.equal(escapeFts5Query("snapshot layout"), '"snapshot" AND "layout"');
  assert.equal(buildFts5MatchQuery("snapshot layout", "OR"), '"snapshot" OR "layout"');
});

test("escaping neutralizes FTS5 operators, SQL fragments, and scope-selector syntax", () => {
  const hostileQueries = [
    "'); DROP TABLE nodes; --",
    "foo* AND (bar OR baz)",
    "NEAR(a b)",
    '"quoted" phrase',
    "path:App/AdBanner.swift",
    "app/**/*.swift",
    "^foo -bar",
    "foo=bar&baz",
  ];

  for (const query of hostileQueries) {
    const expression = escapeFts5Query(query);
    if (expression === null) {
      continue;
    }
    assertSafeMatchExpression(expression);
  }
});

test("WOS-204: glossary extraction & bounded synonym expansion stay safe and deterministic", () => {
  const glossaryNodes = [
    {
      id: "glossary-main",
      type: "glossary" as const,
      status: "active-truth" as const,
      title: "Glossary: Core",
      body: [
        "- **Sweeper** (dreaming, harvester, gardener, janitor): Background agent.",
        "- **Context Collapse (Stale Mix):** Mixing old drafts into live prompts.",
        "",
        "### DeepSeek Harness",
        "Aliases: DSH, harness runtime",
      ].join("\n"),
      rawMarkdown: "---\nid: glossary-main\ntype: glossary\nstatus: active-truth\naliases: [lexicon, vocab]\n---\n",
    },
    {
      id: "glossary-retired",
      type: "glossary" as const,
      status: "archived" as const,
      title: "Retired Glossary",
      body: "- **Ghost** (phantom): Should be ignored.",
      rawMarkdown: "---\nid: glossary-retired\ntype: glossary\nstatus: archived\n---\n",
    },
  ];

  const entries = extractGlossaryEntries(glossaryNodes);
  assert.ok(entries.some((entry) => entry.canonicalTerm === "Sweeper" && entry.aliases.includes("dreaming")));
  assert.ok(entries.some((entry) => entry.canonicalTerm === "DeepSeek Harness" && entry.aliases.includes("DSH")));
  assert.ok(entries.some((entry) => entry.canonicalTerm === "Core" && entry.aliases.includes("lexicon")));
  assert.equal(entries.some((entry) => entry.canonicalTerm === "Ghost"), false);

  const map = buildGlossarySynonymMap(glossaryNodes);
  assert.equal(map.dreaming?.length, 3, "expansion must be capped at 3 aliases per token");
  assert.ok(map.dreaming?.includes("Sweeper"));
  assert.ok(map.dsh?.includes("DeepSeek Harness"));
  assert.equal(map.ghost, undefined);

  const expanded = buildExpandedFts5MatchQuery(["dreaming"], "AND", map);
  assert.ok(expanded !== null);
  assert.ok(expanded.includes('"dreaming"'));
  assert.ok(expanded.includes('"Sweeper"'));
  assert.ok(expanded.startsWith("(") && expanded.endsWith(")"));
});

test("escaped expressions execute against a live porter unicode61 FTS5 index", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE VIRTUAL TABLE nodes_fts USING fts5(node_id UNINDEXED, title, scopes_text, invariants_text, l1_digest, body_markdown, tokenize = 'porter unicode61')",
    );
    database
      .prepare(
        "INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        "D116-ad-block-sizing",
        "D116: Compact 244pt Ad Block Sizing",
        "path:App/AdBanner.swift domain:monetization surface:feed-ads",
        "ad_block_height_pt=244",
        "Standardizes feed ad containers at exactly 244pt.",
        "We standardize feed ad containers at exactly 244pt height to preserve reading rhythm.",
      );

    const match = escapeFts5Query("path:App/AdBanner.swift");
    assert.ok(match !== null);
    const hits = database
      .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
      .all(match) as unknown as ReadonlyArray<{ node_id: string }>;
    assert.equal(hits.length, 1);
    assert.equal(hits[0].node_id, "D116-ad-block-sizing");

    // Punctuation-only queries return null and therefore issue no MATCH.
    assert.equal(escapeFts5Query("*** ::: ///"), null);

    // Hostile SQL/FTS text binds safely and matches nothing rather than throwing.
    const hostile = escapeFts5Query("'); DROP TABLE nodes; --");
    assert.ok(hostile !== null);
    const hostileHits = database
      .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
      .all(hostile) as unknown as ReadonlyArray<{ node_id: string }>;
    assert.equal(hostileHits.length, 0);
  } finally {
    database.close();
  }
});

test("WOS-213: CJK augmentation and tokenization handle unspaced Han, mixed scripts, and 1-char queries", async () => {
  assert.equal(containsCjk("plain English 123"), false);
  assert.equal(containsCjk("SQLite 连接池"), true);
  assert.equal(containsCjk("日本語"), true);
  assert.equal(containsCjk("한국어"), true);

  // Pure non-CJK text is returned verbatim.
  assert.equal(
    augmentCjkForFtsIndex("Standardizes feed ad containers at 244pt."),
    "Standardizes feed ad containers at 244pt.",
  );

  const sample = "数据库连接池配置与超时策略";
  const augmented = augmentCjkForFtsIndex(sample);
  assert.ok(augmented.startsWith(sample));
  assert.ok(augmented.includes("连接"));
  assert.ok(augmented.includes("接池"));
  assert.ok(augmented.includes("超时"));
  assert.ok(augmented.includes("策略"));
  assert.ok(augmented.includes("池"));

  // Mixed-script unspaced Latin+CJK tokens emit embedded Latin/numeric sub-runs too.
  const mixed = "采用SQLite连接池管理";
  const mixedAugmented = augmentCjkForFtsIndex(mixed);
  assert.ok(mixedAugmented.includes("SQLite"));
  assert.ok(mixedAugmented.includes("连接"));
  assert.ok(mixedAugmented.includes("接池"));
  assert.ok(mixedAugmented.includes("管理"));

  assert.deepEqual(tokenizeFts5Query("连接池"), ["连接", "接池"]);
  assert.deepEqual(tokenizeFts5Query("超时策略"), ["超时", "时策", "策略"]);
  assert.deepEqual(tokenizeFts5Query("SQLite 连接池"), ["SQLite", "连接", "接池"]);
  assert.deepEqual(tokenizeFts5Query("SQLite连接池"), ["SQLite", "连接", "接池"]);
  assert.deepEqual(tokenizeFts5Query("池"), ["池"]);

  // Live SQLite FTS5 porter unicode61 execution without any DDL changes.
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE VIRTUAL TABLE nodes_fts USING fts5(node_id UNINDEXED, title, scopes_text, invariants_text, l1_digest, body_markdown, tokenize = 'porter unicode61')",
    );
    database
      .prepare(
        "INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        "spec-db-pool",
        augmentCjkForFtsIndex("SQLite 连接池"),
        "domain:storage",
        "",
        augmentCjkForFtsIndex(sample),
        augmentCjkForFtsIndex(sample),
      );
    database
      .prepare(
        "INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        "spec-mixed-unspaced",
        augmentCjkForFtsIndex("混合索引说明"),
        "domain:storage",
        "",
        augmentCjkForFtsIndex(mixed),
        augmentCjkForFtsIndex(mixed),
      );

    for (const query of ["连接池", "超时策略", "SQLite 连接池", "SQLite连接池", "池"]) {
      const match = escapeFts5Query(query);
      assert.ok(match !== null, `expected MATCH for ${query}`);
      const hits = database
        .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
        .all(match) as unknown as ReadonlyArray<{ node_id: string }>;
      assert.ok(
        hits.some((row) => row.node_id === "spec-db-pool"),
        `expected spec-db-pool hit for CJK query: ${query}`,
      );
    }

    // Unspaced `采用SQLite连接池管理` matches both `"SQLite"` and `"SQLite 连接池"`.
    for (const query of ["SQLite", "SQLite 连接池"]) {
      const match = escapeFts5Query(query);
      assert.ok(match !== null);
      const hits = database
        .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
        .all(match) as unknown as ReadonlyArray<{ node_id: string }>;
      assert.ok(
        hits.some((row) => row.node_id === "spec-mixed-unspaced"),
        `expected spec-mixed-unspaced hit for mixed query: ${query}`,
      );
    }
  } finally {
    database.close();
  }
});

test("WOS-213: phrase-aware multi-word and hyphenated glossary alias expansion is longest-match-first and safe", async () => {
  const glossaryNodes = [
    {
      id: "glossary-auth",
      type: "glossary" as const,
      status: "active-truth" as const,
      title: "Glossary: Auth & Context",
      body: [
        "- **Authentication** (sign-in flow, login-flow, sign in flow): Verifying user identity.",
        "- **Pull-First Context** (context check, wikiwiz_check): Read governing truth before acting.",
        "- **DB pool** (连接池): Shared database connection pool.",
      ].join("\n"),
      rawMarkdown: "---\nid: glossary-auth\ntype: glossary\nstatus: active-truth\n---\n",
    },
  ];

  const map = buildGlossarySynonymMap(glossaryNodes);
  // Both exact hyphenated and space-normalized keys are indexed without wasting slots on self-aliases.
  assert.ok(map["sign-in flow"]?.includes("Authentication"));
  assert.ok(map["sign in flow"]?.includes("Authentication"));
  assert.ok(map["login-flow"]?.includes("Authentication"));
  assert.ok(map["login flow"]?.includes("Authentication"));
  assert.equal(map["sign-in flow"]?.includes("sign in flow"), false);
  assert.ok(map["pull-first context"]?.includes("context check"));
  assert.ok(map["pull first context"]?.includes("context check"));

  const terms = resolveFts5QueryTerms('Check "sign-in flow" & login-flow!!', map);
  assert.deepEqual(
    terms.map((t) => ({ term: t.term, synonymKey: t.synonymKey, isPhrase: t.isPhrase })),
    [
      { term: "Check", synonymKey: "check", isPhrase: false },
      { term: "sign in flow", synonymKey: "sign in flow", isPhrase: true },
      { term: "login flow", synonymKey: "login flow", isPhrase: true },
    ],
  );

  const clause = formatFts5TokenClause("sign in flow", map, 3, "sign in flow");
  assert.ok(clause.includes('"sign in flow"'));
  assert.ok(clause.includes('"Authentication"'));
  assert.ok(clause.startsWith("(") && clause.endsWith(")"));

  // CJK glossary alias expands into a parenthesized bigram AND group inside the OR clause.
  const cjkAliasClause = formatFts5TokenClause("DB pool", map, 3, "db pool");
  assert.equal(cjkAliasClause, '("DB pool" OR ("连接" AND "接池"))');
  const reverseCjkTerms = resolveFts5QueryTerms("连接池", map);
  assert.deepEqual(reverseCjkTerms, [{ term: "连接池", synonymKey: "连接池", isPhrase: false }]);
  const reverseCjkClause = formatFts5TokenClause("连接池", map, 3, "连接池");
  assert.equal(reverseCjkClause, '(("连接" AND "接池") OR "DB pool")');

  // Execute expanded expression against live FTS5 porter unicode61 with adversarial punctuation.
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE VIRTUAL TABLE nodes_fts USING fts5(node_id UNINDEXED, title, scopes_text, invariants_text, l1_digest, body_markdown, tokenize = 'porter unicode61')",
    );
    database
      .prepare(
        "INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("spec-auth", "Authentication service", "domain:auth", "", "Auth spec", "Token authentication.");

    const adversarial = resolveFts5QueryTerms("('sign-in flow'\"*); -- DROP TABLE nodes;", map);
    const phraseTerm = adversarial.find((t) => t.isPhrase);
    assert.ok(phraseTerm !== undefined);
    const matchExpr = formatFts5TokenClause(phraseTerm.term, map, 3, phraseTerm.synonymKey);
    const hits = database
      .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
      .all(matchExpr) as unknown as ReadonlyArray<{ node_id: string }>;
    assert.deepEqual(
      hits.map((row) => row.node_id),
      ["spec-auth"],
    );
  } finally {
    database.close();
  }
});

test("Multilingual FTS5: Hindi, Arabic, Vietnamese, German, French, Spanish, Japanese, and Korean work zero-DDL", async () => {
  // 1. Combining-mark preservation for Devanagari (Hindi) and vocalized Arabic.
  assert.deepEqual(tokenizeFts5Query("हिंदी डेटाबेस कनेक्शन पूल कॉन्फ़िगरेशन"), [
    "हिंदी",
    "डेटाबेस",
    "कनेक्शन",
    "पूल",
    "कॉन्फ़िगरेशन",
  ]);
  assert.equal(containsArabic("الإعدادات الأولية"), true);
  assert.equal(containsArabic("plain English"), false);
  assert.equal(normalizeArabicToken("الإعدادات"), "الاعدادات");
  assert.equal(normalizeArabicToken("مُجَمَّع"), "مجمع");
  assert.equal(normalizeArabicToken("قاعدة"), "قاعده");
  assert.equal(normalizeArabicToken("محتوى"), "محتوي");
  assert.deepEqual(tokenizeFts5Query("مُجَمَّع الإعدادات"), ["مجمع", "الاعدادات"]);

  // 2. Vietnamese / German / French Latin-extended folding.
  assert.equal(foldLatinToAscii("tiếng"), "tieng");
  assert.equal(foldLatinToAscii("định"), "dinh");
  assert.equal(foldLatinToAscii("dữ"), "du");
  assert.equal(foldLatinToAscii("Größe"), "Grosse");
  assert.equal(foldLatinToAscii("cœur"), "coeur");
  assert.equal(needsMultilingualFtsProjection("Plain English text 123."), false);
  assert.equal(needsMultilingualFtsProjection("हिंदी डेटाबेस"), false);
  assert.equal(needsMultilingualFtsProjection("الإعدادات الأولية"), true);
  assert.equal(needsMultilingualFtsProjection("dữ liệu tiếng Việt"), true);
  assert.equal(needsMultilingualFtsProjection("Größe Übersicht Straße"), true);
  assert.equal(needsMultilingualFtsProjection("cœur œuvre"), true);

  // 3. Arabic glossary aliases with Arabic comma (`،`) normalize symmetrically.
  const arGlossary = buildGlossarySynonymMap([
    {
      id: "glossary-ar",
      type: "glossary",
      status: "active-truth",
      title: "Glossary: Multilingual",
      body: "- **Settings** (الإعدادات، التهيئة): Workspace settings.",
      rawMarkdown: "---\nid: glossary-ar\ntype: glossary\nstatus: active-truth\n---\n",
    },
  ]);
  assert.ok(arGlossary.الاعدادات?.includes("Settings"));
  assert.ok(arGlossary.التهيئه?.includes("Settings"));

  // 4. Live SQLite FTS5 `porter unicode61` execution across all 8 new languages.
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE VIRTUAL TABLE nodes_fts USING fts5(node_id UNINDEXED, title, scopes_text, invariants_text, l1_digest, body_markdown, tokenize = 'porter unicode61')",
    );
    const insert = database.prepare(
      "INSERT INTO nodes_fts (node_id, title, scopes_text, invariants_text, l1_digest, body_markdown) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const docs: Array<[string, string, string]> = [
      ["doc-hi", "हिंदी डेटाबेस कॉन्फ़िगरेशन", "SQLite कनेक्शन पूल और डेटाबेस कैश नीति।"],
      ["doc-es", "Configuración de autenticación", "Política rápida de autenticación y caché local."],
      ["doc-fr", "Résilience côté serveur", "Architecture au cœur de l'authentification et mise en œuvre locale."],
      ["doc-ar", "الإعدادات الأولية لقاعدة البيانات", "مُجَمَّع اتصالات قاعدة البيانات وسياسة المهلة الزمنية."],
      ["doc-de", "Datenbank-Übersicht und Größe", "Verbindungspool-Größe und Straße für lokale Indizes."],
      ["doc-de-swiss", "Uebersicht Strasse", "Verbindungspool Grosse ohne Eszett."],
      ["doc-ja", "SQLite接続プール設定", "データベース接続プールのタイムアウト方針を定義する。"],
      ["doc-ko", "데이터베이스 연결 풀 설정", "데이터베이스를 안전하게 조회하고 타임아웃 정책을 유지합니다."],
      ["doc-vi", "Cấu hình cơ sở dữ liệu", "Định nghĩa nhóm kết nối cơ sở dữ liệu bằng tiếng Việt."],
    ];
    for (const [id, title, body] of docs) {
      insert.run(
        id,
        augmentMultilingualForFtsIndex(title),
        "domain:i18n",
        "",
        augmentMultilingualForFtsIndex(body),
        augmentMultilingualForFtsIndex(body),
      );
    }

    const search = (query: string): readonly string[] => {
      const terms = resolveFts5QueryTerms(query);
      const expr = terms.map((entry) => formatFts5TokenClause(entry.term)).join(" AND ");
      assert.ok(expr.length > 0, `expected non-empty MATCH for ${query}`);
      return (
        database
          .prepare("SELECT node_id FROM nodes_fts WHERE nodes_fts MATCH ?")
          .all(expr) as unknown as ReadonlyArray<{ node_id: string }>
      ).map((r) => r.node_id);
    };

    // Hindi
    assert.deepEqual(search("हिंदी डेटाबेस"), ["doc-hi"]);
    assert.deepEqual(search("कनेक्शन पूल"), ["doc-hi"]);
    assert.deepEqual(search("कॉन्फ़िगरेशन"), ["doc-hi"]);

    // Spanish
    assert.deepEqual(search("configuracion autenticacion"), ["doc-es"]);
    assert.deepEqual(search("rápida caché"), ["doc-es"]);

    // French (accents, elision, ligatures both ways)
    assert.deepEqual(search("resilience authentification"), ["doc-fr"]);
    assert.deepEqual(search("coeur oeuvre"), ["doc-fr"]);
    assert.deepEqual(search("cœur œuvre"), ["doc-fr"]);

    // Arabic (vocalized/hamza <-> unvocalized/bare Alef + Teh Marbuta)
    assert.deepEqual(search("الاعدادات الاوليه"), ["doc-ar"]);
    assert.deepEqual(search("الإعدادات الأولية"), ["doc-ar"]);
    assert.deepEqual(search("مجمع قاعدة البيانات"), ["doc-ar"]);
    assert.deepEqual(search("مُجَمَّع قاعده البيانات"), ["doc-ar"]);

    // German (ß <-> ss and umlaut <-> ae/oe/ue digraphs)
    assert.ok(search("Größe").includes("doc-de"));
    assert.ok(search("Größe").includes("doc-de-swiss"));
    assert.ok(search("Grosse").includes("doc-de"));
    assert.ok(search("Groesse").includes("doc-de"));
    assert.ok(search("Uebersicht").includes("doc-de"));
    assert.ok(search("Straße").includes("doc-de"));
    assert.ok(search("Straße").includes("doc-de-swiss"));
    assert.ok(search("Strasse").includes("doc-de"));

    // Japanese (Kanji + Hiragana + Katakana + mixed Latin)
    assert.deepEqual(search("SQLite接続プール"), ["doc-ja"]);
    assert.deepEqual(search("タイムアウト方針"), ["doc-ja"]);

    // Korean (Hangul stem matches particle-suffixed word `데이터베이스를`)
    assert.deepEqual(search("데이터베이스 타임아웃"), ["doc-ko"]);

    // Vietnamese (both exact diacritics and unaccented ASCII queries)
    assert.deepEqual(search("định nghĩa dữ liệu"), ["doc-vi"]);
    assert.deepEqual(search("dinh nghia du lieu"), ["doc-vi"]);
    assert.deepEqual(search("co so tieng Viet"), ["doc-vi"]);
  } finally {
    database.close();
  }
});
