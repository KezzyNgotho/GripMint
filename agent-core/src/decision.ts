import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const DECISION_VERSION = 1;
export const POLICY_VERSION = "gripmint-policy-v1";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const DECISION_HASH_RE = /^[0-9a-f]{64}$/;

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "string" || t === "boolean") return JSON.stringify(value);
  if (t === "number") {
    if (!Number.isFinite(value as number)) throw new Error("canonicalJson: non-finite number");
    return JSON.stringify(value);
  }
  if (t === "bigint") throw new Error("canonicalJson: bigint must be normalized to number/string");
  if (t === "undefined") throw new Error("canonicalJson: undefined is not allowed");
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
  }
  throw new Error(`canonicalJson: unsupported type ${t}`);
}

export function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function hashRules(rules: unknown): string {
  return sha256Hex(canonicalJson(rules));
}

export type OracleSnapshot = {
  symbol: string;
  price: number;
  confidence: number;
  publishTime?: number | null;
  slot?: number | null;
  source?: string;
};

export type DecisionBundle = {
  version: 1;
  createdAt: string;
  cluster: string;
  owner: string | null;
  skill: string;
  skillVersion: string;
  policyVersion: string;
  rulesHash: string;
  oracle: OracleSnapshot | null;
  equityHash: string | null;
  quantInputs: unknown;
  quantResult: unknown;
  quantVerdict?: unknown;
  critic: unknown;
  proposal: unknown;
  memory: unknown;
};

export type DecisionRecord = DecisionBundle & { decisionHash: string };

export function computeDecisionHash(bundle: DecisionBundle): string {
  return sha256Hex(canonicalJson(bundle));
}

export function sealDecision(bundle: DecisionBundle): DecisionRecord {
  return { ...bundle, decisionHash: computeDecisionHash(bundle) };
}

export function verifyDecisionRecord(record: DecisionRecord): boolean {
  if (!record || record.version !== DECISION_VERSION) return false;
  if (typeof record.decisionHash !== "string" || !DECISION_HASH_RE.test(record.decisionHash)) return false;
  const { decisionHash, ...bundle } = record;
  return computeDecisionHash(bundle as DecisionBundle) === decisionHash;
}

export function decisionsDir(): string {
  return process.env.GRIPMINT_DECISIONS_DIR || path.join(REPO_ROOT, ".gripmint-decisions");
}

export function persistDecision(record: DecisionRecord): { path: string; hash: string } {
  if (!verifyDecisionRecord(record)) throw new Error("refusing to persist a decision with an invalid hash");
  const dir = decisionsDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${record.decisionHash}.json`);
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return { path: file, hash: record.decisionHash };
}

export function readDecision(hash: string): DecisionRecord | null {
  if (!DECISION_HASH_RE.test(hash)) return null;
  const file = path.join(decisionsDir(), `${hash}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as DecisionRecord;
    return verifyDecisionRecord(record) ? record : null;
  } catch {
    return null;
  }
}

export function listDecisionHashes(limit = 50): string[] {
  const dir = decisionsDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => DECISION_HASH_RE.test(f.replace(/\.json$/, "")))
    .map((f) => f.replace(/\.json$/, ""))
    .slice(0, Math.max(1, Math.min(limit, 500)));
}

export function memoText(hash: string): string {
  if (!DECISION_HASH_RE.test(hash)) throw new Error("invalid decision hash");
  return `gripmint:decision:${hash}`;
}

export function memoIx(hash: string) {
  return {
    programAddress: MEMO_PROGRAM_ID as any,
    accounts: [] as any[],
    data: new TextEncoder().encode(memoText(hash)),
  };
}

export function isDecisionHash(value: unknown): value is string {
  return typeof value === "string" && DECISION_HASH_RE.test(value);
}
