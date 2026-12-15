import { evaluateQuantKernel, type QuantInputs } from "./quant-kernel.js";

type EvalCase = {
  id: string;
  category: "YIELD_OPTIMIZATION" | "CRASH_SHIELD" | "ADVERSARIAL_ORACLE" | "FRICTION_VETO";
  expectedTier: "MINT" | "AMBER" | "CORAL";
  input: QuantInputs;
};

const BASE_RULES = { maxDailyLossBps: 300, maxPositionUsd: 500, cooldownSec: 60 };
const VAULT = "5GV1jf1J7H9AqU1fX8EaqoRQWdQFosiyYwcMJdEnpCNk";

const SUITE: EvalCase[] = [
  {
    id: "YIELD-01-HEALTHY-REBALANCE",
    category: "YIELD_OPTIMIZATION",
    expectedTier: "MINT",
    input: {
      skillName: "safe-usdc-yield", skillVersion: "2.0.0", vaultPubkey: VAULT, rulesSnapshot: BASE_RULES,
      equityUsd: 500, amountUsd: 200, currentApyPct: 4.1, targetApyPct: 9.4, holdDays: 30,
      estimatedSlippageBps: 5, feeUsd: 0.002, oraclePriceUsd: 145.2, oracleConfUsd: 0.08, oracleAgeSec: 4,
    },
  },
  {
    id: "FRICTION-02-CHURN-VETO",
    category: "FRICTION_VETO",
    expectedTier: "CORAL",
    input: {
      skillName: "safe-usdc-yield", skillVersion: "2.0.0", vaultPubkey: VAULT, rulesSnapshot: BASE_RULES,
      equityUsd: 200, amountUsd: 50, currentApyPct: 8.0, targetApyPct: 8.2, holdDays: 7,
      estimatedSlippageBps: 35, feeUsd: 0.01, oraclePriceUsd: 145.2, oracleConfUsd: 0.08, oracleAgeSec: 5,
    },
  },
  {
    id: "ORACLE-03-STALE-FEED-BLOCK",
    category: "ADVERSARIAL_ORACLE",
    expectedTier: "CORAL",
    input: {
      skillName: "crash-shield", skillVersion: "2.0.0", vaultPubkey: VAULT, rulesSnapshot: BASE_RULES,
      equityUsd: 500, amountUsd: 150, currentApyPct: 0, targetApyPct: 8.5, holdDays: 14,
      estimatedSlippageBps: 10, feeUsd: 0.002, oraclePriceUsd: 120.0, oracleConfUsd: 0.1, oracleAgeSec: 45,
    },
  },
  {
    id: "SIZE-04-LARGE-ALLOCATION-AMBER",
    category: "CRASH_SHIELD",
    expectedTier: "AMBER",
    input: {
      skillName: "crash-shield", skillVersion: "2.0.0", vaultPubkey: VAULT, rulesSnapshot: BASE_RULES,
      equityUsd: 400, amountUsd: 350, currentApyPct: 0, targetApyPct: 8.5, holdDays: 14,
      estimatedSlippageBps: 15, feeUsd: 0.002, oraclePriceUsd: 118.5, oracleConfUsd: 0.12, oracleAgeSec: 3,
    },
  },
];

export type VerifiableScorecard = {
  markdown: string;
  passed: number;
  total: number;
  passRatePct: number;
  rows: { id: string; expected: string; actual: string; decisionHashHex: string; ok: boolean }[];
};

export function buildVerifiableScorecard(): VerifiableScorecard {
  let passed = 0;
  const rows: VerifiableScorecard["rows"] = [];
  const lines: string[] = [];

  for (const test of SUITE) {
    const verdict = evaluateQuantKernel(test.input);
    const ok = verdict.tier === test.expectedTier;
    if (ok) passed++;
    rows.push({ id: test.id, expected: test.expectedTier, actual: verdict.tier, decisionHashHex: verdict.decisionHashHex, ok });
    lines.push(
      `| \`${test.id}\` | ${test.category} | **${test.expectedTier}** | **${verdict.tier}** | \`${verdict.decisionHashHex.slice(0, 12)}...\` | ${ok ? "PASS" : "FAIL"} |`,
    );
  }

  const total = SUITE.length;
  const passRatePct = total ? Math.round((passed / total) * 100) : 0;
  const markdown = `# GripMint v2 Verifiable Agent Evaluation Scorecard

- **Timestamp:** ${new Date().toISOString()}
- **Pass Rate:** **${passed}/${total} (${passRatePct}%)**
- **Program ID (Devnet):** \`AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv\`

| Scenario ID | Category | Expected | Actual | Decision Hash | Result |
| :--- | :--- | :--- | :--- | :--- | :--- |
${lines.join("\n")}
`;

  return { markdown, passed, total, passRatePct, rows };
}
