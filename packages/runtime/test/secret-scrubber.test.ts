/**
 * Unit and live integration tests for deterministic inline secret & credential scrubbing
 * (`WOS-202`, `D014`, `D023`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { openStagingStore } from "@wikiwiz/core";
import type { IncrementalSessionSlice } from "@wikiwiz/core";

import {
  captureKnowledge,
  createHostNeutralSessionDistiller,
  openWorkspaceRuntime,
} from "../src/index.js";
import type { BuiltLlmPrompt, WikiWizLlmAdapter } from "../src/index.js";
import { submitProposal } from "../src/service/proposals.js";
import {
  REDACTED_SECRET_PLACEHOLDER,
  scrubInlineSecrets,
} from "../src/secret-scrubber.js";
import { seedVault } from "./support/vault-fixture.js";

function readAllMarkdownFiles(dir: string): string {
  const parts: string[] = [];
  if (!fs.existsSync(dir)) {
    return "";
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      parts.push(readAllMarkdownFiles(full));
    } else if (entry.name.endsWith(".md")) {
      parts.push(fs.readFileSync(full, "utf8"));
    }
  }
  return parts.join("\n");
}

/**
 * Assembles synthetic vendor-shaped test tokens at runtime so static secret scanners (such as
 * GitHub Push Protection) never flag test fixtures as leaked credentials.
 */
function tok(...parts: readonly string[]): string {
  return parts.join("");
}

test("scrubInlineSecrets redacts every supported vendor token family", () => {
  const samples: ReadonlyArray<{ readonly label: string; readonly value: string; readonly kind: string }> = [
    { label: "anthropic", value: tok("sk-ant-", "api03-", "abcdefghijklmnopqrstuvwxyz012345"), kind: "anthropic-api-key" },
    { label: "openai-legacy", value: tok("sk-", "abcdefghijklmnopqrstuvwxyz012345"), kind: "openai-api-key" },
    { label: "openai-proj", value: tok("sk-proj-", "abcdefghijklmnopqrstuvwxyz012345"), kind: "openai-api-key" },
    { label: "stripe-sk-live", value: tok("sk_", "live_", "51Abcdefghijklmnop123456"), kind: "stripe-api-key" },
    { label: "stripe-sk-test", value: tok("sk_", "test_", "51Abcdefghijklmnop123456"), kind: "stripe-api-key" },
    { label: "stripe-rk-live", value: tok("rk_", "live_", "51Abcdefghijklmnop123456"), kind: "stripe-api-key" },
    { label: "github-pat-fg", value: tok("github_", "pat_", "11ABCDEFG0123456789abcdefghijklm"), kind: "github-token" },
    { label: "github-ghp", value: tok("ghp", "_", "0123456789abcdefghijklmnopqrstuvwxyz"), kind: "github-token" },
    { label: "github-gho", value: tok("gho", "_", "0123456789abcdefghijklmnopqrstuvwxyz"), kind: "github-token" },
    { label: "github-ghu", value: tok("ghu", "_", "0123456789abcdefghijklmnopqrstuvwxyz"), kind: "github-token" },
    { label: "github-ghs", value: tok("ghs", "_", "0123456789abcdefghijklmnopqrstuvwxyz"), kind: "github-token" },
    { label: "github-ghr", value: tok("ghr", "_", "0123456789abcdefghijklmnopqrstuvwxyz"), kind: "github-token" },
    { label: "gitlab-pat", value: tok("glpat", "-", "abcdefghijklmnop012345"), kind: "gitlab-token" },
    { label: "npm", value: tok("npm", "_", "0123456789abcdefghijklmnopqrstuvwxyz"), kind: "npm-token" },
    { label: "linear", value: tok("lin_", "api_", "0123456789abcdefghijklmnop"), kind: "linear-api-key" },
    { label: "aws-akia", value: tok("AKIA", "IOSFODNN7EXAMPLE"), kind: "aws-access-key" },
    { label: "aws-asia", value: tok("ASIA", "IOSFODNN7EXAMPLE"), kind: "aws-access-key" },
    { label: "slack-bot", value: tok("xoxb", "-", "1234567890-1234567890-abcdefghij"), kind: "slack-token" },
    { label: "slack-user", value: tok("xoxp", "-", "1234567890-1234567890-abcdefghij"), kind: "slack-token" },
  ];

  for (const sample of samples) {
    const input = `Captured token for ${sample.label}: ${sample.value}.`;
    const result = scrubInlineSecrets(input);
    assert.equal(result.text.includes(sample.value), false, `${sample.label} raw token leaked`);
    assert.equal(
      result.text,
      `Captured token for ${sample.label}: ${REDACTED_SECRET_PLACEHOLDER}.`,
      `${sample.label} unexpected output`,
    );
    assert.equal(result.redactedCount, 1, `${sample.label} redactedCount`);
    assert.deepEqual(result.matchedKinds, [sample.kind], `${sample.label} matchedKinds`);

    // Idempotency check
    const second = scrubInlineSecrets(result.text);
    assert.equal(second.text, result.text, `${sample.label} not idempotent`);
    assert.equal(second.redactedCount, 0, `${sample.label} second pass count`);
    assert.deepEqual(second.matchedKinds, [], `${sample.label} second pass kinds`);
  }
});

test("scrubInlineSecrets redacts multiline PEM private-key blocks", () => {
  const pem = [
    "-----" + "BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7M",
    "4F9u4k3g8V7n3k2j1h0g9f8d7s6a5p4o3i2u1y0t9r8e7w6q",
    "-----" + "END RSA PRIVATE KEY-----",
  ].join("\n");
  const input = `Do not commit keys:\n${pem}\nUse OS keychain instead.`;
  const result = scrubInlineSecrets(input);

  assert.equal(result.text.includes("PRIVATE KEY"), false);
  assert.equal(result.text.includes("MIIEowIBAAKCAQEA"), false);
  assert.equal(result.text, `Do not commit keys:\n${REDACTED_SECRET_PLACEHOLDER}\nUse OS keychain instead.`);
  assert.equal(result.redactedCount, 1);
  assert.deepEqual(result.matchedKinds, ["pem-private-key"]);
  assert.equal(scrubInlineSecrets(result.text).redactedCount, 0);
});

test("scrubInlineSecrets redacts Authorization headers and inline assignments while preserving prefixes", () => {
  const input = [
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
    "Authorization: Basic dXNlcjpzZWNyZXRwYXNz",
    `OPENAI_API_KEY=${tok("sk-proj-", "abcdefghijklmnopqrstuvwxyz012345")}`,
    'LINEAR_API_KEY="custom-live-value-987654"',
    "DB_PASSWORD='mySuperSecretPassword!'",
    `WEBHOOK_SECRET=${tok("whsec_", "realvalue1234567890")}`,
    "SERVICE_TOKEN=tok_realvalue1234567890",
  ].join("\n");

  const result = scrubInlineSecrets(input);
  assert.equal(result.text.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assert.equal(result.text.includes("dXNlcjpzZWNyZXRwYXNz"), false);
  assert.equal(result.text.includes("sk-proj-"), false);
  assert.equal(result.text.includes("custom-live-value-987654"), false);
  assert.equal(result.text.includes("mySuperSecretPassword!"), false);
  assert.equal(result.text.includes("whsec_realvalue1234567890"), false);
  assert.equal(result.text.includes("tok_realvalue1234567890"), false);

  assert.equal(
    result.text,
    [
      `Authorization: Bearer ${REDACTED_SECRET_PLACEHOLDER}`,
      `Authorization: Basic ${REDACTED_SECRET_PLACEHOLDER}`,
      `OPENAI_API_KEY=${REDACTED_SECRET_PLACEHOLDER}`,
      `LINEAR_API_KEY="${REDACTED_SECRET_PLACEHOLDER}"`,
      `DB_PASSWORD='${REDACTED_SECRET_PLACEHOLDER}'`,
      `WEBHOOK_SECRET=${REDACTED_SECRET_PLACEHOLDER}`,
      `SERVICE_TOKEN=${REDACTED_SECRET_PLACEHOLDER}`,
    ].join("\n"),
  );
  assert.equal(result.redactedCount, 7);
  assert.equal(scrubInlineSecrets(result.text).redactedCount, 0);
});

test("scrubInlineSecrets ignores obvious placeholders, hashes, UUIDs, and normal code", () => {
  const safeText = [
    "Authorization: Bearer <TOKEN>",
    "Authorization: Bearer YOUR_API_KEY",
    "Authorization: Bearer ${API_TOKEN}",
    "Authorization: Bearer [REDACTED_SECRET]",
    "OPENAI_API_KEY=<YOUR_API_KEY>",
    "OPENAI_API_KEY=YOUR_API_KEY",
    "LINEAR_API_KEY=example",
    "WEBHOOK_SECRET=dummy",
    "SERVICE_TOKEN=placeholder",
    "DB_PASSWORD=xxxx",
    "API_KEY=changeme",
    "AUTH_TOKEN=[REDACTED_SECRET]",
    "SESSION_SECRET=${ENV_VAR}",
    "DEBUG_TOKEN=$MY_TOKEN",
    "Commit SHA: 0123456789abcdef0123456789abcdef01234567",
    "Request UUID: 550e8400-e29b-41d4-a716-446655440000",
    "const maxRetries = 3; const enabled = true;",
  ].join("\n");

  const result = scrubInlineSecrets(safeText);
  assert.equal(result.text, safeText);
  assert.equal(result.redactedCount, 0);
  assert.deepEqual(result.matchedKinds, []);
});

test("captureKnowledge scrubs secrets in exploratory notes and staged proposals", (t) => {
  const vault = seedVault(t, {
    workspaceId: "secret-scrub-capture",
    nodes: [
      {
        id: "D001-sample",
        title: "D001: Sample Decision",
        type: "decision",
        status: "ratified-decision",
        body: "Original decision body.",
      },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  const secretToken = tok("ghp", "_", "0123456789abcdefghijklmnopqrstuvwxyz");
  const secretPassword = "prodDatabasePassword99";

  try {
    // 1. Exploratory note written directly to wiki/notes/
    const noteOutput = captureKnowledge(runtime, {
      title: `Observed auth issue with ${secretToken}`,
      summary: `Saw DB_PASSWORD=${secretPassword} during local repro.`,
      kind: "working-note",
    });
    assert.equal(noteOutput.outcome, "saved-exploratory-note");

    const diskMarkdown = readAllMarkdownFiles(path.join(vault.dir, "wiki"));
    assert.equal(diskMarkdown.includes(secretToken), false);
    assert.equal(diskMarkdown.includes(secretPassword), false);
    assert.equal(diskMarkdown.includes(REDACTED_SECRET_PLACEHOLDER), true);
    assert.equal(diskMarkdown.includes("Redacted"), false, "no redaction notice in canonical Markdown");

    // 2. Escalated patch-node proposal staged into .wikiwiz/staging.sqlite
    const proposalOutput = captureKnowledge(runtime, {
      title: "Rotate credentials",
      summary: `Found Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig in logs.`,
      kind: "decision-hint",
      targetNodeId: "D001-sample",
    });
    assert.equal(proposalOutput.outcome, "staged-proposal");
    assert.ok(proposalOutput.proposalId);

    const stagingStore = openStagingStore(path.join(vault.dir, ".wikiwiz/staging.sqlite"));
    try {
      const staged = stagingStore.getProposal(proposalOutput.proposalId);
      assert.ok(staged);
      assert.equal(staged.proposedMarkdown.includes("eyJhbGciOiJIUzI1NiJ9"), false);
      assert.equal(staged.proposedMarkdown.includes("Redacted"), false);
      assert.equal(staged.proposedMarkdown.includes(`Authorization: Bearer ${REDACTED_SECRET_PLACEHOLDER}`), true);
      assert.match(staged.rationale, /\(Redacted 1 inline secret: authorization-header\.\)/u);
    } finally {
      stagingStore.close();
    }
  } finally {
    runtime.close();
  }
});

test("submitProposal scrubs secrets before staging and preserves valid YAML frontmatter", (t) => {
  const vault = seedVault(t, {
    workspaceId: "secret-scrub-proposals",
    nodes: [
      {
        id: "D001-sample",
        title: "D001: Sample Decision",
        type: "decision",
        status: "ratified-decision",
        body: "Baseline decision.",
      },
    ],
  });
  const runtime = openWorkspaceRuntime({ workspacePath: vault.dir, mode: "worktree" });
  const openaiKey = tok("sk-proj-", "abcdefghijklmnopqrstuvwxyz012345");
  const linearKey = tok("lin_", "api_", "0123456789abcdefghijklmnop");

  try {
    const proposedMarkdown = [
      "---",
      "id: D001-sample",
      "type: decision",
      "status: ratified-decision",
      "owners: [john]",
      "---",
      "",
      "# D001: Sample Decision",
      "",
      `Updated with OPENAI_API_KEY=${openaiKey} and Authorization: Basic dXNlcjpwYXNz.`,
      "",
    ].join("\n");

    const result = submitProposal(runtime, {
      submission: {
        operation: "patch-node",
        targetNodeId: "D001-sample",
        candidateNodeType: "decision",
        candidateEpistemicStatus: "ratified-decision",
        targetRelativePath: "wiki/D001-sample.md",
        proposedMarkdown,
        summary: `Mentions ${linearKey}`,
        rationale: "Updating decision notes after debugging.",
        producerId: "test-producer",
        modelTier: "economy",
        provenanceRefs: [{ uri: "dsh-session:secret-scrub", kind: "dsh-session" }],
      },
    });

    assert.equal(result.routingTier, "inbox");
    assert.equal(result.proposal.proposedMarkdown.includes(openaiKey), false);
    assert.equal(result.proposal.proposedMarkdown.includes("dXNlcjpwYXNz"), false);
    assert.equal(result.proposal.proposedMarkdown.includes(`OPENAI_API_KEY=${REDACTED_SECRET_PLACEHOLDER}`), true);
    assert.equal(result.proposal.proposedMarkdown.includes(`Authorization: Basic ${REDACTED_SECRET_PLACEHOLDER}`), true);
    assert.equal(result.proposal.proposedMarkdown.includes("Redacted"), false);
    assert.equal(result.proposal.summary?.includes(linearKey), false);
    assert.equal(result.proposal.summary?.includes(REDACTED_SECRET_PLACEHOLDER), true);
    assert.match(result.proposal.rationale, /\(Redacted 3 inline secrets:/u);

    const stagingStore = openStagingStore(path.join(vault.dir, ".wikiwiz/staging.sqlite"));
    try {
      const persisted = stagingStore.getProposal(result.proposal.proposalId);
      assert.ok(persisted);
      assert.equal(persisted.proposedMarkdown.includes(openaiKey), false);
      assert.equal(persisted.proposedMarkdown.includes("dXNlcjpwYXNz"), false);
      assert.equal(persisted.summary?.includes(linearKey), false);
    } finally {
      stagingStore.close();
    }
  } finally {
    runtime.close();
  }
});

test("createHostNeutralSessionDistiller scrubs secrets before LLM call and before capture", async (t) => {
  const vault = seedVault(t, {
    workspaceId: "secret-scrub-distill",
    nodes: [{ id: "D001-distill", title: "Distill decision", body: "Body." }],
  });
  const transcriptSecret = tok("sk-ant-", "api03-", "abcdefghijklmnopqrstuvwxyz012345");
  const llmEchoSecret = tok("xoxb", "-", "1234567890-1234567890-abcdefghij");
  let seenPrompt = "";

  const llm: WikiWizLlmAdapter = {
    isAvailable: () => true,
    resolveRoute: async () => ({ provider: "stub", model: "stub-model" }),
    listModels: async () => [],
    complete: async (prompt: BuiltLlmPrompt) => {
      seenPrompt = `${prompt.system}\n${prompt.user}`;
      return `<session_distillation>${JSON.stringify({
        items: [
          {
            title: "Slack webhook trap",
            summary: `Bot failed with token ${llmEchoSecret}.`,
            kind: "working-note",
            candidateNodeType: "note",
            rationale: `Triggered when using ${transcriptSecret}.`,
            scopes: ["domain:runtime"],
          },
        ],
      })}</session_distillation>`;
    },
  };

  const distiller = createHostNeutralSessionDistiller({
    openRuntime: (workspacePath) => openWorkspaceRuntime({ workspacePath, mode: "worktree" }),
    llm,
    producerId: "test-distiller",
    modelTier: "economy",
  });

  const slice: IncrementalSessionSlice = {
    harnessId: "dsh",
    sessionId: "secret-session-1",
    workspaceRoot: vault.dir,
    title: "Secret scrub test session",
    watermarkSeq: 1,
    turns: [
      {
        seq: 0,
        timestampIso: "2026-12-23T05:00:00.000Z",
        role: "human",
        text: `We debugged Anthropic auth with ${transcriptSecret}.`,
        toolCalls: [],
        touchedPaths: [],
      },
      {
        seq: 1,
        timestampIso: "2026-12-23T05:00:05.000Z",
        role: "assistant",
        text: `Confirmed the issue using Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.a.b.`,
        toolCalls: [],
        touchedPaths: [],
      },
    ],
    humanTurns: [],
    assistantConclusions: [],
    referencedPaths: [],
    toolErrorExcerpts: [],
    escalationExcerpts: [],
    referencedWorkRefs: [],
  };

  const result = await distiller.distillSlice({
    sessionId: slice.sessionId,
    workspaceRoot: vault.dir,
    slice,
  });
  assert.equal(result.distilled, true);
  assert.equal(result.captured.length, 1);

  // Prompt sent to LLM never contained the raw transcript secrets.
  assert.equal(seenPrompt.includes(transcriptSecret), false);
  assert.equal(seenPrompt.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assert.equal(seenPrompt.includes(REDACTED_SECRET_PLACEHOLDER), true);

  // Written wiki markdown never contains either the transcript secret or the LLM-echoed secret.
  const diskMarkdown = readAllMarkdownFiles(path.join(vault.dir, "wiki"));
  assert.equal(diskMarkdown.includes(transcriptSecret), false);
  assert.equal(diskMarkdown.includes(llmEchoSecret), false);
  assert.equal(diskMarkdown.includes(REDACTED_SECRET_PLACEHOLDER), true);
});
