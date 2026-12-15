import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSkillTelemetry, type SkillTelemetry } from "./memory.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REGISTRY_PATH = process.env.GRIPMINT_SKILL_REGISTRY_PATH || path.join(REPO_ROOT, ".gripmint-skill-registry.json");

export type SkillTier = "sandbox" | "verified" | "elite";
export type FeeSplit = { userBps: number; creatorBps: number; treasuryBps: number };

export type SkillRecord = {
  name: string;
  version: string;
  creator: string;
  stakeUsd: number;
  telemetry: SkillTelemetry;
  registeredAt: number;
  updatedAt: number;
  slashedUsd: number;
  status: "active" | "probation" | "slashed";
};

type RegistryStore = { version: 1; skills: Record<string, SkillRecord> };

export const TIER_CAPS_USD: Record<SkillTier, number> = {
  sandbox: 1_000,
  verified: 25_000,
  elite: 250_000,
};

const FEE_SPLITS: Record<SkillTier, FeeSplit> = {
  sandbox: { userBps: 9_000, creatorBps: 0, treasuryBps: 1_000 },
  verified: { userBps: 8_000, creatorBps: 1_000, treasuryBps: 1_000 },
  elite: { userBps: 7_000, creatorBps: 2_000, treasuryBps: 1_000 },
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function reputationScore(telemetry: SkillTelemetry): number {
  const t = telemetry;
  const wins = Math.min(20, t.wins * 2);
  const experience = Math.min(20, t.executions * 0.5);
  const breachPenalty = t.breaches * 25;
  const lossPenalty = Math.min(15, t.losses * 1);
  const vetoPenalty = Math.min(5, t.vetoes * 0.1);
  return Math.round(clamp(50 + wins + experience - breachPenalty - lossPenalty - vetoPenalty, 0, 100));
}

export function deriveTier(record: Pick<SkillRecord, "telemetry" | "stakeUsd">): SkillTier {
  const score = reputationScore(record.telemetry);
  const t = record.telemetry;
  if (score >= 85 && t.executions >= 50 && t.breaches === 0 && record.stakeUsd >= 10_000) return "elite";
  if (score >= 65 && t.executions >= 10 && t.breaches === 0 && record.stakeUsd >= 1_000) return "verified";
  return "sandbox";
}

export function allowedTvlCapUsd(record: Pick<SkillRecord, "telemetry" | "stakeUsd">): number {
  const tier = deriveTier(record);
  return Math.round(Math.min(TIER_CAPS_USD[tier], Math.max(0, record.stakeUsd) * 5));
}

export function feeSplit(record: Pick<SkillRecord, "telemetry" | "stakeUsd">): FeeSplit {
  return { ...FEE_SPLITS[deriveTier(record)] };
}

export function slash(record: SkillRecord, breaches = record.telemetry.breaches): { record: SkillRecord; slashedUsd: number; slashBps: number; reason: string } {
  const slashBps = clamp(breaches * 1_000, 0, 10_000);
  const slashedUsd = Math.round(((record.stakeUsd * slashBps) / 10_000) * 100) / 100;
  const nextStake = Math.max(0, Math.round((record.stakeUsd - slashedUsd) * 100) / 100);
  const next: SkillRecord = {
    ...record,
    stakeUsd: nextStake,
    slashedUsd: Math.round((record.slashedUsd + slashedUsd) * 100) / 100,
    status: nextStake <= 0 ? "slashed" : breaches > 0 ? "probation" : record.status,
    updatedAt: Date.now(),
  };
  return { record: next, slashedUsd, slashBps, reason: `${breaches} verified breach(es) -> ${slashBps}bps stake slash` };
}

function emptyRegistry(): RegistryStore {
  return { version: 1, skills: {} };
}

function readRegistry(): RegistryStore {
  try {
    if (!fs.existsSync(REGISTRY_PATH)) return emptyRegistry();
    const parsed = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
    if (!parsed || parsed.version !== 1) return emptyRegistry();
    return { version: 1, skills: parsed.skills || {} };
  } catch {
    return emptyRegistry();
  }
}

function writeRegistry(store: RegistryStore) {
  fs.mkdirSync(path.dirname(REGISTRY_PATH), { recursive: true });
  const tmp = `${REGISTRY_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, REGISTRY_PATH);
}

export function registryPath(): string {
  return REGISTRY_PATH;
}

export function getSkillRecord(name: string): SkillRecord | null {
  return readRegistry().skills[name] || null;
}

export function registerSkill(input: { name: string; creator: string; stakeUsd: number }): SkillRecord {
  const store = readRegistry();
  const telemetry = getSkillTelemetry(input.name);
  const now = Date.now();
  const record: SkillRecord = {
    name: input.name,
    version: telemetry.version,
    creator: input.creator,
    stakeUsd: Math.max(0, input.stakeUsd),
    telemetry,
    registeredAt: now,
    updatedAt: now,
    slashedUsd: 0,
    status: "active",
  };
  store.skills[input.name] = record;
  writeRegistry(store);
  return record;
}

export function syncSkillRecord(name: string): SkillRecord | null {
  const store = readRegistry();
  const existing = store.skills[name];
  if (!existing) return null;
  const telemetry = getSkillTelemetry(name);
  const updated: SkillRecord = { ...existing, telemetry, version: telemetry.version, updatedAt: Date.now() };
  store.skills[name] = updated;
  writeRegistry(store);
  return updated;
}

export function applyBreachSlashing(name: string, breaches: number): SkillRecord | null {
  const existing = getSkillRecord(name);
  if (!existing) return null;
  const { record } = slash(existing, breaches);
  const store = readRegistry();
  store.skills[name] = record;
  writeRegistry(store);
  return record;
}

export type SkillGate = {
  name: string;
  tier: SkillTier;
  reputation: number;
  tvlCapUsd: number;
  feeSplit: FeeSplit;
  allowExecution: boolean;
  reasons: string[];
};

export function gateSkill(record: SkillRecord, proposedAmountUsd: number): SkillGate {
  const tier = deriveTier(record);
  const reputation = reputationScore(record.telemetry);
  const cap = allowedTvlCapUsd(record);
  const reasons: string[] = [];
  let allowExecution = true;

  if (record.status === "slashed") {
    allowExecution = false;
    reasons.push("skill is slashed and cannot execute");
  }
  if (record.telemetry.breaches > 0) {
    allowExecution = false;
    reasons.push("skill has verified guardrail breaches; owner approval + audit required");
  }
  if (tier === "sandbox" && proposedAmountUsd > cap) {
    allowExecution = false;
    reasons.push(`sandbox cap $${cap} exceeded by $${proposedAmountUsd}`);
  }
  if (proposedAmountUsd > cap) {
    allowExecution = false;
    reasons.push(`tier cap $${cap} exceeded by $${proposedAmountUsd}`);
  }
  if (allowExecution) reasons.push(`tier ${tier} within $${cap} cap`);
  return { name: record.name, tier, reputation, tvlCapUsd: cap, feeSplit: feeSplit(record), allowExecution, reasons };
}
