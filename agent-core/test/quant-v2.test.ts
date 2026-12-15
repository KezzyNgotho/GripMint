import test from "node:test";
import assert from "node:assert/strict";
import { evaluateQuantKernel, quantCommitment, type QuantInputs } from "../src/quant-kernel.js";
import { buildVerifiableScorecard } from "../src/eval-scorecard.js";
import { canonicalJson } from "../src/decision.js";

const BASE: QuantInputs = {
  skillName: "safe-usdc-yield", skillVersion: "2.0.0", vaultPubkey: "5GV1jf1J7H9AqU1fX8EaqoRQWdQFosiyYwcMJdEnpCNk",
  rulesSnapshot: { maxDailyLossBps: 300, maxPositionUsd: 500, cooldownSec: 60 },
  equityUsd: 500, amountUsd: 200, currentApyPct: 4.1, targetApyPct: 9.4, holdDays: 30,
  estimatedSlippageBps: 5, feeUsd: 0.002, oraclePriceUsd: 145.2, oracleConfUsd: 0.08, oracleAgeSec: 4,
};

test("v2 kernel: 4/4 verifiable scorecard cases pass", () => {
  const scorecard = buildVerifiableScorecard();
  assert.equal(scorecard.passed, 4);
  assert.equal(scorecard.total, 4);
  assert.equal(scorecard.passRatePct, 100);
  for (const row of scorecard.rows) assert.equal(row.ok, true, row.id);
});

test("v2 kernel: decision hash is deterministic, 32-byte, and input-bound", () => {
  const a = evaluateQuantKernel(BASE);
  const b = evaluateQuantKernel({ ...BASE });
  assert.equal(a.decisionHashHex, b.decisionHashHex);
  assert.match(a.decisionHashHex, /^[0-9a-f]{64}$/);
  assert.equal(a.decisionHashBytes.length, 32);
  const changed = evaluateQuantKernel({ ...BASE, amountUsd: 201 });
  assert.notEqual(changed.decisionHashHex, a.decisionHashHex);
});

test("v2 kernel: stale or wide oracle is CORAL", () => {
  assert.equal(evaluateQuantKernel({ ...BASE, oracleAgeSec: 45 }).tier, "CORAL");
  assert.equal(evaluateQuantKernel({ ...BASE, oracleConfUsd: 10 }).tier, "CORAL");
});

test("v2 kernel: utilization and slippage escalate to AMBER", () => {
  assert.equal(evaluateQuantKernel({ ...BASE, amountUsd: 400 }).tier, "AMBER");
  assert.equal(evaluateQuantKernel({ ...BASE, equityUsd: 1_000, amountUsd: 300, targetApyPct: 19.4, holdDays: 60, estimatedSlippageBps: 45 }).tier, "AMBER");
});

test("v2 kernel: commitment normalizes Infinity for canonical JSON", () => {
  const stale = evaluateQuantKernel({ ...BASE, oracleAgeSec: 45 });
  assert.equal(stale.breakEvenDays, Number.POSITIVE_INFINITY);
  const commit = quantCommitment(stale);
  assert.equal(commit?.breakEvenDays, null);
  assert.doesNotThrow(() => canonicalJson(commit));
  assert.match(canonicalJson(commit), /"breakEvenDays":null/);
});
