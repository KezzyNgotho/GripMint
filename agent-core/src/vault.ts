import crypto from "node:crypto";
import fs from "node:fs";
import { Address, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, getUtf8Encoder } from "@solana/kit";
import { config } from "./config.js";
import { loadKeypairBytes, getKeypairSignerFromPath } from "./signer.js";

// Minimal Anchor-compatible helpers (no @coral-xyz/anchor dependency needed for this MVP).
const te = new TextEncoder();
function sha256(s: string) { return crypto.createHash("sha256").update(s).digest(); }
function sighash(ix: string) { return sha256("global:" + ix).subarray(0, 8); }
function disc(name: string) { return sha256("account:" + name).subarray(0, 8); }

function encU8(n: number) { return Buffer.from([n & 0xff]); }
function encU16(n: number) { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }
function encU64(n: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; }
function encI64(n: bigint) { const b = Buffer.alloc(8); b.writeBigInt64LE(n); return b; }
function encBool(v: boolean) { return Buffer.from([v ? 1 : 0]); }
function encPubkey(addr: string) { return Buffer.from(getAddressEncoder().encode(addr as Address)); }
function encVecPubkeys(addrs: string[]) { return Buffer.concat([u32(addrs.length), ...addrs.map(encPubkey)]); }
function u32(n: number) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function encString(s: string) { const bytes = Buffer.from(s, "utf8"); return Buffer.concat([u32(bytes.length), bytes]); }
function encVec<T>(items: T[], enc: (t:T)=>Buffer) { return Buffer.concat([u32(items.length), ...items.map(enc)]); }

export type VaultRules = { dailyLossBps: number; maxPositionBps: number; cooldownSecs: bigint; allowedPrograms: string[] };
export function encVaultRules(r: VaultRules) {
  return Buffer.concat([encU16(r.dailyLossBps), encU16(r.maxPositionBps), encI64(r.cooldownSecs), encVec(r.allowedPrograms, (a)=>encPubkey(a))]);
}
export function encStrategyAction(a: { targetProgram: string; amount: bigint; currentEquity: bigint; expectedOutAmount: bigint }) {
  return Buffer.concat([encPubkey(a.targetProgram), encU64(a.amount), encU64(a.currentEquity), encU64(a.expectedOutAmount)]);
}
export function encVaultAssetConfig(c: { usdcMint: string; wsolMint: string; usdcAccount: string; wsolAccount: string; solFeedId: Uint8Array | number[]; maxOracleAgeSec: number; maxConfBps: number }) {
  const feed = Buffer.from(c.solFeedId as any);
  if (feed.length !== 32) throw new Error("solFeedId must be 32 bytes");
  return Buffer.concat([encPubkey(c.usdcMint), encPubkey(c.wsolMint), encPubkey(c.usdcAccount), encPubkey(c.wsolAccount), feed, u32(c.maxOracleAgeSec), encU16(c.maxConfBps)]);
}
export function encStrategyParamsV2(p: { targetProgram: string; amountIn: bigint; decisionHash: string; asset?: "usdc" | "wsol"; executeViaCpi?: boolean; ixData?: Uint8Array | number[] }) {
  const hash = Buffer.from(p.decisionHash, "hex");
  if (hash.length !== 32) throw new Error("decisionHash must be 32 bytes");
  const ixData = Buffer.from(p.ixData ?? []);
  if (ixData.length > 1024) throw new Error("ixData exceeds 1024 bytes");
  return Buffer.concat([encPubkey(p.targetProgram), encU64(p.amountIn), hash, encU8(p.asset === "wsol" ? 1 : 0), encBool(Boolean(p.executeViaCpi)), u32(ixData.length), ixData]);
}

export const PROGRAM_ID = config.programId as Address;
export const SYSTEM_PROGRAM = "11111111111111111111111111111111" as Address;

export async function deriveVault(owner: Address) {
  return getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds: [getUtf8Encoder().encode("vault"), getAddressEncoder().encode(owner)] });
}
export async function deriveVaultAuthority(vault: Address) {
  return getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds: [getUtf8Encoder().encode("vault-auth"), getAddressEncoder().encode(vault)] });
}
export async function deriveVaultAssets(vault: Address) {
  return getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds: [getUtf8Encoder().encode("vault-assets"), getAddressEncoder().encode(vault)] });
}

export async function loadSessionSigner() {
  if (!config.sessionKeypairPath) return null;
  try { return await getKeypairSignerFromPath(config.sessionKeypairPath); } catch { return null; }
}
export async function loadOwnerSigner() {
  if (!config.ownerKeypairPath) return null;
  try { return await getKeypairSignerFromPath(config.ownerKeypairPath); } catch { return null; }
}
export function hasSessionSigner() { return !!loadKeypairBytes(config.sessionKeypairPath); }
export function hasOwnerSigner() { return !!loadKeypairBytes(config.ownerKeypairPath); }

export const ix = {
  initializeVault(rules: VaultRules) { return Buffer.concat([sighash("initialize_vault"), encVaultRules(rules)]); },
  setRules(rules: VaultRules) { return Buffer.concat([sighash("set_rules"), encVaultRules(rules)]); },
  setPaused(paused: boolean) { return Buffer.concat([sighash("set_paused"), encBool(paused)]); },
  delegateSession(sessionKey: string, expiresAt: bigint, canRebalance: boolean) { return Buffer.concat([sighash("delegate_session"), encPubkey(sessionKey), encI64(expiresAt), encBool(canRebalance)]); },
  deposit(amount: bigint) { return Buffer.concat([sighash("deposit"), encU64(amount)]); },
  executeStrategy(a: { targetProgram: string; amount: bigint; currentEquity: bigint; expectedOutAmount: bigint }) { return Buffer.concat([sighash("execute_strategy"), encStrategyAction(a)]); },
  setAssets(c: { usdcMint: string; wsolMint: string; usdcAccount: string; wsolAccount: string; solFeedId: Uint8Array | number[]; maxOracleAgeSec: number; maxConfBps: number }) { return Buffer.concat([sighash("set_assets"), encVaultAssetConfig(c)]); },
  executeStrategyV2(p: { targetProgram: string; amountIn: bigint; decisionHash: string; asset?: "usdc" | "wsol"; executeViaCpi?: boolean; ixData?: Uint8Array | number[] }) { return Buffer.concat([sighash("execute_strategy_v2"), encStrategyParamsV2(p)]); },
  migrateAssets() { return Buffer.concat([sighash("migrate_assets")]); },
  executeTransfer(targetProgram: string, amount: bigint, decisionHash: string) {
    const hash = Buffer.from(decisionHash, "hex");
    if (hash.length !== 32) throw new Error("decisionHash must be 32 bytes");
    return Buffer.concat([sighash("execute_transfer"), encPubkey(targetProgram), encU64(amount), hash]);
  },
  withdrawOwner(amount: bigint) { return Buffer.concat([sighash("withdraw_owner"), encU64(amount)]); },
};

export async function decodeVaultAccount(dataBase64: string) {
  const { getAddressDecoder } = await import("@solana/kit");
  const raw = Buffer.from(dataBase64, "base64");
  const d = raw.subarray(8);
  let o = 0;
  const decAddr = () => { const v = getAddressDecoder().decode(d.subarray(o,o+32)); o+=32; return String(v); };
  const u16=()=>{const v=d.readUInt16LE(o);o+=2;return v;};
  const i64=()=>{const v=d.readBigInt64LE(o);o+=8;return v.toString();};
  const u64=()=>{const v=d.readBigUInt64LE(o);o+=8;return v.toString();};
  const bool=()=>{const v=d[o]===1;o+=1;return v;};
  const u8v=()=>{const v=d[o];o+=1;return v;};
  const owner=decAddr(); const sessionKey=decAddr(); const sessionExpiresAt=i64(); const sessionActive=bool(); const sessionCanRebalance=bool();
  const dailyLossBps=u16(); const maxPositionBps=u16(); const cooldownSecs=i64(); const lastActionTs=i64(); const dayStartTs=i64(); const dayStartEquity=u64();
  const paused=bool(); const bump=u8v(); const authBump=u8v();
  const len=d.readUInt32LE(o); o+=4; const allowedPrograms=[] as string[]; for(let i=0;i<len;i++) allowedPrograms.push(decAddr());
  return { owner, sessionKey, sessionExpiresAt, sessionActive, sessionCanRebalance, dailyLossBps, maxPositionBps, cooldownSecs, lastActionTs, dayStartTs, dayStartEquity, paused, bump, authBump, allowedPrograms };
}

export function decodeVaultAssetsAccount(dataBase64: string) {
  const raw = Buffer.from(dataBase64, "base64");
  const d = raw.subarray(8);
  let o = 0;
  const decAddr = () => { const v = getAddressDecoder().decode(d.subarray(o, o + 32)); o += 32; return String(v); };
  const bytes32 = () => { const v = d.subarray(o, o + 32); o += 32; return Buffer.from(v).toString("hex"); };
  const u32v = () => { const v = d.readUInt32LE(o); o += 4; return v; };
  const u16v = () => { const v = d.readUInt16LE(o); o += 2; return v; };
  const u8v = () => d[o++];
  return {
    vault: decAddr(), usdcMint: decAddr(), wsolMint: decAddr(), usdcAccount: decAddr(), wsolAccount: decAddr(),
    solFeedId: bytes32(), maxOracleAgeSec: u32v(), maxConfBps: u16v(), lastDecisionHash: bytes32(),
    dayStartTs: (() => { const v = d.readBigInt64LE(o); o += 8; return v.toString(); })(),
    dayStartEquityE6: (() => { const v = d.readBigUInt64LE(o); o += 8; return v.toString(); })(),
    bump: u8v(),
    lastDecisionPending: u8v() === 1,
  };
}
