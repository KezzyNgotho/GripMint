import { canonicalJson, sha256Hex } from "./decision.js";

export type RiskTier = "conservative" | "balanced" | "growth";
export type QuantStatus = "pass" | "warn" | "veto";

const RISK_KELLY_MULTIPLIER: Record<RiskTier, number> = {
  conservative: 0.25,
  balanced: 0.5,
  growth: 0.75,
};

function finite(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n);
}

function round(n: number, digits = 6): number {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

function worst(a: QuantStatus, b: QuantStatus): QuantStatus {
  if (a === "veto" || b === "veto") return "veto";
  if (a === "warn" || b === "warn") return "warn";
  return "pass";
}

export type RebalanceInput = {
  principalUsd: number;
  holdDays: number;
  liquidityHorizonDays: number;
  deltaApyBps: number;
  slippageInBps?: number;
  slippageOutBps?: number;
  priorityFeeUsd?: number;
  protocolFeeUsd?: number;
  otherFixedFeeUsd?: number;
};

export type RebalanceMath = {
  grossYieldUsd: number | null;
  slippageInUsd: number | null;
  slippageOutUsd: number | null;
  fixedFeesUsd: number;
  frictionUsd: number | null;
  netUsd: number | null;
  breakevenHoldDays: number | null;
  status: QuantStatus;
  reasons: string[];
};

export function rebalanceHurdle(input: RebalanceInput): RebalanceMath {
  const reasons: string[] = [];
  const fixedFeesUsd =
    Math.max(0, input.priorityFeeUsd ?? 0) +
    Math.max(0, input.protocolFeeUsd ?? 0) +
    Math.max(0, input.otherFixedFeeUsd ?? 0);

  if (!finite(input.principalUsd) || input.principalUsd <= 0) {
    return {
      grossYieldUsd: null, slippageInUsd: null, slippageOutUsd: null, fixedFeesUsd,
      frictionUsd: null, netUsd: null, breakevenHoldDays: null,
      status: "veto", reasons: ["principal must be a positive finite number"],
    };
  }
  if (!finite(input.deltaApyBps)) {
    return {
      grossYieldUsd: null, slippageInUsd: null, slippageOutUsd: null, fixedFeesUsd,
      frictionUsd: null, netUsd: null, breakevenHoldDays: null,
      status: "veto", reasons: ["delta APY must be finite"],
    };
  }
  if (!finite(input.holdDays) || input.holdDays <= 0) reasons.push("hold horizon must be positive");
  if (!finite(input.liquidityHorizonDays) || input.liquidityHorizonDays <= 0) reasons.push("liquidity horizon must be positive");
  if (reasons.length) {
    return {
      grossYieldUsd: null, slippageInUsd: null, slippageOutUsd: null, fixedFeesUsd,
      frictionUsd: null, netUsd: null, breakevenHoldDays: null,
      status: "veto", reasons,
    };
  }

  const holdDays = input.holdDays;
  const horizonDays = input.liquidityHorizonDays;
  const slippageInBps = Math.max(0, input.slippageInBps ?? 0);
  const slippageOutBps = Math.max(0, input.slippageOutBps ?? 0);

  const grossYieldUsd = input.principalUsd * (input.deltaApyBps / 10_000) * (holdDays / 365);
  const slippageInUsd = input.principalUsd * (slippageInBps / 10_000);
  const endingPrincipal = input.principalUsd + grossYieldUsd;
  const slippageOutUsd = endingPrincipal * (slippageOutBps / 10_000);
  const frictionUsd = slippageInUsd + slippageOutUsd + fixedFeesUsd;
  const netUsd = grossYieldUsd - frictionUsd;
  const dailyGrossUsd = input.principalUsd * (input.deltaApyBps / 10_000) / 365;
  const breakevenHoldDays = input.deltaApyBps > 0 ? frictionUsd / dailyGrossUsd : null;

  if (input.deltaApyBps <= 0) reasons.push("rebalance has no positive APY delta");
  if (netUsd <= 0) reasons.push(`net-of-friction value is not positive ($${netUsd.toFixed(4)})`);
  if (breakevenHoldDays !== null && breakevenHoldDays > horizonDays) {
    reasons.push(`breakeven ${breakevenHoldDays.toFixed(1)}d exceeds liquidity horizon ${horizonDays.toFixed(1)}d`);
  }

  const veto = input.deltaApyBps <= 0 || netUsd <= 0 || (breakevenHoldDays !== null && breakevenHoldDays > horizonDays);
  const warn = !veto && breakevenHoldDays !== null && breakevenHoldDays > holdDays;
  if (warn) reasons.push(`breakeven ${breakevenHoldDays!.toFixed(1)}d exceeds the planned hold ${holdDays.toFixed(1)}d`);

  return {
    grossYieldUsd: round(grossYieldUsd, 4),
    slippageInUsd: round(slippageInUsd, 4),
    slippageOutUsd: round(slippageOutUsd, 4),
    fixedFeesUsd: round(fixedFeesUsd, 4),
    frictionUsd: round(frictionUsd, 4),
    netUsd: round(netUsd, 4),
    breakevenHoldDays: breakevenHoldDays === null ? null : round(breakevenHoldDays, 2),
    status: veto ? "veto" : warn ? "warn" : "pass",
    reasons,
  };
}

export type OracleBandInput = {
  price: number;
  confidence: number;
  publishTime?: number;
  nowMs?: number;
  maxUncertaintyBps?: number;
  warnUncertaintyBps?: number;
  maxAgeMs?: number;
  confidenceMultiple?: number;
  peakPriceUsd?: number;
};

export type OracleBand = {
  lowerBoundUsd: number | null;
  upperBoundUsd: number | null;
  bandWidthUsd: number | null;
  uncertaintyBps: number | null;
  ageMs: number | null;
  fresh: boolean | null;
  worstCaseDrawdownPct: number | null;
  status: QuantStatus;
  reasons: string[];
};

export function oracleBand(input: OracleBandInput): OracleBand {
  const reasons: string[] = [];
  if (!finite(input.price) || input.price <= 0) {
    return emptyBand("veto", ["price must be a positive finite number"]);
  }
  if (!finite(input.confidence) || input.confidence < 0) {
    return emptyBand("veto", ["confidence must be a non-negative finite number"]);
  }

  const maxUncertaintyBps = input.maxUncertaintyBps ?? 200;
  const warnUncertaintyBps = input.warnUncertaintyBps ?? 100;
  const maxAgeMs = input.maxAgeMs ?? 30_000;
  const k = input.confidenceMultiple ?? 2;
  const uncertaintyBps = (input.confidence / input.price) * 10_000;
  const lowerBoundUsd = Math.max(0, input.price - k * input.confidence);
  const upperBoundUsd = input.price + k * input.confidence;

  let ageMs: number | null = null;
  let fresh: boolean | null = null;
  if (input.publishTime !== undefined && finite(input.publishTime)) {
    const nowMs = input.nowMs ?? Date.now();
    ageMs = nowMs - input.publishTime;
    fresh = ageMs <= maxAgeMs && ageMs >= -60_000;
    if (ageMs > maxAgeMs) reasons.push(`oracle age ${Math.round(ageMs / 1000)}s exceeds ${Math.round(maxAgeMs / 1000)}s`);
    if (ageMs < -60_000) reasons.push("oracle publish time is far in the future");
  } else {
    reasons.push("oracle freshness is unverified (no publish time)");
  }

  if (uncertaintyBps > maxUncertaintyBps) {
    reasons.push(`uncertainty ${uncertaintyBps.toFixed(1)}bps exceeds ${maxUncertaintyBps}bps`);
  } else if (uncertaintyBps > warnUncertaintyBps) {
    reasons.push(`uncertainty ${uncertaintyBps.toFixed(1)}bps exceeds warning threshold ${warnUncertaintyBps}bps`);
  }

  const worstCaseDrawdownPct = input.peakPriceUsd !== undefined && input.peakPriceUsd > 0
    ? ((input.peakPriceUsd - lowerBoundUsd) / input.peakPriceUsd) * 100
    : null;

  const veto = uncertaintyBps > maxUncertaintyBps || fresh === false;
  const warn = !veto && (fresh === null || uncertaintyBps > warnUncertaintyBps);

  return {
    lowerBoundUsd: round(lowerBoundUsd, 6),
    upperBoundUsd: round(upperBoundUsd, 6),
    bandWidthUsd: round(upperBoundUsd - lowerBoundUsd, 6),
    uncertaintyBps: round(uncertaintyBps, 2),
    ageMs: ageMs === null ? null : Math.round(ageMs),
    fresh,
    worstCaseDrawdownPct: worstCaseDrawdownPct === null ? null : round(worstCaseDrawdownPct, 2),
    status: veto ? "veto" : warn ? "warn" : "pass",
    reasons,
  };
}

function emptyBand(status: QuantStatus, reasons: string[]): OracleBand {
  return {
    lowerBoundUsd: null, upperBoundUsd: null, bandWidthUsd: null, uncertaintyBps: null,
    ageMs: null, fresh: null, worstCaseDrawdownPct: null, status, reasons,
  };
}

export type KellyInput = {
  equityUsd: number;
  edgeBps: number;
  volatility24hBps: number;
  riskTier: RiskTier;
  liquidityHorizonDays: number;
  maxPositionBps?: number;
  maxVolatilityBps?: number;
  maxKellyFraction?: number;
};

export type KellySizing = {
  rawKellyFraction: number | null;
  fractionalMultiplier: number;
  horizonFactor: number;
  kellyFraction: number | null;
  capUsd: number | null;
  recommendedUsd: number | null;
  status: QuantStatus;
  reasons: string[];
};

export function kellySizing(input: KellyInput): KellySizing {
  const reasons: string[] = [];
  const tier = input.riskTier ?? "balanced";
  const multiplier = RISK_KELLY_MULTIPLIER[tier] ?? 0.5;
  const maxPositionBps = input.maxPositionBps ?? 2500;
  const maxVolatilityBps = input.maxVolatilityBps ?? 12_000;
  const maxKellyFraction = input.maxKellyFraction ?? 0.25;
  const horizonFactor = Math.min(1, Math.max(0.25, (input.liquidityHorizonDays || 0) / 30));

  if (!finite(input.equityUsd) || input.equityUsd <= 0) {
    return kellyResult(null, multiplier, horizonFactor, null, null, null, "veto", ["equity must be positive and finite"]);
  }
  if (!finite(input.edgeBps) || !finite(input.volatility24hBps)) {
    return kellyResult(null, multiplier, horizonFactor, null, null, null, "veto", ["edge and volatility must be finite"]);
  }
  if (input.edgeBps <= 0) {
    return kellyResult(null, multiplier, horizonFactor, 0, 0, 0, "veto", ["expected edge is not positive"]);
  }
  if (input.volatility24hBps <= 0) {
    reasons.push("volatility is zero; Kelly is unbounded and capped by policy");
  }
  if (input.volatility24hBps > maxVolatilityBps) {
    return kellyResult(null, multiplier, horizonFactor, 0, 0, 0, "veto", [
      `24h volatility ${input.volatility24hBps}bps exceeds ${maxVolatilityBps}bps`,
    ]);
  }

  const edge = input.edgeBps / 10_000;
  const sigma = input.volatility24hBps / 10_000;
  const rawKelly = sigma > 0 ? edge / (sigma * sigma) : 1;
  const kellyFraction = Math.min(maxKellyFraction, rawKelly * multiplier * horizonFactor);
  const capUsd = input.equityUsd * (maxPositionBps / 10_000);
  const recommendedUsd = Math.min(input.equityUsd * kellyFraction, capUsd);

  if (rawKelly > maxKellyFraction) reasons.push(`raw Kelly ${round(rawKelly, 4)} clamped to ${maxKellyFraction}`);
  if (recommendedUsd < 10) reasons.push("recommended size is below the $10 economic minimum");
  if (horizonFactor < 1) reasons.push(`horizon factor ${round(horizonFactor, 3)} reduces sizing for a short liquidity horizon`);

  const status: QuantStatus = recommendedUsd < 10 ? "warn" : rawKelly > maxKellyFraction ? "warn" : "pass";
  return kellyResult(
    round(rawKelly, 6), multiplier, round(horizonFactor, 4), round(kellyFraction, 6),
    round(capUsd, 2), round(recommendedUsd, 2), status, reasons,
  );
}

function kellyResult(
  rawKellyFraction: number | null,
  fractionalMultiplier: number,
  horizonFactor: number,
  kellyFraction: number | null,
  capUsd: number | null,
  recommendedUsd: number | null,
  status: QuantStatus,
  reasons: string[],
): KellySizing {
  return { rawKellyFraction, fractionalMultiplier, horizonFactor, kellyFraction, capUsd, recommendedUsd, status, reasons };
}

export type QuantInput = {
  rebalance?: RebalanceInput;
  oracle?: OracleBandInput;
  kelly?: KellyInput;
};

export type QuantResult = {
  status: QuantStatus;
  veto: boolean;
  inputs: QuantInput;
  rebalance: RebalanceMath | null;
  oracle: OracleBand | null;
  kelly: KellySizing | null;
  reasons: string[];
};

export function evaluateQuant(input: QuantInput): QuantResult {
  const rebalance = input.rebalance ? rebalanceHurdle(input.rebalance) : null;
  const oracle = input.oracle ? oracleBand(input.oracle) : null;
  const kelly = input.kelly ? kellySizing(input.kelly) : null;
  let status: QuantStatus = "pass";
  if (rebalance) status = worst(status, rebalance.status);
  if (oracle) status = worst(status, oracle.status);
  if (kelly) status = worst(status, kelly.status);
  const reasons = [
    ...(rebalance?.reasons.map((r) => `rebalance: ${r}`) ?? []),
    ...(oracle?.reasons.map((r) => `oracle: ${r}`) ?? []),
    ...(kelly?.reasons.map((r) => `kelly: ${r}`) ?? []),
  ];
  return { status, veto: status === "veto", inputs: input, rebalance, oracle, kelly, reasons };
}


// ---------------------------------------------------------------------------
// v2 verifiable kernel: deterministic input -> tier + SHA-256 commitment.
// This is the narrow interface used by the Agent Gym scorecard and the
// execute_strategy_v2 wiring. Existing callers keep using evaluateQuant().
// ---------------------------------------------------------------------------

export type QuantInputs = {
  skillName: string;
  skillVersion: string;
  vaultPubkey: string;
  rulesSnapshot: Record<string, unknown>;
  equityUsd: number;
  amountUsd: number;
  currentApyPct: number;
  targetApyPct: number;
  holdDays: number;
  estimatedSlippageBps: number;
  feeUsd: number;
  oraclePriceUsd: number;
  oracleConfUsd: number;
  oracleAgeSec: number;
};

export type QuantVerdict = {
  approved: boolean;
  tier: "MINT" | "AMBER" | "CORAL";
  netBenefitUsd: number;
  breakEvenDays: number;
  conservativePriceUsd: number;
  decisionHashHex: string;
  decisionHashBytes: number[];
  reason: string;
};

/** Bundle-safe copy: JSON cannot represent Infinity. */
export function quantCommitment(v: QuantVerdict | null): Record<string, unknown> | null {
  if (!v) return null;
  return {
    ...v,
    breakEvenDays: Number.isFinite(v.breakEvenDays) ? v.breakEvenDays : null,
  };
}

export function evaluateQuantKernel(input: QuantInputs): QuantVerdict {
  const digest = sha256Hex(canonicalJson(input));
  const decisionHashBytes = Array.from(Buffer.from(digest, "hex"));
  const base = {
    netBenefitUsd: 0,
    breakEvenDays: Number.POSITIVE_INFINITY,
    conservativePriceUsd: 0,
    decisionHashHex: digest,
    decisionHashBytes,
  };

  if (!Number.isFinite(input.oracleAgeSec) || input.oracleAgeSec > 30) {
    return {
      ...base, approved: false, tier: "CORAL",
      reason: `Blocked: Oracle feed is stale (${input.oracleAgeSec}s old > 30s limit).`,
    };
  }

  const confRatio = input.oraclePriceUsd > 0 ? input.oracleConfUsd / input.oraclePriceUsd : 1;
  if (!(input.oraclePriceUsd > 0) || !Number.isFinite(confRatio) || confRatio > 0.02) {
    return {
      ...base, approved: false, tier: "CORAL",
      reason: `Blocked: Oracle price uncertainty too wide (${(confRatio * 100).toFixed(2)}%).`,
    };
  }

  const conservativePriceUsd = Math.max(0, input.oraclePriceUsd - 2 * input.oracleConfUsd);
  const apyDelta = Math.max(0, (input.targetApyPct - input.currentApyPct) / 100);
  const grossGainUsd = input.amountUsd * apyDelta * (input.holdDays / 365);
  const slippageCostUsd = input.amountUsd * (input.estimatedSlippageBps / 10_000) * 2;
  const totalFrictionUsd = slippageCostUsd + input.feeUsd;
  const netBenefitUsd = round(grossGainUsd - totalFrictionUsd, 4);
  const dailyGrossGain = (input.amountUsd * apyDelta) / 365;
  const breakEvenDays = dailyGrossGain > 0 ? round(totalFrictionUsd / dailyGrossGain, 1) : Number.POSITIVE_INFINITY;

  if (apyDelta > 0 && netBenefitUsd <= 0) {
    return {
      ...base, netBenefitUsd, breakEvenDays, conservativePriceUsd,
      approved: false, tier: "CORAL",
      reason: `Blocked: Yield spread (+${(apyDelta * 100).toFixed(2)}%) takes ${breakEvenDays}d to cover swap friction.`,
    };
  }

  const utilizationRatio = input.equityUsd > 0 ? input.amountUsd / input.equityUsd : 1;
  if (utilizationRatio > 0.75 || input.estimatedSlippageBps > 40) {
    return {
      ...base, netBenefitUsd, breakEvenDays, conservativePriceUsd,
      approved: true, tier: "AMBER",
      reason: `Approval needed: Move uses ${(utilizationRatio * 100).toFixed(0)}% of vault equity.`,
    };
  }

  return {
    ...base, netBenefitUsd, breakEvenDays, conservativePriceUsd,
    approved: true, tier: "MINT",
    reason: `Verified safe: +$${netBenefitUsd.toFixed(2)} projected net gain over ${input.holdDays}d (hash ${digest.slice(0, 10)}...).`,
  };
}
