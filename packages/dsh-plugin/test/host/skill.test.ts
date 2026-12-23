/**
 * Bundled `wikiwiz` skill provider suite (`WOS-5`, `test/host/skill.test.ts`).
 *
 * Verifies package-root discovery, immutable `SKILL.md` loading, the locked size budget
 * (`< 7,500` chars), rank `600`, `{ modelInvocable: true, userInvocable: true }`, locator/path
 * metadata, Turn-1 protocol content requirements, cooperative cancellation, and registry
 * registration/disposal on a fake `ctx.skills` registry.
 */

import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

import {
  BUNDLED_SKILL_RANK,
  WIKIWIZ_SKILL_MAX_CHARS,
  WIKIWIZ_SKILL_NAME,
  WIKIWIZ_SKILL_PROVIDER_NAME,
} from "../../src/contracts/dsh-sdk.js";
import type {
  DshDisposer,
  DshSkillCandidate,
  DshSkillProvider,
  DshSkillProviderControl,
  DshSkillProviderObservation,
  DshSkillRegistry,
} from "../../src/contracts/dsh-sdk.js";
import {
  WIKIWIZ_SKILL_RELATIVE_PATH,
  createWikiWizSkillProvider,
  loadBundledWikiWizSkill,
  registerWikiWizSkillProvider,
} from "../../src/host/skill.js";

interface FakeSkillsRegistry {
  readonly registry: DshSkillRegistry;
  readonly createCalls: Array<(control: DshSkillProviderControl) => unknown>;
  readonly disposers: DshDisposer[];
  disposed: boolean;
}

function createFakeSkillsRegistry(): FakeSkillsRegistry {
  const state: FakeSkillsRegistry = {
    registry: {
      registerProvider<TLocator = unknown>(
        create: (control: DshSkillProviderControl) => DshSkillProvider<TLocator>,
      ): DshDisposer {
        state.createCalls.push(create as (control: DshSkillProviderControl) => unknown);
        const disposer: DshDisposer = () => {
          state.disposed = true;
        };
        state.disposers.push(disposer);
        return disposer;
      },
      register(): DshDisposer {
        throw new Error("registerWikiWizSkillProvider must use registerProvider, not register");
      },
    },
    createCalls: [],
    disposers: [],
    disposed: false,
  };
  return state;
}

function liveControl(): DshSkillProviderControl {
  return {
    signal: new AbortController().signal,
    invalidate() {
      // immutable bundled skill: no cache invalidation needed
    },
  };
}

function abortedControl(): DshSkillProviderControl {
  const controller = new AbortController();
  controller.abort();
  return { signal: controller.signal, invalidate() {} };
}

async function listCandidates(
  provider: DshSkillProvider<string>,
  options: { readonly signal?: AbortSignal } = {},
): Promise<readonly DshSkillCandidate<string>[]> {
  const listed = await provider.list(options);
  if (Array.isArray(listed)) {
    return listed as readonly DshSkillCandidate<string>[];
  }
  return (listed as DshSkillProviderObservation<string>).candidates;
}

function expectAbort(error: unknown): boolean {
  return (error as { name?: unknown }).name === "AbortError";
}

describe("bundled wikiwiz skill content", () => {
  it("loads the packaged SKILL.md from the wikiwiz-dsh-plugin package root", () => {
    const bundled = loadBundledWikiWizSkill();
    assert.ok(bundled.path.endsWith(path.join("skills", "wikiwiz", "SKILL.md")));
    assert.ok(bundled.content.length > 0);
    assert.ok(
      bundled.content.length < WIKIWIZ_SKILL_MAX_CHARS,
      `SKILL.md is ${bundled.content.length} chars; must stay < ${WIKIWIZ_SKILL_MAX_CHARS}`,
    );
    assert.equal(WIKIWIZ_SKILL_RELATIVE_PATH, "skills/wikiwiz/SKILL.md");
    // Cached immutable content: repeated loads return the same object.
    assert.equal(loadBundledWikiWizSkill(), bundled);
  });

  it("teaches the Turn-1 protocol and D003 governance boundaries", () => {
    const { content } = loadBundledWikiWizSkill();
    for (const required of [
      "wikiwiz_search",
      "wikiwiz_check",
      "graph_impact",
      "node_read",
      "proposals_submit",
      "wikiwiz_search",
      "wikiwiz_check",
      "wikiwiz_capture",
      "path:",
      "domain:",
      "surface:",
      "refs/heads/main",
      "D003",
      "active-truth",
      "ratified-decision",
      "8,192",
      "D008",
      "tools/pre-execute",
      "dirty overlay",
      "worktree",
      "session ledger",
    ]) {
      assert.ok(content.includes(required), `SKILL.md must mention ${required}`);
    }
  });

  it("documents the pre-execute gate's deny-once-then-allow contract and the live overlay (WOS-55)", () => {
    const { content } = loadBundledWikiWizSkill();
    // The gate is only zero-friction if the agent knows a denial names the exact check to run.
    assert.match(content, /tools\/pre-execute/u);
    assert.match(content, /denied once/u);
    assert.match(content, /wikiwiz_check\(\{ paths \}\)/u);
    assert.match(content, /git commit` \/ `merge` \/ `push` \/ `gh pr create`/u);
    // Overlay: uncommitted primary-vault saves are visible before `git commit`.
    assert.match(content, /visible immediately, before anyone/u);
    assert.match(content, /\.wikiwiz\/\*\.sqlite/u);
    // The documented Turn-1 map ceiling is unchanged (`D007`); the gate section must not raise it.
    assert.match(content, /<= 350`-token/u);
  });
});

describe("bundled wikiwiz skill provider", () => {
  it("lists one bundled candidate at rank 600 with both invocation policies", async () => {
    const provider = createWikiWizSkillProvider(liveControl());
    assert.equal(provider.name, WIKIWIZ_SKILL_PROVIDER_NAME);

    const candidates = await listCandidates(provider);
    assert.equal(candidates.length, 1);
    const candidate = candidates[0];
    const bundled = loadBundledWikiWizSkill();
    assert.equal(candidate.name, WIKIWIZ_SKILL_NAME);
    assert.equal(candidate.provider, WIKIWIZ_SKILL_PROVIDER_NAME);
    assert.equal(candidate.source, "bundled");
    assert.equal(candidate.rank, BUNDLED_SKILL_RANK);
    assert.equal(candidate.rank, 600);
    assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
    assert.equal(candidate.locator, bundled.path);
    assert.equal(candidate.path, bundled.path);
    assert.equal(candidate.resourceBase?.kind, "directory");
    assert.ok((candidate.description ?? "").length > 0);
    assert.ok((candidate.whenToUse ?? "").length > 0);
  });

  it("returns the full skill definition with immutable content", async () => {
    const provider = createWikiWizSkillProvider(liveControl());
    const [candidate] = await listCandidates(provider);
    const definition = await provider.get(candidate, {});
    assert.ok(definition !== undefined);
    const bundled = loadBundledWikiWizSkill();
    assert.equal(definition.name, WIKIWIZ_SKILL_NAME);
    assert.equal(definition.provider, WIKIWIZ_SKILL_PROVIDER_NAME);
    assert.equal(definition.source, "bundled");
    assert.equal(definition.content, bundled.content);
    assert.equal(definition.path, bundled.path);
    assert.deepEqual(definition.invocation, { modelInvocable: true, userInvocable: true });
    assert.ok(definition.content.length < WIKIWIZ_SKILL_MAX_CHARS);
  });

  it("returns undefined for an unknown candidate name", async () => {
    const provider = createWikiWizSkillProvider(liveControl());
    const [candidate] = await listCandidates(provider);
    const unknown = { ...candidate, name: "not-wikiwiz" };
    assert.equal(await provider.get(unknown, {}), undefined);
  });

  it("honors the registry control signal and per-discovery signals", async () => {
    const provider = createWikiWizSkillProvider(abortedControl());
    await assert.rejects(listCandidates(provider), (error: unknown) => expectAbort(error));

    const live = createWikiWizSkillProvider(liveControl());
    const abortedSignal = new AbortController();
    abortedSignal.abort();
    await assert.rejects(
      live.list({ signal: abortedSignal.signal }),
      (error: unknown) => expectAbort(error),
    );
    const [candidate] = await listCandidates(live);
    await assert.rejects(
      live.get(candidate, { signal: abortedSignal.signal }),
      (error: unknown) => expectAbort(error),
    );
  });
});

describe("registerWikiWizSkillProvider", () => {
  it("registers one provider factory and returns the registry disposer", async () => {
    const fake = createFakeSkillsRegistry();
    const dispose = registerWikiWizSkillProvider(fake.registry);
    assert.equal(fake.createCalls.length, 1);
    assert.equal(fake.disposers.length, 1);
    assert.equal(dispose, fake.disposers[0]);

    const factory = fake.createCalls[0] as (control: DshSkillProviderControl) => DshSkillProvider<string>;
    const provider = factory(liveControl());
    const candidates = await listCandidates(provider);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].rank, BUNDLED_SKILL_RANK);

    assert.equal(fake.disposed, false);
    dispose();
    assert.equal(fake.disposed, true);
  });
});
