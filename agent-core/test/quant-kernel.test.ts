import test from "node:test";
import assert from "node:assert/strict";
import { evaluateQuant, kellySizing, oracleBand, rebalanceHurdle } from "../src/quant-kernel.js";

const NOW = Date.UTC(2026, 0, 1);

test("rebalance: positive net-of-friction yield passes when breakeven is inside the horizon", () => {
  const m = rebalanceHurdle({
    principalUsd: 10_000,
    holdDays: 365,
    liquidityHorizonDays: 365,
    deltaApyBps: 300,
    slippageInBps: 10,
    slippageOutBps: 10,
    priorityFeeUsd: 1,
  });
  assert.equal(m.status, "pass", m.reasons.join(","));
  assert.ok(m.netUsd! > 0);
  assert.ok(m.breakevenHoldDays! < 60);
});

test("rebalance: vetoes yield churn when breakeven exceeds the liquidity horizon", () => {
  const m = rebalanceHurdle({
    principalUsd: 10_000,
    holdDays: 30,
    liquidityHorizonDays: 30,
    deltaApyBps: 300,
    slippageInBps: 25,
    slippageOutBps: 25,
  });
  assert.equal(m.status, "veto");
  assert.match(m.reasons.join(","), /breakeven/);
});

test("rebalance: vetoes a non-positive APY delta", () => {
  const m = rebalanceHurdle({ principalUsd: 1000, holdDays: 30, liquidityHorizonDays: 30, deltaApyBps: 0 });
  assert.equal(m.status, "veto");
});

test("oracle: fresh tight band passes and exposes worst-case lower bound", () => {
  const b = oracleBand({ price: 200, confidence: 0.6, publishTime: NOW - 5_000, nowMs: NOW, peakPriceUsd: 220 });
  assert.equal(b.status, "pass", b.reasons.join(","));
  assert.equal(b.lowerBoundUsd, 198.8);
  assert.ok(b.worstCaseDrawdownPct! > 9 && b.worstCaseDrawdownPct! < 10);
});

test("oracle: stale or wide bands veto", () => {
  assert.equal(oracleBand({ price: 200, confidence: 0.6, publishTime: NOW - 120_000, nowMs: NOW }).status, "veto");
  assert.equal(oracleBand({ price: 200, confidence: 5, publishTime: NOW - 5_000, nowMs: NOW }).status, "veto");
  assert.equal(oracleBand({ price: 200, confidence: 0.6 }).status, "warn");
});

test("kelly: fractional sizing scales with risk tier and horizon", () => {
  const base = { equityUsd: 10_000, edgeBps: 200, volatility24hBps: 5_000, liquidityHorizonDays: 365, maxPositionBps: 5000 };
  const conservative = kellySizing({ ...base, riskTier: "conservative" });
  const balanced = kellySizing({ ...base, riskTier: "balanced" });
  const growth = kellySizing({ ...base, riskTier: "growth" });
  assert.ok(conservative.recommendedUsd! < balanced.recommendedUsd!);
  assert.ok(balanced.recommendedUsd! < growth.recommendedUsd!);
  const short = kellySizing({ ...base, riskTier: "balanced", liquidityHorizonDays: 5 });
  assert.ok(short.recommendedUsd! < balanced.recommendedUsd!);
});

test("kelly: vetoes negative edge and excessive volatility", () => {
  assert.equal(kellySizing({ equityUsd: 10_000, edgeBps: 0, volatility24hBps: 5000, riskTier: "balanced", liquidityHorizonDays: 30 }).status, "veto");
  assert.equal(kellySizing({ equityUsd: 10_000, edgeBps: 300, volatility24hBps: 20_000, riskTier: "growth", liquidityHorizonDays: 365 }).status, "veto");
});

test("evaluateQuant aggregates the worst invariant", () => {
  const result = evaluateQuant({
    rebalance: { principalUsd: 10_000, holdDays: 30, liquidityHorizonDays: 30, deltaApyBps: 300, slippageInBps: 25, slippageOutBps: 25 },
    oracle: { price: 200, confidence: 0.6, publishTime: NOW - 5_000, nowMs: NOW },
    kelly: { equityUsd: 10_000, edgeBps: 200, volatility24hBps: 5_000, riskTier: "balanced", liquidityHorizonDays: 30 },
  });
  assert.equal(result.status, "veto");
  assert.equal(result.veto, true);
  assert.ok(result.reasons.some((r) => r.startsWith("rebalance:")));
});
