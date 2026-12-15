import type http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { getSignerMode } from "../signer.js";
import { getYields, getPricePyth } from "../mcp-tools/index.js";
import { getKoraPayer } from "../tx.js";
import { addReceipt, getChannelOwner, getOwnerState, linkChannel, listReceipts, statePath } from "../store.js";
import { vaultStatus } from "../vault-endpoints.js";
import { listDecisionHashes, readDecision, verifyDecisionRecord } from "../decision.js";
import { buildEquityAttestation } from "../equity-attestation.js";
import { autonomyTick, getAutonomyStatus } from "../autonomy.js";
import { breakerSummary, listBreakers, resetBreaker } from "../circuit-breaker.js";
import { proposeAction } from "../intelligence.js";
import { runGuardrailTest } from "../guardrail-demo.js";
import { weeklyProof, weeklySvg } from "../proof.js";
import { json, readBody, urlFor } from "./http.js";

const rules = { dailyLossBps: 300, maxPositionBps: 2500, cooldownSecs: 60, allowedPrograms: ["11111111111111111111111111111111"] };

export async function operationsRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const u = urlFor(req);

  if (req.method === "GET" && u.pathname === "/config") {
    json(res, 200, { ok: true, cluster: config.cluster, rpcUrl: config.rpcUrl, jupiterBaseUrl: config.jupiterBaseUrl, allowSend: config.allowSend, koraRpcUrl: config.koraRpcUrl || null, sponsorAll: process.env.KORA_SPONSOR_ALL === "true", autoExecuteMint: config.autoExecuteMint, publicBaseUrl: config.publicBaseUrl || null, signer: getSignerMode(), programId: config.programId });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/icon.jpg") {
    const p = path.resolve(process.cwd(), "apps/web/public/icon.jpg");
    if (fs.existsSync(p)) {
      res.writeHead(200, { "content-type": "image/jpeg" });
      res.end(fs.readFileSync(p));
    } else json(res, 404, { ok: false, error: "icon not found" });
    return true;
  }

  if (req.method === "POST" && u.pathname === "/state/link") {
    const b = await readBody(req);
    if (!b.channelId || !b.owner) return json(res, 400, { ok: false, error: "channelId and owner required" }), true;
    linkChannel(String(b.channelId), String(b.owner));
    json(res, 200, { ok: true, channelId: String(b.channelId), owner: String(b.owner) });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/state/link") {
    const channelId = u.searchParams.get("channelId");
    if (!channelId) return json(res, 400, { ok: false, error: "channelId required" }), true;
    json(res, 200, { ok: true, channelId, owner: getChannelOwner(channelId) });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/state") {
    const owner = u.searchParams.get("owner");
    if (!owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    let onchain: any = null;
    try { onchain = await vaultStatus(owner); } catch (e: any) { onchain = { ok: false, error: e?.message || "rpc error" }; }
    json(res, 200, { ok: true, owner, stored: getOwnerState(owner), onchain, breaker: breakerSummary(owner), statePath: statePath() });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/receipts") {
    const owner = u.searchParams.get("owner");
    if (!owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    json(res, 200, { ok: true, owner, receipts: listReceipts(owner, Number(u.searchParams.get("limit") || 20)) });
    return true;
  }

  if (req.method === "POST" && u.pathname === "/receipts") {
    const b = await readBody(req);
    if (!b.owner || !b.signature) return json(res, 400, { ok: false, error: "owner and signature required" }), true;
    const receipt = addReceipt(String(b.owner), { signature: String(b.signature), kind: String(b.kind || "action"), summary: String(b.summary || ""), amountUsd: b.amountUsd ?? null, tier: b.tier ?? null, cluster: b.cluster, decisionHash: b.decisionHash ?? null, bundlePath: b.bundlePath ?? null, equityHash: b.equityHash ?? null });
    json(res, 200, { ok: true, receipt });
    return true;
  }

  if (req.method === "POST" && u.pathname === "/guardrail/test") {
    const b = await readBody(req);
    if (!b.owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    const out = await runGuardrailTest(String(b.owner), String(b.kind || "whitelist"));
    json(res, out.ok ? 200 : 400, out);
    return true;
  }

  if (req.method === "GET" && u.pathname === "/proof/weekly.svg") {
    const owner = u.searchParams.get("owner") || "";
    if (!owner) { res.writeHead(400, { "content-type": "text/plain" }); res.end("owner required"); return true; }
    res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
    res.end(weeklySvg(await weeklyProof(owner)));
    return true;
  }

  if (req.method === "GET" && u.pathname === "/proof/weekly.json") {
    const owner = u.searchParams.get("owner") || "";
    if (!owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    json(res, 200, { ok: true, ...(await weeklyProof(owner)) });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/proof") {
    const owner = u.searchParams.get("owner") || "";
    if (!owner) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><meta charset=utf-8><body style='background:#0B1120;color:#fff;font-family:Inter,system-ui;padding:40px'>Add ?owner=&lt;pubkey&gt; to view a Weekly Mint card.</body>");
      return true;
    }
    const p = await weeklyProof(owner);
    const svg = `/proof/weekly.svg?owner=${encodeURIComponent(owner)}`;
    const safeOwner = owner.replace(/[<>&"]/g, "");
    const page = `<!doctype html><html><head><meta charset="utf-8"/><title>GripMint Weekly Mint</title><meta property="og:image" content="${svg}"/><style>body{margin:0;background:#0B1120;color:#fff;font-family:Inter,system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;padding:32px}img{width:min(1100px,96vw);border-radius:18px;border:1px solid #22314A}a{color:#34D399}code{color:#94A3B8}</style></head><body><img src="${svg}" alt="GripMint weekly summary"/><p>Owner <code>${safeOwner}</code> · <a href="${p.explorerUrl}" target="_blank" rel="noreferrer">Verify on Explorer</a></p></body></html>`;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
    return true;
  }

  if (req.method === "GET" && u.pathname === "/kora/payer") {
    json(res, 200, { ok: true, configured: !!config.koraRpcUrl, payer: config.koraRpcUrl ? await getKoraPayer() : null });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/yields") { json(res, 200, await getYields()); return true; }
  if (req.method === "GET" && u.pathname === "/price") { json(res, 200, await getPricePyth("SOL/USD")); return true; }

  if (req.method === "GET" && u.pathname.startsWith("/decision/")) {
    const record = readDecision(u.pathname.slice("/decision/".length));
    json(res, record ? 200 : 404, record ? { ok: true, verified: true, record } : { ok: false, error: "decision not found or hash invalid" });
    return true;
  }
  if (req.method === "GET" && u.pathname === "/decisions") {
    json(res, 200, { ok: true, decisions: listDecisionHashes(Number(u.searchParams.get("limit") || 50)) });
    return true;
  }
  if (req.method === "POST" && u.pathname === "/decision/verify") {
    const b = await readBody(req);
    json(res, 200, { ok: true, verified: verifyDecisionRecord(b.record || b) });
    return true;
  }
  if (req.method === "POST" && u.pathname === "/equity/attest") {
    const b = await readBody(req);
    if (!b.owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    json(res, 200, { ok: true, attestation: await buildEquityAttestation(String(b.owner)) });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/autonomy/status") { json(res, 200, { ok: true, ...getAutonomyStatus() }); return true; }
  if (req.method === "POST" && u.pathname === "/autonomy/tick") { json(res, 200, { ok: true, ...(await autonomyTick()) }); return true; }

  if (req.method === "GET" && u.pathname === "/breaker") {
    const owner = u.searchParams.get("owner");
    if (owner) { json(res, 200, { ok: true, breaker: breakerSummary(owner) }); return true; }
    json(res, 200, { ok: true, breakers: listBreakers() });
    return true;
  }
  if (req.method === "POST" && u.pathname === "/breaker/reset") {
    const b = await readBody(req);
    if (!b.owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    const reset = resetBreaker(String(b.owner), String(b.confirm || ""));
    json(res, reset.ok ? 200 : 400, { ok: reset.ok, error: reset.error, breaker: reset.status });
    return true;
  }

  if (req.method === "POST" && u.pathname === "/webhook/helius") {
    const secret = process.env.HELIUS_WEBHOOK_SECRET || "";
    if (secret) {
      const got = String(req.headers["authorization"] || u.searchParams.get("secret") || "");
      if (got !== secret && got !== `Bearer ${secret}`) return json(res, 401, { ok: false, error: "unauthorized" }), true;
    }
    const body = await readBody(req);
    const events: any[] = Array.isArray(body) ? body : (body?.events || [body]);
    const owner = u.searchParams.get("owner");
    const results: any[] = [];
    if (owner) {
      for (const ev of events.slice(0, 10)) {
        const text = `Vault webhook: ${ev?.type || "activity"} ${ev?.description || ev?.tokenTransfers?.[0]?.mint || ""}`.trim();
        const out = await proposeAction(text, { equityUsd: 0, rules });
        results.push({ type: ev?.type || null, skill: out.proposal.skill, proposal: out.proposal });
      }
    }
    json(res, 200, { ok: true, accepted: events.length, owner: owner || null, results });
    return true;
  }

  if (req.method === "GET" && u.pathname === "/tx/status") {
    const signature = u.searchParams.get("signature");
    if (!signature) return json(res, 400, { ok: false, error: "signature required" }), true;
    const r = await fetch(config.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[signature], { searchTransactionHistory: true }] }) });
    const j: any = await r.json();
    const status = j.result?.value?.[0] ?? null;
    const owner = u.searchParams.get("owner");
    let receipt = null;
    if (owner && status && !status.err && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
      const known = listReceipts(owner, 200).some((x) => x.signature === signature);
      if (!known) receipt = addReceipt(owner, { signature, kind: u.searchParams.get("kind") || "action", summary: u.searchParams.get("summary") || "", amountUsd: u.searchParams.get("amountUsd") ? Number(u.searchParams.get("amountUsd")) : null, tier: (u.searchParams.get("tier") as any) || null, decisionHash: u.searchParams.get("decisionHash") ?? null, equityHash: u.searchParams.get("equityHash") ?? null });
    }
    json(res, 200, { ok: true, signature, status, receipt });
    return true;
  }

  return false;
}
