import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DECISION_HASH_RE } from "./decision.js";

/**
 * Deterministic off-chain circuit breakers. They sit in front of every outbound
 * action and independently of the on-chain Anchor checks. A tripped breaker is a
 * hard operational stop: the agent refuses to build/send or autonomously propose
 * until the owner resets it.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const BREAKER_VERSION = 1;

export type BreakerLevel = "closed" | "warning" | "open";
export type BreakerSeverity = "amber" | "coral";
export type BreakerTripwire = "rpc_failure" | "oracle_anomaly" | "drawdown_velocity" | "velocity_limit";

export type TripwireEvent = {
  tripwire: BreakerTripwire;
  reason: string;
  severity: BreakerSeverity;
  at: number;
};

export type VaultBreaker = {
  owner: string;
  level: BreakerLevel;
  trippedAt: number | null;
  tripwires: TripwireEvent[];
  consecutiveFailures: number;
  lastFailureAt: number | null;
  actionTimestamps: number[];
  seenDecisionHashes: Record<string, number>;
  executedDecisionHashes: Record<string, number>;
  priceHistory: { t: number; price: number }[];
  dayKey: string;
  dayStartEquityUsd: number;
  lastEquityUsd: number;
  drawdownUtilizationPct: number | null;
  updatedAt: number;
};

type BreakerStore = {
  version: 1;
  vaults: Record<string, VaultBreaker>;
};

export type BreakerStatus = {
  owner: string;
  level: BreakerLevel;
  label: "Electric Mint" | "Warning Amber" | "Alert Coral";
  color: string;
  headline: string;
  tripped: boolean;
  trippedAt: number | null;
  tripwires: TripwireEvent[];
  consecutiveFailures: number;
  actionsLastHour: number;
  maxActionsPerHour: number;
  lastEquityUsd: number;
  dayStartEquityUsd: number;
  drawdownUtilizationPct: number | null;
  updatedAt: number;
};

export type BreakerEvaluation = {
  allowed: boolean;
  level: BreakerLevel;
  reasons: string[];
  status: BreakerStatus;
};

const ORACLE_MAX_AGE_MS = Math.max(1_000, Number(process.env.GRIPMINT_ORACLE_MAX_AGE_MS || 30_000));
const ORACLE_MAX_CONF_RATIO = Math.max(0, Number(process.env.GRIPMINT_ORACLE_MAX_CONF_RATIO || 0.02));
const FLASH_CRASH_DROP_RATIO = Math.max(0, Number(process.env.GRIPMINT_FLASH_CRASH_DROP_RATIO || 0.08));
const FLASH_CRASH_WINDOW_MS = Math.max(60_000, Number(process.env.GRIPMINT_FLASH_CRASH_WINDOW_MS || 15 * 60_000));
const RPC_FAILURE_THRESHOLD = Math.max(1, Number(process.env.GRIPMINT_RPC_FAILURE_THRESHOLD || 2));
const DRAWDOWN_WARN_RATIO = Math.min(1, Math.max(0, Number(process.env.GRIPMINT_DRAWDOWN_WARN_RATIO || 0.8)));
const MAX_ACTIONS_PER_HOUR = Math.max(1, Number(process.env.GRIPMINT_MAX_ACTIONS_PER_HOUR || 3));
const ACTION_WINDOW_MS = 60 * 60_000;
const HASH_RETENTION_MS = 24 * 60 * 60_000;

function storePath(): string {
  return process.env.GRIPMINT_BREAKER_PATH || path.join(REPO_ROOT, ".gripmint-breakers.json");
}

function emptyStore(): BreakerStore {
  return { version: 1, vaults: {} };
}

function readStore(): BreakerStore {
  try {
    const file = storePath();
    if (!fs.existsSync(file)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || parsed.version !== 1) return emptyStore();
    return { version: 1, vaults: parsed.vaults || {} };
  } catch {
    return emptyStore();
  }
}

function writeStore(store: BreakerStore) {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, file);
}

function normalize(raw: VaultBreaker | undefined, owner: string): VaultBreaker {
  const now = Date.now();
  return {
    owner,
    level: raw?.level ?? "closed",
    trippedAt: raw?.trippedAt ?? null,
    tripwires: Array.isArray(raw?.tripwires) ? raw!.tripwires : [],
    consecutiveFailures: raw?.consecutiveFailures ?? 0,
    lastFailureAt: raw?.lastFailureAt ?? null,
    actionTimestamps: Array.isArray(raw?.actionTimestamps) ? raw!.actionTimestamps : [],
    seenDecisionHashes: raw?.seenDecisionHashes && typeof raw.seenDecisionHashes === "object" ? raw.seenDecisionHashes : {},
    executedDecisionHashes: raw?.executedDecisionHashes && typeof raw.executedDecisionHashes === "object" ? raw.executedDecisionHashes : {},
    priceHistory: Array.isArray(raw?.priceHistory) ? raw!.priceHistory : [],
    dayKey: raw?.dayKey ?? "",
    dayStartEquityUsd: raw?.dayStartEquityUsd ?? 0,
    lastEquityUsd: raw?.lastEquityUsd ?? 0,
    drawdownUtilizationPct: raw?.drawdownUtilizationPct ?? null,
    updatedAt: raw?.updatedAt ?? now,
  };
}

export function breakerPath(): string {
  return storePath();
}

export function getBreaker(owner: string): VaultBreaker {
  return normalize(readStore().vaults[owner], owner);
}

export function listBreakers(): VaultBreaker[] {
  return Object.values(readStore().vaults);
}

function dayKeyFor(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function applyTrip(v: VaultBreaker, tripwire: BreakerTripwire, reason: string, severity: BreakerSeverity, now = Date.now()): string {
  v.tripwires = [
    ...v.tripwires.filter((t) => t.tripwire !== tripwire),
    { tripwire, reason, severity, at: now },
  ].slice(-10);
  v.trippedAt = v.trippedAt ?? now;
  v.level = severity === "coral" ? "open" : v.level === "open" ? "open" : "warning";
  v.updatedAt = now;
  return reason;
}

function statusOf(v: VaultBreaker, now = Date.now()): BreakerStatus {
  const actionsLastHour = v.actionTimestamps.filter((t) => now - t < ACTION_WINDOW_MS).length;
  const label = v.level === "open" ? "Alert Coral" : v.level === "warning" ? "Warning Amber" : "Electric Mint";
  const color = v.level === "open" ? "#F43F5E" : v.level === "warning" ? "#F59E0B" : "#10B981";
  const headline = v.level === "open"
    ? "Circuit breaker is OPEN: outbound actions are blocked until the owner resets it."
    : v.level === "warning"
      ? "Early-warning fuse is active: autonomous execution paused, explicit owner approval required."
      : "All circuit breakers closed; actions may proceed within the on-chain limits.";
  return {
    owner: v.owner,
    level: v.level,
    label,
    color,
    headline,
    tripped: v.level !== "closed",
    trippedAt: v.trippedAt,
    tripwires: [...v.tripwires],
    consecutiveFailures: v.consecutiveFailures,
    actionsLastHour,
    maxActionsPerHour: MAX_ACTIONS_PER_HOUR,
    lastEquityUsd: v.lastEquityUsd,
    dayStartEquityUsd: v.dayStartEquityUsd,
    drawdownUtilizationPct: v.drawdownUtilizationPct,
    updatedAt: v.updatedAt,
  };
}

function evaluationOf(v: VaultBreaker, reasons: string[], allowedOverride?: boolean): BreakerEvaluation {
  const status = statusOf(v);
  const allowed = allowedOverride ?? (v.level !== "open" && reasons.length === 0);
  return { allowed, level: v.level, reasons, status };
}

function normalizePublishTime(value: number | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n < 1e12 ? n * 1000 : n;
}

/**
 * Tripwire 1: consecutive simulation / RPC failure breaker.
 * The breaker opens after `RPC_FAILURE_THRESHOLD` failures in a row for a vault.
 */
export function recordRpcResult(owner: string, ok: boolean, detail?: string): BreakerEvaluation {
  if (!owner) return evaluationOf(normalize(undefined, owner), [], true);
  const store = readStore();
  const v = normalize(store.vaults[owner], owner);
  const now = Date.now();
  const reasons: string[] = [];
  if (ok) {
    v.consecutiveFailures = 0;
    v.updatedAt = now;
  } else {
    v.consecutiveFailures += 1;
    v.lastFailureAt = now;
    v.updatedAt = now;
    if (v.consecutiveFailures >= RPC_FAILURE_THRESHOLD) {
      reasons.push(applyTrip(v, "rpc_failure", `${v.consecutiveFailures} consecutive RPC/simulation failures${detail ? `: ${detail}` : ""}`, "coral", now));
    }
  }
  store.vaults[owner] = v;
  writeStore(store);
  return evaluationOf(v, reasons);
}

/**
 * Tripwire 2: oracle anomaly & volatility breaker.
 * Trips on missing/stale prices (>30s), wide confidence (>2% of spot), or a
 * >8% spot drop inside a rolling 15-minute window.
 */
export function observeOracle(
  owner: string,
  input: { price: number; confidence: number; publishTime?: number | null; nowMs?: number },
): BreakerEvaluation {
  const now = input.nowMs ?? Date.now();
  const price = Number(input.price);
  const confidence = Number(input.confidence);
  const publishTime = normalizePublishTime(input.publishTime);
  const store = readStore();
  const v = normalize(store.vaults[owner], owner);
  const reasons: string[] = [];

  if (!(price > 0)) {
    reasons.push(applyTrip(v, "oracle_anomaly", "Pyth price unavailable or non-positive", "coral", now));
  } else {
    if (publishTime === undefined) {
      reasons.push(applyTrip(v, "oracle_anomaly", "Pyth publish time missing; freshness cannot be verified", "coral", now));
    } else {
      const ageMs = Math.max(0, now - publishTime);
      if (ageMs > ORACLE_MAX_AGE_MS) {
        reasons.push(applyTrip(v, "oracle_anomaly", `Pyth age ${Math.round(ageMs / 1000)}s exceeds ${Math.round(ORACLE_MAX_AGE_MS / 1000)}s`, "coral", now));
      }
    }
    if (confidence > 0 && confidence / price > ORACLE_MAX_CONF_RATIO) {
      reasons.push(applyTrip(v, "oracle_anomaly", `Pyth confidence ${(confidence / price * 100).toFixed(2)}% exceeds ${(ORACLE_MAX_CONF_RATIO * 100).toFixed(2)}%`, "coral", now));
    }

    v.priceHistory = v.priceHistory.filter((p) => now - p.t <= FLASH_CRASH_WINDOW_MS && p.price > 0);
    v.priceHistory.push({ t: now, price });
    const peak = v.priceHistory.reduce((m, p) => Math.max(m, p.price), 0);
    if (peak > 0) {
      const drop = (peak - price) / peak;
      if (drop > FLASH_CRASH_DROP_RATIO) {
        reasons.push(applyTrip(v, "oracle_anomaly", `spot dropped ${(drop * 100).toFixed(2)}% within ${Math.round(FLASH_CRASH_WINDOW_MS / 60_000)}m (flash-crash guard)`, "coral", now));
      }
    }
  }

  v.updatedAt = now;
  store.vaults[owner] = v;
  writeStore(store);
  return evaluationOf(v, reasons);
}

/**
 * Tripwire 3: drawdown velocity breaker.
 * Soft amber warning at 80% of the daily loss cap, hard coral at 100%.
 * The on-chain program remains the final authority at 100%.
 */
export function evaluateDrawdown(
  owner: string,
  input: { equityUsd: number; dailyLossBps: number; dayStartEquityUsd?: number | null; nowMs?: number },
): BreakerEvaluation {
  const now = input.nowMs ?? Date.now();
  const equityUsd = Math.max(0, Number(input.equityUsd) || 0);
  const dailyLossBps = Math.max(0, Number(input.dailyLossBps) || 0);
  const store = readStore();
  const v = normalize(store.vaults[owner], owner);
  const reasons: string[] = [];

  const dayKey = dayKeyFor(now);
  if (v.dayKey !== dayKey) {
    v.dayKey = dayKey;
    v.dayStartEquityUsd = 0;
    v.drawdownUtilizationPct = null;
    v.tripwires = v.tripwires.filter((t) => t.tripwire !== "drawdown_velocity");
    if (v.level === "warning" && v.tripwires.length === 0) {
      v.level = "closed";
      v.trippedAt = null;
    }
  }
  if (input.dayStartEquityUsd && input.dayStartEquityUsd > 0) {
    v.dayStartEquityUsd = Number(input.dayStartEquityUsd);
  }
  if (v.dayStartEquityUsd <= 0 && equityUsd > 0) {
    v.dayStartEquityUsd = equityUsd;
  }

  if (v.dayStartEquityUsd > 0 && equityUsd > 0) {
    const lossUsd = Math.max(0, v.dayStartEquityUsd - equityUsd);
    const capUsd = (v.dayStartEquityUsd * dailyLossBps) / 10_000;
    if (capUsd > 0) {
      const utilization = lossUsd / capUsd;
      v.drawdownUtilizationPct = Math.round(utilization * 1000) / 10;
      if (utilization >= 1) {
        reasons.push(applyTrip(v, "drawdown_velocity", `daily loss used ${(utilization * 100).toFixed(1)}% of the ${(dailyLossBps / 100).toFixed(2)}% cap`, "coral", now));
      } else if (utilization >= DRAWDOWN_WARN_RATIO) {
        reasons.push(applyTrip(v, "drawdown_velocity", `daily loss used ${(utilization * 100).toFixed(1)}% of the ${(dailyLossBps / 100).toFixed(2)}% cap (80% early-warning fuse)`, "amber", now));
      } else if (v.level === "warning" && v.tripwires.every((t) => t.tripwire === "drawdown_velocity" && t.severity === "amber")) {
        // Conditions stabilized back below the soft fuse: release the warning.
        v.level = "closed";
        v.trippedAt = null;
        v.tripwires = [];
      }
    }
  }

  v.lastEquityUsd = equityUsd;
  v.updatedAt = now;
  store.vaults[owner] = v;
  writeStore(store);
  return evaluationOf(v, reasons);
}

/**
 * Tripwire 4 (idempotency half): record a decision hash and report whether it
 * has already been seen. Retried webhooks or looping LLMs reuse a hash and are
 * rejected instead of executing twice.
 */
export function noteDecisionHash(owner: string, decisionHash: string, now = Date.now()): { duplicate: boolean; firstSeenAt: number | null } {
  if (!owner || !DECISION_HASH_RE.test(decisionHash)) return { duplicate: false, firstSeenAt: null };
  const store = readStore();
  const v = normalize(store.vaults[owner], owner);
  for (const [hash, at] of Object.entries(v.seenDecisionHashes)) {
    if (now - at > HASH_RETENTION_MS) delete v.seenDecisionHashes[hash];
  }
  const firstSeenAt = v.seenDecisionHashes[decisionHash] ?? null;
  if (firstSeenAt === null) v.seenDecisionHashes[decisionHash] = now;
  v.updatedAt = now;
  store.vaults[owner] = v;
  writeStore(store);
  return { duplicate: firstSeenAt !== null, firstSeenAt };
}

function pruneActions(v: VaultBreaker, now: number): void {
  v.actionTimestamps = v.actionTimestamps.filter((t) => now - t < ACTION_WINDOW_MS);
}

/**
 * Guard an outbound action before it is simulated/sent. Rejects duplicates and
 * trips the velocity breaker once max-actions-per-hour is reached.
 */
export function guardExecution(owner: string, decisionHash?: string, now = Date.now()): BreakerEvaluation {
  if (!owner) return evaluationOf(normalize(undefined, owner), ["no owner on the request; breaker cannot attribute this action"], false);
  const store = readStore();
  const v = normalize(store.vaults[owner], owner);
  const reasons: string[] = [];

  if (v.level === "open") {
    reasons.push(...v.tripwires.filter((t) => t.severity === "coral").map((t) => `${t.tripwire}: ${t.reason}`));
    if (!reasons.length) reasons.push("circuit breaker is open");
  }

  if (decisionHash !== undefined && decisionHash !== null && decisionHash !== "") {
    if (!DECISION_HASH_RE.test(decisionHash)) {
      reasons.push("invalid decisionHashHex; refusing to execute");
    } else {
      for (const [hash, at] of Object.entries(v.executedDecisionHashes)) {
        if (now - at > HASH_RETENTION_MS) delete v.executedDecisionHashes[hash];
      }
      if (v.executedDecisionHashes[decisionHash] !== undefined) {
        reasons.push(`duplicate decision ${decisionHash.slice(0, 12)}... already executed; replay rejected`);
      }
    }
  }

  pruneActions(v, now);
  if (v.actionTimestamps.length >= MAX_ACTIONS_PER_HOUR) {
    reasons.push(applyTrip(v, "velocity_limit", `${v.actionTimestamps.length} actions in the last hour exceeds the ${MAX_ACTIONS_PER_HOUR}/hour cap`, "coral", now));
  }

  v.updatedAt = now;
  store.vaults[owner] = v;
  writeStore(store);
  return evaluationOf(v, reasons, v.level !== "open" && reasons.length === 0);
}

/** Record a successful outbound action for the velocity limiter and idempotency set. */
export function recordExecution(owner: string, decisionHash?: string, now = Date.now()): BreakerStatus {
  const store = readStore();
  const v = normalize(store.vaults[owner], owner);
  pruneActions(v, now);
  v.actionTimestamps.push(now);
  if (decisionHash && DECISION_HASH_RE.test(decisionHash)) {
    v.seenDecisionHashes[decisionHash] = v.seenDecisionHashes[decisionHash] ?? now;
    v.executedDecisionHashes[decisionHash] = v.executedDecisionHashes[decisionHash] ?? now;
  }
  v.updatedAt = now;
  store.vaults[owner] = v;
  writeStore(store);
  return statusOf(v, now);
}

/** Autonomy may only act while every breaker is fully closed (no amber warnings). */
export function guardAutonomous(owner: string): BreakerEvaluation {
  const v = getBreaker(owner);
  const reasons = v.level === "closed" ? [] : v.tripwires.map((t) => `${t.tripwire}: ${t.reason}`);
  if (v.level !== "closed" && reasons.length === 0) reasons.push(`breaker level ${v.level}`);
  return { allowed: v.level === "closed", level: v.level, reasons, status: statusOf(v) };
}

/** Owner-initiated reset. Requires an explicit confirmation token. */
export function resetBreaker(owner: string, confirm: string): { ok: boolean; error?: string; status: BreakerStatus } {
  const store = readStore();
  const v = normalize(store.vaults[owner], owner);
  if (confirm !== "I_RESET_BREAKER") {
    return { ok: false, error: "explicit confirm=I_RESET_BREAKER required", status: statusOf(v) };
  }
  v.level = "closed";
  v.trippedAt = null;
  v.tripwires = [];
  v.consecutiveFailures = 0;
  v.lastFailureAt = null;
  v.actionTimestamps = [];
  v.updatedAt = Date.now();
  store.vaults[owner] = v;
  writeStore(store);
  return { ok: true, status: statusOf(v) };
}

export function breakerSummary(owner: string): BreakerStatus {
  return statusOf(getBreaker(owner));
}
