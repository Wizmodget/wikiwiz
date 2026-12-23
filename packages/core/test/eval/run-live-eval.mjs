#!/usr/bin/env node
/**
 * Opt-In Live LLM Runner for the Bitter-Lesson Coding Eval (`WOS-207`, Sprint 19 Wave 3).
 *
 * NEVER runs during `pnpm test` or `./Scripts/verify.sh` (`D014` zero-network offline gate).
 * Requires explicit `--live` flag to make outbound HTTP calls. Supports `--dry-run`, `--offline`,
 * and `--help` for zero-network smoke verification.
 *
 * Vendor-neutral posture configuration (no hardcoded vendor model names in schemas):
 *   --economy-model <id>   (or env `EVAL_ECONOMY_MODEL`)
 *   --frontier-model <id>  (or env `EVAL_FRONTIER_MODEL`)
 *   --endpoint <url>       (or env `EVAL_LLM_ENDPOINT`, OpenAI-compatible chat completions URL)
 *   --api-key-env <name>   (env var holding bearer token, defaults to `EVAL_LLM_API_KEY`)
 *   --out <path>           (writes `.json` scorecard and sibling `.md` report)
 *   --budget <tokens>      (context token budget, default 2400)
 *   --tier <economy|frontier|both> (default `both`)
 *   --dry-run / --offline  (runs deterministic offline harness, 0 network calls)
 *   --live                 (explicit opt-in to call configured LLM endpoint)
 *   --help                 (prints usage and exits 0)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = `Usage: node packages/core/test/eval/run-live-eval.mjs [options]

Options:
  --help                          Show this help message and exit 0
  --dry-run, --offline            Run offline deterministic scorecard (0 network calls)
  --live                          Explicitly opt in to outbound LLM evaluation calls
  --tier <economy|frontier|both>  Posture tier(s) to evaluate (default: both)
  --economy-model <id>            Model ID for Economy posture (env: EVAL_ECONOMY_MODEL)
  --frontier-model <id>           Model ID for Frontier posture (env: EVAL_FRONTIER_MODEL)
  --endpoint <url>                OpenAI-compatible chat completions endpoint (env: EVAL_LLM_ENDPOINT)
  --api-key-env <envVar>          Env var name containing API key (default: EVAL_LLM_API_KEY)
  --budget <number>               Context pack token budget (default: 2400)
  --out <path>                    Write JSON scorecard to <path> and Markdown to <path>.md
`;

function parseArgs(argv) {
  const opts = {
    help: false,
    live: false,
    offline: false,
    tier: "both",
    economyModel: process.env.EVAL_ECONOMY_MODEL ?? "",
    frontierModel: process.env.EVAL_FRONTIER_MODEL ?? "",
    endpoint: process.env.EVAL_LLM_ENDPOINT ?? "",
    apiKeyEnv: "EVAL_LLM_API_KEY",
    budget: 2400,
    out: "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--live") {
      opts.live = true;
    } else if (arg === "--dry-run" || arg === "--offline") {
      opts.offline = true;
    } else if (arg === "--tier" && i + 1 < argv.length) {
      opts.tier = argv[++i];
    } else if (arg === "--economy-model" && i + 1 < argv.length) {
      opts.economyModel = argv[++i];
    } else if (arg === "--frontier-model" && i + 1 < argv.length) {
      opts.frontierModel = argv[++i];
    } else if (arg === "--endpoint" && i + 1 < argv.length) {
      opts.endpoint = argv[++i];
    } else if (arg === "--api-key-env" && i + 1 < argv.length) {
      opts.apiKeyEnv = argv[++i];
    } else if (arg === "--budget" && i + 1 < argv.length) {
      opts.budget = Number.parseInt(argv[++i], 10);
    } else if (arg === "--out" && i + 1 < argv.length) {
      opts.out = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

async function loadHarnessModule() {
  const compiledUrl = pathToFileURL(
    path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      "../../dist/test/eval/bitter-lesson-harness.js",
    ),
  ).href;
  return import(compiledUrl);
}

async function callOpenAiCompatible({ endpoint, apiKey, model, systemPrompt, userPrompt }) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`LLM endpoint returned HTTP ${res.status}: ${await res.text()}`);
  }
  const body = await res.json();
  return String(body?.choices?.[0]?.message?.content ?? "");
}

function writeOutputs(outPath, scorecard, markdown) {
  if (!outPath) {
    return;
  }
  const resolved = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, `${JSON.stringify(scorecard, null, 2)}\n`, "utf8");
  const mdPath = resolved.endsWith(".json")
    ? `${resolved.slice(0, -5)}.md`
    : `${resolved}.md`;
  fs.writeFileSync(mdPath, `${markdown}\n`, "utf8");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  if (!opts.live && !opts.offline) {
    process.stderr.write(
      "Refusing to run without explicit mode flag. Pass --offline/--dry-run (0 network) or --live (opt-in).\n",
    );
    process.exitCode = 2;
    return;
  }

  if (opts.live && opts.offline) {
    process.stderr.write("Specify either --live or --offline/--dry-run, not both.\n");
    process.exitCode = 2;
    return;
  }

  const tiers =
    opts.tier === "both" ? ["economy", "frontier"] : [opts.tier];
  for (const tier of tiers) {
    if (tier !== "economy" && tier !== "frontier") {
      process.stderr.write(`Invalid --tier value: ${tier}\n`);
      process.exitCode = 2;
      return;
    }
  }

  const harness = await loadHarnessModule();

  if (opts.offline) {
    const scorecards = tiers.map((tier) =>
      harness.runBitterLessonBenchmark({
        modelTier: tier,
        tokenBudget: Number.isFinite(opts.budget) ? opts.budget : 2400,
      }),
    );
    const markdown = scorecards
      .map((sc) => harness.renderBitterLessonMarkdownScorecard(sc))
      .join("\n---\n\n");
    writeOutputs(opts.out, { schemaVersion: "1.0.0", mode: "offline-deterministic", scorecards }, markdown);
    process.stdout.write(`${markdown}\n`);
    return;
  }

  // Live opt-in path
  if (!opts.endpoint) {
    process.stderr.write("Live mode requires --endpoint <url> or EVAL_LLM_ENDPOINT.\n");
    process.exitCode = 2;
    return;
  }
  const apiKey = process.env[opts.apiKeyEnv] ?? "";
  const scorecards = [];
  for (const tier of tiers) {
    const model = tier === "economy" ? opts.economyModel : opts.frontierModel;
    if (!model) {
      process.stderr.write(
        `Live mode for tier '${tier}' requires --${tier}-model <id> or EVAL_${tier.toUpperCase()}_MODEL.\n`,
      );
      process.exitCode = 2;
      return;
    }
    const base = harness.runBitterLessonBenchmark({
      modelTier: tier,
      tokenBudget: Number.isFinite(opts.budget) ? opts.budget : 2400,
    });
    const liveResults = [];
    for (const row of base.results) {
      const responseText = await callOpenAiCompatible({
        endpoint: opts.endpoint,
        apiKey,
        model,
        systemPrompt:
          "Answer concisely with exact implementation code or CLI/SQL details strictly adhering to the provided workspace context.",
        userPrompt: `Context:\n${row.injectedContext}\n\nTask:\n${row.fixtureId}`,
      });
      liveResults.push({
        ...row,
        liveModel: model,
        liveResponsePreview: responseText.slice(0, 240),
      });
    }
    scorecards.push({
      ...base,
      mode: "live-llm",
      results: liveResults,
    });
  }

  const markdown = scorecards
    .map((sc) => harness.renderBitterLessonMarkdownScorecard(sc))
    .join("\n---\n\n");
  writeOutputs(opts.out, { schemaVersion: "1.0.0", mode: "live-llm", scorecards }, markdown);
  process.stdout.write(`${markdown}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
