export type ToolResult<T> = { ok: true; data: T } | { ok: false; error: string };

import { config } from "../config.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const JUP = () => config.jupiterBaseUrl;

export async function getPricePyth(symbol: string): Promise<ToolResult<{ symbol: string; price: number; confidence: number; source: string; publishTime?: number }>> {
  if (!symbol) return { ok: false, error: "symbol required" };
  try {
    const ids: Record<string, string> = {
      "SOL/USD": "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
      "USDC/USD": "0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a",
    };
    const id = ids[symbol];
    if (id) {
      const endpoints = [
        `https://hermes.pyth.network/api/latest_price_feeds?ids[]=${encodeURIComponent(id)}`,
        `https://hermes.pyth.network/v2/updates/price/latest?ids[]=${encodeURIComponent(id)}`,
      ];
      for (const url of endpoints) {
        const r = await fetch(url);
        if (!r.ok) continue;
        const j: any = await r.json();
        const p = j?.parsed?.[0]?.price || j?.[0]?.price;
        if (p?.price !== undefined && p?.expo !== undefined) {
          const publishTime = Number(p.publish_time ?? p.publishTime ?? 0) || undefined;
          return { ok: true, data: { symbol, price: Number(p.price) * Math.pow(10, Number(p.expo)), confidence: Number(p.conf ?? 0) * Math.pow(10, Number(p.expo)), source: "pyth-hermes", publishTime } };
        }
      }
      // Public fallback for SOL/USD
      if (symbol === "SOL/USD") {
        const cg = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd");
        if (cg.ok) { const j:any = await cg.json(); if (j?.solana?.usd) return { ok:true, data:{symbol, price:Number(j.solana.usd), confidence:0, source:"coingecko-fallback"} }; }
      }
      if (symbol.includes("USDC")) return { ok: true, data: { symbol, price: 1, confidence: 0, source: "static-usdc" } };
      return { ok: true, data: { symbol, price: 0, confidence: 0, source: "stub (price unavailable)" } };
    }
  } catch (e:any) {
    return { ok: true, data: { symbol, price: symbol.includes("USDC") ? 1 : 0, confidence: 0, source: `stub (${e?.message||'error'})` } };
  }
  return { ok: true, data: { symbol, price: symbol.includes("USDC") ? 1 : 0, confidence: 0, source: "stub-devnet" } };
}

export async function getYields(): Promise<ToolResult<Array<{ protocol: string; asset: string; apy: number | null; source: string; note?: string }>>> {
  const out: Array<{ protocol: string; asset: string; apy: number | null; source: string; note?: string }> = [];
  // Kamino: public API shape varies; best-effort reachability.
  try {
    const r = await fetch("https://api.kamino.finance/strategies/metrics?env=mainnet-beta&status=LIVE");
    if (r.ok) {
      const j: any = await r.json();
      const count = Array.isArray(j) ? j.length : 0;
      out.push({ protocol: "kamino", asset: "USDC", apy: null, source: "kamino-api", note: `reachable (strategies=${count}) - APY normalization TODO` });
    } else out.push({ protocol: "kamino", asset: "USDC", apy: null, source: "kamino-api", note: `http ${r.status}` });
  } catch (e: any) { out.push({ protocol: "kamino", asset: "USDC", apy: null, source: "kamino-api", note: e?.message || "error" }); }
  // Marginfi: no stable public unauth endpoint confirmed; mark as TODO with safe fallback.
  out.push({ protocol: "marginfi", asset: "USDC", apy: null, source: "marginfi-sdk/TODO", note: "needs SDK/RPC integration for live APY" });
  return { ok: true, data: out };
}

export async function quoteJupiter(inputMint = SOL, outputMint = USDC, amount = 1000000, slippageBps = 50): Promise<ToolResult<any>> {
  if (!inputMint || !outputMint || amount <= 0) return { ok: false, error: "invalid quote params" };
  try {
    const url = `${JUP()}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`;
    const r = await fetch(url);
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: j?.error || `jupiter ${r.status}` };
    return { ok: true, data: { source: "jupiter-api", inputMint, outputMint, inAmount: j.inAmount, outAmount: j.outAmount, slippageBps, routePlan: j.routePlan, quoteResponse: j } };
  } catch (e: any) {
    return { ok: false, error: e?.message || "jupiter error" };
  }
}

export async function buildJupiterSwap(quoteResponse: any, userPublicKey: string): Promise<ToolResult<any>> {
  if (!quoteResponse || !userPublicKey) return { ok: false, error: "quoteResponse and userPublicKey required" };
  try {
    const r = await fetch(`${JUP()}/swap`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse, userPublicKey, dynamicComputeUnitLimit: true, wrapAndUnwrapSol: true }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: j?.error || `jupiter swap ${r.status}` };
    return { ok: true, data: { source: "jupiter-api", swapTransaction: j.swapTransaction, lastValidBlockHeight: j.lastValidBlockHeight, prioritizationFeeLamports: j.prioritizationFeeLamports } };
  } catch (e: any) {
    return { ok: false, error: e?.message || "jupiter build error" };
  }
}

export async function simulateTx(serializedTxBase64: string, rpcUrl = config.rpcUrl): Promise<ToolResult<any>> {
  if (!serializedTxBase64) return { ok: false, error: "missing tx" };
  try {
    const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: [serializedTxBase64, { encoding: "base64", replaceRecentBlockhash: true, sigVerify: false }] }) });
    const j: any = await r.json();
    if (j.error) return { ok: false, error: j.error.message || "rpc error" };
    return { ok: true, data: { source: rpcUrl, value: j.result?.value } };
  } catch (e: any) {
    return { ok: false, error: e?.message || "simulate error" };
  }
}

export async function sendTx(serializedTxBase64: string, rpcUrl = config.rpcUrl): Promise<ToolResult<any>> {
  if (!config.allowSend) return { ok: false, error: "send blocked: set ALLOW_SEND=true only after explicit user approval" };
  if (!serializedTxBase64) return { ok: false, error: "missing tx" };
  try {
    const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [serializedTxBase64, { encoding: "base64", skipPreflight: false }] }) });
    const j: any = await r.json();
    if (j.error) return { ok: false, error: j.error.message || "rpc error" };
    return { ok: true, data: { source: rpcUrl, signature: j.result } };
  } catch (e: any) {
    return { ok: false, error: e?.message || "send error" };
  }
}
