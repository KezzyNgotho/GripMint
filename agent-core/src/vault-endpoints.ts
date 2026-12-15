import { AccountRole, Address } from "@solana/kit";
import { config } from "./config.js";
import { PROGRAM_ID, SYSTEM_PROGRAM, decodeVaultAccount, decodeVaultAssetsAccount, deriveVault, deriveVaultAssets, deriveVaultAuthority, encStrategyAction, encVaultRules, ix } from "./vault.js";
import { buildAndSignBase64, buildUnsignedBase64, rpcCall } from "./tx.js";
import { getPricePyth } from "./mcp-tools/index.js";
import { isDecisionHash, memoIx } from "./decision.js";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const USDC_MINTS = new Set([USDC_MINT, DEVNET_USDC_MINT]);
const SOL_MINT = "So11111111111111111111111111111111111111112";

export async function vaultEquity(owner: string) {
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuthority] = await deriveVaultAuthority(vault);
  const [vaultAssets] = await deriveVaultAssets(vault);
  let configuredUsdcMint = "";
  try {
    const assetsRes: any = await rpcCall("getAccountInfo", [vaultAssets, { encoding: "base64", commitment: "confirmed" }]);
    const b64 = assetsRes?.result?.value?.data?.[0];
    if (b64) configuredUsdcMint = String((await decodeVaultAssetsAccount(b64)).usdcMint);
  } catch {}
  let solPriceUsd = 0;
  try {
    const p = await getPricePyth("SOL/USD");
    if (p.ok) solPriceUsd = p.data.price;
  } catch {}
  const accounts: any[] = [];
  let totalUsd = 0;
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const res: any = await rpcCall("getTokenAccountsByOwner", [vaultAuthority, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    for (const entry of res?.result?.value || []) {
      const info = entry?.account?.data?.parsed?.info;
      if (!info) continue;
      const mint = String(info.mint);
      const uiAmount = Number(info.tokenAmount?.uiAmountString ?? info.tokenAmount?.uiAmount ?? 0);
      const priceUsd = mint === configuredUsdcMint || USDC_MINTS.has(mint) ? 1 : mint === SOL_MINT ? solPriceUsd : 0;
      const valueUsd = uiAmount * priceUsd;
      totalUsd += valueUsd;
      accounts.push({
        tokenAccount: entry.pubkey,
        mint,
        amount: String(info.tokenAmount?.amount ?? "0"),
        uiAmount,
        decimals: info.tokenAmount?.decimals,
        priceUsd,
        valueUsd: Number(valueUsd.toFixed(2)),
      });
    }
  }
  return { ok: true, owner, vault, vaultAuthority, solPriceUsd, totalUsd: Number(totalUsd.toFixed(2)), accounts };
}

export async function vaultStatus(owner: string) {
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuth] = await deriveVaultAuthority(vault);
  const res: any = await rpcCall("getAccountInfo", [vault, { encoding: "base64", commitment: "confirmed" }]);
  const value = res?.result?.value;
  if (!value) return { ok: true, exists: false, owner, vault, vaultAuthority: vaultAuth };
  const data = value.data?.[0];
  let state: any = null;
  try { state = await decodeVaultAccount(data); } catch { state = null; }
  return { ok: true, exists: true, owner, vault, vaultAuthority: vaultAuth, state, dataBase64: data, lamports: value.lamports, ownerProgram: value.owner };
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
  const ixs: any[] = [instruction];
  if (isDecisionHash(b.decisionHash)) ixs.push(memoIx(b.decisionHash));
  const decisionHash = isDecisionHash(b.decisionHash) ? b.decisionHash : null;
  if (b.sign) return { ok: true, kind: "execute_strategy", vault, decisionHash, ...(await buildAndSignBase64(ixs, "session", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "execute_strategy", vault, decisionHash, ...(await buildUnsignedBase64(ixs, session, b.rpcUrl || config.rpcUrl)) };
}

export async function buildSetAssetsTx(b: any) {
  const owner = b.owner as string;
  if (!owner) return { ok: false, error: "owner required" };
  const [vault] = await deriveVault(owner as Address);
  const [vaultAssets] = await deriveVaultAssets(vault);
  const solFeedId = typeof b.solFeedId === "string"
    ? Buffer.from(b.solFeedId.replace(/^0x/, ""), "hex")
    : Buffer.from(b.solFeedId ?? []);
  const assetConfig = {
    usdcMint: String(b.usdcMint), wsolMint: String(b.wsolMint),
    usdcAccount: String(b.usdcAccount), wsolAccount: String(b.wsolAccount),
    solFeedId, maxOracleAgeSec: Number(b.maxOracleAgeSec ?? 30), maxConfBps: Number(b.maxConfBps ?? 200),
  };
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.WRITABLE_SIGNER },
    { address: vault as Address, role: AccountRole.READONLY },
    { address: vaultAssets as Address, role: AccountRole.WRITABLE },
    { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
  ], data: ix.setAssets(assetConfig) };
  const ixs: any[] = [instruction];
  if (b.sign) return { ok: true, kind: "set_assets", vault, vaultAssets, ...(await buildAndSignBase64(ixs, "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "set_assets", vault, vaultAssets, ...(await buildUnsignedBase64(ixs, owner, b.rpcUrl || config.rpcUrl)) };
}

export async function buildExecuteStrategyV2Tx(b: any) {
  const owner = b.owner as string;
  if (!owner) return { ok: false, error: "owner required" };
  if (!isDecisionHash(b.decisionHash)) return { ok: false, error: "a 32-byte hex decisionHash is required" };
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuthority] = await deriveVaultAuthority(vault);
  const [vaultAssets] = await deriveVaultAssets(vault);
  const session = b.sessionKey as string;
  const executeViaCpi = Boolean(b.executeViaCpi);
  const ixData = b.ixData ? Buffer.from(String(b.ixData).replace(/^0x/, ""), "hex") : Buffer.alloc(0);
  if (executeViaCpi && ixData.length > 1024) return { ok: false, error: "ixData exceeds 1024 bytes" };
  const params = {
    targetProgram: b.targetProgram || SYSTEM_PROGRAM,
    amountIn: BigInt(b.amountIn ?? 0),
    decisionHash: b.decisionHash,
    asset: (b.asset === "wsol" ? "wsol" : "usdc") as "usdc" | "wsol",
    executeViaCpi,
    ixData,
  };
  const cpiAccounts: { address: Address; role: AccountRole }[] = [];
  for (const a of Array.isArray(b.cpiAccounts) ? b.cpiAccounts : []) {
    const address = String(a.address ?? a.pubkey) as Address;
    const isVaultAuthority = address === (vaultAuthority as string);
    const isSigner = !isVaultAuthority && Boolean(a.isSigner);
    const role = isSigner
      ? (a.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER)
      : (a.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY);
    cpiAccounts.push({ address, role });
  }
  if (executeViaCpi && !cpiAccounts.some((a) => a.address === (params.targetProgram as Address))) {
    cpiAccounts.push({ address: params.targetProgram as Address, role: AccountRole.READONLY });
  }
  if (cpiAccounts.length > 32) return { ok: false, error: "cpiAccounts exceeds the 32-account limit" };
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: session as Address, role: AccountRole.READONLY_SIGNER },
    { address: vault as Address, role: AccountRole.WRITABLE },
    { address: vaultAuthority as Address, role: AccountRole.READONLY },
    { address: vaultAssets as Address, role: AccountRole.WRITABLE },
    { address: b.usdcMint as Address, role: AccountRole.READONLY },
    { address: b.wsolMint as Address, role: AccountRole.READONLY },
    { address: b.usdcAccount as Address, role: AccountRole.WRITABLE },
    { address: b.wsolAccount as Address, role: AccountRole.WRITABLE },
    { address: b.priceUpdate as Address, role: AccountRole.READONLY },
    ...cpiAccounts,
  ], data: ix.executeStrategyV2(params) };
  const ixs: any[] = [instruction, memoIx(b.decisionHash)];
  if (b.sign) return { ok: true, kind: "execute_strategy_v2", vault, vaultAuthority, vaultAssets, decisionHash: b.decisionHash, executeViaCpi, ...(await buildAndSignBase64(ixs, "session", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "execute_strategy_v2", vault, vaultAuthority, vaultAssets, decisionHash: b.decisionHash, executeViaCpi, ...(await buildUnsignedBase64(ixs, session, b.rpcUrl || config.rpcUrl)) };
}

export async function buildExecuteTransferTx(b: any) {
  const owner = b.owner as string;
  if (!isDecisionHash(b.decisionHash)) return { ok: false, error: "a 32-byte hex decisionHash is required; run execute_strategy_v2 first" };
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuthority] = await deriveVaultAuthority(vault);
  const [vaultAssets] = await deriveVaultAssets(vault);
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
    { address: vaultAssets as Address, role: AccountRole.WRITABLE },
    { address: mint as Address, role: AccountRole.READONLY },
    { address: vaultTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: destinationTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: tokenProgram as Address, role: AccountRole.READONLY },
  ], data: ix.executeTransfer(targetProgram, amount, b.decisionHash) };
  const ixs: any[] = [instruction, memoIx(b.decisionHash)];
  if (b.sign) return { ok: true, kind: "execute_transfer", vault, vaultAuthority, vaultAssets, decisionHash: b.decisionHash, ...(await buildAndSignBase64(ixs, "session", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "execute_transfer", vault, vaultAuthority, vaultAssets, decisionHash: b.decisionHash, ...(await buildUnsignedBase64(ixs, session, b.rpcUrl || config.rpcUrl)) };
}

export async function buildMigrateAssetsTx(b: any) {
  const owner = b.owner as string;
  if (!owner) return { ok: false, error: "owner required" };
  const [vault] = await deriveVault(owner as Address);
  const [vaultAssets] = await deriveVaultAssets(vault);
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.WRITABLE_SIGNER },
    { address: vault as Address, role: AccountRole.READONLY },
    { address: vaultAssets as Address, role: AccountRole.WRITABLE },
    { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
  ], data: ix.migrateAssets() };
  const ixs: any[] = [instruction];
  if (b.sign) return { ok: true, kind: "migrate_assets", vault, vaultAssets, ...(await buildAndSignBase64(ixs, "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "migrate_assets", vault, vaultAssets, ...(await buildUnsignedBase64(ixs, owner, b.rpcUrl || config.rpcUrl)) };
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


export async function buildSetRulesTx(b: any) {
  const owner = b.owner as string;
  const [vault] = await deriveVault(owner as Address);
  const rules = rulesFromBody(b);
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.READONLY_SIGNER },
    { address: vault as Address, role: AccountRole.WRITABLE },
  ], data: ix.setRules(rules) };
  if (b.sign) return { ok: true, kind: "set_rules", vault, ...(await buildAndSignBase64([instruction], "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "set_rules", vault, ...(await buildUnsignedBase64([instruction], owner, b.rpcUrl || config.rpcUrl)) };
}

export async function buildSetPausedTx(b: any) {
  const owner = b.owner as string;
  const paused = Boolean(b.paused);
  const [vault] = await deriveVault(owner as Address);
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.READONLY_SIGNER },
    { address: vault as Address, role: AccountRole.WRITABLE },
  ], data: ix.setPaused(paused) };
  if (b.sign) return { ok: true, kind: paused ? "pause" : "resume", vault, paused, ...(await buildAndSignBase64([instruction], "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: paused ? "pause" : "resume", vault, paused, ...(await buildUnsignedBase64([instruction], owner, b.rpcUrl || config.rpcUrl)) };
}

export async function buildWithdrawOwnerTx(b: any) {
  const owner = b.owner as string;
  const mint = b.mint as string;
  const vaultTokenAccount = b.vaultTokenAccount as string;
  const ownerTokenAccount = b.ownerTokenAccount as string;
  const tokenProgram = (b.tokenProgram || TOKEN_PROGRAM) as string;
  const amount = BigInt(b.amount ?? 0);
  const [vault] = await deriveVault(owner as Address);
  const [vaultAuthority] = await deriveVaultAuthority(vault);
  const instruction = { programAddress: PROGRAM_ID, accounts: [
    { address: owner as Address, role: AccountRole.READONLY_SIGNER },
    { address: vault as Address, role: AccountRole.READONLY },
    { address: vaultAuthority as Address, role: AccountRole.READONLY },
    { address: mint as Address, role: AccountRole.READONLY },
    { address: vaultTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: ownerTokenAccount as Address, role: AccountRole.WRITABLE },
    { address: tokenProgram as Address, role: AccountRole.READONLY },
  ], data: ix.withdrawOwner(amount) };
  if (b.sign) return { ok: true, kind: "withdraw_owner", vault, vaultAuthority, ...(await buildAndSignBase64([instruction], "owner", b.rpcUrl || config.rpcUrl)) };
  return { ok: true, kind: "withdraw_owner", vault, vaultAuthority, ...(await buildUnsignedBase64([instruction], owner, b.rpcUrl || config.rpcUrl)) };
}
