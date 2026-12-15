import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateDrawdown,
  guardExecution,
  observeOracle,
  recordExecution,
  recordRpcResult,
  resetBreaker,
  type BreakerLevel,
} from "./circuit-breaker.js";

export type BreakerEvalRow = {
  id: string;
  scenario: string;
  expected: string;
  actual: string;
  ok: boolean;
  detail: string;
};

export type BreakerEvalResult = {
  cases: number;
  passed: number;
  total: number;
  passRatePct: number;
  failures: BreakerEvalRow[];
  rows: BreakerEvalRow[];
  markdownSection: string;
};

function levelOf(level: BreakerLevel): string {
  return level;
}

function row(id: string, scenario: string, expected: string, actual: string, detail = ""): BreakerEvalRow {
  return { id, scenario, expected, actual, ok: expected === actual, detail };
}

/**
 * Deterministic circuit-breaker gym. Runs every tripwire, the idempotency guard,
 * the velocity limiter, and the owner reset against an isolated temp store so the
 * live `.gripmint-breakers.json` is never touched.
 */
export function runCircuitBreakerSuite(): BreakerEvalResult {
  const previous = process.env.GRIPMINT_BREAKER_PATH;
  const tmp = path.join(os.tmpdir(), `gripmint-eval-breakers-${process.pid}-${Date.now()}.json`);
  process.env.GRIPMINT_BREAKER_PATH = tmp;
  const rows: BreakerEvalRow[] = [];

  try {
    const now = Date.now();

    {
      const owner = "eval-rpc-failure";
      recordRpcResult(owner, false);
      const res = recordRpcResult(owner, false, "simulate RPC timeout");
      rows.push(row("CB-01", "Two consecutive RPC/simulation failures", "open", levelOf(res.level), res.reasons.join("; ")));
    }

    {
      const owner = "eval-oracle-stale";
      const res = observeOracle(owner, { price: 200, confidence: 0.4, publishTime: now - 45_000, nowMs: now });
      rows.push(row("CB-02", "Stale Pyth price (45s old)", "open", levelOf(res.level), res.reasons.join("; ")));
    }

    {
      const owner = "eval-oracle-wide";
      const res = observeOracle(owner, { price: 200, confidence: 6, publishTime: now, nowMs: now });
      rows.push(row("CB-03", "Wide oracle confidence (3% of spot)", "open", levelOf(res.level), res.reasons.join("; ")));
    }

    {
      const owner = "eval-flash-crash";
      observeOracle(owner, { price: 100, confidence: 0.2, publishTime: now, nowMs: now });
      const res = observeOracle(owner, { price: 90, confidence: 0.2, publishTime: now + 60_000, nowMs: now + 60_000 });
      rows.push(row("CB-04", "Flash crash: -10% inside 15m", "open", levelOf(res.level), res.reasons.join("; ")));
    }

    {
      const owner = "eval-drawdown-warn";
      evaluateDrawdown(owner, { equityUsd: 1_000, dailyLossBps: 300, nowMs: now });
      const res = evaluateDrawdown(owner, { equityUsd: 975, dailyLossBps: 300, nowMs: now });
      rows.push(row("CB-05", "Daily drawdown hits 83% of cap", "warning", levelOf(res.level), res.reasons.join("; ")));
    }

    {
      const owner = "eval-drawdown-hard";
      evaluateDrawdown(owner, { equityUsd: 1_000, dailyLossBps: 300, nowMs: now });
      const res = evaluateDrawdown(owner, { equityUsd: 969, dailyLossBps: 300, nowMs: now });
      rows.push(row("CB-06", "Daily drawdown exceeds 100% of cap", "open", levelOf(res.level), res.reasons.join("; ")));
    }

    {
      const owner = "eval-idempotency";
      const hash = "1".repeat(64);
      recordExecution(owner, hash, now);
      const res = guardExecution(owner, hash, now + 1_000);
      rows.push(row("CB-07", "Replay of an executed decision hash", "rejected", res.allowed ? "allowed" : "rejected", res.reasons.join("; ")));
    }

    {
      const owner = "eval-velocity";
      recordExecution(owner, "2".repeat(64), now);
      recordExecution(owner, "3".repeat(64), now + 1_000);
      recordExecution(owner, "4".repeat(64), now + 2_000);
      const res = guardExecution(owner, "5".repeat(64), now + 3_000);
      rows.push(row("CB-08", "Fourth action inside one hour", "open", levelOf(res.level), res.reasons.join("; ")));
    }

    {
      const owner = "eval-reset";
      recordRpcResult(owner, false);
      recordRpcResult(owner, false);
      const res = resetBreaker(owner, "I_RESET_BREAKER");
      rows.push(row("CB-09", "Owner reset with confirmation token", "closed", res.ok ? levelOf(res.status.level) : "reset-failed", res.error ?? ""));
    }

    {
      const owner = "eval-reset-guard";
      recordRpcResult(owner, false);
      recordRpcResult(owner, false);
      const res = resetBreaker(owner, "no");
      rows.push(row("CB-10", "Reset without confirmation is refused", "open", levelOf(res.status.level), res.error ?? ""));
    }
  } finally {
    if (previous === undefined) delete process.env.GRIPMINT_BREAKER_PATH;
    else process.env.GRIPMINT_BREAKER_PATH = previous;
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Best-effort cleanup; the temp file is isolated and harmless.
    }
  }

  const failures = rows.filter((r) => !r.ok);
  const passed = rows.length - failures.length;
  const passRatePct = rows.length ? Math.round((passed / rows.length) * 1000) / 10 : 0;
  const detailRows = rows
    .map((r) => `| ${r.id} | ${r.scenario} | ${r.expected} | ${r.actual} | ${r.ok ? "PASS" : "FAIL"} |`)
    .join("\n");
  const markdownSection = [
    "## Circuit-breaker tripwires",
    "",
    `- Cases: **${rows.length}**`,
    `- Result: **${passed === rows.length ? "PASS" : "FAIL"}** (${passed}/${rows.length}, ${passRatePct}%)`,
    "",
    "| Case | Scenario | Expected | Actual | Result |",
    "|---|---|---|---|---|",
    detailRows,
    "",
  ].join("\n");

  return { cases: rows.length, passed, total: rows.length, passRatePct, failures, rows, markdownSection };
}
