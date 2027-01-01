/**
 * Language-aware LLM prompt builders & CJK-aware Home word counting (`WOS-214`).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { HOME_MAX_WORDS_BUDGET } from "../src/contracts.js";
import {
  ASK_CITED_SYSTEM_PROMPT,
  HARVESTER_FILTER_SYSTEM_PROMPT,
  HARVESTER_HOME_STORY_UPDATE_SYSTEM_PROMPT,
  HOME_BOOTSTRAP_SYSTEM_PROMPT,
  PROJECT_ONBOARDING_SYSTEM_PROMPT,
  PROPOSAL_PLAIN_SUMMARY_SYSTEM_PROMPT,
  PROSE_SIMPLIFY_SYSTEM_PROMPT,
  SESSION_DISTILLATION_SYSTEM_PROMPT,
  buildAskCitedPrompt,
  buildHarvesterCandidateFilterPrompt,
  buildHarvesterHomeStoryUpdatePrompt,
  buildHomeBootstrapPrompt,
  buildProjectOnboardingPrompt,
  buildProposalHumanBriefPrompt,
  buildProposalPlainSummaryPrompt,
  buildProseSimplifyPrompt,
  buildSessionDistillationPrompt,
  countHomeMarkdownBodyWords,
  formatCitedAnswerText,
  parseAskCitedLlmOutput,
  parseHomeBootstrapLlmOutput,
} from "../src/prompts.js";
import { extractL1Summary } from "../src/service/ask-cited.js";
import { buildDeterministicProposalHumanBrief } from "../src/proposal-brief.js";

const ALL_EXPORTED_SYSTEM_PROMPTS = [
  ["ASK_CITED_SYSTEM_PROMPT", ASK_CITED_SYSTEM_PROMPT],
  ["PROSE_SIMPLIFY_SYSTEM_PROMPT", PROSE_SIMPLIFY_SYSTEM_PROMPT],
  ["HARVESTER_FILTER_SYSTEM_PROMPT", HARVESTER_FILTER_SYSTEM_PROMPT],
  ["SESSION_DISTILLATION_SYSTEM_PROMPT", SESSION_DISTILLATION_SYSTEM_PROMPT],
  ["PROPOSAL_PLAIN_SUMMARY_SYSTEM_PROMPT", PROPOSAL_PLAIN_SUMMARY_SYSTEM_PROMPT],
  ["HOME_BOOTSTRAP_SYSTEM_PROMPT", HOME_BOOTSTRAP_SYSTEM_PROMPT],
  ["HARVESTER_HOME_STORY_UPDATE_SYSTEM_PROMPT", HARVESTER_HOME_STORY_UPDATE_SYSTEM_PROMPT],
  ["PROJECT_ONBOARDING_SYSTEM_PROMPT", PROJECT_ONBOARDING_SYSTEM_PROMPT],
] as const;

describe("WOS-214: language-aware LLM prompts", () => {
  it("removes hardcoded plain-English mandates across all exported system prompts", () => {
    for (const [name, prompt] of ALL_EXPORTED_SYSTEM_PROMPTS) {
      assert.doesNotMatch(
        prompt,
        /plain[- ]english/iu,
        `${name} must not hardcode plain-English output language`,
      );
      assert.match(
        prompt,
        /same language|matching the language|document language/iu,
        `${name} must instruct matching the source/user language`,
      );
      assert.match(
        prompt,
        /in English/u,
        `${name} must keep structured keys/identifiers/paths in English`,
      );
    }
  });

  it("removes hardcoded plain-English mandate from buildProposalHumanBriefPrompt and forwards locale hints", () => {
    const askPrompt = buildAskCitedPrompt({
      query: "提案保存在哪里？",
      locale: "zh-CN",
      sources: [
        {
          citationNumber: 1,
          nodeId: "D003-tiered-epistemic-governance",
          title: "D003",
          type: "decision",
          status: "ratified-decision",
          excerpt: "提案暂存在 staging.sqlite 中。",
        },
      ],
    });
    assert.match(askPrompt.user, /Response language: zh-CN\./);

    const simplifyPrompt = buildProseSimplifyPrompt({
      passage: "我们需要保持文档清晰。",
      locale: "zh-CN",
    });
    assert.match(simplifyPrompt.user, /Response language: zh-CN\./);

    const harvesterPrompt = buildHarvesterCandidateFilterPrompt({
      workspaceId: "demo",
      locale: "zh-CN",
      candidates: [
        {
          candidateId: "c1",
          operation: "create-node",
          candidateNodeType: "landmine",
          title: "陷阱",
          rationale: "多次出现",
          scopes: ["path:src/**"],
          excerpt: "注意事项",
        },
      ],
    });
    assert.match(harvesterPrompt.user, /Response language: zh-CN\./);

    const distillPrompt = buildSessionDistillationPrompt({
      workspaceId: "demo",
      sessionId: "s1",
      locale: "zh-CN",
      humanTurns: [{ seq: 1, timestampIso: "2026-12-25T00:00:00Z", text: "使用简体中文。" }],
      assistantConclusions: ["已确认。"],
    });
    assert.match(distillPrompt.user, /Response language: zh-CN\./);

    const summaryPrompt = buildProposalPlainSummaryPrompt({
      operation: "patch-node",
      candidateNodeType: "spec",
      targetTitle: "规格说明",
      proposedMarkdown: "# 规格\n\n更新内容。",
      locale: "zh-CN",
    });
    assert.match(summaryPrompt.user, /Response language: zh-CN\./);

    const homePrompt = buildHomeBootstrapPrompt({
      workspaceId: "demo",
      locale: "zh-CN",
      nodes: [],
    });
    assert.match(homePrompt.user, /Response language: zh-CN\./);

    const homeUpdatePrompt = buildHarvesterHomeStoryUpdatePrompt({
      workspaceId: "demo",
      currentHomeMarkdown: "# Home\n\n当前状态。",
      locale: "zh-CN",
    });
    assert.match(homeUpdatePrompt.user, /Response language: zh-CN\./);

    const briefPrompt = buildProposalHumanBriefPrompt({
      operation: "patch-node",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "spec-demo",
      targetTitle: "规格说明",
      proposedMarkdown: "# 规格\n\n更新内容。",
      locale: "zh-CN",
    });
    assert.doesNotMatch(briefPrompt.system, /plain[- ]english/iu);
    assert.doesNotMatch(briefPrompt.system, /everyday english/iu);
    assert.match(briefPrompt.system, /matching the language/iu);
    assert.match(briefPrompt.system, /in English/u);
    assert.match(briefPrompt.user, /Response language: zh-CN\./);

    const onboardingPrompt = buildProjectOnboardingPrompt({
      workspaceId: "demo",
      projectName: "Demo",
      locale: "zh-CN",
      sources: [],
    });
    assert.match(onboardingPrompt.user, /Response language: zh-CN\./);
  });
});

describe("WOS-214: CJK-aware countHomeMarkdownBodyWords", () => {
  it("preserves exact whitespace word counting for English prose", () => {
    assert.equal(countHomeMarkdownBodyWords(""), 0);
    assert.equal(
      countHomeMarkdownBodyWords("---\nid: home\ntype: playbook\n---\n\n"),
      0,
    );
    assert.equal(
      countHomeMarkdownBodyWords("Hello world, this is WikiWiz documentation."),
      6,
    );
  });

  it("counts unspaced Chinese, Japanese, and Korean characters at ceil(cjkChars / 2)", () => {
    assert.equal(countHomeMarkdownBodyWords("今天我们测试文档字数统计功能。"), 7); // 13 Han chars -> ceil(13/2)=7
    assert.equal(countHomeMarkdownBodyWords("プロジェクトの概要です"), 6); // 11 CJK chars -> ceil(11/2)=6
    assert.equal(countHomeMarkdownBodyWords("프로젝트개요문서"), 4); // 8 Hangul chars -> ceil(8/2)=4
  });

  it("sums mixed Chinese and English prose without double-counting", () => {
    // CJK: 使 用 索 引 文 档 = 6 chars -> ceil(6/2) = 3; Latin: WikiWiz, SQLite, Git = 3 -> total 6
    assert.equal(countHomeMarkdownBodyWords("WikiWiz使用SQLite索引Git文档"), 6);
  });

  it("enforces HOME_MAX_WORDS_BUDGET (350) on ~700-character Chinese Home drafts", () => {
    const exact700 = "中".repeat(700);
    assert.equal(countHomeMarkdownBodyWords(exact700), HOME_MAX_WORDS_BUDGET);

    const over700 = "中".repeat(702);
    assert.equal(countHomeMarkdownBodyWords(over700), HOME_MAX_WORDS_BUDGET + 1);

    const makeChineseHome = (padCount: number) =>
      `<home_markdown>\n---\nid: home\ntype: playbook\nstatus: active-truth\n---\n\n# Home\n\n## History\n\n起\n\n## Principles and values\n\n稳\n\n## Current state\n\n${"中".repeat(padCount)}\n\n## Future direction\n\n远\n</home_markdown>`;

    // Keep total well under 350 word-equivalents -> accepted.
    assert.ok(parseHomeBootstrapLlmOutput(makeChineseHome(100)) !== null);
    // Push total well over 350 word-equivalents (~720+ CJK chars) -> rejected.
    assert.equal(parseHomeBootstrapLlmOutput(makeChineseHome(720)), null);
  });

  it("counts Hindi, Arabic, Vietnamese, Spanish, French, and German words accurately", () => {
    // Hindi (Devanagari): 6 words (danda punctuation alone does not count as an extra word)
    assert.equal(countHomeMarkdownBodyWords("यह स्थानीय ज्ञान आधार प्रणाली है।"), 6);
    // Arabic: 5 words
    assert.equal(countHomeMarkdownBodyWords("هذا نظام معرفة محلي للمشروع."), 5);
    // Vietnamese including Latin Extended Additional single-char word `ở`
    assert.equal(countHomeMarkdownBodyWords("Tài liệu ở kho dữ liệu tiếng Việt."), 8);
    // Spanish, French, German
    assert.equal(countHomeMarkdownBodyWords("Configuración rápida de autenticación local."), 5);
    assert.equal(countHomeMarkdownBodyWords("Architecture résiliente au cœur du projet."), 6);
    assert.equal(countHomeMarkdownBodyWords("Lokale Übersicht für große Projekte."), 5);
  });

  it("handles multilingual sentence punctuation across CJK, Hindi danda, and Arabic question mark", () => {
    const sources = [
      {
        citationNumber: 1,
        nodeId: "spec-local",
        title: "Local spec",
        type: "spec" as const,
        status: "active-truth" as const,
        excerpt: "Stored locally.",
      },
    ];
    const parsedHi = parseAskCitedLlmOutput(
      '<cited_answer>{"sentences":[{"text":"यह स्थानीय डेटाबेस में सहेजा जाता है।","citations":[1]}]}</cited_answer>',
      sources,
    );
    assert.ok(parsedHi !== null);
    assert.equal(parsedHi.sentences[0]?.text, "यह स्थानीय डेटाबेस में सहेजा जाता है।");
    assert.equal(parsedHi.answerText, "यह स्थानीय डेटाबेस में सहेजा जाता है [1]।");

    const parsedAr = parseAskCitedLlmOutput(
      '<cited_answer>{"sentences":[{"text":"هل يتم الحفظ محلياً؟","citations":[1]}]}</cited_answer>',
      sources,
    );
    assert.ok(parsedAr !== null);
    assert.equal(parsedAr.sentences[0]?.text, "هل يتم الحفظ محلياً؟");
    assert.equal(parsedAr.answerText, "هل يتم الحفظ محلياً [1]؟");

    const parsedJa = formatCitedAnswerText([
      {
        sentenceIndex: 0,
        text: "ローカルに保存されます。",
        citations: sources,
        citationNumbers: [1],
      },
    ]);
    assert.equal(parsedJa, "ローカルに保存されます [1]。");

    // `extractL1Summary` splits CJK `。`, Hindi `।`, and Arabic sentences cleanly.
    assert.equal(
      extractL1Summary("summary:\nपहला वाक्य यहाँ है। दूसरा वाक्य यहाँ है। तीसरा वाक्य यहाँ है।", 50),
      "पहला वाक्य यहाँ है। दूसरा वाक्य यहाँ है।",
    );
    assert.equal(
      extractL1Summary("summary:\n第一句说明背景。第二句说明约束。第三句说明细节。", 25),
      "第一句说明背景。 第二句说明约束。",
    );

    // Deterministic brief preserves non-ASCII sentence terminators without appending `.`.
    const brief = buildDeterministicProposalHumanBrief({
      operation: "patch-node",
      candidateNodeType: "spec",
      candidateEpistemicStatus: "active-truth",
      targetNodeId: "spec-hi",
      rationale: "कनेक्शन पूल की सीमा अपडेट करें।",
      proposedMarkdown: "---\nid: spec-hi\n---\n\n# पूल\n\nनया मान।",
    });
    assert.equal(brief.proposedChange, "कनेक्शन पूल की सीमा अपडेट करें।");
  });
});
