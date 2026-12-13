import { AccountRole, Address } from "@solana/kit";
import { config } from "./config.js";
import { PROGRAM_ID, SYSTEM_PROGRAM, deriveVault, deriveVaultAuthority, encStrategyAction, encVaultRules, ix } from "./vault.js";
import { buildAndSignBase64, buildUnsignedBase64, rpcCall } from "./tx.js";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

export async function vaultStatus(owner: string) {
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuth] = await deriveVaultAuthority(vault);
  const res: any = await rpcCall("getAccountInfo", [vault, { encoding: "base64", commitment: "confirmed" }]);
  const value = res?.result?.value;
  if (!value) return { ok: true, exists: false, owner, vault, vaultAuthority: vaultAuth };
  const data = value.data?.[0];
  return { ok: true, exists: true, owner, vault, vaultAuthority: vaultAuth, dataBase64: data, lamports: value.lamports, ownerProgram: value.owner };
}

function rulesFromBody(b: any) {
  return {
    dailyLossBps: Number(b.dailyLossBps ?? 300),
    maxPositionBps: Number(b.maxPositionBps ?? 2500),
    cooldownSecs: BigInt(b.cooldownSecs ?? 60),
    allowedPrograms: (b.allowedPrograms ?? [SYSTEM_PROGRAM]) as string[],
  };
}

export async function buildInitializeVaultTx(b: any) {
  const owner = b.owner as string;
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuthority] = await deriveVaultAuthority(vault);
  const rules = rulesFromBody(b);
  const data = ix.initializeVault(rules);
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.WRITABLE_SIGNER },
    { address: vault as Address, role: AccountRole.WRITABLE },
    { address: vaultAuthority as Address, role: AccountRole.READONLY },
    { address: SYSTEM_PROGRAM as Address, role: AccountRole.READONLY },
  ], data };
  if (b.sign) return { ok: true, kind: "initialize_vault", vault, vaultAuthority, ...(await buildAndSignBase64([instruction], "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "initialize_vault", vault, vaultAuthority, ...(await buildUnsignedBase64([instruction], owner, b.rpcUrl || config.rpcUrl)) };
}

export async function buildDelegateSessionTx(b: any) {
  const owner = b.owner as string;
  const [vault] = await deriveVault(owner as Address);
  const data = ix.delegateSession(b.sessionKey, BigInt(b.expiresAt ?? 0), Boolean(b.canRebalance ?? true));
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.READONLY_SIGNER },
    { address: vault as Address, role: AccountRole.WRITABLE },
  ], data };
  if (b.sign) return { ok: true, kind: "delegate_session", vault, ...(await buildAndSignBase64([instruction], "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "delegate_session", vault, ...(await buildUnsignedBase64([instruction], owner, b.rpcUrl || config.rpcUrl)) };
}

export async function buildExecuteStrategyTx(b: any) {
  const owner = b.owner as string;
  const [vault] = await deriveVault(owner as Address);
  const session = b.sessionKey as string;
  const action = { targetProgram: b.targetProgram || SYSTEM_PROGRAM, amount: BigInt(b.amount ?? 0), currentEquity: BigInt(b.currentEquity ?? 0), expectedOutAmount: BigInt(b.expectedOutAmount ?? 0) };
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: session as Address, role: AccountRole.READONLY_SIGNER },
    { address: vault as Address, role: AccountRole.WRITABLE },
  ], data: ix.executeStrategy(action) };
  if (b.sign) return { ok: true, kind: "execute_strategy", vault, ...(await buildAndSignBase64([instruction], "session", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "execute_strategy", vault, ...(await buildUnsignedBase64([instruction], session, b.rpcUrl || config.rpcUrl)) };
}

export async function buildExecuteTransferTx(b: any) {
  const owner = b.owner as string;
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuthority] = await deriveVaultAuthority(vault);
  const session = b.sessionKey as string;
  const targetProgram = b.targetProgram || SYSTEM_PROGRAM;
  const amount = BigInt(b.amount ?? 0);
  const mint = b.mint as string;
  const vaultTokenAccount = b.vaultTokenAccount as string;
  const destinationTokenAccount = b.destinationTokenAccount as string;
  const tokenProgram = (b.tokenProgram || TOKEN_PROGRAM) as string;
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: session as Address, role: AccountRole.READONLY_SIGNER },
    { address: vault as Address, role: AccountRole.WRITABLE },
    { address: vaultAuthority as Address, role: AccountRole.READONLY },
    { address: mint as Address, role: AccountRole.READONLY },
    { address: vaultTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: destinationTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: tokenProgram as Address, role: AccountRole.READONLY },
  ], data: ix.executeTransfer(targetProgram, amount) };
  if (b.sign) return { ok: true, kind: "execute_transfer", vault, vaultAuthority, ...(await buildAndSignBase64([instruction], "session", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "execute_transfer", vault, vaultAuthority, ...(await buildUnsignedBase64([instruction], session, b.rpcUrl || config.rpcUrl)) };
}

export async function buildDepositTx(b: any) {
  const owner = b.owner as string;
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuthority] = await deriveVaultAuthority(vault);
  const mint = b.mint as string;
  const ownerTokenAccount = b.ownerTokenAccount as string;
  const vaultTokenAccount = b.vaultTokenAccount as string;
  const tokenProgram = (b.tokenProgram || TOKEN_PROGRAM) as string;
  const amount = BigInt(b.amount ?? 0);
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.WRITABLE_SIGNER },
    { address: vault as Address, role: AccountRole.READONLY },
    { address: vaultAuthority as Address, role: AccountRole.READONLY },
    { address: mint as Address, role: AccountRole.READONLY },
    { address: ownerTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: vaultTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: tokenProgram as Address, role: AccountRole.READONLY },
  ], data: ix.deposit(amount) };
  if (b.sign) return { ok: true, kind: "deposit", vault, vaultAuthority, ...(await buildAndSignBase64([instruction], "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "deposit", vault, vaultAuthority, ...(await buildUnsignedBase64([instruction], owner, b.rpcUrl || config.rpcUrl)) };
}

