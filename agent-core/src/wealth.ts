import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type RiskTolerance = "conservative" | "balanced" | "growth";
export type Horizon = "short" | "medium" | "long";
export type ExplanationDepth = "beginner" | "pro";

export type WealthProfile = {
  equityUsd: number;
  riskTolerance?: RiskTolerance;
  horizon?: Horizon;
  monthlyNeedUsd?: number;
  explanationDepth?: ExplanationDepth;
};

export type PresetRules = {
  dailyLossBps: number;
  maxPositionBps: number;
  cooldownSecs: number;
};

export type PresetId = "capital-preservation" | "core-satellite" | "active-volatility-shield";
export type AdvisorSkill = "safe-usdc-yield" | "smart-dca" | "crash-shield";

export type Preset = {
  id: PresetId;
  name: string;
  pathName: string;
  skill: AdvisorSkill;
  usdcPct: number;
  solPct: number;
  rules: PresetRules;
  bestFor: string;
  thesis: string;
};

export const PRESETS: Record<PresetId, Preset> = {
  "capital-preservation": {
    id: "capital-preservation",
    name: "Capital Preservation",
    pathName: "Steady Dollar Yield",
    skill: "safe-usdc-yield",
    usdcPct: 100,
    solPct: 0,
    rules: { dailyLossBps: 100, maxPositionBps: 2000, cooldownSecs: 0 },
    bestFor: "short horizons, stated cash needs, conservative users, first-time users",
    thesis: "No SOL duration risk. Yield is opportunistic; principal stability comes first.",
  },
  "core-satellite": {
    id: "core-satellite",
    name: "Core-Satellite",
    pathName: "Protected Dip Buying",
    skill: "smart-dca",
    usdcPct: 80,
    solPct: 20,
    rules: { dailyLossBps: 300, maxPositionBps: 2500, cooldownSecs: 3600 },
    bestFor: "medium horizons, balanced users who want growth without losing the base",
    thesis: "Capped SOL exposure, DCA entries, and a stable base for yield and liquidity.",
  },
  "active-volatility-shield": {
    id: "active-volatility-shield",
    name: "Active Volatility Shield",
    pathName: "Crash Shield",
    skill: "crash-shield",
    usdcPct: 60,
    solPct: 40,
    rules: { dailyLossBps: 500, maxPositionBps: 3500, cooldownSecs: 900 },
    bestFor: "long horizons, growth users who accept drawdowns but want a circuit breaker",
    thesis: "More upside, with a drawdown trigger that de-risks the satellite and pauses risk.",
  },
};

export type PortfolioOption = {
  id: PresetId;
  name: string;
  pathName: string;
  skill: AdvisorSkill;
  allocationPct: { usdc: number; sol: number };
  amounts: { usdcUsd: number; solUsd: number };
  rules: PresetRules;
  bestFor: string;
  thesis: string;
};

export type WealthPlan = {
  profile: Required<Omit<WealthProfile, "monthlyNeedUsd">> & { monthlyNeedUsd: number };
  recommended: PresetId;
  recommendedSkill: AdvisorSkill;
  reserveUsd: number;
  deployableUsd: number;
  options: PortfolioOption[];
  reasons: string[];
  safetyRule: string;
  disclaimer: string;
};

const KNOWLEDGE_DIR = (() => {
  const local = path.resolve(process.cwd(), "knowledge");
  if (fs.existsSync(local)) return local;
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../knowledge");
})();

export function loadProtocolKnowledge(): string {
  const p = path.join(KNOWLEDGE_DIR, "protocols.md");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}

function cent(n: number): number {
  return Math.round(n * 100) / 100;
}

export function materialCashNeed(equityUsd: number, monthlyNeedUsd: number): boolean {
  if (equityUsd <= 0 || monthlyNeedUsd <= 0) return false;
  return monthlyNeedUsd >= equityUsd * 0.2;
}

export function suggestPreset(input: WealthProfile): PresetId {
  const risk = input.riskTolerance ?? "balanced";
  const horizon = input.horizon ?? "medium";
  const monthlyNeed = input.monthlyNeedUsd ?? 0;
  if (horizon === "short" || risk === "conservative") return "capital-preservation";
  if (materialCashNeed(input.equityUsd, monthlyNeed)) return "capital-preservation";
  if (risk === "growth" && horizon === "long") return "active-volatility-shield";
  return "core-satellite";
}

export function planWealth(input: WealthProfile): WealthPlan {
  const equityUsd = Math.max(0, Number(input.equityUsd) || 0);
  const monthlyNeedUsd = Math.max(0, Number(input.monthlyNeedUsd) || 0);
  const riskTolerance = input.riskTolerance ?? "balanced";
  const horizon = input.horizon ?? "medium";
  const explanationDepth = input.explanationDepth ?? "beginner";
  const recommended = suggestPreset({ ...input, equityUsd, monthlyNeedUsd, riskTolerance, horizon });

  const reserveUsd = horizon === "short"
    ? equityUsd
    : Math.min(equityUsd, Math.max(monthlyNeedUsd * 3, equityUsd * 0.1));
  const deployableUsd = Math.max(0, equityUsd - reserveUsd);

  const options: PortfolioOption[] = (Object.keys(PRESETS) as PresetId[]).map((id) => {
    const preset = PRESETS[id];
    const usdcUsd = cent((deployableUsd * preset.usdcPct) / 100);
    const solUsd = cent((deployableUsd * preset.solPct) / 100);
    return {
      id,
      name: preset.name,
      pathName: preset.pathName,
      skill: preset.skill,
      allocationPct: { usdc: preset.usdcPct, sol: preset.solPct },
      amounts: { usdcUsd, solUsd },
      rules: { ...preset.rules },
      bestFor: preset.bestFor,
      thesis: preset.thesis,
    };
  });

  const reasons: string[] = [];
  if (horizon === "short") reasons.push("Short horizon: the full balance stays liquid, so SOL duration risk is inappropriate.");
  if (riskTolerance === "conservative") reasons.push("Conservative risk tolerance caps allocation to the stable leg.");
  if (materialCashNeed(equityUsd, monthlyNeedUsd)) reasons.push("A material near-term cash need is reserved before any yield or SOL allocation.");
  if (horizon === "long" && riskTolerance === "growth") reasons.push("Long horizon plus growth tolerance allows a larger satellite with a crash-shield trigger.");
  if (!reasons.length) reasons.push("Balanced profile with no material near-term need maps to a capped core-satellite mix.");
  reasons.push(`Liquidity reserve: $${reserveUsd.toFixed(2)} (deployable $${deployableUsd.toFixed(2)}).`);

  const chosen = PRESETS[recommended];
  const safetyRule = recommended === "capital-preservation"
    ? `Rules would cap daily loss at ${(chosen.rules.dailyLossBps / 100).toFixed(2)}% and any single action at ${(chosen.rules.maxPositionBps / 100).toFixed(2)}%, with no SOL leg.`
    : `Rules would cap daily loss at ${(chosen.rules.dailyLossBps / 100).toFixed(2)}%, any single action at ${(chosen.rules.maxPositionBps / 100).toFixed(2)}%, and re-entry cooldown at ${chosen.rules.cooldownSecs}s.`;

  return {
    profile: { equityUsd, monthlyNeedUsd, riskTolerance, horizon, explanationDepth },
    recommended,
    recommendedSkill: chosen.skill,
    reserveUsd: cent(reserveUsd),
    deployableUsd: cent(deployableUsd),
    options,
    reasons,
    safetyRule,
    disclaimer: "Educational allocation options, not financial advice. APY is variable and never guaranteed; on-chain rules and explicit owner approval remain authoritative.",
  };
}

export function formatWealthPlan(plan: WealthPlan): string {
  const lines: string[] = [];
  lines.push(`Read-back: $${plan.profile.equityUsd.toFixed(2)} equity, ${plan.profile.riskTolerance} risk, ${plan.profile.horizon} horizon.`);
  lines.push(`Reserve $${plan.reserveUsd.toFixed(2)}; deployable $${plan.deployableUsd.toFixed(2)}.`);
  lines.push("");
  for (const opt of plan.options) {
    const tag = opt.id === plan.recommended ? "recommended" : "alternative";
    lines.push(`${opt.pathName} — ${opt.name} (${tag}): ${opt.allocationPct.usdc}% USDC ($${opt.amounts.usdcUsd.toFixed(2)}) / ${opt.allocationPct.sol}% SOL ($${opt.amounts.solUsd.toFixed(2)}).`);
    lines.push(`  Rules: daily loss ${(opt.rules.dailyLossBps / 100).toFixed(2)}%, max action ${(opt.rules.maxPositionBps / 100).toFixed(2)}%, cooldown ${opt.rules.cooldownSecs}s.`);
    lines.push(`  Playbook: ${opt.skill}. ${opt.thesis}`);
  }
  lines.push("");
  lines.push(`Safety rule: ${plan.safetyRule}`);
  lines.push(plan.disclaimer);
  return lines.join("\n");
}
