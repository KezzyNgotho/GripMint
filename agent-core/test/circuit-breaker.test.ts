import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  evaluateDrawdown,
  guardAutonomous,
  guardExecution,
  noteDecisionHash,
  observeOracle,
  recordExecution,
  recordRpcResult,
  resetBreaker,
} from "../src/circuit-breaker.js";

process.env.GRIPMINT_BREAKER_PATH = path.join(os.tmpdir(), `gripmint-breakers-${process.pid}-${Date.now()}.json`);

test.after(() => {
  try { fs.rmSync(process.env.GRIPMINT_BREAKER_PATH!, { force: true }); } catch {}
});

test("tripwire 1: two consecutive RPC failures open the breaker; owner reset closes it", () => {
  const owner = "rpc-vault";
  const first = recordRpcResult(owner, false, "rpc 429");
  assert.equal(first.level, "closed");
  assert.equal(first.status.consecutiveFailures, 1);

  const second = recordRpcResult(owner, false, "rpc 429");
  assert.equal(second.level, "open");
  assert.match(second.reasons.join(","), /consecutive RPC/);
  assert.equal(second.status.label, "Alert Coral");
  assert.equal(second.status.color, "#F43F5E");
  assert.equal(guardExecution(owner).allowed, false);

  const reset = resetBreaker(owner, "I_RESET_BREAKER");
  assert.equal(reset.ok, true);
  assert.equal(reset.status.level, "closed");

  const ok = recordRpcResult(owner, true);
  assert.equal(ok.level, "closed");
  assert.equal(ok.status.consecutiveFailures, 0);
});

test("tripwire 1: a successful call resets the consecutive-failure counter", () => {
  const owner = "rpc-recover";
  recordRpcResult(owner, false);
  const recovered = recordRpcResult(owner, true);
  assert.equal(recovered.status.consecutiveFailures, 0);
  const after = recordRpcResult(owner, false);
  assert.equal(after.level, "closed");
  assert.equal(after.status.consecutiveFailures, 1);
});

test("tripwire 2: stale oracle age opens the breaker", () => {
  const owner = "oracle-stale";
  const now = Date.now();
  const out = observeOracle(owner, { price: 100, confidence: 0.1, publishTime: now - 31_000, nowMs: now });
  assert.equal(out.level, "open");
  assert.match(out.reasons.join(","), /age/);
});

test("tripwire 2: confidence wider than 2% opens the breaker", () => {
  const owner = "oracle-conf";
  const now = Date.now();
  const out = observeOracle(owner, { price: 100, confidence: 2.5, publishTime: now, nowMs: now });
  assert.equal(out.level, "open");
  assert.match(out.reasons.join(","), /confidence/);
});

test("tripwire 2: an 8%+ drop inside 15 minutes opens the breaker", () => {
  const owner = "oracle-flash";
  const now = Date.now();
  const start = now - 60_000;
  const first = observeOracle(owner, { price: 100, confidence: 0.1, publishTime: start, nowMs: start });
  assert.equal(first.level, "closed");
  const second = observeOracle(owner, { price: 91, confidence: 0.1, publishTime: now, nowMs: now });
  assert.equal(second.level, "open");
  assert.match(second.reasons.join(","), /flash-crash|dropped/);
});

test("tripwire 3: 80% of the daily loss cap warns, 100% opens", () => {
  const owner = "drawdown-vault";
  const base = Date.now();
  evaluateDrawdown(owner, { equityUsd: 1000, dailyLossBps: 300, nowMs: base });

  const under = evaluateDrawdown(owner, { equityUsd: 980, dailyLossBps: 300, nowMs: base + 1 });
  assert.equal(under.level, "closed");

  const warn = evaluateDrawdown(owner, { equityUsd: 975, dailyLossBps: 300, nowMs: base + 2 });
  assert.equal(warn.level, "warning");
  assert.match(warn.reasons.join(","), /early-warning|80%/);
  assert.equal(warn.status.label, "Warning Amber");
  assert.equal(guardAutonomous(owner).allowed, false);
  assert.equal(guardExecution(owner).allowed, true);

  const stabilized = evaluateDrawdown(owner, { equityUsd: 990, dailyLossBps: 300, nowMs: base + 2.5 });
  assert.equal(stabilized.level, "closed");

  const hard = evaluateDrawdown(owner, { equityUsd: 969, dailyLossBps: 300, nowMs: base + 3 });
  assert.equal(hard.level, "open");
  assert.match(hard.reasons.join(","), /cap/);
  assert.equal(guardExecution(owner).allowed, false);
});

test("tripwire 4: duplicate decision hashes are rejected", () => {
  const owner = "idempotent-vault";
  const hash = crypto.createHash("sha256").update("decision").digest("hex");
  const first = noteDecisionHash(owner, hash);
  assert.equal(first.duplicate, false);
  const second = noteDecisionHash(owner, hash);
  assert.equal(second.duplicate, true);

  const beforeExecution = guardExecution(owner, hash);
  assert.equal(beforeExecution.allowed, true);

  recordExecution(owner, hash);
  const replay = guardExecution(owner, hash);
  assert.equal(replay.allowed, false);
  assert.match(replay.reasons.join(","), /duplicate decision/);

  const fresh = guardExecution(owner, crypto.createHash("sha256").update("other").digest("hex"));
  assert.equal(fresh.allowed, true);
});

test("tripwire 4: max actions per hour trips the velocity breaker", () => {
  const owner = "velocity-vault";
  const hash = () => crypto.createHash("sha256").update(crypto.randomUUID()).digest("hex");
  recordExecution(owner, hash());
  recordExecution(owner, hash());
  recordExecution(owner, hash());

  const guard = guardExecution(owner, hash());
  assert.equal(guard.allowed, false);
  assert.equal(guard.level, "open");
  assert.match(guard.reasons.join(","), /per hour|hour cap/);

  const reset = resetBreaker(owner, "I_RESET_BREAKER");
  assert.equal(reset.ok, true);
  assert.equal(guardExecution(owner).allowed, true);
});
