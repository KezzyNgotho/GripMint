import type { ActionPlan, VaultRules } from "./types.js";

export function preflight(plan: ActionPlan, rules: VaultRules, currentEquityUsd: number): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (plan.skill === "explain-only" || plan.skill === "wealth-guide") return { ok: true, reasons };
  if (!plan.targetProgram) reasons.push("missing target program");
  if (plan.targetProgram && !rules.allowedPrograms.includes(plan.targetProgram)) reasons.push("target not whitelisted");
  if ((plan.amountUsd ?? 0) <= 0) reasons.push("amount must be > 0");
  const amount = plan.amountUsd ?? 0;
  if (currentEquityUsd > 0 && (amount / currentEquityUsd) * 10_000 > rules.maxPositionBps) reasons.push("position cap exceeded");
  if (rules.dailyLossBps < 0 || rules.dailyLossBps > 10_000) reasons.push("invalid daily loss bps");
  return { ok: reasons.length === 0, reasons };
}
