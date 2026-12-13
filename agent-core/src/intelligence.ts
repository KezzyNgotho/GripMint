import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { getPricePyth, getYields } from "./mcp-tools/index.js";

const ProposalSchema = z.object({
  action: z.enum(["execute_strategy", "execute_transfer", "no_action"]),
  skill: z.enum(["safe-usdc-yield", "crash-shield", "smart-dca", "explain-only"]),
  amountUsd: z.number().nonnegative().nullable(),
  targetProgram: z.string().nullable(),
  riskNote: z.string(),
  explanation: z.array(z.string()).min(1).max(3),
});

export type ActionProposal = z.infer<typeof ProposalSchema>;

function skillDir() {
  const local = path.resolve(process.cwd(), "skills");
  if (fs.existsSync(local)) return local;
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../skills");
}
function loadSkillCatalog() {
  const dir = skillDir();
  if (!fs.existsSync(dir)) return [] as {name:string; description:string}[];
  return fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, "SKILL.md"))).map((name) => {
    const md = fs.readFileSync(path.join(dir, name, "SKILL.md"), "utf8");
    const desc = (md.match(/description:\s*(.+)/)?.[1] || "").trim();
    return { name, description: desc || name };
  });
}

export function loadSkill(name: string) {
  const p = path.join(skillDir(), name, "SKILL.md");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}

function fallbackProposal(text: string): ActionProposal {
  const t = text.toLowerCase();
  const skill = t.includes("crash") || t.includes("protect") ? "crash-shield" : t.includes("dca") || t.includes("dip") ? "smart-dca" : t.includes("yield") || t.includes("grow") || t.includes("usdc") ? "safe-usdc-yield" : "explain-only";
  const amt = text.match(/(\d+(?:\.\d+)?)/)?.[1];
  return {
    action: skill === "explain-only" ? "no_action" : "execute_strategy",
    skill,
    amountUsd: amt ? Number(amt) : null,
    targetProgram: null,
    riskNote: "Deterministic fallback (no LLM key). Vault guardrails still enforced on-chain.",
    explanation: [
      `I picked the ${skill} playbook based on your message.`,
      "No transaction was sent; simulation and your explicit approval are required first.",
      "On-chain vault limits (daily loss/position cap/whitelist/cooldown) block unsafe actions.",
    ],
  };
}

export async function proposeAction(text: string, context: { equityUsd?: number; rules?: any }) : Promise<{ proposal: ActionProposal; source: string; skills: any[]; context: any }>{
  const skills = loadSkillCatalog();
  const [price, yields] = await Promise.all([getPricePyth("SOL/USD"), getYields()]);
  const ctx = { price, yields, equityUsd: context.equityUsd ?? null, rules: context.rules ?? null };

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { proposal: fallbackProposal(text), source: "fallback-no-llm", skills, context: ctx };

  const selectedSkillHints = skills.map(s => `- ${s.name}: ${s.description}`).join("\n");
  const system = `You are GripMint's planning brain. Return ONLY JSON matching this schema:
{"action":"execute_strategy|execute_transfer|no_action","skill":"safe-usdc-yield|crash-shield|smart-dca|explain-only","amountUsd":number|null,"targetProgram":string|null,"riskNote":string,"explanation":["line1","line2","line3"]}
Rules: never sign/send txs; never do math beyond echoing user numbers; use read-only context; choose one skill; keep explanations 3 short beginner-friendly lines (what/why/safety rule); if unclear set action=no_action.`;
  const user = `User message: ${text}\nVault/equity context: ${JSON.stringify(ctx)}\nAvailable skills:\n${selectedSkillHints}\nSkill docs:\n${skills.map(s=>`## ${s.name}\n${loadSkill(s.name).slice(0,1200)}`).join("\n\n")}`;

  try {
    const r = await fetch(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", "authorization": `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      }),
    });
    const j: any = await r.json();
    const content = j?.choices?.[0]?.message?.content;
    if (!content) throw new Error(j?.error?.message || "no LLM content");
    const parsed = ProposalSchema.parse(JSON.parse(content));
    return { proposal: parsed, source: "openai", skills, context: ctx };
  } catch (e: any) {
    const fb = fallbackProposal(text);
    fb.riskNote = `LLM unavailable (${e?.message || "error"}); deterministic fallback used.`;
    return { proposal: fb, source: "fallback-llm-error", skills, context: ctx };
  }
}
