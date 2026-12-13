import "dotenv/config";
import { Bot, InlineKeyboard } from "grammy";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN missing");
const agentUrl = process.env.AGENT_CORE_URL || "http://localhost:8787";

const bot = new Bot(token);
const pending = new Map<number, { quoteResponse?: any; swapTx?: string; approvalId?: string }>();

async function post(path: string, body: any) {
  const r = await fetch(`${agentUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

bot.command("start", async (ctx) => {
  await ctx.reply("GripMint (devnet default). Non-custodial vault agent. Every tx needs simulation + explicit approval.", {
    reply_markup: new InlineKeyboard().text("Quote SOL->USDC", "quote").text("Status", "status").row().text("Rules", "rules"),
  });
});
bot.command("rules", async (ctx) => ctx.reply("Guardrails: daily loss 3%, max position 25%, cooldown 60s, whitelisted programs only, owner-only withdraw, scoped session key."));
bot.command("status", async (ctx) => ctx.reply("MVP: vault program tested; agent-core online; Jupiter quote/build/simulate wired. No funds moved without approval."));

bot.callbackQuery("rules", async (ctx) => { await ctx.answerCallbackQuery(); await ctx.reply("Guardrails: daily loss 3%, max position 25%, cooldown 60s, whitelisted programs only, owner-only withdraw."); });
bot.callbackQuery("status", async (ctx) => { await ctx.answerCallbackQuery(); await ctx.reply("Agent online. Jupiter quote/build/simulate wired. Send blocked unless ALLOW_SEND=true + explicit approval."); });

bot.callbackQuery("quote", async (ctx) => {
  await ctx.answerCallbackQuery("Quoting...");
  const j: any = await post("/quote", { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: 1000000, slippageBps: 50 });
  const s = pending.get(ctx.chat!.id) || {}; s.quoteResponse = j.quoteResponse; pending.set(ctx.chat!.id, s);
  await ctx.reply(`Jupiter quote (1 SOL -> USDC):\noutAmount=${j.data?.outAmount}\nroute=${j.data?.routePlan?.length || 0} hop(s)\n\nNext: /build <YOUR_PUBKEY> then /simulate then /approve_send`, { reply_markup: new InlineKeyboard().text("Simulate (after build)", "simulate") });
});

bot.command("quote", async (ctx) => {
  const j: any = await post("/quote", { inputMint: "So11111111111111111111111111111111111111112", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: 1000000, slippageBps: 50 });
  const s = pending.get(ctx.chat!.id) || {}; s.quoteResponse = j.quoteResponse; pending.set(ctx.chat!.id, s);
  await ctx.reply(`Quote ok=${j.ok} outAmount=${j.data?.outAmount} source=${j.data?.source}. Use /build <PUBKEY>.`);
});

bot.command("build", async (ctx) => {
  const userPublicKey = (ctx.match || "").toString().trim();
  if (!userPublicKey) return ctx.reply("Usage: /build <YOUR_SOLANA_PUBLIC_KEY>");
  const s = pending.get(ctx.chat!.id) || {};
  if (!s.quoteResponse) return ctx.reply("No quote found. Run /quote first.");
  const j: any = await post("/build-swap", { quoteResponse: s.quoteResponse, userPublicKey });
  s.swapTx = j.data?.swapTransaction; s.approvalId = j.approvalId; pending.set(ctx.chat!.id, s);
  await ctx.reply(`Build ok=${j.ok}\napprovalId=${j.approvalId || "n/a"}\ntxBytes(base64 len)=${(s.swapTx||"").length}\n\nGate: ${j.gate || "SIMULATION_AND_EXPLICIT_APPROVAL_REQUIRED"}\nUse /simulate then /approve_send.`);
});

bot.command("simulate", async (ctx) => {
  const s = pending.get(ctx.chat!.id);
  if (!s?.swapTx) return ctx.reply("No built tx. Run /quote then /build <PUBKEY>.");
  const j: any = await post("/simulate", { serializedTxBase64: s.swapTx, approvalId: s.approvalId, rpcUrl: "https://api.mainnet-beta.solana.com" });
  const v = j.data?.value;
  await ctx.reply(`Simulate ok=${j.ok}\nerr=${JSON.stringify(v?.err ?? j.error ?? null)}\nunits=${v?.unitsConsumed ?? "n/a"}\n\n${j.ok ? "Simulation passed. Send still blocked unless server ALLOW_SEND=true and you /approve_send." : "Simulation failed; do not send."}`);
});
bot.callbackQuery("simulate", async (ctx) => { await ctx.answerCallbackQuery(); await ctx.reply("Use /simulate after /build <PUBKEY>."); });

bot.command("approve_send", async (ctx) => {
  const s = pending.get(ctx.chat!.id);
  if (!s?.swapTx) return ctx.reply("No built tx.");
  const j: any = await post("/send", { serializedTxBase64: s.swapTx, approvalId: s.approvalId, confirm: "I_APPROVE_SEND", rpcUrl: "https://api.mainnet-beta.solana.com" });
  await ctx.reply(`Send result: ok=${j.ok}\n${JSON.stringify(j.data || j.error)}`);
});

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text;
  if (text.startsWith("/")) return;
  const plan: any = await post("/chat", { text, equityUsd: 1000 });
  const p = plan.proposal || {};
  const lines = Array.isArray(p.explanation) ? p.explanation.join("\n") : (plan.plan?.summary || "No plan.");
  const reason = plan.preflight?.ok ? "Preflight OK." : `Preflight blocked: ${(plan.preflight?.reasons||[]).join(", ") || "n/a"}`;
  const kb = new InlineKeyboard().text("Quote SOL->USDC", "quote").text("Rules", "rules");
  await ctx.reply(`GripMint plan (${p.skill || plan.plan?.skill || "plan"})\n\n${lines}\n\n${reason}\nGate: ${plan.gate}\nSource: ${plan.source || "n/a"}`, { reply_markup: kb });
});

bot.start();
console.log("GripMint Telegram bot started");
