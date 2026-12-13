# Status (MVP pass)

## Done
1. **Vault guardrails (Anchor + LiteSVM):** `initialize_vault`, `set_rules`, `delegate_session`, `deposit`, `execute_strategy` (policy-gated), `execute_transfer` (vault PDA token transfer CPI), `withdraw_owner`. Tests cover unauthorized program, position cap, daily loss, expiry, cooldown.
2. **SDK/IDL artifact:** `target/idl/gripmint_vault.json` generated (`anchor idl build`).
3. **Agent core:** intent planner loads skill by intent, deterministic preflight policy, MCP tool stubs (Pyth/Jupiter/yields/simulate), HTTP `/plan` endpoint.
4. **Telegram MVP:** bot commands `/start /rules /status /approve`; messages routed to agent-core; responses include plan + preflight + explicit approval gate.

## Still needed for production
- Real Pyth/Jupiter/Kamino adapters + on-chain account/equity accounting from vault token accounts.
- Real tx build/sign/send flow with session-key signer (keychain) + simulation + user approval state machine.
- Web dashboard (framework-kit) for passkey/wallet, rule sliders, vault balances/activity.
- Helius webhooks/autonomous loop, Kora fee sponsorship, Surfpool fork tests, audit before mainnet.
