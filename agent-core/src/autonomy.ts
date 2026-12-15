import { config } from "./config.js";
import { proposeAction } from "./intelligence.js";
import { preflight } from "./policy.js";
import { auditProposal } from "./critic.js";
import { evaluateTier, needsExecutionChecks } from "./tiers.js";
import { getChannelOwner, getOwnerState, setLastTier } from "./store.js";
import { vaultEquity, vaultStatus } from "./vault-endpoints.js";
import { getSkillTelemetry, memorySummary, profileForWealth, recordSkillOutcome } from "./memory.js";
import { DECISION_VERSION, POLICY_VERSION, hashRules, memoText, persistDecision, sealDecision, type DecisionBundle } from "./decision.js";
import { buildEquityAttestation } from "./equity-attestation.js";
import { planWealth } from "./wealth.js";
import { evaluateQuantKernel, quantCommitment } from "./quant-kernel.js";
import { breakerSummary, evaluateDrawdown, guardAutonomous, noteDecisionHash, observeOracle } from "./circuit-breaker.js";
import type { VaultRules } from "./types.js";

const DEFAULT_RULES: VaultRules = {
  dailyLossBps: 300,
  maxPositionBps: 2500,
  cooldownSecs: 60,
  allowedPrograms: ["11111111111111111111111111111111"],
};

export type AutonomyConfig = {
  enabled: boolean;
  intervalMs: number;
  owners: string[];
  intent: string;
  notifyUrl: string;
  send: boolean;
};

export type AutonomyStatus = {
  enabled: boolean;
  intervalMs: number;
  owners: string[];
  intent: string;
  send: boolean;
  lastTickAt: number | null;
  lastResults: { owner: string; tier: string; skill: string; ok: boolean; error?: string }[];
};

const state: AutonomyStatus = {
  enabled: false,
  intervalMs: 0,
  owners: [],
  intent: "",
  send: false,
  lastTickAt: null,
  lastResults: [],
};

let timer: NodeJS.Timeout | null = null;

function parseOwners(raw: string): string[] {
  return raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

export function autonomyConfigFromEnv(): AutonomyConfig {
  const linked = process.env.AUTONOMY_CHANNEL
    ? getChannelOwner(process.env.AUTONOMY_CHANNEL)
    : null;
  const configured = parseOwners(process.env.AUTONOMY_OWNERS || (linked ? linked : ""));
  return {
    enabled: process.env.AUTONOMY_ENABLED === "true",
    intervalMs: Math.max(5_000, Number(process.env.AUTONOMY_INTERVAL_MS || 900_000)),
    owners: configured,
    intent: process.env.AUTONOMY_INTENT || "Review my vault and propose the safest next action within my limits.",
    notifyUrl: process.env.AUTONOMY_NOTIFY_URL || "",
    send: process.env.AUTONOMY_SEND === "true",
  };
}

export async function autonomyTick(cfg = autonomyConfigFromEnv()): Promise<AutonomyStatus> {
  state.enabled = cfg.enabled;
  state.intervalMs = cfg.intervalMs;
  state.owners = cfg.owners;
  state.intent = cfg.intent;
  state.send = cfg.send && config.allowSend;
  state.lastResults = [];

  for (const owner of cfg.owners) {
    try {
      const autonomousGuard = guardAutonomous(owner);
      if (!autonomousGuard.allowed) {
        state.lastResults.push({ owner, tier: "coral", skill: "circuit-breaker", ok: false, error: autonomousGuard.reasons.join("; ") || "circuit breaker is not closed" });
        console.log("[autonomy] blocked by circuit breaker", owner, autonomousGuard.reasons.join("; "));
        continue;
      }
      const stored = getOwnerState(owner);
      const rules: VaultRules = (stored.rules as VaultRules) || DEFAULT_RULES;
      let paused = Boolean(stored.paused);
      let equityUsd = 0;
      try {
        const vs: any = await vaultStatus(owner);
        if (vs?.state && typeof vs.state.paused === "boolean") paused = vs.state.paused;
      } catch {}
      try {
        const eq: any = await vaultEquity(owner);
        if (eq?.ok) equityUsd = Number(eq.totalUsd || 0);
      } catch {}

      const profile = profileForWealth(owner);
      const memoryText = memorySummary(owner);
      const wealthPlan = planWealth({ equityUsd, ...(profile ?? {}) });
      const liquidityHorizonDays = profile.horizon === "short" ? 7 : profile.horizon === "long" ? 365 : 90;
      const quantInputs: any = {};
      const edgeBps = Number(process.env.GRIPMINT_EDGE_BPS || 0);
      const vol24hBps = Number(process.env.GRIPMINT_VOL_24H_BPS || 0);
      if (edgeBps > 0 && vol24hBps > 0 && equityUsd > 0) {
        quantInputs.kelly = {
          edgeBps, volatility24hBps: vol24hBps, riskTier: profile.riskTolerance ?? "balanced",
          liquidityHorizonDays, maxPositionBps: rules.maxPositionBps,
        };
      }
      const out = await proposeAction(cfg.intent, { equityUsd, rules, profile, memorySummary: memoryText, quantInputs });
      if (out.proposal.skill !== "explain-only" && out.proposal.skill !== "wealth-guide" && !out.proposal.targetProgram) {
        out.proposal.targetProgram = rules.allowedPrograms?.[0] ?? null;
      }
      const plan = {
        skill: out.proposal.skill,
        summary: out.proposal.explanation.join(" "),
        amountUsd: out.proposal.amountUsd ?? undefined,
        targetProgram: out.proposal.targetProgram ?? undefined,
        requiresApproval: true as const,
        checks: [] as string[],
      };
      const pf = preflight(plan as any, rules, equityUsd);
      const tier = evaluateTier({ proposal: out.proposal, preflight: pf, rules, equityUsd, paused });
      const priceCtx: any = (out as any).context?.price;
      const publishTime = priceCtx?.ok && priceCtx.data?.publishTime
        ? (Number(priceCtx.data.publishTime) < 1e12 ? Number(priceCtx.data.publishTime) * 1000 : Number(priceCtx.data.publishTime))
        : undefined;
      if (priceCtx?.ok && priceCtx.data && (String(priceCtx.data.source || "").startsWith("pyth") || Number(priceCtx.data.confidence) > 0)) {
        observeOracle(owner, { price: Number(priceCtx.data.price), confidence: Number(priceCtx.data.confidence), publishTime: publishTime ?? null });
      }
      evaluateDrawdown(owner, { equityUsd, dailyLossBps: Number(rules.dailyLossBps ?? 0) });
      const breaker = breakerSummary(owner);
      const executionRelevant = needsExecutionChecks(out.proposal);
      const critic = auditProposal({
        text: cfg.intent,
        proposal: { action: out.proposal.action, skill: out.proposal.skill, amountUsd: out.proposal.amountUsd, targetProgram: out.proposal.targetProgram },
        rules,
        equityUsd,
        paused,
        price: priceCtx?.ok && priceCtx.data
          ? { price: Number(priceCtx.data.price), confidence: Number(priceCtx.data.confidence), publishTime, nowMs: Date.now() }
          : null,
        quant: { status: out.quant.status, reasons: out.quant.reasons },
        liquidityReserveUsd: wealthPlan.reserveUsd,
      });
      const quantVerdict = executionRelevant && priceCtx?.ok && priceCtx.data
        ? evaluateQuantKernel({
            skillName: out.proposal.skill,
            skillVersion: getSkillTelemetry(out.proposal.skill).version,
            vaultPubkey: owner,
            rulesSnapshot: rules as unknown as Record<string, unknown>,
            equityUsd,
            amountUsd: Number(out.proposal.amountUsd ?? 0),
            currentApyPct: 0,
            targetApyPct: Math.max(0, out.quant.inputs.rebalance?.deltaApyBps ?? 0) / 100,
            holdDays: liquidityHorizonDays,
            estimatedSlippageBps: Number(process.env.GRIPMINT_SLIPPAGE_BPS || 0),
            feeUsd: Number(process.env.GRIPMINT_FEE_USD || 0),
            oraclePriceUsd: Number(priceCtx.data.price),
            oracleConfUsd: Number(priceCtx.data.confidence),
            oracleAgeSec: publishTime ? Math.max(0, Math.round((Date.now() - publishTime) / 1000)) : 999,
          })
        : null;
      const quantCommit = quantCommitment(quantVerdict);
      let finalTier = critic.verdict === "block" && tier.tier !== "coral"
        ? { ...tier, tier: "coral" as const, label: "Alert Coral", headline: "Blocked by the adversarial critic", reasons: [...tier.reasons, ...critic.reasons], gate: "BLOCKED_EXPLAINED" }
        : tier;
      if (executionRelevant && quantVerdict?.tier === "CORAL" && finalTier.tier !== "coral") {
        finalTier = { ...finalTier, tier: "coral" as const, label: "Alert Coral", headline: "Blocked by the verifiable quant kernel", reasons: [...finalTier.reasons, quantVerdict.reason], gate: "BLOCKED_EXPLAINED" };
      } else if (executionRelevant && quantVerdict?.tier === "AMBER" && finalTier.tier === "mint") {
        finalTier = { ...finalTier, tier: "amber" as const, label: "Warning Amber", headline: "Human check required by the verifiable quant kernel", reasons: [...finalTier.reasons, quantVerdict.reason], gate: "ONE_TAP_APPROVAL_REQUIRED" };
      }
      if (executionRelevant && breaker.level === "open") {
        finalTier = { ...finalTier, tier: "coral" as const, label: "Alert Coral", headline: "Blocked by the off-chain circuit breaker", reasons: [...finalTier.reasons, ...breaker.tripwires.map((t) => `${t.tripwire}: ${t.reason}`)], gate: "BLOCKED_EXPLAINED" };
      } else if (executionRelevant && breaker.level === "warning" && finalTier.tier === "mint") {
        finalTier = { ...finalTier, tier: "amber" as const, label: "Warning Amber", headline: "Circuit-breaker early warning", reasons: [...finalTier.reasons, ...breaker.tripwires.map((t) => `${t.tripwire}: ${t.reason}`)], gate: "ONE_TAP_APPROVAL_REQUIRED" };
      }
      setLastTier(owner, finalTier.tier);
      let decision: any = null;
      try {
        const attestation = await buildEquityAttestation(owner).catch(() => null);
        const bundle: DecisionBundle = {
          version: DECISION_VERSION,
          createdAt: new Date().toISOString(),
          cluster: process.env.SOLANA_CLUSTER || "devnet",
          owner,
          skill: out.proposal.skill,
          skillVersion: getSkillTelemetry(out.proposal.skill).version,
          policyVersion: POLICY_VERSION,
          rulesHash: hashRules(rules),
          oracle: priceCtx?.ok && priceCtx.data
            ? { symbol: "SOL/USD", price: Number(priceCtx.data.price), confidence: Number(priceCtx.data.confidence), publishTime: publishTime ?? null, slot: attestation?.slot ?? null, source: String(priceCtx.data.source) }
            : null,
          equityHash: attestation?.equityHash ?? null,
          quantInputs: executionRelevant ? out.quant.inputs : null,
          quantResult: executionRelevant ? out.quant : null,
          quantVerdict: quantCommit,
          critic,
          proposal: out.proposal,
          memory: { profile, summary: memoryText },
        };
        const record = sealDecision(bundle);
        let persistedPath: string | null = null;
        try { persistedPath = persistDecision(record).path; } catch {}
        decision = { hash: record.decisionHash, path: persistedPath, verified: true, equityHash: bundle.equityHash, memo: memoText(record.decisionHash) };
      } catch (e: any) {
        decision = { error: e?.message || "decision commit failed" };
      }
      if (decision?.hash) noteDecisionHash(owner, decision.hash);
      recordSkillOutcome(out.proposal.skill, { proposals: 1, vetoes: (executionRelevant && out.quant.veto) || critic.verdict === "block" ? 1 : 0 });
      const result = { owner, tier: finalTier.tier, skill: out.proposal.skill, ok: true };
      state.lastResults.push(result);
      const payload = { owner, equityUsd, paused, intent: cfg.intent, proposal: out.proposal, quant: executionRelevant ? out.quant : null, preflight: pf, tier: finalTier, critic, quantVerdict, decision, breaker, autoSend: false };
      console.log("[autonomy]", JSON.stringify(payload));
      if (cfg.notifyUrl) {
        try {
          await fetch(cfg.notifyUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
        } catch (e: any) {
          console.log("[autonomy] notify failed:", e?.message || e);
        }
      }
    } catch (e: any) {
      state.lastResults.push({ owner, tier: "error", skill: "error", ok: false, error: e?.message || String(e) });
      console.log("[autonomy] error", owner, e?.message || e);
    }
  }
  state.lastTickAt = Date.now();
  return { ...state, lastResults: [...state.lastResults] };
}

export function startAutonomyLoop(): AutonomyStatus | null {
  const cfg = autonomyConfigFromEnv();
  if (!cfg.enabled) return null;
  if (!cfg.owners.length) {
    console.log("[autonomy] enabled but no owners configured (set AUTONOMY_OWNERS or AUTONOMY_CHANNEL)");
    return null;
  }
  void autonomyTick(cfg);
  timer = setInterval(() => { void autonomyTick(cfg); }, cfg.intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  state.enabled = true;
  return { ...state };
}

export function stopAutonomyLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export function getAutonomyStatus(): AutonomyStatus {
  return { ...state, lastResults: [...state.lastResults] };
}
