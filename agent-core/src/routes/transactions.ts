import type http from "node:http";
import crypto from "node:crypto";
import { config } from "../config.js";
import { buildJupiterSwap, quoteJupiter, simulateTx, sendTx } from "../mcp-tools/index.js";
import { sendViaKora } from "../tx.js";
import { TransactionApprovalStore, txHash } from "../transaction-approval.js";
import { breakerSummary, guardExecution, recordExecution, recordRpcResult } from "../circuit-breaker.js";
import { json, readBody } from "./http.js";

export const approvalStore = new TransactionApprovalStore();

export async function transactionsRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const u = new URL(req.url || "/", "http://localhost");

  if (req.method === "POST" && u.pathname === "/quote") {
    const b = await readBody(req);
    const q = await quoteJupiter(b.inputMint, b.outputMint, Number(b.amount), Number(b.slippageBps ?? 50));
    json(res, q.ok ? 200 : 400, q.ok ? { ok: true, quoteResponse: q.data.quoteResponse, data: q.data } : q);
    return true;
  }

  if (req.method === "POST" && u.pathname === "/approval/create") {
    const b = await readBody(req);
    if (b.confirm !== "I_APPROVE_SEND") return json(res, 400, { ok: false, error: "explicit confirm=I_APPROVE_SEND required" }), true;
    if (!b.serializedTxBase64) return json(res, 400, { ok: false, error: "serializedTxBase64 required" }), true;
    const approval = approvalStore.create({ kind: String(b.kind || "transaction"), serializedTxBase64: b.serializedTxBase64, owner: b.owner ? String(b.owner) : undefined, summary: b.summary ? String(b.summary) : undefined });
    json(res, 200, { ok: true, approvalId: approval.id, txHash: approval.txHash, expiresAt: approval.expiresAt });
    return true;
  }

  if (req.method === "POST" && u.pathname === "/build-swap") {
    const b = await readBody(req);
    if (!b.userPublicKey) return json(res, 400, { ok: false, error: "userPublicKey required" }), true;
    const buildOwner = b.owner ? String(b.owner) : String(b.userPublicKey);
    const buildGuard = guardExecution(buildOwner);
    if (!buildGuard.allowed) return json(res, 423, { ok: false, error: "circuit breaker open: outbound actions are blocked until the owner resets it", breaker: buildGuard.status, reasons: buildGuard.reasons }), true;
    let quoteResponse = b.quoteResponse;
    if (!quoteResponse) {
      const q = await quoteJupiter(b.inputMint, b.outputMint, Number(b.amount), Number(b.slippageBps ?? 50));
      if (!q.ok) return json(res, 400, q), true;
      quoteResponse = q.data.quoteResponse;
    }
    const built = await buildJupiterSwap(quoteResponse, b.userPublicKey);
    if (!built.ok) return json(res, 400, built), true;
    const approval = approvalStore.create({ kind: "jupiter-swap", serializedTxBase64: built.data.swapTransaction, owner: b.userPublicKey });
    json(res, 200, { ok: true, approvalId: approval.id, txHash: approval.txHash, expiresAt: approval.expiresAt, gate: "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED", data: built.data });
    return true;
  }

  if (req.method === "POST" && u.pathname === "/simulate") {
    const b = await readBody(req);
    if (!b.serializedTxBase64) return json(res, 400, { ok: false, error: "serializedTxBase64 required" }), true;
    let owner = b.owner ? String(b.owner) : "";
    if (b.approvalId) {
      const approval = approvalStore.get(String(b.approvalId));
      if (!approval) return json(res, 400, { ok: false, error: "unknown/expired approvalId" }), true;
      if (approval.txHash !== txHash(b.serializedTxBase64)) return json(res, 400, { ok: false, error: "serialized transaction does not match approval" }), true;
      owner = owner || approval.owner || "";
    }
    const sim = await simulateTx(b.serializedTxBase64, b.rpcUrl || config.rpcUrl);
    const simErr = !sim.ok
      ? sim.error
      : (sim.data as any)?.value?.err
        ? `simulation error: ${JSON.stringify((sim.data as any).value.err)}`
        : undefined;
    if (owner) recordRpcResult(owner, !simErr, simErr);
    if (b.approvalId && sim.ok) approvalStore.markSimulated(String(b.approvalId), b.serializedTxBase64);
    json(res, sim.ok ? 200 : 400, owner ? { ...sim, breaker: breakerSummary(owner) } : sim);
    return true;
  }

  if (req.method === "POST" && u.pathname === "/send") {
    const b = await readBody(req);
    if (b.confirm !== "I_APPROVE_SEND") return json(res, 400, { ok: false, error: "explicit confirm=I_APPROVE_SEND required" }), true;
    if (!b.serializedTxBase64) return json(res, 400, { ok: false, error: "serializedTxBase64 required" }), true;
    if (!b.approvalId) return json(res, 400, { ok: false, error: "approvalId required; simulate and approve exact transaction first" }), true;
    const peeked = approvalStore.get(String(b.approvalId));
    if (!peeked) return json(res, 400, { ok: false, error: "approval expired or unknown" }), true;
    if (peeked.txHash !== txHash(b.serializedTxBase64)) return json(res, 400, { ok: false, error: "serialized transaction does not match approval" }), true;

    const owner = (b.owner ? String(b.owner) : "") || peeked.owner || "";
    const decisionHash = b.decisionHash ? String(b.decisionHash) : undefined;
    const guard = guardExecution(owner, decisionHash);
    if (!guard.allowed) {
      return json(res, 423, { ok: false, error: "circuit breaker blocked this send", reasons: guard.reasons, breaker: guard.status, gate: "CIRCUIT_BREAKER_OPEN" }), true;
    }

    const approval = approvalStore.consume(String(b.approvalId), b.serializedTxBase64);
    if (!approval) return json(res, 400, { ok: false, error: "approval expired, transaction mismatch, or simulation missing" }), true;

    if ((b.sponsor || process.env.KORA_SPONSOR_ALL === "true") && config.koraRpcUrl) {
      if (!config.allowSend) return json(res, 400, { ok: false, error: "send blocked: set ALLOW_SEND=true only after explicit user approval" }), true;
      const sponsored = await sendViaKora(b.serializedTxBase64);
      if (owner) {
        recordRpcResult(owner, sponsored.ok, sponsored.ok ? undefined : sponsored.error);
        if (sponsored.ok) recordExecution(owner, decisionHash);
      }
      json(res, sponsored.ok ? 200 : 400, owner ? { ...sponsored, breaker: breakerSummary(owner) } : sponsored);
      return true;
    }

    const sent = await sendTx(b.serializedTxBase64, b.rpcUrl || config.rpcUrl);
    if (owner) {
      recordRpcResult(owner, sent.ok, sent.ok ? undefined : sent.error);
      if (sent.ok) recordExecution(owner, decisionHash);
    }
    json(res, sent.ok ? 200 : 400, owner ? { ...sent, breaker: breakerSummary(owner) } : sent);
    return true;
  }

  return false;
}
