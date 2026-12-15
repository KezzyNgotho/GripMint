import "dotenv/config";
import { Bot, InlineKeyboard } from "grammy";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN missing");
const agentUrl = process.env.AGENT_CORE_URL || "http://localhost:8787";
const cluster = process.env.SOLANA_CLUSTER || "devnet";

const bot = new Bot(token);
const pending = new Map<number, { quoteResponse?: any; swapTx?: string; approvalId?: string }>();
const approvals = new Map<string, { owner: string; amount: number; currentEquity: number; targetProgram: string; summary: string; why: string[] }>();

async function post(path: string, body: any) {
  const r = await fetch(`${agentUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json() as Promise<any>;
}
async function get(path: string) {
  const r = await fetch(`${agentUrl}${path}`);
  return r.json() as Promise<any>;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let agentConfig: any = {};
get("/config").then((j) => { agentConfig = j; }).catch(() => {});
function explorer(sig: string) {
  return `https://explorer.solana.com/tx/${sig}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
}
async function resolveOwner(chatId: number) {
  if (process.env.OWNER_PUBKEY) return process.env.OWNER_PUBKEY;
  const j = await get(`/state/link?channelId=tg:${chatId}`);
  return (j?.owner as string) || null;
}
function tierLine(tier: any) {
  if (!tier) return "";
  return `Tier: ${tier.label} (${tier.gate})\n${tier.headline}\n${(tier.reasons || []).map((r: string) => `- ${r}`).join("\n")}`;
}

function findPubkey(text: string): string | null {
  const m = text.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/);
  return m ? m[0] : null;
}

async function linkChat(ctx: any, owner: string) {
  if (!owner) return ctx.reply("Paste your vault owner pubkey, e.g. 'link 5GV1…'.");
  const j = await post("/state/link", { channelId: `tg:${ctx.chat.id}`, owner });
  if (!j?.ok) return ctx.reply(`Link failed: ${j?.error || "unknown error"}`);
  await ctx.reply(`Linked this chat to vault owner ${owner}.\nAsk me "how is my vault doing?" or "find a safe yield".`);
}

async function replyStatus(ctx: any) {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked yet. Paste your vault owner pubkey and I'll connect it.");
  const [st, cfg, eq] = await Promise.all([get(`/state?owner=${owner}`), get(`/config`), get(`/vault/equity?owner=${owner}`).catch(() => null)]);
  const s = st.stored || {};
  const oc = st.onchain?.state;
  const receipts = (s.receipts || []).length;
  await ctx.reply(
    `Vault ${owner}\nCluster: ${cfg.cluster}\nVault exists: ${st.onchain?.exists ? "yes" : "no"}${st.onchain?.vault ? ` (${st.onchain.vault})` : ""}\n` +
    `Paused: ${oc?.paused ?? s.paused ?? false}\n` +
    `Equity: $${eq?.totalUsd ?? "n/a"}\n` +
    `Rules: dailyLoss=${s.rules?.dailyLossBps ?? "?"}bps maxPos=${s.rules?.maxPositionBps ?? "?"}bps cooldown=${s.rules?.cooldownSecs ?? "?"}s\n` +
    `Last tier: ${s.lastTier || "n/a"}\nReceipts: ${receipts}\nSession on-chain: ${oc?.sessionActive ? "active" : "inactive"}`,
  );
}

async function replyEquity(ctx: any) {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked yet. Paste your vault owner pubkey and I'll connect it.");
  const eq = await get(`/vault/equity?owner=${owner}`);
  if (!eq.ok) return ctx.reply(`Equity read failed: ${eq.error || "rpc error"}`);
  const lines = (eq.accounts || []).map((a: any) => `${a.mint.slice(0, 6)}…${a.mint.slice(-4)}  ${a.uiAmount} = $${a.valueUsd}`).join("\n") || "No token accounts yet.";
  await ctx.reply(`Vault equity: $${eq.totalUsd}\nVault: ${eq.vault}\nAuthority: ${eq.vaultAuthority}\n\n${lines}`);
}

async function replyReceipts(ctx: any) {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked yet. Paste your vault owner pubkey and I'll connect it.");
  const j = await get(`/receipts?owner=${owner}&limit=5`);
  const list = j.receipts || [];
  const base = process.env.PUBLIC_BASE_URL || agentUrl;
  const card = `Weekly Mint card: ${base}/proof?owner=${encodeURIComponent(owner)}`;
  if (!list.length) return ctx.reply(`No receipts yet.\n\n${card}`);
  const lines = list.map((r: any) => `${r.kind}${r.amountUsd ? ` $${r.amountUsd}` : ""}${r.tier ? ` (${r.tier})` : ""}\n${r.summary}\n${r.explorerUrl}`);
  await ctx.reply(`Last ${list.length} receipt(s):\n\n${lines.join("\n\n")}\n\n${card}`);
}

async function replyMint(ctx: any) {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked yet. Paste your vault owner pubkey and I'll build your Weekly Mint card.");
  const p = await get(`/proof/weekly.json?owner=${owner}`);
  if (!p.ok) return ctx.reply(`Could not build the card: ${p.error || "unknown error"}`);
  const base = process.env.PUBLIC_BASE_URL || agentUrl;
  await ctx.reply(
    `Weekly Mint (${p.weekLabel})\n\n` +
    `Vault equity: $${Number(p.equityUsd || 0).toLocaleString()}\n` +
    `Actions this week: ${p.actionsThisWeek}\n` +
    `Cap breaches: ${p.capBreaches}\n` +
    `Guardrail proofs blocked on-chain: ${p.guardrailProofs}\n` +
    `Last risk tier: ${p.lastTier}\n\n` +
    `Card: ${base}/proof?owner=${encodeURIComponent(owner)}\nExplorer: ${p.explorerUrl}`,
  );
}

async function replyBreach(ctx: any) {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("Link a vault first by pasting your owner pubkey, then I can run the on-chain proof.");
  await ctx.reply("Alert Coral - submitting a deliberately unsafe action to devnet. Nothing real moves; the program should reject it.");
  const j = await post("/guardrail/test", { owner, kind: "whitelist" });
  if (!j.ok) return ctx.reply(`Proof could not run: ${j.error || "unknown error"}`);
  if (j.blocked) {
    return ctx.reply(
      `Alert Coral - the vault rejected the AI on-chain.\n\n` +
      `Attempt: ${j.label}\n` +
      `Program error: ${j.error.name}${j.error.code ? ` (${j.error.code})` : ""}\n` +
      `${j.error.message}\n\n` +
      `Verify the failed transaction: ${j.explorerUrl}`,
    );
  }
  return ctx.reply(`The guardrail did not block this action. That needs investigation.\n${j.explorerUrl || ""}`);
}

async function submit(signedBase64: string, owner: string, kind: string, summary: string) {
  const approval = await post("/approval/create", { serializedTxBase64: signedBase64, kind, owner, summary, confirm: "I_APPROVE_SEND" });
  if (!approval.ok) return { ok: false as const, error: approval.error || "approval failed" };
  const simulation = await post("/simulate", { serializedTxBase64: signedBase64, approvalId: approval.approvalId });
  if (!simulation.ok) return { ok: false as const, error: `simulation failed: ${simulation.error || "unknown error"}` };
  const sent = await post("/send", { serializedTxBase64: signedBase64, approvalId: approval.approvalId, confirm: "I_APPROVE_SEND" });
  if (!sent.ok) return { ok: false as const, error: sent.error || "send failed" };
  const sig = sent.data?.signature || sent.data;
  let status: any = null;
  for (let i = 0; i < 6; i++) {
    await sleep(1500);
    const st = await get(`/tx/status?signature=${sig}&owner=${owner}&kind=${kind}&summary=${encodeURIComponent(summary)}`);
    status = st.status;
    if (status?.confirmationStatus) break;
  }
  return { ok: true as const, signature: sig, status };
}

async function executeApproval(ctx: any, id: string, a: any) {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked. Paste your owner pubkey first.");
  const sessionKey = process.env.SESSION_PUBKEY;
  if (!sessionKey) return ctx.reply("Execute needs SESSION_PUBKEY set on the bot host (the on-chain delegated key).");
  const out = await post("/vault/execute-strategy", {
    owner,
    sessionKey,
    targetProgram: a.targetProgram,
    amount: a.amount,
    currentEquity: a.currentEquity,
    expectedOutAmount: 0,
    sign: true,
  });
  if (!out.ok) return ctx.reply(`Approve failed: ${out.error || "build error"}`);
  approvals.delete(id);
  const res = await submit(out.base64, owner, "execute_strategy", a.summary);
  if (!res.ok) return ctx.reply(`Approved, but send is blocked: ${res.error}. Set ALLOW_SEND=true on agent-core to execute.`);
  return ctx.reply(`Executed within on-chain limits.\nSig: ${res.signature}\nDone: ${res.status?.confirmationStatus || "pending"}\n${explorer(res.signature)}`);
}

bot.command("start", async (ctx) => {
  await ctx.reply(
    "GripMint (devnet). I'm a non-custodial vault agent — just talk to me normally.\n\n" +
    "Try: \"how is my vault doing?\", \"what's my equity?\", \"show my receipts\", or \"find a safe yield for my USDC\".\n\n" +
    "If this chat isn't linked yet, paste your vault owner pubkey and I'll connect it. Every transaction still needs simulation + explicit approval.",
    { reply_markup: new InlineKeyboard().text("Quote SOL->USDC", "quote").text("Status", "status").row().text("Rules", "rules") },
  );
});
bot.command("test_breach", async (ctx) => replyBreach(ctx));
bot.command("mint", async (ctx) => replyMint(ctx));
bot.command("rules", async (ctx) => ctx.reply("Guardrails: daily loss 3%, max position 25%, cooldown 60s, whitelisted programs only, owner-only withdraw, scoped session key."));
bot.command("status", async (ctx) => replyStatus(ctx));
bot.command("equity", async (ctx) => replyEquity(ctx));
bot.command("link", async (ctx) => linkChat(ctx, (ctx.match || "").toString().trim()));
bot.command("pause", async (ctx) => {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked. Use /link <OWNER_PUBKEY>.");
  const out = await post("/vault/pause", { owner, paused: true, sign: true });
  if (!out.ok) return ctx.reply(`Pause failed: ${out.error || "build error"}`);
  const res = await submit(out.base64, owner, "pause", "Owner paused the agent session");
  if (!res.ok) return ctx.reply(`Pause built but send blocked: ${res.error}. Set ALLOW_SEND=true on agent-core.`);
  await ctx.reply(`Paused. Session key can no longer execute.\nSig: ${res.signature}\nDone: ${res.status?.confirmationStatus || "pending"}\n${explorer(res.signature)}`);
});
bot.command("resume", async (ctx) => {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked. Use /link <OWNER_PUBKEY>.");
  const out = await post("/vault/pause", { owner, paused: false, sign: true });
  if (!out.ok) return ctx.reply(`Resume failed: ${out.error || "build error"}`);
  const res = await submit(out.base64, owner, "resume", "Owner resumed the agent session");
  if (!res.ok) return ctx.reply(`Resume built but send blocked: ${res.error}. Set ALLOW_SEND=true on agent-core.`);
  await ctx.reply(`Resumed. Agent may act within limits again.\nSig: ${res.signature}\nDone: ${res.status?.confirmationStatus || "pending"}\n${explorer(res.signature)}`);
});
bot.command("withdraw", async (ctx) => {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked. Use /link <OWNER_PUBKEY>.");
  const amount = (ctx.match || "").toString().trim();
  if (!amount || !/^\d+$/.test(amount)) return ctx.reply("Usage: /withdraw <amount_in_atomic_units>");
  const mint = process.env.MINT;
  const vaultTokenAccount = process.env.VAULT_TOKEN_ACCOUNT;
  const ownerTokenAccount = process.env.OWNER_TOKEN_ACCOUNT;
  if (!mint || !vaultTokenAccount || !ownerTokenAccount) {
    return ctx.reply("Withdraw needs MINT, VAULT_TOKEN_ACCOUNT, OWNER_TOKEN_ACCOUNT set on the bot host (owner-only, non-custodial).");
  }
  const out = await post("/vault/withdraw", { owner, amount, mint, vaultTokenAccount, ownerTokenAccount, sign: true });
  if (!out.ok) return ctx.reply(`Withdraw failed: ${out.error || "build error"}`);
  const res = await submit(out.base64, owner, "withdraw", `Owner withdrew ${amount} atomic units`);
  if (!res.ok) return ctx.reply(`Withdraw built but send blocked: ${res.error}. Set ALLOW_SEND=true on agent-core.`);
  await ctx.reply(`Withdraw sent to owner-only account.\nSig: ${res.signature}\nDone: ${res.status?.confirmationStatus || "pending"}\n${explorer(res.signature)}`);
});
bot.command("delegate", async (ctx) => {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked. Use /link <OWNER_PUBKEY>.");
  const parts = (ctx.match || "").toString().trim().split(/\s+/).filter(Boolean);
  const sessionKey = parts[0];
  if (!sessionKey) return ctx.reply("Usage: /delegate <SESSION_PUBKEY> [expiresAtUnix] [canRebalance=true]");
  const expiresAt = Number(parts[1] || 0);
  const canRebalance = parts[2] ? parts[2].toLowerCase() === "true" : true;
  const out = await post("/vault/delegate", { owner, sessionKey, expiresAt, canRebalance, sign: true });
  if (!out.ok) return ctx.reply(`Delegate failed: ${out.error || "build error"}`);
  const res = await submit(out.base64, owner, "delegate_session", "Delegated scoped session key");
  if (!res.ok) return ctx.reply(`Delegate built but send blocked: ${res.error}. Set ALLOW_SEND=true on agent-core.`);
  await ctx.reply(`Session delegated.\nSession: ${sessionKey}\nExpires: ${expiresAt || "7-day default"}\nSig: ${res.signature}\nDone: ${res.status?.confirmationStatus || "pending"}\n${explorer(res.signature)}`);
});
bot.command("deposit", async (ctx) => {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked. Use /link <OWNER_PUBKEY>.");
  const amount = (ctx.match || "").toString().trim();
  if (!amount || !/^\d+$/.test(amount)) return ctx.reply("Usage: /deposit <amount_in_atomic_units>");
  const mint = process.env.MINT;
  const vaultTokenAccount = process.env.VAULT_TOKEN_ACCOUNT;
  const ownerTokenAccount = process.env.OWNER_TOKEN_ACCOUNT;
  if (!mint || !vaultTokenAccount || !ownerTokenAccount) {
    return ctx.reply("Deposit needs MINT, VAULT_TOKEN_ACCOUNT, OWNER_TOKEN_ACCOUNT set on the bot host (non-custodial).");
  }
  const out = await post("/vault/deposit", { owner, amount, mint, vaultTokenAccount, ownerTokenAccount, sign: true });
  if (!out.ok) return ctx.reply(`Deposit failed: ${out.error || "build error"}`);
  const res = await submit(out.base64, owner, "deposit", `Owner deposited ${amount} atomic units`);
  if (!res.ok) return ctx.reply(`Deposit built but send blocked: ${res.error}. Set ALLOW_SEND=true on agent-core.`);
  await ctx.reply(`Deposit sent.\nSig: ${res.signature}\nDone: ${res.status?.confirmationStatus || "pending"}\n${explorer(res.signature)}`);
});
bot.command("execute", async (ctx) => {
  const owner = await resolveOwner(ctx.chat!.id);
  if (!owner) return ctx.reply("No vault linked. Use /link <OWNER_PUBKEY>.");
  const sessionKey = process.env.SESSION_PUBKEY;
  if (!sessionKey) return ctx.reply("Execute needs SESSION_PUBKEY set on the bot host (the on-chain delegated key).");
  const parts = (ctx.match || "").toString().trim().split(/\s+/).filter(Boolean);
  const targetProgram = parts[0];
  const amount = parts[1];
  if (!targetProgram || !amount || !/^\d+$/.test(amount)) return ctx.reply("Usage: /execute <TARGET_PROGRAM> <amount_atomic> [currentEquityUsd] [expectedOutAmount]");
  let currentEquity = Number(parts[2] || 0);
  if (!currentEquity) {
    try { const eq = await get(`/vault/equity?owner=${owner}`); currentEquity = Math.round(Number(eq.totalUsd || 0)); } catch {}
  }
  const expectedOutAmount = Number(parts[3] || 0);
  const out = await post("/vault/execute-strategy", { owner, sessionKey, targetProgram, amount, currentEquity, expectedOutAmount, sign: true });
  if (!out.ok) return ctx.reply(`Execute failed: ${out.error || "build error"}`);
  const res = await submit(out.base64, owner, "execute_strategy", "Executed whitelisted strategy within limits");
  if (!res.ok) return ctx.reply(`Execute built but send blocked: ${res.error}. Set ALLOW_SEND=true on agent-core.`);
  await ctx.reply(`Strategy executed within on-chain limits.\nSig: ${res.signature}\nDone: ${res.status?.confirmationStatus || "pending"}\n${explorer(res.signature)}`);
});
bot.command("receipts", async (ctx) => replyReceipts(ctx));

bot.callbackQuery("rules", async (ctx) => { await ctx.answerCallbackQuery(); await ctx.reply("Guardrails: daily loss 3%, max position 25%, cooldown 60s, whitelisted programs only, owner-only withdraw."); });
bot.callbackQuery("status", async (ctx) => { await ctx.answerCallbackQuery(); await ctx.reply("Use /status to read your linked vault, tier, rules, and receipts."); });

bot.callbackQuery(/^apv:(.+)$/, async (ctx) => {
  const a = approvals.get(ctx.match[1]);
  if (!a) { await ctx.answerCallbackQuery("Expired"); return ctx.reply("That approval expired. Ask me again."); }
  await ctx.answerCallbackQuery("Executing...");
  return executeApproval(ctx, ctx.match[1], a);
});

bot.callbackQuery(/^rej:(.+)$/, async (ctx) => {
  approvals.delete(ctx.match[1]);
  await ctx.answerCallbackQuery("Rejected");
  return ctx.reply("Rejected - no transaction was built or sent.");
});

bot.callbackQuery(/^why:(.+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const a = approvals.get(ctx.match[1]);
  if (!a) return ctx.reply("That explanation expired. Ask me again and I'll explain the next plan.");
  const lines = a.why.length ? a.why : ["This plan only acts inside the limits stored on your vault."];
  return ctx.reply(
    `Why this move?\n\n${lines.join("\n")}\n\n` +
    `In plain terms: your money stays in your vault, a limited session key can only call approved programs, and the smart contract enforces a daily loss cap, a position cap, a cooldown, and an allowlist on-chain - not just in a prompt.`,
  );
});

bot.callbackQuery("quote", async (ctx) => {
  await ctx.answerCallbackQuery("Quoting...");
  const j = await post("/quote", { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: 1000000, slippageBps: 50 });
  const s = pending.get(ctx.chat!.id) || {}; s.quoteResponse = j.quoteResponse; pending.set(ctx.chat!.id, s);
  await ctx.reply(`Jupiter quote (1 SOL -> USDC):\noutAmount=${j.data?.outAmount}\nroute=${j.data?.routePlan?.length || 0} hop(s)\n\nNext: /build <YOUR_PUBKEY> then /simulate then /approve_send`, { reply_markup: new InlineKeyboard().text("Simulate (after build)", "simulate") });
});

bot.command("quote", async (ctx) => {
  const j = await post("/quote", { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: 1000000, slippageBps: 50 });
  const s = pending.get(ctx.chat!.id) || {}; s.quoteResponse = j.quoteResponse; pending.set(ctx.chat!.id, s);
  await ctx.reply(`Quote ok=${j.ok} outAmount=${j.data?.outAmount} source=${j.data?.source}. Use /build <PUBKEY>.`);
});

bot.command("build", async (ctx) => {
  const userPublicKey = (ctx.match || "").toString().trim();
  if (!userPublicKey) return ctx.reply("Usage: /build <YOUR_SOLANA_PUBLIC_KEY>");
  const s = pending.get(ctx.chat!.id) || {};
  if (!s.quoteResponse) return ctx.reply("No quote found. Run /quote first.");
  const j = await post("/build-swap", { quoteResponse: s.quoteResponse, userPublicKey });
  s.swapTx = j.data?.swapTransaction; s.approvalId = j.approvalId; pending.set(ctx.chat!.id, s);
  await ctx.reply(`Build ok=${j.ok}\napprovalId=${j.approvalId || "n/a"}\ntxBytes(base64 len)=${(s.swapTx || "").length}\n\nGate: ${j.gate || "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED"}\nUse /simulate then /approve_send.`);
});

bot.command("simulate", async (ctx) => {
  const s = pending.get(ctx.chat!.id);
  if (!s?.swapTx) return ctx.reply("No built tx. Run /quote then /build <PUBKEY>.");
  const j = await post("/simulate", { serializedTxBase64: s.swapTx, approvalId: s.approvalId, rpcUrl: process.env.RPC_URL || undefined });
  const v = j.data?.value;
  await ctx.reply(`Simulate ok=${j.ok}\nerr=${JSON.stringify(v?.err ?? j.error ?? null)}\nunits=${v?.unitsConsumed ?? "n/a"}\n\n${j.ok ? "Simulation passed. Send still blocked unless server ALLOW_SEND=true and you /approve_send." : "Simulation failed; do not send."}`);
});
bot.callbackQuery("simulate", async (ctx) => { await ctx.answerCallbackQuery(); await ctx.reply("Use /simulate after /build <PUBKEY>."); });

bot.command("approve_send", async (ctx) => {
  const s = pending.get(ctx.chat!.id);
  if (!s?.swapTx) return ctx.reply("No built tx.");
  const j = await post("/send", { serializedTxBase64: s.swapTx, approvalId: s.approvalId, confirm: "I_APPROVE_SEND", rpcUrl: process.env.RPC_URL || undefined });
  await ctx.reply(`Send result: ok=${j.ok}\n${JSON.stringify(j.data || j.error)}`);
});

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text.trim();
  if (text.startsWith("/")) return;
  const lower = text.toLowerCase();
  const owner = await resolveOwner(ctx.chat!.id);
  const pk = findPubkey(text);

  if (pk && (!owner || /\b(link|connect|attach|owner|wallet|vault)\b/.test(lower))) return linkChat(ctx, pk);

  if (/^(hi|hello|hey|yo|gm|help|what can you do|how (do|does) (you|this) work)\b/.test(lower)) {
    const who = owner ? `This chat is linked to ${owner}.` : "No vault linked yet — paste your vault owner pubkey and I'll connect it.";
    return ctx.reply(
      `Hey — I'm GripMint's devnet vault agent.\n\n` +
      `Talk to me naturally: "how is my vault doing?", "what's my equity?", "show my receipts", or "find a safe yield for my USDC".\n\n` +
      `${who}\n\n` +
      `I never send without your tap: plans need simulation and an explicit Approve.`,
    );
  }

  if (/\b(break|breach|exploit|attack)\b/.test(lower) && /\b(test|try|guardrail|on[- ]?chain|vault|me)\b/.test(lower)) return replyBreach(ctx);
  if (/\b(weekly|mint card|summary card|proof card)\b/.test(lower)) return replyMint(ctx);

  if (/\b(status|overview|how('| i)?s my vault|how.*(vault|doing)|vault state|what.*vault)\b/.test(lower)) return replyStatus(ctx);
  if (/\b(equity|balance|how much|holdings|portfolio|worth)\b/.test(lower)) return replyEquity(ctx);
  if (/\b(receipts?|history|transactions|activity|log)\b/.test(lower)) return replyReceipts(ctx);

  if (/\b(pause|freeze|stop|resume|unpause)\b/.test(lower)) {
    return ctx.reply("Pause/resume changes the vault on-chain, so it needs an explicit /pause or /resume from the owner. I won't do that from casual chat.");
  }
  if (/\b(link|connect|attach)\b/.test(lower)) {
    return ctx.reply(owner ? `Already linked to ${owner}.` : "Paste your vault owner pubkey (a long base58 string) and I'll connect it.");
  }

  const equityUsd = Number(process.env.EQUITY_USD || 0);
  const plan = await post("/chat", { text, ...(equityUsd > 0 ? { equityUsd } : {}), owner: owner || undefined });
  const p = plan.proposal || {};
  const lines = Array.isArray(p.explanation) ? p.explanation.join("\n") : (plan.plan?.summary || "No plan.");
  const reason = plan.preflight?.ok ? "Preflight OK." : `Preflight blocked: ${(plan.preflight?.reasons || []).join(", ") || "n/a"}`;
  const rulesKb = new InlineKeyboard().text("Quote SOL->USDC", "quote").text("Rules", "rules");
  if ((p.action || "") === "no_action") {
    return ctx.reply(lines, { reply_markup: rulesKb });
  }
  if (!owner) {
    return ctx.reply(`${lines}\n\n${reason}\n\nPaste your vault owner pubkey to link this chat, then I can execute after your approval.`, { reply_markup: rulesKb });
  }
  const tier = plan.tier;
  if (tier?.tier === "coral") {
    return ctx.reply(
      `Alert Coral - blocked before signing.\n\n${lines}\n\n${(tier.reasons || []).join("\n")}\n\n${reason}`,
      { reply_markup: rulesKb },
    );
  }
  const id = Math.random().toString(36).slice(2, 10);
  const amount = Math.max(1, Math.round(Number(p.amountUsd || 0)));
  const currentEquity = Math.max(1000, Math.round(Number(plan.equityUsd || 0)) || 1000);
  approvals.set(id, {
    owner,
    amount,
    currentEquity,
    targetProgram: p.targetProgram || "11111111111111111111111111111111",
    summary: String(lines).slice(0, 140),
    why: [...(p.explanation || []), p.riskNote].filter(Boolean).map(String),
  });
  const label = tier?.tier === "mint" ? "Execute (within limits)" : "Approve";
  if (tier?.tier === "mint" && agentConfig.autoExecuteMint) {
    await ctx.reply("Auto-send is disabled. Every action requires an explicit tap.");
  }
  const keyboard = new InlineKeyboard()
    .text(label, `apv:${id}`)
    .text("Reject", `rej:${id}`)
    .row()
    .text("Why?", `why:${id}`);
  await ctx.reply(
    `${tier?.headline || "Action proposal"}\n\n${lines}\n\n${reason}\n\n${tier?.reasons?.join("\n") || "No additional tier reasons."}\n\nThis proposal is not sent until you tap Approve.`,
    { reply_markup: keyboard },
  );
});

bot.start();
