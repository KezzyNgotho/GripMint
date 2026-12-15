import idl from "../idl.json" with { type: "json" };
import {
  AccountRole,
  type Address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  getUtf8Encoder,
} from "@solana/kit";

export const GRIPMINT_IDL = idl as any;
export const GRIPMINT_PROGRAM_ID = GRIPMINT_IDL.address as Address;
export const SYSTEM_PROGRAM = "11111111111111111111111111111111" as Address;
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as Address;
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as Address;
export const VAULT_SEED = "vault";
export const VAULT_AUTH_SEED = "vault-auth";

export type VaultRules = {
  dailyLossBps: number;
  maxPositionBps: number;
  cooldownSecs: bigint | number;
  allowedPrograms: Address[];
};

export type StrategyAction = {
  targetProgram: Address;
  amount: bigint | number;
  currentEquity: bigint | number;
  expectedOutAmount: bigint | number;
};

export type VaultAssetConfig = {
  usdcMint: Address;
  wsolMint: Address;
  usdcAccount: Address;
  wsolAccount: Address;
  solFeedId: Uint8Array | number[];
  maxOracleAgeSec: number;
  maxConfBps: number;
};

export type StrategyAsset = "usdc" | "wsol";

export type StrategyParamsV2 = {
  targetProgram: Address;
  amountIn: bigint | number;
  decisionHash: Uint8Array | number[];
  asset?: StrategyAsset;
  executeViaCpi?: boolean;
  ixData?: Uint8Array | number[];
};

export type VaultAssetsAccount = {
  vault: Address;
  usdcMint: Address;
  wsolMint: Address;
  usdcAccount: Address;
  wsolAccount: Address;
  solFeedId: Uint8Array;
  maxOracleAgeSec: number;
  maxConfBps: number;
  lastDecisionHash: Uint8Array;
  dayStartTs: bigint;
  dayStartEquityE6: bigint;
  bump: number;
  lastDecisionPending: boolean;
};

export type VaultAccount = {
  owner: Address;
  sessionKey: Address;
  sessionExpiresAt: bigint;
  sessionActive: boolean;
  sessionCanRebalance: boolean;
  dailyLossBps: number;
  maxPositionBps: number;
  cooldownSecs: bigint;
  lastActionTs: bigint;
  dayStartTs: bigint;
  dayStartEquity: bigint;
  paused: boolean;
  bump: number;
  authBump: number;
  allowedPrograms: Address[];
};

export type ProgramInstruction = {
  programAddress: Address;
  accounts: { address: Address; role: AccountRole }[];
  data: Uint8Array;
};

const addressEncoder = getAddressEncoder();
const addressDecoder = getAddressDecoder();
const utf8 = getUtf8Encoder();

const discriminators: Record<string, Uint8Array> = Object.fromEntries(
  (GRIPMINT_IDL.instructions || []).map((ix: any) => [ix.name, Uint8Array.from(ix.discriminator)]),
);

function disc(name: string): Uint8Array {
  const d = discriminators[name];
  if (!d) throw new Error(`Unknown instruction: ${name}`);
  return d;
}

function u8(n: number) { return Uint8Array.of(n & 0xff); }
function u16(n: number) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; }
function u32(n: number) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; }
function u64(n: bigint | number) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; }
function i64(n: bigint | number) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(n), true); return b; }
function bool(v: boolean) { return u8(v ? 1 : 0); }
function pubkey(addr: Address) { return Uint8Array.from(addressEncoder.encode(addr)); }
function vecPubkeys(addrs: Address[]) { return concat([u32(addrs.length), ...addrs.map(pubkey)]); }

export function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function encVaultRules(r: VaultRules): Uint8Array {
  return concat([u16(r.dailyLossBps), u16(r.maxPositionBps), i64(r.cooldownSecs), vecPubkeys(r.allowedPrograms)]);
}

export function encStrategyAction(a: StrategyAction): Uint8Array {
  return concat([pubkey(a.targetProgram), u64(a.amount), u64(a.currentEquity), u64(a.expectedOutAmount)]);
}

function bytes32(v: Uint8Array | number[]): Uint8Array {
  const out = v instanceof Uint8Array ? v : Uint8Array.from(v);
  if (out.length !== 32) throw new Error(`expected 32 bytes, got ${out.length}`);
  return out;
}

export function encVaultAssetConfig(c: VaultAssetConfig): Uint8Array {
  return concat([
    pubkey(c.usdcMint), pubkey(c.wsolMint), pubkey(c.usdcAccount), pubkey(c.wsolAccount),
    bytes32(c.solFeedId), u32(c.maxOracleAgeSec), u16(c.maxConfBps),
  ]);
}

function vecBytes(v: Uint8Array | number[]): Uint8Array {
  const bytes = v instanceof Uint8Array ? v : Uint8Array.from(v);
  return concat([u32(bytes.length), bytes]);
}

export function encStrategyParamsV2(p: StrategyParamsV2): Uint8Array {
  return concat([
    pubkey(p.targetProgram),
    u64(p.amountIn),
    bytes32(p.decisionHash),
    u8(p.asset === "wsol" ? 1 : 0),
    bool(Boolean(p.executeViaCpi)),
    vecBytes(p.ixData ?? []),
  ]);
}

function ix(name: string, data: Uint8Array, accounts: { address: Address; role: AccountRole }[]): ProgramInstruction {
  return { programAddress: GRIPMINT_PROGRAM_ID, accounts, data: concat([disc(name), data]) };
}

export async function deriveVault(owner: Address) {
  return getProgramDerivedAddress({ programAddress: GRIPMINT_PROGRAM_ID, seeds: [utf8.encode(VAULT_SEED), addressEncoder.encode(owner)] });
}

export async function deriveVaultAuthority(vault: Address) {
  return getProgramDerivedAddress({ programAddress: GRIPMINT_PROGRAM_ID, seeds: [utf8.encode(VAULT_AUTH_SEED), addressEncoder.encode(vault)] });
}

export async function deriveVaultAssets(vault: Address) {
  return getProgramDerivedAddress({ programAddress: GRIPMINT_PROGRAM_ID, seeds: [utf8.encode("vault-assets"), addressEncoder.encode(vault)] });
}

const W = AccountRole.WRITABLE;
const R = AccountRole.READONLY;
const WS = AccountRole.WRITABLE_SIGNER;
const RS = AccountRole.READONLY_SIGNER;

export function initializeVaultIx(args: {
  owner: Address;
  vault: Address;
  vaultAuthority: Address;
  rules: VaultRules;
  systemProgram?: Address;
}): ProgramInstruction {
  return ix("initialize_vault", encVaultRules(args.rules), [
    { address: args.owner, role: WS },
    { address: args.vault, role: W },
    { address: args.vaultAuthority, role: R },
    { address: args.systemProgram ?? SYSTEM_PROGRAM, role: R },
  ]);
}

export function setRulesIx(args: { owner: Address; vault: Address; rules: VaultRules }): ProgramInstruction {
  return ix("set_rules", encVaultRules(args.rules), [
    { address: args.owner, role: RS },
    { address: args.vault, role: W },
  ]);
}

export function setPausedIx(args: { owner: Address; vault: Address; paused: boolean }): ProgramInstruction {
  return ix("set_paused", bool(args.paused), [
    { address: args.owner, role: RS },
    { address: args.vault, role: W },
  ]);
}

export function delegateSessionIx(args: { owner: Address; vault: Address; sessionKey: Address; expiresAt: bigint | number; canRebalance: boolean }): ProgramInstruction {
  return ix("delegate_session", concat([pubkey(args.sessionKey), i64(args.expiresAt), bool(args.canRebalance)]), [
    { address: args.owner, role: RS },
    { address: args.vault, role: W },
  ]);
}

export function depositIx(args: {
  owner: Address;
  vault: Address;
  vaultAuthority: Address;
  mint: Address;
  ownerTokenAccount: Address;
  vaultTokenAccount: Address;
  tokenProgram?: Address;
  amount: bigint | number;
}): ProgramInstruction {
  return ix("deposit", u64(args.amount), [
    { address: args.owner, role: WS },
    { address: args.vault, role: R },
    { address: args.vaultAuthority, role: R },
    { address: args.mint, role: R },
    { address: args.ownerTokenAccount, role: W },
    { address: args.vaultTokenAccount, role: W },
    { address: args.tokenProgram ?? TOKEN_PROGRAM, role: R },
  ]);
}

export function executeStrategyIx(args: { session: Address; vault: Address; action: StrategyAction }): ProgramInstruction {
  return ix("execute_strategy", encStrategyAction(args.action), [
    { address: args.session, role: RS },
    { address: args.vault, role: W },
  ]);
}

export function setAssetsIx(args: {
  owner: Address;
  vault: Address;
  vaultAssets: Address;
  config: VaultAssetConfig;
  systemProgram?: Address;
}): ProgramInstruction {
  return ix("set_assets", encVaultAssetConfig(args.config), [
    { address: args.owner, role: WS },
    { address: args.vault, role: R },
    { address: args.vaultAssets, role: W },
    { address: args.systemProgram ?? SYSTEM_PROGRAM, role: R },
  ]);
}

export function executeStrategyV2Ix(args: {
  session: Address;
  vault: Address;
  vaultAuthority: Address;
  vaultAssets: Address;
  usdcMint: Address;
  wsolMint: Address;
  vaultUsdc: Address;
  vaultWsol: Address;
  priceUpdate: Address;
  params: StrategyParamsV2;
  remainingAccounts?: { address: Address; role: AccountRole }[];
}): ProgramInstruction {
  const remaining = [...(args.remainingAccounts ?? [])];
  if (args.params.executeViaCpi) {
    remaining.push({ address: args.params.targetProgram, role: R });
  }
  return ix("execute_strategy_v2", encStrategyParamsV2(args.params), [
    { address: args.session, role: RS },
    { address: args.vault, role: W },
    { address: args.vaultAuthority, role: R },
    { address: args.vaultAssets, role: W },
    { address: args.usdcMint, role: R },
    { address: args.wsolMint, role: R },
    { address: args.vaultUsdc, role: W },
    { address: args.vaultWsol, role: W },
    { address: args.priceUpdate, role: R },
    ...remaining,
  ]);
}

export function executeTransferIx(args: {
  session: Address;
  vault: Address;
  vaultAuthority: Address;
  vaultAssets: Address;
  mint: Address;
  vaultTokenAccount: Address;
  destinationTokenAccount: Address;
  tokenProgram?: Address;
  targetProgram: Address;
  amount: bigint | number;
  decisionHash: Uint8Array | number[];
}): ProgramInstruction {
  return ix("execute_transfer", concat([
    pubkey(args.targetProgram),
    u64(args.amount),
    bytes32(args.decisionHash),
  ]), [
    { address: args.session, role: RS },
    { address: args.vault, role: W },
    { address: args.vaultAuthority, role: R },
    { address: args.vaultAssets, role: W },
    { address: args.mint, role: R },
    { address: args.vaultTokenAccount, role: W },
    { address: args.destinationTokenAccount, role: W },
    { address: args.tokenProgram ?? TOKEN_PROGRAM, role: R },
  ]);
}

export function migrateAssetsIx(args: {
  owner: Address;
  vault: Address;
  vaultAssets: Address;
  systemProgram?: Address;
}): ProgramInstruction {
  return ix("migrate_assets", new Uint8Array(), [
    { address: args.owner, role: WS },
    { address: args.vault, role: R },
    { address: args.vaultAssets, role: W },
    { address: args.systemProgram ?? SYSTEM_PROGRAM, role: R },
  ]);
}

export function withdrawOwnerIx(args: {
  owner: Address;
  vault: Address;
  vaultAuthority: Address;
  mint: Address;
  vaultTokenAccount: Address;
  ownerTokenAccount: Address;
  tokenProgram?: Address;
  amount: bigint | number;
}): ProgramInstruction {
  return ix("withdraw_owner", u64(args.amount), [
    { address: args.owner, role: RS },
    { address: args.vault, role: R },
    { address: args.vaultAuthority, role: R },
    { address: args.mint, role: R },
    { address: args.vaultTokenAccount, role: W },
    { address: args.ownerTokenAccount, role: W },
    { address: args.tokenProgram ?? TOKEN_PROGRAM, role: R },
  ]);
}

export function decodeVaultAccount(data: Uint8Array): VaultAccount {
  const d = data.subarray(8);
  let o = 0;
  const addr = () => { const v = addressDecoder.decode(d.subarray(o, o + 32)); o += 32; return v; };
  const n16 = () => { const v = new DataView(d.buffer, d.byteOffset + o, 2).getUint16(0, true); o += 2; return v; };
  const n64 = () => { const v = new DataView(d.buffer, d.byteOffset + o, 8).getBigUint64(0, true); o += 8; return v; };
  const s64 = () => { const v = new DataView(d.buffer, d.byteOffset + o, 8).getBigInt64(0, true); o += 8; return v; };
  const b = () => { const v = d[o] === 1; o += 1; return v; };
  const n8 = () => d[o++];

  const owner = addr();
  const sessionKey = addr();
  const sessionExpiresAt = s64();
  const sessionActive = b();
  const sessionCanRebalance = b();
  const dailyLossBps = n16();
  const maxPositionBps = n16();
  const cooldownSecs = s64();
  const lastActionTs = s64();
  const dayStartTs = s64();
  const dayStartEquity = n64();
  const paused = b();
  const bump = n8();
  const authBump = n8();
  const len = new DataView(d.buffer, d.byteOffset + o, 4).getUint32(0, true); o += 4;
  const allowedPrograms: Address[] = [];
  for (let i = 0; i < len; i++) allowedPrograms.push(addr());

  return {
    owner, sessionKey, sessionExpiresAt, sessionActive, sessionCanRebalance,
    dailyLossBps, maxPositionBps, cooldownSecs, lastActionTs, dayStartTs, dayStartEquity,
    paused, bump, authBump, allowedPrograms,
  };
}

export function decodeVaultAssetsAccount(data: Uint8Array): VaultAssetsAccount {
  const d = data.subarray(8);
  let o = 0;
  const addr = () => { const v = addressDecoder.decode(d.subarray(o, o + 32)); o += 32; return v; };
  const n32 = () => { const v = d.slice(o, o + 32); o += 32; return v; };
  const n16 = () => { const v = new DataView(d.buffer, d.byteOffset + o, 2).getUint16(0, true); o += 2; return v; };
  const n32u = () => { const v = new DataView(d.buffer, d.byteOffset + o, 4).getUint32(0, true); o += 4; return v; };
  const n64 = () => { const v = new DataView(d.buffer, d.byteOffset + o, 8).getBigUint64(0, true); o += 8; return v; };
  const s64 = () => { const v = new DataView(d.buffer, d.byteOffset + o, 8).getBigInt64(0, true); o += 8; return v; };
  const n8 = () => d[o++];
  return {
    vault: addr(), usdcMint: addr(), wsolMint: addr(), usdcAccount: addr(), wsolAccount: addr(),
    solFeedId: n32(), maxOracleAgeSec: n32u(), maxConfBps: n16(), lastDecisionHash: n32(),
    dayStartTs: s64(), dayStartEquityE6: n64(), bump: n8(), lastDecisionPending: n8() === 1,
  };
}

export function getInstructionNames(): string[] {
  return (GRIPMINT_IDL.instructions || []).map((i: any) => i.name);
}

export const instructions = {
  initializeVault: initializeVaultIx,
  setRules: setRulesIx,
  setPaused: setPausedIx,
  delegateSession: delegateSessionIx,
  deposit: depositIx,
  executeStrategy: executeStrategyIx,
  executeStrategyV2: executeStrategyV2Ix,
  executeTransfer: executeTransferIx,
  migrateAssets: migrateAssetsIx,
  withdrawOwner: withdrawOwnerIx,
};
