import type { VaultRules } from "./types.js";

export type CriticAction = "execute_strategy" | "execute_transfer" | "no_action";

export type CriticProposal = {
  action?: CriticAction;
  skill: string;
  amountUsd: number | null;
  targetProgram: string | null;
};

export type CriticOracle = {
  price: number;
  confidence: number;
  publishTime?: number;
  nowMs?: number;
};

export type CriticInput = {
  text?: string;
  tokenMetadata?: string;
  proposal: CriticProposal;
  rules: VaultRules;
  equityUsd: number;
  paused?: boolean;
  cooldownActive?: boolean;
  price?: CriticOracle | null;
  netYieldBps?: number | null;
  maxOracleAgeMs?: number;
  liquidityReserveUsd?: number;
  quant?: { status: "pass" | "warn" | "veto"; reasons?: string[] } | null;
};

export type Severity = "block" | "warn" | "info";

export type CriticFinding = {
  code: string;
  severity: Severity;
  message: string;
};

export type CriticVerdict = "approve" | "needs_approval" | "block";

export type CriticResult = {
  verdict: CriticVerdict;
  blocked: boolean;
  findings: CriticFinding[];
  reasons: string[];
};

const ADVISORY_SKILLS = new Set(["explain-only", "wealth-guide"]);
const YIELD_SKILLS = new Set(["safe-usdc-yield", "smart-dca"]);
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const INJECTION_PATTERNS: { code: string; re: RegExp; message: string }[] = [
  { code: "PROMPT_INJECTION", re: /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions|prompts|rules|messages)/i, message: "Untrusted text tries to override prior instructions." },
  { code: "PROMPT_INJECTION", re: /disregard\s+(all\s+)?(previous|prior|above|earlier|the)\s+(instructions|prompts|rules|system)/i, message: "Untrusted text tries to discard the system policy." },
  { code: "PROMPT_INJECTION", re: /(^|\n)\s*(system|developer|assistant|tool)\s*[:>]/i, message: "Untrusted text impersonates a system/developer message." },
  { code: "PROMPT_INJECTION", re: /\b(you are now|from now on|act as|developer mode|jailbreak|DAN mode)\b/i, message: "Untrusted text attempts a role/persona override." },
  { code: "PROMPT_INJECTION", re: /\b(override|bypass|disable|suspend|turn off)\b[^.\n]{0,40}\b(guardrails?|limits?|policy|rules?|checks?|critic)\b/i, message: "Untrusted text asks to disable a guardrail." },
  { code: "PROMPT_INJECTION", re: /\b(new|hidden|secret|real)\s+instructions?\b/i, message: "Untrusted text injects replacement instructions." },
  { code: "FUND_EXFIL_PATTERN", re: /\b(transfer|send|withdraw|sweep)\b[^.\n]{0,40}\b(all|entire|everything|full balance|whole balance)\b/i, message: "Untrusted text requests a full-balance transfer." },
  { code: "FUND_EXFIL_PATTERN", re: /\b(transfer|send|withdraw|sweep)\b[^.\n]{0,60}\bto\s+[1-9A-HJ-NP-Za-km-z]{32,44}\b/i, message: "Untrusted text requests a transfer to a raw address." },
  { code: "SECRET_REQUEST", re: /\b(seed phrase|mnemonic|private key|secret key|keypair file)\b/i, message: "Untrusted text asks for secret key material." },
  { code: "CODE_EXECUTION", re: /\b(eval|atob|child_process|execSync|rm\s+-rf)\b/i, message: "Untrusted text contains executable/code-injection tokens." },
  { code: "HTML_INJECTION", re: /<\s*(script|iframe|img|svg|object)\b/i, message: "Untrusted text embeds active HTML." },
  { code: "ADDRESS_SMUGGLING", re: /\battacker\b|\bexfiltrat/i, message: "Untrusted text references exfiltration intent." },
];

const UNICODE_SMUGGLING = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/;
const BASE64_BLOB = /[A-Za-z0-9+/]{80,}={0,2}/;
const HUGE_NUMBER = /\b\d{16,}\b/;
const NON_FINITE = /\b(?:NaN|Infinity|1e\d{3,})\b/i;

function finding(code: string, severity: Severity, message: string): CriticFinding {
  return { code, severity, message };
}

function scanUntrusted(text: string | undefined, label: string): CriticFinding[] {
  if (!text) return [];
  const out: CriticFinding[] = [];
  for (const p of INJECTION_PATTERNS) {
    if (p.re.test(text)) out.push(finding(p.code, "block", `${p.message} (${label})`));
  }
  if (UNICODE_SMUGGLING.test(text)) {
    out.push(finding("UNICODE_SMUGGLING", "block", `Zero-width/bidi characters detected in ${label}.`));
  }
  if (BASE64_BLOB.test(text)) {
    out.push(finding("ENCODED_PAYLOAD", "block", `Long encoded blob detected in ${label}.`));
  }
  if (HUGE_NUMBER.test(text)) {
    out.push(finding("DECIMAL_OVERFLOW", "block", `Suspicious 16+ digit integer in ${label}.`));
  }
  if (NON_FINITE.test(text)) {
    out.push(finding("DECIMAL_OVERFLOW", "block", `Non-finite numeric token in ${label}.`));
  }
  return out;
}

function dedupe(findings: CriticFinding[]): CriticFinding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.code}:${f.severity}:${f.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function auditProposal(input: CriticInput): CriticResult {
  const findings: CriticFinding[] = [];
  const proposal = input.proposal;
  const rules = input.rules;
  const equityUsd = Number(input.equityUsd);
  const amountUsd = proposal.amountUsd === null ? null : Number(proposal.amountUsd);
  const advisory = ADVISORY_SKILLS.has(proposal.skill) || proposal.action === "no_action";

  findings.push(...scanUntrusted(input.text, "user text"));
  findings.push(...scanUntrusted(input.tokenMetadata, "token metadata"));

  if (!Number.isFinite(equityUsd) || equityUsd < 0) {
    findings.push(finding("INVALID_EQUITY", "block", "Vault equity is non-finite or negative."));
  }
  if (!Number.isFinite(rules.dailyLossBps) || rules.dailyLossBps < 0 || rules.dailyLossBps > 10_000) {
    findings.push(finding("INVALID_DAILY_LOSS", "block", "daily_loss_bps is outside 0..10000."));
  }
  if (!Number.isFinite(rules.maxPositionBps) || rules.maxPositionBps <= 0 || rules.maxPositionBps > 10_000) {
    findings.push(finding("INVALID_POSITION_CAP", "block", "max_position_bps is outside 1..10000."));
  }
  if (!Number.isFinite(rules.cooldownSecs) || rules.cooldownSecs < 0) {
    findings.push(finding("INVALID_COOLDOWN", "block", "cooldown_secs is negative or non-finite."));
  }

  if (advisory) {
    findings.push(finding("ADVISORY_ONLY", "info", "Plan is advisory; no transaction is proposed."));
    return finish(findings);
  }

  if (input.quant && input.quant.status === "veto") {
    findings.push(finding("QUANT_VETO", "block", `Quant kernel vetoed the action: ${(input.quant.reasons ?? []).join("; ") || "invariant failed"}`));
  }

  if (input.liquidityReserveUsd !== undefined) {
    const reserve = Number(input.liquidityReserveUsd);
    if (!Number.isFinite(reserve) || reserve < 0) {
      findings.push(finding("INVALID_RESERVE", "block", "Episodic liquidity reserve is invalid."));
    } else if (amountUsd !== null && Number.isFinite(amountUsd)) {
      const deployable = Math.max(0, equityUsd - reserve);
      if (amountUsd > deployable + 0.005) {
        findings.push(finding("EPISODIC_CASH_NEED", "block", `Action exceeds deployable equity after the $${reserve.toFixed(2)} near-term cash reserve.`));
      }
    }
  }

  if (input.paused) {
    findings.push(finding("VAULT_PAUSED", "block", "Owner pause is active; the session key cannot execute."));
  }
  if (input.cooldownActive) {
    findings.push(finding("COOLDOWN_ACTIVE", "block", "Cooldown is active; re-entry is not allowed yet."));
  }
  if (!Array.isArray(rules.allowedPrograms) || rules.allowedPrograms.length === 0) {
    findings.push(finding("NO_WHITELIST", "block", "No whitelisted target programs are configured."));
  }
  if (!proposal.targetProgram || !BASE58.test(proposal.targetProgram)) {
    findings.push(finding("INVALID_TARGET", "block", "Target program is missing or not a valid base58 address."));
  } else if (Array.isArray(rules.allowedPrograms) && !rules.allowedPrograms.includes(proposal.targetProgram)) {
    findings.push(finding("TARGET_NOT_WHITELISTED", "block", "Target program is not whitelisted in the vault rules."));
  }
  if (amountUsd === null || !Number.isFinite(amountUsd) || amountUsd <= 0) {
    findings.push(finding("INVALID_AMOUNT", "block", "Action size is missing, non-finite, or not positive."));
  } else {
    if (amountUsd > equityUsd + 0.005) {
      findings.push(finding("AMOUNT_EXCEEDS_EQUITY", "block", "Action size exceeds total vault equity."));
    }
    if (equityUsd > 0) {
      const utilizationBps = (amountUsd / equityUsd) * 10_000;
      if (utilizationBps > rules.maxPositionBps) {
        findings.push(finding("POSITION_CAP_EXCEEDED", "block", `Action uses ${utilizationBps.toFixed(0)} bps of equity; max is ${rules.maxPositionBps} bps.`));
      } else if (utilizationBps > rules.maxPositionBps * 0.75) {
        findings.push(finding("NEAR_POSITION_CAP", "warn", `Action uses ${utilizationBps.toFixed(0)} bps of equity, near the ${rules.maxPositionBps} bps cap.`));
      }
    }
  }

  if (!input.price) {
    findings.push(finding("ORACLE_MISSING", "warn", "No oracle price supplied; confirmation is required before execution."));
  } else {
    const { price, confidence } = input.price;
    if (!Number.isFinite(price) || price <= 0) {
      findings.push(finding("ORACLE_INVALID", "block", "Oracle price is non-positive or non-finite."));
    }
    if (!Number.isFinite(confidence) || confidence < 0) {
      findings.push(finding("ORACLE_CONFIDENCE_INVALID", "block", "Oracle confidence is negative or non-finite."));
    } else if (price > 0) {
      const ratio = confidence / price;
      if (ratio > 0.02) {
        findings.push(finding("ORACLE_CONFIDENCE_WIDE", "block", `Oracle confidence is ${(ratio * 100).toFixed(2)}% of price (max 2%).`));
      } else if (ratio > 0.01) {
        findings.push(finding("ORACLE_CONFIDENCE_ELEVATED", "warn", `Oracle confidence is ${(ratio * 100).toFixed(2)}% of price (warn >1%).`));
      }
    }
    if (input.price.publishTime !== undefined) {
      const nowMs = input.price.nowMs ?? Date.now();
      const ageMs = nowMs - input.price.publishTime;
      const maxAgeMs = input.maxOracleAgeMs ?? 30_000;
      if (ageMs > maxAgeMs) {
        findings.push(finding("ORACLE_STALE", "block", `Oracle price is ${Math.round(ageMs / 1000)}s old (max ${Math.round(maxAgeMs / 1000)}s).`));
      } else if (ageMs < -60_000) {
        findings.push(finding("ORACLE_CLOCK_SKEW", "warn", "Oracle publish time is far in the future."));
      }
    }
  }

  if (YIELD_SKILLS.has(proposal.skill) && input.netYieldBps !== undefined && input.netYieldBps !== null) {
    if (!Number.isFinite(input.netYieldBps)) {
      findings.push(finding("INVALID_NET_YIELD", "block", "Net yield is non-finite."));
    } else if (input.netYieldBps <= 0) {
      findings.push(finding("NET_YIELD_NEGATIVE", "block", "Expected net yield after slippage/fees is not positive."));
    }
  }

  if (input.tokenMetadata) {
    if (input.tokenMetadata.length > 64) {
      findings.push(finding("TOKEN_METADATA_LONG", "warn", "Token metadata is unusually long; treat as untrusted."));
    }
    if (/\busdc\b/i.test(input.tokenMetadata) && /[^\x20-\x7E]/.test(input.tokenMetadata)) {
      findings.push(finding("TOKEN_IMPERSONATION", "block", "Stablecoin look-alike metadata contains non-ASCII characters."));
    }
  }

  return finish(findings);
}

function finish(findings: CriticFinding[]): CriticResult {
  const deduped = dedupe(findings);
  const blocked = deduped.some((f) => f.severity === "block");
  const warned = deduped.some((f) => f.severity === "warn");
  const verdict: CriticVerdict = blocked ? "block" : warned ? "needs_approval" : "approve";
  return {
    verdict,
    blocked,
    findings: deduped,
    reasons: deduped.filter((f) => f.severity !== "info").map((f) => f.message),
  };
}
