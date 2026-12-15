import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import type { ExplanationDepth, Horizon, RiskTolerance, WealthProfile } from "./wealth.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MEMORY_PATH = process.env.GRIPMINT_MEMORY_PATH || path.join(REPO_ROOT, ".gripmint-memory.json");
const SKILLS_DIR = (() => {
  const local = path.resolve(process.cwd(), "skills");
  return fs.existsSync(local) ? local : path.join(REPO_ROOT, "skills");
})();

export type MemoryConstraintKind = "cash_need" | "risk_tolerance" | "horizon" | "language" | "preference" | "objection";

export type MemoryConstraint = {
  id: string;
  kind: MemoryConstraintKind;
  label: string;
  value: string;
  amountUsd?: number | null;
  dueDay?: number | null;
  confidence: number;
  sourceText: string;
  createdAt: number;
};

export type UserProfile = {
  riskTolerance?: RiskTolerance;
  horizon?: Horizon;
  explanationDepth?: ExplanationDepth;
  language?: string;
  monthlyNeedUsd?: number;
};

export type UserMemory = {
  version: 1;
  owner: string;
  profile: UserProfile;
  constraints: MemoryConstraint[];
  createdAt: number;
  updatedAt: number;
};

export type SkillTelemetry = {
  skill: string;
  version: string;
  proposals: number;
  approvals: number;
  vetoes: number;
  executions: number;
  breaches: number;
  wins: number;
  losses: number;
  slippageSavedBps: number;
  updatedAt: number;
};

type MemoryStore = {
  version: 1;
  users: Record<string, UserMemory>;
  skills: Record<string, SkillTelemetry>;
};

function emptyStore(): MemoryStore {
  return { version: 1, users: {}, skills: {} };
}

function readStore(): MemoryStore {
  try {
    if (!fs.existsSync(MEMORY_PATH)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(MEMORY_PATH, "utf8"));
    if (!parsed || parsed.version !== 1) return emptyStore();
    return { version: 1, users: parsed.users || {}, skills: parsed.skills || {} };
  } catch {
    return emptyStore();
  }
}

function writeStore(store: MemoryStore) {
  fs.mkdirSync(path.dirname(MEMORY_PATH), { recursive: true });
  const tmp = `${MEMORY_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, MEMORY_PATH);
}

export function memoryPath(): string {
  return MEMORY_PATH;
}

export function constitutionalMemory(): string {
  const p = path.join(REPO_ROOT, "SECURITY.md");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}

export function constitutionalHash(): string {
  return crypto.createHash("sha256").update(constitutionalMemory()).digest("hex");
}

export function emptyUserMemory(owner: string): UserMemory {
  const now = Date.now();
  return { version: 1, owner, profile: {}, constraints: [], createdAt: now, updatedAt: now };
}

export function getUserMemory(owner: string): UserMemory {
  return readStore().users[owner] || emptyUserMemory(owner);
}

export function upsertUserMemory(owner: string, patch: Partial<Omit<UserMemory, "owner" | "version" | "createdAt" | "updatedAt">>): UserMemory {
  const store = readStore();
  const now = Date.now();
  const existing = store.users[owner] || emptyUserMemory(owner);
  const next: UserMemory = {
    ...existing,
    ...patch,
    version: 1,
    owner,
    profile: { ...existing.profile, ...(patch.profile ?? {}) },
    constraints: patch.constraints ?? existing.constraints,
    updatedAt: now,
  };
  store.users[owner] = next;
  writeStore(store);
  return next;
}

export function clearUserMemory(owner: string): void {
  const store = readStore();
  delete store.users[owner];
  writeStore(store);
}

function parseUsd(text: string): number | null {
  const m = text.match(/\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)/) || text.match(/\b([0-9][0-9,]*(?:\.[0-9]+)?)\s?(?:usd|usdc|dollars?)\b/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function constraintId(kind: MemoryConstraintKind, label: string): string {
  return `${kind}:${label.toLowerCase().replace(/\s+/g, "-").slice(0, 48)}`;
}

export function extractConstraints(text: string, now = Date.now()): MemoryConstraint[] {
  const out: MemoryConstraint[] = [];
  const push = (c: Omit<MemoryConstraint, "id" | "createdAt" | "sourceText">) => {
    out.push({ ...c, id: constraintId(c.kind, c.label), sourceText: text.slice(0, 240), createdAt: now });
  };

  const risk = text.match(/\b(conservative|balanced|growth)\b/i)?.[1]?.toLowerCase() as RiskTolerance | undefined;
  if (risk) push({ kind: "risk_tolerance", label: `risk-${risk}`, value: risk, confidence: 0.9 });

  let horizon: Horizon | undefined;
  if (/\b(retire|retirement|decade|10\s*years?|long[- ]term)\b/i.test(text)) horizon = "long";
  else if (/\b(next\s+month|this\s+month|soon|short[- ]term|weeks?)\b/i.test(text)) horizon = "short";
  else if (/\b(medium[- ]term|six\s+months?|next\s+year)\b/i.test(text)) horizon = "medium";
  if (horizon) push({ kind: "horizon", label: `horizon-${horizon}`, value: horizon, confidence: 0.8 });

  const needsMoney = /\b(rent|due|monthly|per\s+month|next\s+month|budget|need|save)\b/i.test(text);
  const amountUsd = parseUsd(text);
  if (amountUsd !== null && needsMoney) {
    const dueMatch = text.match(/\b(?:on|due)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/i);
    const dueDay = dueMatch ? Number(dueMatch[1]) : null;
    push({
      kind: "cash_need",
      label: `cash-need-${amountUsd}${dueDay ? `-day-${dueDay}` : ""}`,
      value: dueDay ? `$${amountUsd} by day ${dueDay}` : `$${amountUsd} near-term need`,
      amountUsd,
      dueDay: dueDay && dueDay >= 1 && dueDay <= 31 ? dueDay : null,
      confidence: /\b(rent|due|monthly|per\s+month|next\s+month)\b/i.test(text) ? 0.9 : 0.6,
    });
  }

  if (/\bswahili|kiswahili\b/i.test(text)) {
    const mixed = /\benglish\b/i.test(text);
    push({ kind: "language", label: mixed ? "swahili-english" : "swahili", value: mixed ? "swahili-english" : "swahili", confidence: 0.9 });
  }

  if (/\b(beginner|simple|plain english|eli5|explain like)\b/i.test(text)) {
    push({ kind: "preference", label: "explain-beginner", value: "beginner", confidence: 0.7 });
  } else if (/\b(expert|technical|in detail|pro mode)\b/i.test(text)) {
    push({ kind: "preference", label: "explain-pro", value: "pro", confidence: 0.7 });
  }

  if (/\b(nervous|scared|worried|anxious|burned|burnt|bad experience)\b/i.test(text)) {
    push({ kind: "objection", label: "risk-aversion-signal", value: text.slice(0, 120), confidence: 0.6 });
  }

  return out;
}

export function recordEpisodic(owner: string, text: string): UserMemory {
  const found = extractConstraints(text);
  if (!found.length) return getUserMemory(owner);
  const existing = getUserMemory(owner);
  const byId = new Map(existing.constraints.map((c) => [c.id, c]));
  for (const c of found) byId.set(c.id, c);

  const profile: UserProfile = { ...existing.profile };
  for (const c of found) {
    if (c.kind === "risk_tolerance") profile.riskTolerance = c.value as RiskTolerance;
    if (c.kind === "horizon") profile.horizon = c.value as Horizon;
    if (c.kind === "language") profile.language = c.value;
    if (c.kind === "preference") profile.explanationDepth = c.value as ExplanationDepth;
    if (c.kind === "cash_need" && c.amountUsd) profile.monthlyNeedUsd = c.amountUsd;
  }
  return upsertUserMemory(owner, {
    profile,
    constraints: [...byId.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50),
  });
}

export function profileForWealth(ownerOrMemory: string | UserMemory): Partial<WealthProfile> {
  const memory = typeof ownerOrMemory === "string" ? getUserMemory(ownerOrMemory) : ownerOrMemory;
  return {
    riskTolerance: memory.profile.riskTolerance,
    horizon: memory.profile.horizon,
    explanationDepth: memory.profile.explanationDepth,
    monthlyNeedUsd: memory.profile.monthlyNeedUsd,
  };
}

export function memorySummary(ownerOrMemory: string | UserMemory): string {
  const memory = typeof ownerOrMemory === "string" ? getUserMemory(ownerOrMemory) : ownerOrMemory;
  const profile = memory.profile;
  const constraintLines = memory.constraints.slice(0, 8).map((c) => `- ${c.kind}: ${c.value}`);
  return [
    `risk=${profile.riskTolerance ?? "unknown"}, horizon=${profile.horizon ?? "unknown"}, depth=${profile.explanationDepth ?? "beginner"}, language=${profile.language ?? "en"}, monthlyNeed=$${profile.monthlyNeedUsd ?? 0}`,
    ...constraintLines,
  ].join("\n");
}

function skillVersion(name: string): string {
  const p = path.join(SKILLS_DIR, name, "SKILL.md");
  if (!fs.existsSync(p)) return "unknown";
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12);
}

export function getSkillTelemetry(skill: string): SkillTelemetry {
  const existing = readStore().skills[skill];
  if (existing) return { ...existing, version: skillVersion(skill) };
  return {
    skill, version: skillVersion(skill), proposals: 0, approvals: 0, vetoes: 0,
    executions: 0, breaches: 0, wins: 0, losses: 0, slippageSavedBps: 0, updatedAt: Date.now(),
  };
}

export function recordSkillOutcome(
  skill: string,
  outcome: Partial<Pick<SkillTelemetry, "proposals" | "approvals" | "vetoes" | "executions" | "breaches" | "wins" | "losses" | "slippageSavedBps">>,
): SkillTelemetry {
  const store = readStore();
  const current = getSkillTelemetry(skill);
  const next: SkillTelemetry = {
    ...current,
    proposals: current.proposals + (outcome.proposals ?? 0),
    approvals: current.approvals + (outcome.approvals ?? 0),
    vetoes: current.vetoes + (outcome.vetoes ?? 0),
    executions: current.executions + (outcome.executions ?? 0),
    breaches: current.breaches + (outcome.breaches ?? 0),
    wins: current.wins + (outcome.wins ?? 0),
    losses: current.losses + (outcome.losses ?? 0),
    slippageSavedBps: current.slippageSavedBps + (outcome.slippageSavedBps ?? 0),
    updatedAt: Date.now(),
  };
  store.skills[skill] = next;
  writeStore(store);
  return next;
}

export function listProceduralMemory(): SkillTelemetry[] {
  if (!fs.existsSync(SKILLS_DIR)) return [];
  return fs.readdirSync(SKILLS_DIR)
    .filter((name) => fs.existsSync(path.join(SKILLS_DIR, name, "SKILL.md")))
    .map((name) => getSkillTelemetry(name));
}
