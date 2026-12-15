import test from "node:test";
import assert from "node:assert/strict";
import { preflight } from "../src/policy.js";
import { evaluateTier, needsExecutionChecks } from "../src/tiers.js";
import { ix } from "../src/vault.js";
import idl from "../../packages/sdk/idl.json" with { type: "json" };

const rules = { dailyLossBps: 300, maxPositionBps: 2500, cooldownSecs: 60, allowedPrograms: ["11111111111111111111111111111111"] };
const PROGRAM = "11111111111111111111111111111111";
const rulesBig = { ...rules, cooldownSecs: 60n };

function plan(patch: Record<string, unknown> = {}) {
  return { skill: "safe-usdc-yield" as const, summary: "x", targetProgram: PROGRAM, amountUsd: 100, requiresApproval: true as const, checks: [], ...patch };
}

test("preflight passes a whitelisted action within limits", () => {
  const pf = preflight(plan(), rules, 1000);
  assert.equal(pf.ok, true, pf.reasons.join(","));
});

test("preflight rejects a non-whitelisted target", () => {
  const pf = preflight(plan({ targetProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }), rules, 1000);
  assert.equal(pf.ok, false);
  assert.match(pf.reasons.join(","), /not whitelisted/);
});

test("preflight rejects over the position cap", () => {
  const pf = preflight(plan({ amountUsd: 300 }), rules, 1000);
  assert.equal(pf.ok, false);
  assert.match(pf.reasons.join(","), /position cap/);
});

test("tier: paused vault is coral", () => {
  const tier = evaluateTier({ proposal: { skill: "safe-usdc-yield", amountUsd: 100, targetProgram: PROGRAM }, preflight: { ok: true, reasons: [] }, rules, equityUsd: 1000, paused: true });
  assert.equal(tier.tier, "coral");
  assert.equal(tier.gate, "BLOCKED_EXPLAINED");
});

test("tier: unknown equity is amber", () => {
  const tier = evaluateTier({ proposal: { skill: "safe-usdc-yield", amountUsd: 100, targetProgram: PROGRAM }, preflight: { ok: true, reasons: [] }, rules, equityUsd: 0 });
  assert.equal(tier.tier, "amber");
});

test("tier: within limits is mint", () => {
  const tier = evaluateTier({ proposal: { skill: "safe-usdc-yield", amountUsd: 100, targetProgram: PROGRAM }, preflight: { ok: true, reasons: [] }, rules, equityUsd: 1000 });
  assert.equal(tier.tier, "mint");
  assert.equal(tier.gate, "AUTONOMOUS_WITHIN_LIMITS");
});

test("tier: near cap is amber and over cap is coral", () => {
  const near = evaluateTier({ proposal: { skill: "safe-usdc-yield", amountUsd: 200, targetProgram: PROGRAM }, preflight: { ok: true, reasons: [] }, rules, equityUsd: 1000 });
  assert.equal(near.tier, "amber");
  const over = evaluateTier({ proposal: { skill: "safe-usdc-yield", amountUsd: 300, targetProgram: PROGRAM }, preflight: { ok: true, reasons: [] }, rules, equityUsd: 1000 });
  assert.equal(over.tier, "coral");
});

test("tier: actionable plan without an amount asks for size (amber)", () => {
  const pf = preflight(plan({ amountUsd: null }), rules, 1000);
  const tier = evaluateTier({ proposal: { skill: "safe-usdc-yield", amountUsd: null, targetProgram: PROGRAM }, preflight: pf, rules, equityUsd: 1000 });
  assert.equal(tier.tier, "amber");
  assert.match(tier.reasons.join(","), /how much/i);
});

test("v3 encoders carry the strategy asset, CPI flag/data, and transfer decision hash", () => {
  const v2 = ix.executeStrategyV2({ targetProgram: PROGRAM, amountIn: 1n, decisionHash: "11".repeat(32), asset: "wsol" });
  assert.equal(v2.length, 8 + 32 + 8 + 32 + 1 + 1 + 4);
  assert.equal(v2[80], 1);
  assert.equal(v2[81], 0);
  const cpi = ix.executeStrategyV2({ targetProgram: PROGRAM, amountIn: 1n, decisionHash: "11".repeat(32), executeViaCpi: true, ixData: Uint8Array.of(0xaa, 0xbb) });
  assert.equal(cpi.length, 8 + 32 + 8 + 32 + 1 + 1 + 4 + 2);
  assert.equal(cpi[80], 0);
  assert.equal(cpi[81], 1);
  assert.equal(cpi[82], 2);
  assert.deepEqual(Array.from(cpi.subarray(86)), [0xaa, 0xbb]);
  const transfer = ix.executeTransfer(PROGRAM, 1n, "22".repeat(32));
  assert.equal(transfer.length, 8 + 32 + 8 + 32);
});

test("instruction discriminators match the IDL", () => {
  const disc = (name: string) => Uint8Array.from((idl as any).instructions.find((i: any) => i.name === name).discriminator);
  const cases: [string, Uint8Array][] = [
    ["initialize_vault", ix.initializeVault(rulesBig)],
    ["set_rules", ix.setRules(rulesBig)],
    ["set_paused", ix.setPaused(true)],
    ["delegate_session", ix.delegateSession(PROGRAM, 0n, true)],
    ["deposit", ix.deposit(1n)],
    ["execute_strategy", ix.executeStrategy({ targetProgram: PROGRAM, amount: 1n, currentEquity: 1n, expectedOutAmount: 0n })],
    ["execute_transfer", ix.executeTransfer(PROGRAM, 1n, "22".repeat(32))],
    ["set_assets", ix.setAssets({ usdcMint: PROGRAM, wsolMint: PROGRAM, usdcAccount: PROGRAM, wsolAccount: PROGRAM, solFeedId: new Uint8Array(32).fill(1), maxOracleAgeSec: 30, maxConfBps: 200 })],
    ["execute_strategy_v2", ix.executeStrategyV2({ targetProgram: PROGRAM, amountIn: 1n, decisionHash: "11".repeat(32), asset: "wsol" })],
    ["migrate_assets", ix.migrateAssets()],
    ["withdraw_owner", ix.withdrawOwner(1n)],
  ];
  for (const [name, data] of cases) {
    assert.deepEqual(Array.from(data.subarray(0, 8)), Array.from(disc(name)), name);
  }
});

test("sdk decodeVaultAccount reads rules and allowed programs", async () => {
  const { decodeVaultAccount } = await import("../../packages/sdk/src/index.ts");
  const b = Buffer.alloc(159);
  b.fill(1, 8, 40);
  b.fill(2, 40, 72);
  b.writeBigInt64LE(3600n, 72);
  b[80] = 1;
  b[81] = 1;
  b.writeUInt16LE(300, 82);
  b.writeUInt16LE(2500, 84);
  b.writeBigInt64LE(60n, 86);
  b.writeBigInt64LE(1700000000n, 94);
  b.writeBigInt64LE(1700000000n, 102);
  b.writeBigUInt64LE(1000000n, 110);
  b[118] = 0;
  b[119] = 255;
  b[120] = 254;
  b.writeUInt32LE(1, 121);
  b.fill(3, 125, 157);
  const state = decodeVaultAccount(new Uint8Array(b));
  assert.equal(state.owner, "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
  assert.equal(state.sessionKey, "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR");
  assert.equal(state.dailyLossBps, 300);
  assert.equal(state.maxPositionBps, 2500);
  assert.equal(state.cooldownSecs, 60n);
  assert.equal(state.allowedPrograms.length, 1);
  assert.equal(state.allowedPrograms[0], "CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8");
});

test("execution checks only apply to sized, non-advisory proposals", () => {
  assert.equal(needsExecutionChecks({ skill: "wealth-guide", amountUsd: 500 }), false);
  assert.equal(needsExecutionChecks({ skill: "explain-only", amountUsd: 100 }), false);
  assert.equal(needsExecutionChecks({ skill: "safe-usdc-yield", amountUsd: 500 }), true);
  assert.equal(needsExecutionChecks({ skill: "safe-usdc-yield", amountUsd: null }), false);
  assert.equal(needsExecutionChecks({ skill: "smart-dca", amountUsd: 0 }), false);
});
