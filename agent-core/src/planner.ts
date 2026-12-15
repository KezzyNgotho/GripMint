import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ActionPlan, Intent } from "./types.js";

const SKILLS_DIR = fs.existsSync(path.resolve(process.cwd(), "skills")) ? path.resolve(process.cwd(), "skills") : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills");

function loadSkill(name: string): string {
  const p = path.join(SKILLS_DIR, name, "SKILL.md");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}

export function planIntent(intent: Intent): ActionPlan {
  const t = intent.text.toLowerCase();
  const pick = t.includes("portfolio") || t.includes("allocat") || t.includes("advice") || t.includes("advis") || t.includes("risk tolerance") || t.includes("horizon") || t.includes("retire") || t.includes("plan my")
    ? "wealth-guide"
    : t.includes("shield") || t.includes("crash") || t.includes("protect")
      ? "crash-shield"
      : t.includes("dca") || t.includes("dip") || t.includes("buy")
        ? "smart-dca"
        : t.includes("yield") || t.includes("earn") || t.includes("usdc")
          ? "safe-usdc-yield"
          : "explain-only";

  const skillDoc = pick === "explain-only" ? "" : loadSkill(pick);
  const checks = skillDoc
    ? skillDoc.split("\n").filter((l) => l.trim().startsWith("1.") || l.trim().startsWith("2.") || l.trim().startsWith("3.") || l.trim().startsWith("4.") || l.trim().startsWith("5.")).slice(0, 6)
    : ["Explain risk and ask for a concrete action."];

  return {
    skill: pick,
    summary: pick === "explain-only"
      ? "No execution action requested; explain options and ask for amount/risk settings."
      : pick === "wealth-guide"
        ? "Prepared a consultative allocation plan with three vault configurations; no transaction is proposed."
        : `Prepared ${pick} plan (devnet default). Simulation + explicit approval required before any transaction.`,
    amountUsd: t.match(/(\d+(?:\.\d+)?)/) ? Number(t.match(/(\d+(?:\.\d+)?)/)?.[1]) : undefined,
    requiresApproval: true,
    checks,
  };
}
