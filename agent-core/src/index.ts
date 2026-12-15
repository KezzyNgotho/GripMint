import { proposeAction } from "./intelligence.js";
import { preflight } from "./policy.js";
import type { VaultRules } from "./types.js";

/**
 * Compatibility adapter for /plan. New planning behavior is implemented by
 * intelligence.ts and is no longer dependent on the legacy planner module.
 */
export async function handleMessage(text: string, rules: VaultRules, currentEquityUsd: number) {
  const out = await proposeAction(text, { equityUsd: currentEquityUsd, rules });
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
  return {
    ok: true,
    proposal: out.proposal,
    source: out.source,
    plan,
    preflight: preflight(plan, rules, currentEquityUsd),
    context: out.context,
    quant: out.quant,
    gate: "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED",
    note: "Legacy /plan compatibility route; proposals are advisory and never sent.",
  };
}
