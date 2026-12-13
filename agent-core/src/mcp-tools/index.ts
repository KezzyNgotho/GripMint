export type ToolResult<T> = { ok: true; data: T } | { ok: false; error: string };

import { config } from "../config.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const JUP = () => config.jupiterBaseUrl;

export async function getPricePyth(symbol: string): Promise<ToolResult<{ symbol: string; price: number; confidence: number; source: string }>> {
  if (!symbol) return { ok: false, error: "symbol required" };
  try {
    const ids: Record<string, string> = { "SOL/USD": "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d" };
    const id = ids[symbol];
    if (id) {
      const r = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?ids[]=${id}`);
      if (r.ok) {
        const j: any = await r.json();
        const p = j?.parsed?.[0]?.price;
        if (p) return { ok: true, data: { symbol, price: Number(p.price) * Math.pow(10, p.expo), confidence: Number(p.conf) * Math.pow(10, p.expo), source: "pyth-hermes" } };
      }
    }
  } catch {}
  return { ok: true, data: { symbol, price: symbol.includes("USDC") ? 1 : 0, confidence: 0, source: "stub-devnet" } };
}

export async function getYields(): Promise<ToolResult<Array<{ protocol: string; asset: string; apy: number | null; source: string; note?: string }>>> {
  const out: Array<{ protocol: string; asset: string; apy: number | null; source: string; note?: string }> = [];
  try {
    // Kamino public market endpoint (best-effort; schema may change)
    const r = await fetch("https://api.kamino.finance/v2/markets");
    if (r.ok) {
      const j: any = await r.json();
      const count = Array.isArray(j) ? j.length : (Array.isArray(j?.markets) ? j.markets.length : 0);
      out.push({ protocol: "kamino", asset: "USDC", apy: null, source: "kamino-api", note: `reachable (markets=${count}) - APY normalization TODO` });
    } else out.push({ protocol: "kamino", asset: "USDC", apy: null, source: "kamino-api", note: `http ${r.status}` });
  } catch (e: any) { out.push({ protocol: "kamino", asset: "USDC", apy: null, source: "kamino-api", note: e?.message || "error" }); }
  try {
    // Marginfi public endpoint (best-effort)
    const r = await fetch("https://api.marginfi.com/v1/banks");
    if (r.ok) {
      const j: any = await r.json();
      const count = Array.isArray(j) ? j.length : 0;
      out.push({ protocol: "marginfi", asset: "USDC", apy: null, source: "marginfi-api", note: `reachable (banks=${count}) - APY normalization TODO` });
    } else out.push({ protocol: "marginfi", asset: "USDC", apy: null, source: "marginfi-api", note: `http ${r.status}` });
  } catch (e: any) { out.push({ protocol: "marginfi", asset: "USDC", apy: null, source: "marginfi-api", note: e?.message || "error" }); }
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
