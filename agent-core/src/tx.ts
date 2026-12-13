import { Address, appendTransactionMessageInstruction, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners } from "@solana/kit";
import { config } from "./config.js";
import { loadOwnerSigner, loadSessionSigner } from "./vault.js";

export type BuiltIx = { programAddress: Address; accounts: any[]; data: Uint8Array };

export async function getLatestBlockhash(rpcUrl = config.rpcUrl) {
  const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [{ commitment: "confirmed" }] }) });
  const j: any = await r.json();
  if (j.error) throw new Error(j.error.message || "getLatestBlockhash failed");
  return j.result.value as { blockhash: string; lastValidBlockHeight: number };
}

export async function buildUnsignedBase64(ixs: BuiltIx[], feePayer: string, rpcUrl = config.rpcUrl) {
  const latestBlockhash = await getLatestBlockhash(rpcUrl);
  let msg: any = pipe(
    createTransactionMessage({ version: 0 }),
    (m: any) => setTransactionMessageFeePayer(feePayer as Address, m),
    (m: any) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash as any, m),
  );
  for (const ix of ixs) msg = appendTransactionMessageInstruction(ix as any, msg);
  const tx = compileTransaction(msg);
  return { base64: getBase64EncodedWireTransaction(tx as any), latestBlockhash };
}

export async function buildAndSignBase64(ixs: BuiltIx[], signerKind: "owner" | "session", rpcUrl = config.rpcUrl) {
  const signer = signerKind === "owner" ? await loadOwnerSigner() : await loadSessionSigner();
  if (!signer) throw new Error(`No ${signerKind} keypair configured`);
  const latestBlockhash = await getLatestBlockhash(rpcUrl);
  let msg: any = pipe(
    createTransactionMessage({ version: 0 }),
    (m: any) => setTransactionMessageFeePayerSigner(signer, m),
    (m: any) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash as any, m),
  );
  for (const ix of ixs) msg = appendTransactionMessageInstruction(ix as any, msg);
  const signed = await signTransactionMessageWithSigners(msg);
  return { base64: getBase64EncodedWireTransaction(signed as any), latestBlockhash, signer: String(signer.address) };
}

export async function rpcCall(method: string, params: any[], rpcUrl = config.rpcUrl) {
  const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return r.json();
}
