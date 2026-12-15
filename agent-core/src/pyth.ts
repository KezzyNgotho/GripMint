import { createHash } from "node:crypto";
import { Address, address, appendTransactionMessageInstruction, createTransactionMessage, getBase64EncodedWireTransaction, getProgramDerivedAddress, getUtf8Encoder, pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners } from "@solana/kit";
import { HermesClient } from "@pythnetwork/hermes-client";
import { parseAccumulatorUpdateData } from "@pythnetwork/price-service-sdk";
import { config } from "./config.js";
import { getKeypairSignerFromPath } from "./signer.js";

export type PythResult<T> = { ok: true } & T | { ok: false; error: string };

const SYSTEM_PROGRAM: Address = address("11111111111111111111111111111111");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hermesClient(): HermesClient {
  if (!config.hermesApiKey) {
    throw new Error("HERMES_API_KEY not set (hermes.pyth.network returns 401 without an API key from the Pyth portal)");
  }
  return new HermesClient(config.hermesUrl, { accessToken: config.hermesApiKey, timeout: 15_000 });
}

export async function fetchSolUsdUpdate(): Promise<PythResult<{ binary: string[]; encoding: "base64"; feedId: string }>> {
  try {
    const feedId = config.solUsdFeedId;
    const hermes = hermesClient();
    const updates = await hermes.getLatestPriceUpdates([feedId], { encoding: "base64" });
    const binary = updates?.binary?.data;
    if (!Array.isArray(binary) || binary.length === 0) return { ok: false, error: "hermes returned no binary price updates" };
    if (updates.binary.encoding !== "base64") return { ok: false, error: `unexpected hermes encoding: ${updates.binary.encoding}` };
    return { ok: true, binary, encoding: "base64", feedId };
  } catch (e: any) {
    return { ok: false, error: `hermes fetch failed: ${e?.message || e}` };
  }
}

export type PostPriceUpdateOpts = {
  signerPath?: string;
  computeUnitPriceMicroLamports?: number;
};

function writeLeU32(buf: number[], value: number) {
  buf.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

/**
 * Build an Anchor postUpdateAtomic instruction without web3.js or the Pyth receiver SDK.
 * Exported for parity tests and deterministic offline construction.
 */
export async function buildKitNativePostPriceUpdateInstruction(opts: {
  payer: Address;
  writeAuthority: Address;
  binary: string;
  treasuryId?: number;
  receiverProgramId?: Address;
}) {
  const parsed = parseAccumulatorUpdateData(Buffer.from(opts.binary, "base64"));
  const vaa = Buffer.from(parsed.vaa);
  if (!parsed.updates?.length) throw new Error("accumulator update contains no price updates");
  const update = parsed.updates[0];
  const proof = (update as any).proof as number[][];
  if (!proof?.length) throw new Error("accumulator update contains no Merkle proof");

  const discriminator = createHash("sha256").update("global:post_update_atomic").digest().subarray(0, 8);
  const data: number[] = Array.from(discriminator);
  writeLeU32(data, vaa.length);
  data.push(...vaa);
  writeLeU32(data, update.message.length);
  data.push(...Buffer.from(update.message));
  writeLeU32(data, proof.length);
  for (const node of proof) {
    if (node.length !== 20) throw new Error(`invalid Merkle proof node length: ${node.length}`);
    data.push(...node);
  }
  data.push(opts.treasuryId ?? 0);

  const receiverProgramId = opts.receiverProgramId ?? (config.pythReceiverProgramId as Address);
  const [configAddress] = await getProgramDerivedAddress({ programAddress: receiverProgramId, seeds: [getUtf8Encoder().encode("config")] });
  const [treasuryAddress] = await getProgramDerivedAddress({
    programAddress: receiverProgramId,
    seeds: [getUtf8Encoder().encode("treasury"), new Uint8Array([opts.treasuryId ?? 0])],
  });

  const messageBytes = Buffer.from(update.message);
  const [priceUpdateAddress] = await getProgramDerivedAddress({
    programAddress: receiverProgramId,
    seeds: [getUtf8Encoder().encode("price_update"), messageBytes.subarray(1, 33)],
  });

  return {
    programAddress: receiverProgramId,
    accounts: [
      { address: opts.payer, role: 3 },
      { address: configAddress, role: 0 },
      { address: treasuryAddress, role: 1 },
      { address: priceUpdateAddress, role: 3 },
      { address: SYSTEM_PROGRAM, role: 0 },
      { address: opts.writeAuthority, role: 2 },
    ],
    data: new Uint8Array(data),
    priceUpdate: priceUpdateAddress,
  };
}

export async function buildPostSolUsdPriceUpdateTx(opts: PostPriceUpdateOpts = {}): Promise<PythResult<{ priceUpdate: Address; base64s: string[]; signer: Address; feedId: string }>> {
  const paths = [opts.signerPath, config.sessionKeypairPath, config.ownerKeypairPath].filter(Boolean) as string[];
  let signer: Awaited<ReturnType<typeof getKeypairSignerFromPath>> | null = null;
  for (const path of paths) {
    try { signer = await getKeypairSignerFromPath(path); break; } catch {}
  }
  if (!signer) return { ok: false, error: "no poster keypair: set SESSION_KEYPAIR_PATH or OWNER_KEYPAIR_PATH (or pass signerPath)" };

  const fetched = await fetchSolUsdUpdate();
  if (!fetched.ok) return fetched;
  try {
    const latest = await rpcCall("getLatestBlockhash", [{ commitment: "confirmed" }]);
    if (latest.error) throw new Error(latest.error.message || "getLatestBlockhash failed");
    const blockhash = latest.result.value;
    const instruction = await buildKitNativePostPriceUpdateInstruction({
      payer: signer.address,
      writeAuthority: signer.address,
      binary: fetched.binary[0],
    });
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(signer!, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstruction(instruction as any, m),
    );
    const signed = await signTransactionMessageWithSigners(message);
    return {
      ok: true,
      priceUpdate: instruction.priceUpdate,
      base64s: [getBase64EncodedWireTransaction(signed)],
      signer: signer.address,
      feedId: fetched.feedId,
    };
  } catch (e: any) {
    return { ok: false, error: `build post-price-update tx failed: ${e?.message || e}` };
  }
}

async function rpcCall(method: string, params: unknown[]) {
  const r = await fetch(config.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return await r.json() as any;
}

async function confirmSignature(signature: string, timeoutMs = 45_000): Promise<{ confirmed: boolean; error?: string }> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const status = await rpcCall("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
      const st = status.result?.value?.[0];
      if (st?.err) return { confirmed: false, error: `transaction failed: ${JSON.stringify(st.err)}` };
      if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return { confirmed: true };
    } catch {}
    await sleep(1_000);
  }
  return { confirmed: false, error: `confirmation timed out after ${timeoutMs}ms` };
}

export async function postSolUsdPriceUpdate(opts: PostPriceUpdateOpts = {}): Promise<PythResult<{ priceUpdate: Address; signatures: string[]; signer: Address; feedId: string }>> {
  const built = await buildPostSolUsdPriceUpdateTx(opts);
  if (!built.ok) return built;
  try {
    const signatures: string[] = [];
    for (const base64 of built.base64s) {
      const sent = await rpcCall("sendTransaction", [base64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }]);
      if (sent.error) throw new Error(sent.error.message || "sendTransaction failed");
      const signature = sent.result as string;
      const status = await confirmSignature(signature);
      if (!status.confirmed) return { ok: false, error: `post tx ${signature} not confirmed: ${status.error}` };
      signatures.push(signature);
    }
    return { ok: true, priceUpdate: built.priceUpdate, signatures, signer: built.signer, feedId: built.feedId };
  } catch (e: any) {
    return { ok: false, error: `send post-price-update failed: ${e?.message || e}` };
  }
}
