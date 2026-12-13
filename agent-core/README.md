# agent-core (MVP skeleton)

Responsibilities:
- `planner.ts`: LLM intent -> typed plan, loads only matching `skills/*/SKILL.md`.
- `policy.ts`: deterministic guardrail preflight before tx build/send.
- `mcp-tools/`: read/build tools (`get_balances`, `get_yields`, `get_price_pyth`, `quote_jupiter`, `build_vault_tx`, `simulate_tx`).
- `loop.ts`: Helius webhook / cron trigger -> evaluate -> propose -> await approval -> execute.

Safety: devnet default, no key custody, simulate + explicit approval, on-chain vault enforces final limits.
