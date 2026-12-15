import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export type Receipt = {
  id: string;
  signature: string;
  kind: string;
  summary: string;
  amountUsd?: number | null;
  tier?: "mint" | "amber" | "coral" | null;
  cluster: "devnet" | "mainnet-beta" | "localnet";
  explorerUrl: string;
  createdAt: number;
  decisionHash?: string | null;
  bundlePath?: string | null;
  equityHash?: string | null;
};

export type StoredRules = {
  dailyLossBps: number;
  maxPositionBps: number;
  cooldownSecs: number;
  allowedPrograms: string[];
};

export type OwnerState = {
  owner: string;
  rules?: StoredRules;
  paused?: boolean;
  lastTier?: "mint" | "amber" | "coral";
  receipts: Receipt[];
  createdAt: number;
  updatedAt: number;
};

type StoreShape = {
  version: 1;
  owners: Record<string, OwnerState>;
  links: Record<string, string>;
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STATE_PATH = process.env.GRIPMINT_STATE_PATH || path.join(REPO_ROOT, ".gripmint-state.json");

function emptyStore(): StoreShape {
  return { version: 1, owners: {}, links: {} };
}

function readStore(): StoreShape {
  try {
    if (!fs.existsSync(STATE_PATH)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    if (!parsed || parsed.version !== 1) return emptyStore();
    return { version: 1, owners: parsed.owners || {}, links: parsed.links || {} };
  } catch {
    return emptyStore();
  }
}

function writeStore(store: StoreShape) {
  const dir = path.dirname(STATE_PATH);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${STATE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, STATE_PATH);
}

export function statePath() {
  return STATE_PATH;
}

export function getOwnerState(owner: string): OwnerState {
  const store = readStore();
  const now = Date.now();
  return store.owners[owner] || { owner, receipts: [], createdAt: now, updatedAt: now };
}

export function upsertOwner(owner: string, patch: Partial<OwnerState>): OwnerState {
  const store = readStore();
  const now = Date.now();
  const existing = store.owners[owner] || { owner, receipts: [], createdAt: now, updatedAt: now };
  const next: OwnerState = { ...existing, ...patch, owner, receipts: patch.receipts ?? existing.receipts, updatedAt: now };
  store.owners[owner] = next;
  writeStore(store);
  return next;
}

export function setRules(owner: string, rules: StoredRules): OwnerState {
  return upsertOwner(owner, { rules });
}

export function setPausedMirror(owner: string, paused: boolean): OwnerState {
  return upsertOwner(owner, { paused });
}

export function setLastTier(owner: string, tier: OwnerState["lastTier"]): void {
  if (!owner) return;
  upsertOwner(owner, { lastTier: tier });
}

export function explorerTxUrl(cluster: string, signature: string): string {
  const base = `https://explorer.solana.com/tx/${signature}`;
  return cluster === "mainnet-beta" ? base : `${base}?cluster=${cluster}`;
}

export function explorerAccountUrl(cluster: string, address: string): string {
  const base = `https://explorer.solana.com/address/${address}`;
  return cluster === "mainnet-beta" ? base : `${base}?cluster=${cluster}`;
}

export function addReceipt(owner: string, input: {
  signature: string;
  kind: string;
  summary: string;
  amountUsd?: number | null;
  tier?: Receipt["tier"];
  cluster?: string;
  decisionHash?: string | null;
  bundlePath?: string | null;
  equityHash?: string | null;
}): Receipt {
  const cluster = (input.cluster || process.env.SOLANA_CLUSTER || "devnet") as Receipt["cluster"];
  const receipt: Receipt = {
    id: crypto.randomUUID(),
    signature: input.signature,
    kind: input.kind,
    summary: input.summary,
    amountUsd: input.amountUsd ?? null,
    tier: input.tier ?? null,
    cluster,
    explorerUrl: explorerTxUrl(cluster, input.signature),
    createdAt: Date.now(),
    decisionHash: input.decisionHash ?? null,
    bundlePath: input.bundlePath ?? null,
    equityHash: input.equityHash ?? null,
  };
  const existing = getOwnerState(owner);
  upsertOwner(owner, { receipts: [receipt, ...existing.receipts].slice(0, 200) });
  return receipt;
}

export function listReceipts(owner: string, limit = 20): Receipt[] {
  return getOwnerState(owner).receipts.slice(0, Math.max(1, Math.min(limit, 200)));
}

export function linkChannel(channelId: string, owner: string): void {
  const store = readStore();
  store.links[channelId] = owner;
  writeStore(store);
}

export function getChannelOwner(channelId: string): string | null {
  return readStore().links[channelId] || null;
}
