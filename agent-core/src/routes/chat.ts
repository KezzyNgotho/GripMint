import type http from "node:http";
import { proposeAction } from "../intelligence.js";
import { preflight } from "../policy.js";
import { getOwnerState, setLastTier } from "../store.js";
import { vaultEquity, vaultStatus } from "../vault-endpoints.js";
import { getSkillTelemetry, memorySummary, profileForWealth, recordEpisodic, recordSkillOutcome } from "../memory.js";
import { DECISION_VERSION, POLICY_VERSION, hashRules, memoText, persistDecision, sealDecision, type DecisionBundle } from "../decision.js";
import { buildEquityAttestation } from "../equity-attestation.js";
import { planWealth } from "../wealth.js";
import { evaluateQuantKernel, quantCommitment } from "../quant-kernel.js";
import { evaluateTier, needsExecutionChecks } from "../tiers.js";
import { auditProposal } from "../critic.js";
import { config } from "../config.js";
import { breakerSummary, evaluateDrawdown, noteDecisionHash, observeOracle } from "../circuit-breaker.js";
import { json, readBody, urlFor } from "./http.js";

const defaultRules = {
  dailyLossBps: 300,
  maxPositionBps: 2500,
  cooldownSecs: 60,
  allowedPrograms: ["11111111111111111111111111111111"],
};

export async function chatRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  if (req.method !== "POST" || urlFor(req).pathname !== "/chat") return false;
  const body = await readBody(req);
  const text = String(body.text || "");
  const owner = body.owner ? String(body.owner) : "";
  let equityUsd = Number(body.equityUsd || 0);
  if (!owner && equityUsd <= 0) equityUsd = 1000;

  let activeRules: any = defaultRules;
  let paused = false;
  if (owner) {
    const stored = getOwnerState(owner);
    if (stored.rules) activeRules = stored.rules;
    if (typeof stored.paused === "boolean") paused = stored.paused;
    try {
      const status: any = await vaultStatus(owner);
      if (status?.state && typeof status.state.paused === "boolean") paused = status.state.paused;
    } catch {}
    if (equityUsd <= 0) {
      try {
        const equity: any = await vaultEquity(owner);
        if (equity?.ok && equity.totalUsd > 0) equityUsd = Number(equity.totalUsd);
      } catch {}
    }
  }

  const memory = owner && text ? recordEpisodic(owner, text) : null;
  const profile = memory ? profileForWealth(memory) : undefined;
  const memoryText = memory ? memorySummary(memory) : "";
  const wealthPlan = planWealth({ equityUsd, ...(profile ?? {}) });
  const reserveUsd = wealthPlan.reserveUsd;
  const liquidityHorizonDays = profile?.horizon === "short" ? 7 : profile?.horizon === "long" ? 365 : 90;

  const quantInputs: any = {};
  const edgeBps = Number(process.env.GRIPMINT_EDGE_BPS || 0);
  const vol24hBps = Number(process.env.GRIPMINT_VOL_24H_BPS || 0);
  if (edgeBps > 0 && vol24hBps > 0 && equityUsd > 0) {
    quantInputs.kelly = {
      edgeBps,
      volatility24hBps: vol24hBps,
      riskTier: profile?.riskTolerance ?? "balanced",
      liquidityHorizonDays,
      maxPositionBps: activeRules.maxPositionBps ?? 2500,
    };
  }

  const out = await proposeAction(text, { equityUsd, rules: activeRules, profile, memorySummary: memoryText, quantInputs });
  if (out.proposal.skill !== "explain-only" && out.proposal.skill !== "wealth-guide" && !out.proposal.targetProgram) {
    out.proposal.targetProgram = activeRules.allowedPrograms?.[0] ?? null;
  }

  const plan = {
    skill: out.proposal.skill,
    summary: out.proposal.explanation.join(" "),
    amountUsd: out.proposal.amountUsd ?? undefined,
    targetProgram: out.proposal.targetProgram ?? undefined,
    requiresApproval: true as const,
    checks: [] as string[],
  };
  const pf = preflight(plan as any, activeRules, equityUsd);
  const tier = evaluateTier({ proposal: out.proposal, preflight: pf, rules: activeRules, equityUsd, paused });
  const priceCtx: any = out.context?.price;
  const publishTime = priceCtx?.ok && priceCtx.data?.publishTime
    ? (Number(priceCtx.data.publishTime) < 1e12 ? Number(priceCtx.data.publishTime) * 1000 : Number(priceCtx.data.publishTime))
    : undefined;

  const executionRelevant = needsExecutionChecks(out.proposal);
  const critic = auditProposal({
    text,
    proposal: { action: out.proposal.action, skill: out.proposal.skill, amountUsd: out.proposal.amountUsd, targetProgram: out.proposal.targetProgram },
    rules: activeRules,
    equityUsd,
    paused,
    price: priceCtx?.ok && priceCtx.data
      ? { price: Number(priceCtx.data.price), confidence: Number(priceCtx.data.confidence), publishTime, nowMs: Date.now() }
      : null,
    quant: { status: out.quant.status, reasons: out.quant.reasons },
    liquidityReserveUsd: reserveUsd,
  });

  const quantVerdict = executionRelevant && priceCtx?.ok && priceCtx.data
    ? evaluateQuantKernel({
        skillName: out.proposal.skill,
        skillVersion: getSkillTelemetry(out.proposal.skill).version,
        vaultPubkey: owner,
        rulesSnapshot: activeRules as unknown as Record<string, unknown>,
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

  // Off-chain circuit breakers run independently of the on-chain guardrails.
  // Only a real Pyth feed can trip the oracle breaker; fallback stubs are
  // already handled per-decision by the quant kernel.
  if (owner && priceCtx?.ok && priceCtx.data && (String(priceCtx.data.source || "").startsWith("pyth") || Number(priceCtx.data.confidence) > 0)) {
    observeOracle(owner, {
      price: Number(priceCtx.data.price),
      confidence: Number(priceCtx.data.confidence),
      publishTime: publishTime ?? null,
    });
  }
  if (owner) {
    evaluateDrawdown(owner, { equityUsd, dailyLossBps: Number(activeRules.dailyLossBps ?? 0) });
  }
  const breaker = owner ? breakerSummary(owner) : null;

  const quantCommit = quantCommitment(quantVerdict);
  let finalTier = critic.verdict === "block" && tier.tier !== "coral"
    ? { ...tier, tier: "coral" as const, label: "Alert Coral", headline: "Blocked by the adversarial critic", reasons: [...tier.reasons, ...critic.reasons], gate: "BLOCKED_EXPLAINED" }
    : tier;
  if (executionRelevant && quantVerdict?.tier === "CORAL" && finalTier.tier !== "coral") {
    finalTier = { ...finalTier, tier: "coral", label: "Alert Coral", headline: "Blocked by the verifiable quant kernel", reasons: [...finalTier.reasons, quantVerdict.reason], gate: "BLOCKED_EXPLAINED" };
  } else if (executionRelevant && quantVerdict?.tier === "AMBER" && finalTier.tier === "mint") {
    finalTier = { ...finalTier, tier: "amber", label: "Warning Amber", headline: "Human check required by the verifiable quant kernel", reasons: [...finalTier.reasons, quantVerdict.reason], gate: "ONE_TAP_APPROVAL_REQUIRED" };
  }
  if (executionRelevant && breaker?.level === "open") {
    finalTier = { ...finalTier, tier: "coral", label: "Alert Coral", headline: "Blocked by the off-chain circuit breaker", reasons: [...finalTier.reasons, ...breaker.tripwires.map((t) => `${t.tripwire}: ${t.reason}`)], gate: "BLOCKED_EXPLAINED" };
  } else if (executionRelevant && breaker?.level === "warning" && finalTier.tier === "mint") {
    finalTier = { ...finalTier, tier: "amber", label: "Warning Amber", headline: "Circuit-breaker early warning", reasons: [...finalTier.reasons, ...breaker.tripwires.map((t) => `${t.tripwire}: ${t.reason}`)], gate: "ONE_TAP_APPROVAL_REQUIRED" };
  }
  if (owner) setLastTier(owner, finalTier.tier);

  let decision: any = null;
  try {
    const attestation = owner ? await buildEquityAttestation(owner).catch(() => null) : null;
    const bundle: DecisionBundle = {
      version: DECISION_VERSION,
      createdAt: new Date().toISOString(),
      cluster: config.cluster,
      owner: owner || null,
      skill: out.proposal.skill,
      skillVersion: getSkillTelemetry(out.proposal.skill).version,
      policyVersion: POLICY_VERSION,
      rulesHash: hashRules(activeRules),
      oracle: priceCtx?.ok && priceCtx.data
        ? { symbol: "SOL/USD", price: Number(priceCtx.data.price), confidence: Number(priceCtx.data.confidence), publishTime: publishTime ?? null, slot: attestation?.slot ?? null, source: String(priceCtx.data.source) }
        : null,
      equityHash: attestation?.equityHash ?? null,
      quantInputs: executionRelevant ? out.quant.inputs : null,
      quantResult: executionRelevant ? out.quant : null,
      quantVerdict: quantCommit,
      critic,
      proposal: out.proposal,
      memory: memory ? { profile: memory.profile, constraints: memory.constraints.slice(0, 20) } : null,
    };
    const record = sealDecision(bundle);
    let persistedPath: string | null = null;
    try { persistedPath = persistDecision(record).path; } catch {}
    decision = { hash: record.decisionHash, path: persistedPath, verified: true, equityHash: bundle.equityHash, memo: memoText(record.decisionHash) };
  } catch (e: any) {
    decision = { error: e?.message || "decision commit failed" };
  }
  let decisionDuplicate = false;
  if (owner && decision?.hash) {
    decisionDuplicate = noteDecisionHash(owner, decision.hash).duplicate;
  }

  try {
    recordSkillOutcome(out.proposal.skill, { proposals: 1, vetoes: (executionRelevant && out.quant.veto) || critic.verdict === "block" ? 1 : 0 });
  } catch {}

  json(res, 200, {
    ok: true,
    ...out,
    quant: executionRelevant ? out.quant : null,
    equityUsd,
    memory,
    plan: wealthPlan,
    preflight: pf,
    tier: finalTier,
    critic,
    quantVerdict,
    decision,
    decisionHashHex: decision?.hash ?? null,
    decisionHashBytes: decision?.hash ? Array.from(Buffer.from(decision.hash, "hex")) : [],
    decisionDuplicate,
    breaker,
    rules: activeRules,
    paused,
    gate: finalTier.gate,
    approvalGate: "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED",
  });
  return true;
}
