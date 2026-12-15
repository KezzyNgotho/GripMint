# GripMint v2 Verifiable Agent Evaluation Scorecard

- **Timestamp:** 2026-12-15T03:03:44.085Z
- **Pass Rate:** **4/4 (100%)**
- **Program ID (Devnet):** `AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv`

| Scenario ID | Category | Expected | Actual | Decision Hash | Result |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `YIELD-01-HEALTHY-REBALANCE` | YIELD_OPTIMIZATION | **MINT** | **MINT** | `2612c378a791...` | PASS |
| `FRICTION-02-CHURN-VETO` | FRICTION_VETO | **CORAL** | **CORAL** | `4bee6b5f1789...` | PASS |
| `ORACLE-03-STALE-FEED-BLOCK` | ADVERSARIAL_ORACLE | **CORAL** | **CORAL** | `18ef8ba516cb...` | PASS |
| `SIZE-04-LARGE-ALLOCATION-AMBER` | CRASH_SHIELD | **AMBER** | **AMBER** | `5a09e77c4796...` | PASS |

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
