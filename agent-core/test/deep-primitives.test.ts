import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  canonicalJson,
  computeDecisionHash,
  memoText,
  persistDecision,
  readDecision,
  sealDecision,
  verifyDecisionRecord,
  type DecisionBundle,
} from "../src/decision.js";
import { sealEquitySnapshot, verifyEquityAttestation, type EquitySnapshot } from "../src/equity-attestation.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gripmint-test-"));
process.env.GRIPMINT_DECISIONS_DIR = path.join(TMP, "decisions");
process.env.GRIPMINT_MEMORY_PATH = path.join(TMP, "memory.json");
process.env.GRIPMINT_SKILL_REGISTRY_PATH = path.join(TMP, "skills.json");

const memory = await import("../src/memory.js");
const registry = await import("../src/skill-registry.js");

function bundle(patch: Partial<DecisionBundle> = {}): DecisionBundle {
  return {
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    cluster: "devnet",
    owner: "11111111111111111111111111111111",
    skill: "safe-usdc-yield",
    skillVersion: "abc123",
    policyVersion: "gripmint-policy-v1",
    rulesHash: "deadbeef",
    oracle: { symbol: "SOL/USD", price: 200, confidence: 0.6, publishTime: 1, source: "pyth" },
    equityHash: null,
    quantInputs: { principalUsd: 500, deltaApyBps: 300 },
    quantResult: { status: "pass" },
    critic: { verdict: "approve" },
    proposal: { action: "execute_strategy", amountUsd: 500 },
    memory: { profile: { riskTolerance: "balanced" } },
    ...patch,
  };
}

test("canonical JSON is key-order independent", () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }));
  assert.throws(() => canonicalJson({ x: NaN }), /non-finite/);
});

test("decision seal/verify round-trip and tamper detection", () => {
  const record = sealDecision(bundle());
  assert.equal(record.decisionHash, computeDecisionHash(bundle()));
  assert.equal(verifyDecisionRecord(record), true);
  assert.equal(verifyDecisionRecord({ ...record, proposal: { action: "execute_transfer" } }), false);
  assert.equal(verifyDecisionRecord({ ...record, decisionHash: "nope" }), false);
});

test("decision bundles persist content-addressed and reload", () => {
  const record = sealDecision(bundle({ owner: "persist-me" }));
  const { path: file, hash } = persistDecision(record);
  assert.equal(path.basename(file), `${hash}.json`);
  const loaded = readDecision(hash);
  assert.ok(loaded);
  assert.equal(loaded!.owner, "persist-me");
  assert.equal(readDecision("0".repeat(64)), null);
});

test("memo text is bound to a valid decision hash", () => {
  const record = sealDecision(bundle());
  assert.equal(memoText(record.decisionHash), `gripmint:decision:${record.decisionHash}`);
  assert.throws(() => memoText("bad"), /invalid decision hash/);
});

test("equity attestation is reproducible and tamper evident", () => {
  const snapshot: EquitySnapshot = {
    version: 1,
    cluster: "devnet",
    owner: "owner",
    vault: "vault",
    vaultAuthority: "authority",
    slot: 123,
    capturedAt: "2026-01-01T00:00:00.000Z",
    solPriceUsd: 200,
    totalUsd: 1000,
    accounts: [{ tokenAccount: "a", mint: "m", amount: "1000000", uiAmount: 1, decimals: 6, priceUsd: 1, valueUsd: 1 }],
  };
  const att = sealEquitySnapshot(snapshot);
  assert.equal(verifyEquityAttestation(att), true);
  assert.equal(verifyEquityAttestation({ ...att, totalUsd: 9999 }), false);
});

test("memory extracts cash needs, risk, horizon, language, and depth", () => {
  const constraints = memory.extractConstraints(
    "I need $300 for rent due on the 1st. I'm conservative, next month, explain in simple terms, Swahili and English please.",
  );
  const kinds = new Set(constraints.map((c: any) => c.kind));
  assert.ok(kinds.has("cash_need"));
  assert.ok(kinds.has("risk_tolerance"));
  assert.ok(kinds.has("horizon"));
  assert.ok(kinds.has("language"));
  assert.ok(kinds.has("preference"));
  const cash = constraints.find((c: any) => c.kind === "cash_need");
  assert.equal(cash.amountUsd, 300);
  assert.equal(cash.dueDay, 1);
  assert.equal(cash.confidence, 0.9);
});

test("episodic memory persists profile and constraints", () => {
  const owner = "memory-owner";
  memory.recordEpisodic(owner, "I am growth, long term, and I need $250 for rent next month.");
  memory.recordEpisodic(owner, "Please explain in technical detail.");
  const stored = memory.getUserMemory(owner);
  assert.equal(stored.profile.riskTolerance, "growth");
  assert.equal(stored.profile.horizon, "long");
  assert.equal(stored.profile.monthlyNeedUsd, 250);
  assert.equal(stored.profile.explanationDepth, "pro");
  const wealthProfile = memory.profileForWealth(stored);
  assert.equal(wealthProfile.riskTolerance, "growth");
  assert.match(memory.memorySummary(stored), /monthlyNeed=\$250/);
});

test("procedural memory versions skills and records outcomes", () => {
  const before = memory.getSkillTelemetry("safe-usdc-yield");
  assert.match(before.version, /^[0-9a-f]{12}$/);
  memory.recordSkillOutcome("safe-usdc-yield", { proposals: 1, executions: 1, wins: 1 });
  const after = memory.getSkillTelemetry("safe-usdc-yield");
  assert.equal(after.proposals, before.proposals + 1);
  assert.equal(after.executions, before.executions + 1);
  const all = memory.listProceduralMemory();
  assert.ok(all.some((s: any) => s.skill === "safe-usdc-yield"));
});

test("registry: reputation, tiers, caps, fee splits, and slashing", () => {
  const telemetry = {
    skill: "demo", version: "v1", proposals: 100, approvals: 90, vetoes: 2,
    executions: 60, breaches: 0, wins: 50, losses: 3, slippageSavedBps: 42, updatedAt: Date.now(),
  };
  const good = { name: "demo", version: "v1", creator: "c", stakeUsd: 20_000, telemetry, registeredAt: 0, updatedAt: 0, slashedUsd: 0, status: "active" as const };
  assert.equal(registry.deriveTier(good), "elite");
  assert.ok(registry.reputationScore(telemetry) >= 85);
  assert.deepEqual(registry.feeSplit(good), { userBps: 7_000, creatorBps: 2_000, treasuryBps: 1_000 });
  assert.ok(registry.allowedTvlCapUsd(good) > 0);

  const badTelemetry = { ...telemetry, breaches: 2 };
  const bad = { ...good, telemetry: badTelemetry };
  assert.ok(registry.reputationScore(badTelemetry) < registry.reputationScore(telemetry));
  assert.equal(registry.deriveTier(bad), "sandbox");

  const slashed = registry.slash(bad, 2);
  assert.equal(slashed.slashBps, 2_000);
  assert.equal(slashed.record.slashedUsd, 4_000);
  assert.equal(slashed.record.stakeUsd, 16_000);
  assert.equal(slashed.record.status, "probation");

  const gate = registry.gateSkill(good, 2_000);
  assert.equal(gate.allowExecution, true, gate.reasons.join(","));
  const blocked = registry.gateSkill(bad, 500);
  assert.equal(blocked.allowExecution, false);
});

test("registry persists registration and breach slashing", () => {
  const record = registry.registerSkill({ name: "safe-usdc-yield", creator: "tester", stakeUsd: 5_000 });
  assert.equal(record.name, "safe-usdc-yield");
  assert.ok(registry.getSkillRecord("safe-usdc-yield"));
  const slashed = registry.applyBreachSlashing("safe-usdc-yield", 1);
  assert.ok(slashed);
  assert.equal(slashed!.status, "probation");
});
