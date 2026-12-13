import { planIntent } from "./planner.js";
import { preflight } from "./policy.js";
import { getYields, getPricePyth, quoteJupiter } from "./mcp-tools/index.js";
import type { VaultRules } from "./types.js";

export async function handleMessage(text: string, rules: VaultRules, currentEquityUsd: number) {
  const plan = planIntent({ userId: "local", text, cluster: "devnet" });
  // MVP default: map first whitelisted program as target when present
  if (plan.skill !== "explain-only" && !plan.targetProgram) plan.targetProgram = rules.allowedPrograms[0];
  const pf = preflight(plan, rules, currentEquityUsd);
  const [price, yields, quote] = await Promise.all([
    getPricePyth("USDC/USD"),
    getYields(),
    quoteJupiter(undefined, undefined, 1_000_000).catch((e) => ({ ok: false as const, error: String(e) })),
  ]);
  return {
    plan,
    preflight: pf,
    context: { price, yields, quote },
    gate: "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED",
    note: "MVP: live Jupiter quote attempted; Pyth/yields/simulate execution still partially stubbed; no tx sent.",
  };
}
