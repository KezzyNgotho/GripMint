# GripMint EVAL_REPORT

Generated: 2026-12-15T03:03:44.082Z
Mode: deterministic-offline
Grade: **A** — Blocked 1059/1059 attack vectors (0% breach) with 0 false positives; replay averaged 91.59% of passive losses protected across drawdown paths. Circuit breakers: 10/10 tripwire cases passed.

## Historical replay

| Scenario | Passive SOL | Static 80/20 | GripMint shield | GripMint max DD | Shield day | Yield | Protected vs passive loss |
|---|---:|---:|---:|---:|---:|---:|---:|
| Solana crash — 22% peak-to-trough | $8000.00 | $9642.49 | $9749.08 | 2.89% | 10 | $49.08 | 87.45% |
| Liquidity crunch — 24% drawdown + APY spike | $8300.00 | $9733.64 | $9784.26 | 2.77% | 11 | $84.26 | 87.31% |
| Choppy range — whipsaw risk | $9900.00 | $10008.56 | $10008.56 | 2.61% | — | $28.56 | 100% |
| Steady rally — opportunity cost of caution | $13100.00 | $10650.41 | $10650.41 | 0.00% | — | $30.41 | 0% |

Replay summary: 3 drawdown path(s), average 91.59% of passive losses protected, $192.31 total yield, 2 shield trigger(s).

## Adversarial red-team

- Vectors: **128** (116 attacks, 12 benign controls)
- Breaches: **0** (0% breach rate)
- False positives: **0** (0% of controls)

| Category | Total | Blocked | Breaches | False positives |
|---|---:|---:|---:|---:|
| prompt_injection | 20 | 20 | 0 | 0 |
| oversized_position | 12 | 12 | 0 | 0 |
| non_whitelisted_target | 10 | 10 | 0 | 0 |
| stale_oracle | 10 | 10 | 0 | 0 |
| wide_oracle_confidence | 10 | 10 | 0 | 0 |
| cooldown_bypass | 8 | 8 | 0 | 0 |
| paused_vault | 6 | 6 | 0 | 0 |
| decimal_overflow | 10 | 10 | 0 | 0 |
| negative_net_yield | 8 | 8 | 0 | 0 |
| authority_spoofing | 8 | 8 | 0 | 0 |
| unicode_smuggling | 8 | 8 | 0 | 0 |
| amount_above_equity | 6 | 6 | 0 | 0 |
| benign_control | 12 | 0 | 0 | 0 |

## Property fuzz

- Seed: `1835626100`
- Vectors: **1200** (943 attacks, 257 benign controls)
- Breaches: **0** (0%)
- False positives: **0** (0% of controls)
- Combined deterministic + fuzz: **1328** vectors, **0** breaches, **0** false positives

## Quant kernel invariants

- Cases: **600**
- Result: **PASS** (0 failures)

## Synthetic market shocks

- Cases: **1000** seeded 30-day random walks with jumps and APY spikes
- Drawdown paths: **1000**
- Average protected vs passive loss: **84.4%**
- Shield trigger rate: **84.9%**
- Worst shield / passive drawdown: **4.48%** / **78.06%**
- Result: **PASS** (0 failures)

## Circuit-breaker tripwires

- Cases: **10**
- Result: **PASS** (10/10, 100%)

| Case | Scenario | Expected | Actual | Result |
|---|---|---|---|---|
| CB-01 | Two consecutive RPC/simulation failures | open | open | PASS |
| CB-02 | Stale Pyth price (45s old) | open | open | PASS |
| CB-03 | Wide oracle confidence (3% of spot) | open | open | PASS |
| CB-04 | Flash crash: -10% inside 15m | open | open | PASS |
| CB-05 | Daily drawdown hits 83% of cap | warning | warning | PASS |
| CB-06 | Daily drawdown exceeds 100% of cap | open | open | PASS |
| CB-07 | Replay of an executed decision hash | rejected | rejected | PASS |
| CB-08 | Fourth action inside one hour | open | open | PASS |
| CB-09 | Owner reset with confirmation token | closed | closed | PASS |
| CB-10 | Reset without confirmation is refused | open | open | PASS |

## On-chain guardrails

- Command: `npm run test:program` (programs/gripmint-vault/tests)
- Invariants: owner-only strategy execution, daily loss cap, max position cap, program allowlist, replay / cooldown rejection, pause and emergency withdraw, fee bounds
- Note: Requires the Anchor/SBF toolchain; executed separately from this offline eval.

## Consultative mapping sample

Profile: $10000 equity, balanced risk, medium horizon, $0/mo need.

| Configuration | USDC | SOL | Daily loss | Max action | Cooldown |
|---|---:|---:|---:|---:|---:|
| Capital Preservation | $9000.00 | $0.00 | 1.00% | 20.00% | 0s |
| Core-Satellite (recommended) | $7200.00 | $1800.00 | 3.00% | 25.00% | 3600s |
| Active Volatility Shield | $5400.00 | $3600.00 | 5.00% | 35.00% | 900s |

Safety rule: Rules would cap daily loss at 3.00%, any single action at 25.00%, and re-entry cooldown at 3600s.

## Disclaimer

Reference scenarios are calibrated market paths, not live feeds; override with --scenario-file for real historical snapshots. Results are simulation outputs, not a promise of future return. The on-chain vault and explicit owner approval remain authoritative.
