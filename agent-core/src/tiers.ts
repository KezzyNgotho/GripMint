import type { VaultRules } from "./types.js";

export type Tier = "mint" | "amber" | "coral";

export type TierResult = {
  tier: Tier;
  label: string;
  headline: string;
  reasons: string[];
  utilizationPct: number | null;
  maxPositionUsd: number | null;
  gate: string;
};

const LABELS: Record<Tier, string> = {
  mint: "Electric Mint",
  amber: "Warning Amber",
  coral: "Alert Coral",
};

const GATES: Record<Tier, string> = {
  mint: "AUTONOMOUS_WITHIN_LIMITS",
  amber: "ONE_TAP_APPROVAL_REQUIRED",
  coral: "BLOCKED_EXPLAINED",
};

export function isAdvisorySkill(skill: string): boolean {
  return skill === "explain-only" || skill === "wealth-guide";
}

export function needsExecutionChecks(proposal: { skill: string; amountUsd: number | null }): boolean {
  return !isAdvisorySkill(proposal.skill) && Number(proposal.amountUsd ?? 0) > 0;
}

export function evaluateTier(input: {
  proposal: { skill: string; amountUsd: number | null; targetProgram: string | null };
  preflight: { ok: boolean; reasons: string[] };
  rules: VaultRules;
  equityUsd: number;
  paused?: boolean;
}): TierResult {
  const { proposal, preflight, rules, equityUsd, paused } = input;
  const reasons: string[] = [];

  if (proposal.skill === "explain-only" || proposal.skill === "wealth-guide") {
    reasons.push("No transaction proposed; this is an advisory plan only.");
    if (paused) reasons.push("Owner pause is active, but advisory plans do not move funds.");
    reasons.push(`Daily loss cap ${(rules.dailyLossBps / 100).toFixed(2)}%, max single action ${(rules.maxPositionBps / 100).toFixed(2)}%.`);
    return result("mint", reasons, null, null);
  }

  if (paused) {
    reasons.push("Owner pause is active on-chain; the session key cannot execute.");
    return result("coral", reasons, null, null);
  }

  if (!proposal.amountUsd || proposal.amountUsd <= 0) {
    reasons.push("No action size yet - tell me how much you'd like to deploy and I'll check it against your limits.");
    reasons.push(`Daily loss cap ${(rules.dailyLossBps / 100).toFixed(2)}%, max single action ${(rules.maxPositionBps / 100).toFixed(2)}%.`);
    return result("amber", reasons, null, null);
  }

  if (!preflight.ok) {
    reasons.push(...(preflight.reasons.length ? preflight.reasons : ["Preflight policy rejected this action."]));
    return result("coral", reasons, null, null);
  }

  const maxPositionUsd = equityUsd > 0 ? (equityUsd * rules.maxPositionBps) / 10_000 : null;
  if (!maxPositionUsd || maxPositionUsd <= 0) {
    reasons.push("Equity/budget unknown, so I cannot size this safely without you confirming balances.");
    reasons.push("Provide current vault equity to get an autonomous/warning tier.");
    return result("amber", reasons, null, null);
  }

  const utilization = proposal.amountUsd / maxPositionUsd;
  const pct = Math.round(utilization * 100);
  reasons.push(`This action uses ~${pct}% of your $${maxPositionUsd.toFixed(2)} max single-action budget.`);
  reasons.push(`Daily loss cap is ${(rules.dailyLossBps / 100).toFixed(2)}%; cooldown ${rules.cooldownSecs}s.`);

  if (utilization > 1) {
    reasons.push("Requested size exceeds the on-chain position cap.");
    return result("coral", reasons, pct, maxPositionUsd);
  }
  if (utilization >= 0.75) {
    reasons.push("You are close to your max single-trade size, so one-tap approval is required.");
    return result("amber", reasons, pct, maxPositionUsd);
  }
  reasons.push("Within safe limits; can proceed autonomously after simulation.");
  return result("mint", reasons, pct, maxPositionUsd);
}

function result(
  tier: Tier,
  reasons: string[],
  utilizationPct: number | null,
  maxPositionUsd: number | null,
): TierResult {
  return {
    tier,
    label: LABELS[tier],
    headline:
      tier === "mint"
        ? "Within safe limits"
        : tier === "amber"
          ? "Approaching a limit - needs your tap"
          : "Blocked for your safety",
    reasons,
    utilizationPct,
    maxPositionUsd,
    gate: GATES[tier],
  };
}
