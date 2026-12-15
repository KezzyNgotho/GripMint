/**
 * Devnet control-plane E2E (explicit approval required).
 * Exercises: set_rules -> pause -> (execute blocked) -> resume -> execute -> receipts.
 * Usage:
 *   OWNER_KEYPAIR_PATH=~/.config/solana/id.json SESSION_KEYPAIR_PATH=/tmp/session.json \
 *   SOLANA_RPC_URL=https://api.devnet.solana.com \
 *   npx tsx agent-core/src/e2e-control-devnet.ts --confirm I_APPROVE_SEND
 */
import fs from "node:fs";
import os from "node:os";
import { config } from "./config.js";
import { getKeypairSignerFromPath } from "./signer.js";
import {
  buildDelegateSessionTx,
  buildExecuteStrategyTx,
  buildInitializeVaultTx,
  buildSetPausedTx,
  buildSetRulesTx,
  vaultStatus,
} from "./vault-endpoints.js";
import { addReceipt, explorerTxUrl, listReceipts } from "./store.js";

async function rpc(method: string, params: any[]) {
  const r = await fetch(config.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return r.json() as Promise<any>;
}
async function simulate(base64: string) { return rpc("simulateTransaction", [base64, { encoding: "base64", commitment: "confirmed", replaceRecentBlockhash: true }]); }
async function send(base64: string) { return rpc("sendTransaction", [base64, { encoding: "base64", preflightCommitment: "confirmed" }]); }
async function status(sig: string) { return rpc("getSignatureStatuses", [[sig], { searchTransactionHistory: true }]); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function submit(base64: string, label: string, owner: string, kind: string, summary: string) {
  const sim = await simulate(base64);
  const err = sim.result?.value?.err ?? sim.error;
  console.log(`${label} simulate err:`, err ?? "none");
  if (err) throw new Error(`${label} simulation failed`);
  const sent = await send(base64);
  const sig = sent.result ?? sent.error;
  if (typeof sig !== "string") throw new Error(`${label} send failed: ${JSON.stringify(sig)}`);
  await sleep(4000);
  const st = (await status(sig)).result?.value?.[0];
  console.log(`${label} sig:`, sig, "status:", st?.confirmationStatus, st?.err ?? "");
  const receipt = addReceipt(owner, { signature: sig, kind, summary, cluster: config.cluster });
  console.log(`${label} receipt:`, receipt.explorerUrl);
  return sig;
}

async function main() {
  const approved = process.argv.includes("I_APPROVE_SEND") || process.argv.includes("--confirm=I_APPROVE_SEND");
  const confirmIdx = process.argv.indexOf("--confirm");
  const approved2 = confirmIdx >= 0 && process.argv[confirmIdx + 1] === "I_APPROVE_SEND";
  if (!approved && !approved2) {
    console.error("Refusing to send. Re-run with: --confirm I_APPROVE_SEND");
    process.exit(2);
  }
  if (config.cluster === "mainnet-beta") throw new Error("Refusing: E2E script is devnet-only");

  const ownerPath = config.ownerKeypairPath || `${os.homedir()}/.config/solana/id.json`;
  if (!fs.existsSync(ownerPath)) throw new Error(`OWNER_KEYPAIR_PATH missing: ${ownerPath}`);
  const sessionPath = config.sessionKeypairPath || "/tmp/gripmint-session.json";
  if (!fs.existsSync(sessionPath)) throw new Error(`SESSION_KEYPAIR_PATH missing: ${sessionPath}`);
  const owner = await getKeypairSignerFromPath(ownerPath);
  const session = await getKeypairSignerFromPath(sessionPath);
  const ownerAddr = String(owner.address);
  const sessionAddr = String(session.address);
  console.log({ cluster: config.cluster, rpc: config.rpcUrl, owner: ownerAddr, session: sessionAddr });

  const existing: any = await vaultStatus(ownerAddr);
  console.log("vault exists:", existing.exists, existing.vault);
  if (!existing.exists) {
    const init: any = await buildInitializeVaultTx({ owner: ownerAddr, dailyLossBps: 300, maxPositionBps: 2500, cooldownSecs: 0, allowedPrograms: ["11111111111111111111111111111111"], sign: true });
    await submit(init.base64, "init", ownerAddr, "initialize_vault", "Created GripMint vault");
  }

  const rules: any = await buildSetRulesTx({ owner: ownerAddr, dailyLossBps: 300, maxPositionBps: 2500, cooldownSecs: 0, allowedPrograms: ["11111111111111111111111111111111"], sign: true });
  await submit(rules.base64, "set-rules", ownerAddr, "set_rules", "Daily loss 3%, max position 25%, cooldown 0s");

  const del: any = await buildDelegateSessionTx({ owner: ownerAddr, sessionKey: sessionAddr, expiresAt: 0, canRebalance: true, sign: true });
  await submit(del.base64, "delegate", ownerAddr, "delegate_session", "Delegated scoped session key");

  const pause: any = await buildSetPausedTx({ owner: ownerAddr, paused: true, sign: true });
  const pauseSig = await submit(pause.base64, "pause", ownerAddr, "pause", "Owner paused the agent session");
  const afterPause: any = await vaultStatus(ownerAddr);
  if (afterPause.state?.paused !== true) throw new Error("on-chain pause did not persist");
  console.log("verified on-chain paused =", afterPause.state.paused);

  const blocked: any = await buildExecuteStrategyTx({ owner: ownerAddr, sessionKey: sessionAddr, targetProgram: "11111111111111111111111111111111", amount: 10, currentEquity: 1000, expectedOutAmount: 0, sign: true });
  const blockedSim = await simulate(blocked.base64);
  const blockedErr = blockedSim.result?.value?.err ?? blockedSim.error;
  console.log("execute-while-paused simulate err (expected non-null):", blockedErr ?? "none");
  if (!blockedErr) throw new Error("execute should be blocked while paused");

  const resume: any = await buildSetPausedTx({ owner: ownerAddr, paused: false, sign: true });
  await submit(resume.base64, "resume", ownerAddr, "resume", "Owner resumed the agent session");
  const afterResume: any = await vaultStatus(ownerAddr);
  if (afterResume.state?.paused !== false) throw new Error("on-chain resume did not persist");
  console.log("verified on-chain paused =", afterResume.state.paused);

  const exec: any = await buildExecuteStrategyTx({ owner: ownerAddr, sessionKey: sessionAddr, targetProgram: "11111111111111111111111111111111", amount: 10, currentEquity: 1000, expectedOutAmount: 0, sign: true });
  const execSig = await submit(exec.base64, "execute", ownerAddr, "execute_strategy", "Executed whitelisted strategy within limits");

  console.log("pause tx:", explorerTxUrl(config.cluster, pauseSig));
  console.log("execute tx:", explorerTxUrl(config.cluster, execSig));
  console.log("receipts:", listReceipts(ownerAddr, 10).map((r) => ({ kind: r.kind, url: r.explorerUrl })));
  console.log("final vault state:", afterResume.state);
}

main().catch((e) => { console.error(e); process.exit(1); });
