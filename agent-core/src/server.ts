import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { handleMessage } from "./index.js";
import { proposeAction } from "./intelligence.js";
import { quoteJupiter, buildJupiterSwap, simulateTx, sendTx, getPricePyth, getYields } from "./mcp-tools/index.js";
import { config } from "./config.js";
import { getSignerMode } from "./signer.js";
import { buildDelegateSessionTx, buildDepositTx, buildExecuteStrategyTx, buildExecuteTransferTx, buildInitializeVaultTx, vaultStatus } from "./vault-endpoints.js";

const rules = { dailyLossBps: 300, maxPositionBps: 2500, cooldownSecs: 60, allowedPrograms: ["11111111111111111111111111111111"] };
const signer = getSignerMode();
const pending = new Map<string, any>();

const html = `<!doctype html>
<html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>GripMint</title>
<style>
:root{--bg:#0B1120;--card:#1E293B;--border:#334155;--mint:#10B981;--mint2:#34D399;--blue:#60A5FA;--amber:#F59E0B;--coral:#F43F5E;--text:#FFFFFF;--muted:#94A3B8}
*{box-sizing:border-box} body{margin:0;font-family:Inter,system-ui,sans-serif;background:var(--bg);color:var(--text)}
.wrap{max-width:1120px;margin:0 auto;padding:24px} .hero{display:flex;gap:20px;align-items:center;margin-bottom:20px}
.hero img{width:84px;height:84px;border-radius:20px;border:1px solid var(--border);object-fit:cover}
h1{margin:0;font-family:"Space Grotesk",system-ui,sans-serif;font-size:40px} p{color:var(--muted)}
.grid{display:grid;grid-template-columns:1.1fr .9fr;gap:16px} .card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:18px}
label{display:block;font-size:13px;color:var(--muted);margin:10px 0 6px} input,textarea{width:100%;background:#0f172a;color:var(--text);border:1px solid var(--border);border-radius:10px;padding:12px}
button{background:var(--mint);color:#0B1120;border:0;border-radius:10px;padding:12px 16px;font-weight:700;cursor:pointer} button:hover{background:var(--mint2)}
button.secondary{background:#334155;color:white} button.danger{background:var(--coral);color:white}
.row{display:flex;gap:10px}.pill{display:inline-block;padding:6px 10px;border-radius:999px;font-size:12px;margin-right:8px}
.ok{background:rgba(16,185,129,.15);color:var(--mint)} .warn{background:rgba(245,158,11,.15);color:var(--amber)} .bad{background:rgba(244,63,94,.15);color:var(--coral)} .info{background:rgba(96,165,250,.15);color:var(--blue)}
pre{white-space:pre-wrap;word-break:break-word;background:#0f172a;padding:12px;border-radius:10px;border:1px solid var(--border);color:#dbeafe;max-height:340px;overflow:auto}
.small{font-size:12px;color:var(--muted)}
</style></head>
<body><div class="wrap">
  <div class="hero">
    <img src="/icon.jpg" alt="GripMint"/>
    <div>
      <h1>GripMint <span style="color:var(--mint)">$GMINT</span></h1>
      <p>Unbreakable grip on your risk. Autonomous minting of your yield. <span class="pill info">devnet default</span><span class="pill ok">non-custodial vault</span><span class="pill warn">approval required</span></p>
    </div>
  </div>
  <div class="grid">
    <div class="card">
      <h3 style="margin-top:0">Plan / Quote / Build / Simulate</h3>
      <label>Intent</label>
      <textarea id="msg" rows="3">Grow 200 USDC in safe yield with low risk</textarea>
      <div class="row">
        <div style="flex:1"><label>Input mint (SOL default)</label><input id="inputMint" value="So11111111111111111111111111111111111111112"/></div>
        <div style="flex:1"><label>Output mint (USDC)</label><input id="outputMint" value="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"/></div>
      </div>
      <div class="row">
        <div style="flex:1"><label>Amount (atomic units)</label><input id="amount" value="1000000"/></div>
        <div style="flex:1"><label>User public key (for build)</label><input id="user" placeholder="wallet pubkey"/></div>
      </div>
      <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
        <button id="plan">Chat/Plan (AI)</button>
        <button id="quote" class="secondary">Quote</button>
        <button id="build" class="secondary">Build swap tx</button>
        <button id="sim" class="secondary">Simulate</button>
        <button id="send" class="danger">Send (blocked)</button>
      </div>
      <p class="small">Send is blocked unless server has <code>ALLOW_SEND=true</code> AND you pass explicit approval. No private keys stored.</p>
      <label>Result</label>
      <pre id="out">Ready.</pre>
    </div>
    <div class="card">
      <h3 style="margin-top:0">Vault guardrails (on-chain)</h3>
      <div class="pill ok">Owner-only withdraw</div><div class="pill info">Scoped session key</div><div class="pill warn">Simulate first</div>
      <label>Daily loss cap</label><input value="3% (300 bps)" />
      <label>Max position / action</label><input value="25% (2500 bps)" />
      <label>Cooldown</label><input value="60 seconds" />
      <label>Whitelisted programs</label><input value="Configured per vault" />
      <p class="small">Live now: Jupiter quote + swap-build + RPC simulate/send endpoint wiring (gated). Cluster/RPC configurable via env (<code>SOLANA_CLUSTER</code>, <code>SOLANA_RPC_URL</code>). Pyth/Kamino/Marginfi adapters: best-effort real fetch + safe fallback. Send requires explicit approval + <code>ALLOW_SEND=true</code>; signer mode: <span id="signer">loading...</span>.</p>
      <p class="small">Vault E2E: <code>/vault/status</code>, <code>/vault/initialize</code>, <code>/vault/delegate</code>, <code>/vault/deposit</code>, <code>/vault/execute-transfer</code> (build/sign+simulate+explicit send gate).</p>
      <p class="small">Telegram: <code>/quote</code> → <code>/build &lt;PUBKEY&gt;</code> → <code>/simulate</code> → <code>/approve_send</code> (same gated API).</p>
      <pre id="cfg" class="small">loading config...</pre>
      <pre id="tx" class="small">No built tx yet.</pre>
    </div>
  </div>
</div>
<script>
let lastQuote=null,lastSwapTx=null,lastApproval=null;
fetch('/config').then(r=>r.json()).then(j=>{document.getElementById('cfg').textContent=JSON.stringify(j,null,2); document.getElementById('signer').textContent=j.signer?.mode||'none';}).catch(()=>{});
const out=document.getElementById('out'); const tx=document.getElementById('tx');
async function post(url,body){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}); return r.json();}
document.getElementById('plan').onclick=async()=>{out.textContent='Planning...'; out.textContent=JSON.stringify(await post('/chat',{text:msg.value,equityUsd:Number(eq.value||0)}),null,2);}
document.getElementById('quote').onclick=async()=>{out.textContent='Quoting...'; const j=await post('/quote',{inputMint:inputMint.value,outputMint:outputMint.value,amount:Number(amount.value),slippageBps:50}); lastQuote=j.quoteResponse||j.data?.quoteResponse||null; out.textContent=JSON.stringify(j,null,2);}
document.getElementById('build').onclick=async()=>{out.textContent='Building...'; const j=await post('/build-swap',{quoteResponse:lastQuote,userPublicKey:user.value}); lastSwapTx=j.data?.swapTransaction||null; if(j.approvalId) lastApproval=j.approvalId; tx.textContent=lastSwapTx?('swapTransaction(base64) len='+lastSwapTx.length+' approvalId='+lastApproval):JSON.stringify(j,null,2); out.textContent=JSON.stringify(j,null,2);}
document.getElementById('sim').onclick=async()=>{out.textContent='Simulating...'; const rpc=prompt('RPC URL (use mainnet RPC for Jupiter mainnet tx, or devnet for devnet tx):','https://api.mainnet-beta.solana.com')||undefined; out.textContent=JSON.stringify(await post('/simulate',{serializedTxBase64:lastSwapTx,approvalId:lastApproval,rpcUrl:rpc}),null,2);}
document.getElementById('send').onclick=async()=>{const rpc=prompt('RPC URL','https://api.mainnet-beta.solana.com')||undefined; out.textContent='Sending (requires approval+ALLOW_SEND)...'; out.textContent=JSON.stringify(await post('/send',{serializedTxBase64:lastSwapTx,approvalId:lastApproval,confirm:"I_APPROVE_SEND",rpcUrl:rpc}),null,2);}
</script></body></html>`;

function json(res: http.ServerResponse, code: number, body: any) {
  res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" });
  res.end(JSON.stringify(body));
}
async function readBody(req: http.IncomingMessage) {
  let body = ""; for await (const c of req) body += c; return body ? JSON.parse(body) : {};
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" }); res.end(); return; }
  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); return; }
  if (req.method === "GET" && req.url === "/icon.jpg") {
    const p = path.resolve(process.cwd(), "apps/web/public/icon.jpg");
    if (fs.existsSync(p)) { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(fs.readFileSync(p)); return; }
  }
  try {
    if (req.method === "POST" && req.url === "/plan") {
      const { text = "", equityUsd = 0 } = await readBody(req);
      return json(res, 200, await handleMessage(text, rules, Number(equityUsd)));
    }
    if (req.method === "POST" && req.url === "/chat") {
      const b = await readBody(req);
      const out = await proposeAction(String(b.text||""), { equityUsd: Number(b.equityUsd||0), rules });
      // deterministic preflight on proposal
      const plan = { skill: out.proposal.skill, summary: out.proposal.explanation.join(' '), amountUsd: out.proposal.amountUsd ?? undefined, targetProgram: out.proposal.targetProgram ?? undefined, requiresApproval: true as const, checks: [] as string[] };
      const { preflight } = await import('./policy.js');
      const pf = preflight(plan as any, rules, Number(b.equityUsd||0));
      return json(res, 200, { ok:true, ...out, preflight: pf, gate: "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED" });
    }
    if (req.method === "POST" && req.url === "/quote") {
      const b = await readBody(req);
      const q = await quoteJupiter(b.inputMint, b.outputMint, Number(b.amount), Number(b.slippageBps ?? 50));
      if (!q.ok) return json(res, 400, q);
      return json(res, 200, { ok: true, quoteResponse: q.data.quoteResponse, data: q.data });
    }
    if (req.method === "POST" && req.url === "/build-swap") {
      const b = await readBody(req);
      if (!b.userPublicKey) return json(res, 400, { ok: false, error: "userPublicKey required" });
      let quoteResponse = b.quoteResponse;
      if (!quoteResponse) {
        const q = await quoteJupiter(b.inputMint, b.outputMint, Number(b.amount), Number(b.slippageBps ?? 50));
        if (!q.ok) return json(res, 400, q);
        quoteResponse = q.data.quoteResponse;
      }
      const built = await buildJupiterSwap(quoteResponse, b.userPublicKey);
      if (!built.ok) return json(res, 400, built);
      const approvalId = crypto.randomUUID();
      pending.set(approvalId, { kind: "jupiter-swap", createdAt: Date.now(), userPublicKey: b.userPublicKey, quoteResponse, tx: built.data.swapTransaction, simulated: false });
      return json(res, 200, { ok: true, approvalId, gate: "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED", data: built.data });
    }
    if (req.method === "POST" && req.url === "/simulate") {
      const b = await readBody(req);
      const sim = await simulateTx(b.serializedTxBase64, b.rpcUrl || config.rpcUrl);
      if (b.approvalId && pending.has(b.approvalId) && sim.ok) pending.get(b.approvalId).simulated = true;
      return json(res, sim.ok ? 200 : 400, sim);
    }
    if (req.method === "POST" && req.url === "/send") {
      const b = await readBody(req);
      if (b.confirm !== "I_APPROVE_SEND") return json(res, 400, { ok: false, error: "explicit confirm=I_APPROVE_SEND required" });
      const p = b.approvalId ? pending.get(b.approvalId) : null;
      if (b.approvalId && !p) return json(res, 400, { ok: false, error: "unknown/expired approvalId" });
      if (p && !p.simulated) return json(res, 400, { ok: false, error: "simulate before send" });
      const tx = b.serializedTxBase64 || p?.tx;
      const sent = await sendTx(tx, b.rpcUrl || config.rpcUrl);
      if (sent.ok && b.approvalId) pending.delete(b.approvalId);
      return json(res, sent.ok ? 200 : 400, sent);
    }
    if (req.method === "GET" && req.url === "/config") {
      return json(res, 200, { ok: true, cluster: config.cluster, rpcUrl: config.rpcUrl, jupiterBaseUrl: config.jupiterBaseUrl, allowSend: config.allowSend, koraRpcUrl: config.koraRpcUrl || null, signer, programId: config.programId });
    }
    if (req.method === "GET" && req.url?.startsWith("/vault/status")) {
      const u = new URL(req.url, "http://localhost"); const owner = u.searchParams.get("owner");
      if (!owner) return json(res, 400, { ok:false, error:"owner required" });
      return json(res, 200, await vaultStatus(owner));
    }
    if (req.method === "POST" && req.url === "/vault/initialize") return json(res, 200, await buildInitializeVaultTx(await readBody(req)));
    if (req.method === "POST" && req.url === "/vault/deposit") return json(res, 200, await buildDepositTx(await readBody(req)));
    if (req.method === "POST" && req.url === "/vault/delegate") return json(res, 200, await buildDelegateSessionTx(await readBody(req)));
    if (req.method === "POST" && req.url === "/vault/execute-strategy") return json(res, 200, await buildExecuteStrategyTx(await readBody(req)));
    if (req.method === "POST" && req.url === "/vault/execute-transfer") return json(res, 200, await buildExecuteTransferTx(await readBody(req)));
    if (req.method === "GET" && req.url === "/yields") return json(res, 200, await getYields());
    if (req.method === "GET" && req.url === "/price") return json(res, 200, await getPricePyth("SOL/USD"));
    if (req.method === "GET" && req.url?.startsWith("/tx/status")) {
      const u = new URL(req.url, "http://localhost"); const sig = u.searchParams.get("signature");
      if (!sig) return json(res, 400, { ok:false, error:"signature required" });
      const r = await fetch(config.rpcUrl, { method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({jsonrpc:"2.0",id:1,method:"getSignatureStatuses",params:[[sig],{searchTransactionHistory:true}]}) });
      const j:any = await r.json();
      return json(res, 200, { ok:true, signature:sig, status:j.result?.value?.[0] ?? null });
    }
    return json(res, 200, { ok: true, service: "gripmint-agent-core", devnetDefault: config.cluster !== "mainnet-beta", cluster: config.cluster, endpoints: ["/", "/plan", "/quote", "/build-swap", "/simulate", "/send", "/config", "/yields", "/price", "/chat", "/vault/status", "/vault/initialize", "/vault/deposit", "/vault/delegate", "/vault/execute-strategy", "/vault/execute-transfer", "/tx/status"] });
  } catch (e: any) {
    return json(res, 500, { ok: false, error: e?.message || "error" });
  }
});

server.listen(8787, () => console.log("agent-core listening on :8787"));
