import { Address, appendTransactionMessageInstruction, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, partiallySignTransactionMessageWithSigners, pipe, setTransactionMessageFeePayer, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners } from "@solana/kit";
import { KoraClient } from "@solana/kora";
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
  const sponsorAll = config.koraRpcUrl && process.env.KORA_SPONSOR_ALL === "true";
  const koraPayer = sponsorAll ? await getKoraPayer() : null;
  let msg: any = pipe(
    createTransactionMessage({ version: 0 }),
    (m: any) => koraPayer
      ? setTransactionMessageFeePayer(koraPayer as Address, m)
      : setTransactionMessageFeePayerSigner(signer, m),
    (m: any) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash as any, m),
  );
  for (const ix of ixs) msg = appendTransactionMessageInstruction(ix as any, msg);
  if (koraPayer) {
    const partial = await partiallySignTransactionMessageWithSigners(msg);
    return { base64: getBase64EncodedWireTransaction(partial as any), latestBlockhash, signer: String(signer.address), feePayer: koraPayer, sponsored: true };
  }
  const signed = await signTransactionMessageWithSigners(msg);
  return { base64: getBase64EncodedWireTransaction(signed as any), latestBlockhash, signer: String(signer.address) };
}

function getKoraClient(): KoraClient | null {
  if (!config.koraRpcUrl) return null;
  return new KoraClient({ rpcUrl: config.koraRpcUrl, apiKey: process.env.KORA_API_KEY });
}

export async function koraRpc(method: string, params: any) {
  const client = getKoraClient();
  if (!client) throw new Error("KORA_RPC_URL not configured");

  switch (method) {
    case "getPayerSigner": return await client.getPayerSigner();
    case "signAndSendTransaction": return await client.signAndSendTransaction({ transaction: params?.transaction, respond_after: "confirmed" });
    default: throw new Error(`Unsupported typed Kora method: ${method}`);
  }
}

export async function getKoraPayer(): Promise<string | null> {
  try {
    const r = await koraRpc("getPayerSigner", {});
    return (r as any)?.signer ?? (r as any)?.payer ?? null;
  } catch {
    return null;
  }
}

export async function sendViaKora(serializedTxBase64: string) {
  if (!config.koraRpcUrl) return { ok: false as const, error: "send blocked: KORA_RPC_URL not configured" };
  if (!serializedTxBase64) return { ok: false as const, error: "missing tx" };
  try {
    const r: any = await koraRpc("signAndSendTransaction", { transaction: serializedTxBase64 });
    const signature = typeof r === "string" ? r : (r?.signature ?? r);
    return { ok: true as const, data: { source: config.koraRpcUrl, signature, sponsored: true } };
  } catch (e: any) {
    return { ok: false as const, error: e?.message || "kora send error" };
  }
}

export async function rpcCall(method: string, params: any[], rpcUrl = config.rpcUrl) {
  const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return r.json();
}
