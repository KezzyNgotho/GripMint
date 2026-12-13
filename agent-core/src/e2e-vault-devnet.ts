/**
 * Devnet vault E2E (explicit approval required).
 * Usage:
 *   OWNER_KEYPAIR_PATH=~/.config/solana/id.json SESSION_KEYPAIR_PATH=/tmp/session.json \
 *   SOLANA_RPC_URL=https://api.devnet.solana.com \
 *   npx tsx src/e2e-vault-devnet.ts --confirm I_APPROVE_SEND
 *
 * Flow: airdrop (devnet) -> initialize_vault -> delegate_session -> execute_strategy -> show tx status.
 * No private keys are printed.
 */
import fs from "node:fs";
import os from "node:os";
import { generateKeyPairSigner } from "@solana/kit";
import { config } from "./config.js";
import { getKeypairSignerFromPath } from "./signer.js";
import { buildDelegateSessionTx, buildExecuteStrategyTx, buildInitializeVaultTx, vaultStatus } from "./vault-endpoints.js";

async function rpc(method: string, params: any[]) {
  const r = await fetch(config.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return r.json() as Promise<any>;
}
async function airdrop(addr: string, lamports = 2_000_000_000) {
  const j = await rpc("requestAirdrop", [addr, lamports]);
  return j.result;
}
async function simulate(base64: string) { return rpc("simulateTransaction", [base64, { encoding: "base64", commitment: "confirmed", replaceRecentBlockhash: true }]); }
async function send(base64: string) { return rpc("sendTransaction", [base64, { encoding: "base64", preflightCommitment: "confirmed" }]); }
async function status(sig: string) { return rpc("getSignatureStatuses", [[sig], { searchTransactionHistory: true }]); }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function main() {
  const confirm = process.argv.includes("I_APPROVE_SEND") || process.argv.includes("--confirm=I_APPROVE_SEND");
  const confirmIdx = process.argv.indexOf("--confirm");
  const confirmVal = confirmIdx >= 0 ? process.argv[confirmIdx + 1] : "";
  const approved = confirm || confirmVal === "I_APPROVE_SEND";
  if (!approved) {
    console.error("Refusing to send. Re-run with: --confirm I_APPROVE_SEND");
    process.exit(2);
  }
  if (config.cluster === "mainnet-beta") throw new Error("Refusing: E2E script is devnet-only");

  // owner
  let ownerPath = config.ownerKeypairPath || `${os.homedir()}/.config/solana/id.json`;
  if (!fs.existsSync(ownerPath)) throw new Error(`OWNER_KEYPAIR_PATH missing: ${ownerPath}`);
  const owner = await getKeypairSignerFromPath(ownerPath);
  // session key (ephemeral)
  const sessionPath = config.sessionKeypairPath || "/tmp/gripmint-session.json";
  if (!fs.existsSync(sessionPath)) {
    const kp = await generateKeyPairSigner();
    // persist bytes via crypto export not trivial; fallback: require user-provided session keypair
    console.log("SESSION_KEYPAIR_PATH not found. Create one first (devnet only): solana-keygen new -o /tmp/gripmint-session.json --no-bip39-passphrase");
    process.exit(2);
  }
  const session = await getKeypairSignerFromPath(sessionPath);

  console.log({ cluster: config.cluster, rpc: config.rpcUrl, owner: String(owner.address), session: String(session.address) });
  console.log("Airdropping owner+session (devnet/local)...");
  try { console.log(await airdrop(String(owner.address))); } catch (e) { console.log("owner airdrop err:", (e as any)?.message); }
  try { console.log(await airdrop(String(session.address))); } catch (e) { console.log("session airdrop err:", (e as any)?.message); }
  await sleep(4000);

  const existing = await vaultStatus(String(owner.address));
  console.log("existing vault:", existing.exists, (existing as any).vault);
  if (!(existing as any).exists) {
    const init = await buildInitializeVaultTx({ owner: String(owner.address), dailyLossBps: 300, maxPositionBps: 2500, cooldownSecs: 60, allowedPrograms: ["11111111111111111111111111111111"], sign: true });
    console.log("init vault PDA:", (init as any).vault);
    const simInit = await simulate((init as any).base64);
    console.log("init simulate err:", simInit.result?.value?.err ?? simInit.error);
    console.log("init logs:", (simInit.result?.value?.logs||[]).slice(-5));
    if (simInit.result?.value?.err) throw new Error("init simulation failed");
    const sentInit = await send((init as any).base64);
    console.log("init sig:", sentInit.result ?? sentInit.error);
    await sleep(4000);
    console.log("init status:", (await status(sentInit.result)).result?.value?.[0]);
  } else {
    console.log("init skipped (already exists)");
  }

  // 2) delegate
  const del = await buildDelegateSessionTx({ owner: String(owner.address), sessionKey: String(session.address), expiresAt: 0, canRebalance: true, sign: true });
  const simDel = await simulate((del as any).base64);
  console.log("delegate simulate err:", simDel.result?.value?.err ?? simDel.error);
  if (simDel.result?.value?.err) throw new Error("delegate simulation failed");
  const sentDel = await send((del as any).base64);
  console.log("delegate sig:", sentDel.result ?? sentDel.error);
  await sleep(5000);
  console.log("delegate status:", (await status(sentDel.result)).result?.value?.[0]);

  // 3) execute_strategy (guarded) - signed by session key delegated in step 2
  const exec = await buildExecuteStrategyTx({ owner: String(owner.address), sessionKey: String(session.address), targetProgram: "11111111111111111111111111111111", amount: 10, currentEquity: 1000, expectedOutAmount: 0, sign: true });
  const simExec = await simulate((exec as any).base64);
  console.log("execute simulate err:", simExec.result?.value?.err ?? simExec.error);
  console.log("execute logs:", (simExec.result?.value?.logs||[]).slice(-6));
  if (simExec.result?.value?.err) throw new Error("execute simulation failed");
  const sentExec = await send((exec as any).base64);
  console.log("execute sig:", sentExec.result ?? sentExec.error);
  await sleep(5000);
  console.log("execute status:", (await status(sentExec.result)).result?.value?.[0]);

  console.log("vault status:", await vaultStatus(String(owner.address)));
}
main().catch((e) => { console.error(e); process.exit(1); });
