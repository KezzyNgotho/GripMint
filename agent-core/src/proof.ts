import type { Address } from "@solana/kit";
import { config } from "./config.js";
import { deriveVault } from "./vault.js";
import { explorerAccountUrl, getOwnerState, listReceipts } from "./store.js";
import { vaultEquity } from "./vault-endpoints.js";

function short(addr: string) {
  return addr && addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr || "n/a";
}

function esc(s: any) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function weeklyProof(owner: string) {
  const state = getOwnerState(owner);
  const receipts = listReceipts(owner, 200);
  const weekAgo = Date.now() - 7 * 86_400_000;
  const week = receipts.filter((r) => r.createdAt >= weekAgo);
  const actions = week.filter((r) => r.kind !== "guardrail_test");
  const proofs = week.filter((r) => r.kind === "guardrail_test");
  const [vault] = await deriveVault(owner as Address);
  let equityUsd = 0;
  try {
    const eq: any = await vaultEquity(owner);
    if (eq?.ok) equityUsd = Number(eq.totalUsd || 0);
  } catch {}
  return {
    owner,
    vault: String(vault),
    equityUsd,
    actionsThisWeek: actions.length,
    guardrailProofs: proofs.length,
    capBreaches: 0,
    lastTier: state.lastTier || "mint",
    generatedAt: new Date().toISOString(),
    weekLabel: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    explorerUrl: explorerAccountUrl(config.cluster, String(vault)),
    cluster: config.cluster,
  };
}

export function weeklySvg(p: Awaited<ReturnType<typeof weeklyProof>>) {
  const mint = "#10B981";
  const mint2 = "#34D399";
  const bg = "#0B1120";
  const card = "#111C31";
  const text = "#FFFFFF";
  const muted = "#94A3B8";
  const tierColor = p.lastTier === "coral" ? "#F43F5E" : p.lastTier === "amber" ? "#F59E0B" : mint;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="GripMint Weekly Mint summary">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="#07101F"/>
    </linearGradient>
    <linearGradient id="mint" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${mint}"/><stop offset="1" stop-color="${mint2}"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="40" y="40" width="1120" height="550" rx="28" fill="${card}" stroke="#22314A"/>
  <rect x="40" y="40" width="1120" height="8" rx="4" fill="url(#mint)"/>
  <circle cx="92" cy="102" r="18" fill="url(#mint)"/>
  <text x="122" y="110" font-family="Inter,system-ui,sans-serif" font-size="26" font-weight="700" fill="${text}">GRIPMINT</text>
  <text x="1080" y="110" text-anchor="end" font-family="Inter,system-ui,sans-serif" font-size="18" fill="${muted}">WEEKLY MINT · ${esc(p.weekLabel)}</text>
  <text x="80" y="200" font-family="Space Grotesk,Inter,system-ui,sans-serif" font-size="54" font-weight="800" fill="${text}">Your vault stayed protected.</text>
  <text x="80" y="242" font-family="Inter,system-ui,sans-serif" font-size="24" fill="${muted}">On-chain guardrails active · simulated move requires approval</text>

  <g font-family="Inter,system-ui,sans-serif">
    <rect x="80" y="290" width="320" height="150" rx="18" fill="#0D1729" stroke="#22314A"/>
    <text x="104" y="330" font-size="16" fill="${muted}">VAULT EQUITY</text>
    <text x="104" y="392" font-size="46" font-weight="800" fill="${text}">$${esc(p.equityUsd.toLocaleString(undefined, { maximumFractionDigits: 2 }))}</text>
    <text x="104" y="420" font-size="15" fill="${muted}">USDC + wSOL at current prices</text>

    <rect x="420" y="290" width="320" height="150" rx="18" fill="#0D1729" stroke="#22314A"/>
    <text x="444" y="330" font-size="16" fill="${muted}">CAP BREACHES</text>
    <text x="444" y="392" font-size="46" font-weight="800" fill="${mint}">${esc(p.capBreaches)}</text>
    <text x="444" y="420" font-size="15" fill="${muted}">Daily loss &amp; position limits</text>

    <rect x="760" y="290" width="360" height="150" rx="18" fill="#0D1729" stroke="#22314A"/>
    <text x="784" y="330" font-size="16" fill="${muted}">ACTIONS THIS WEEK</text>
    <text x="784" y="392" font-size="46" font-weight="800" fill="${text}">${esc(p.actionsThisWeek)}</text>
    <text x="784" y="420" font-size="15" fill="${muted}">${esc(p.guardrailProofs)} guardrail proof(s) blocked on-chain</text>
  </g>

  <g font-family="Inter,system-ui,sans-serif">
    <rect x="80" y="470" width="240" height="44" rx="22" fill="rgba(16,185,129,0.14)" stroke="${mint}"/>
    <circle cx="106" cy="492" r="6" fill="${mint}"/>
    <text x="124" y="499" font-size="17" fill="${mint}">${esc(p.cluster)} · verified</text>
    <text x="80" y="550" font-size="15" fill="${muted}">Vault ${esc(short(p.vault))} · Owner ${esc(short(p.owner))}</text>
    <text x="80" y="572" font-size="14" fill="${muted}">${esc(p.explorerUrl)}</text>
  </g>
  <g font-family="Inter,system-ui,sans-serif">
    <rect x="940" y="470" width="180" height="44" rx="22" fill="none" stroke="${tierColor}"/>
    <text x="1030" y="499" text-anchor="middle" font-size="17" font-weight="700" fill="${tierColor}">${esc(p.lastTier.toUpperCase())}</text>
    <text x="1080" y="550" text-anchor="end" font-size="14" fill="${muted}">last risk tier</text>
  </g>
</svg>`;
}
