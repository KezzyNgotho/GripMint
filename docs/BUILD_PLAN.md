# GripMint Build Plan (execution)

## Done now
- Solana MCP installed globally (`solana-mcp` -> https://solana.com).
- Anchor workspace initialized; `gripmint-vault` program skeleton compiles.
- Icon copied to `apps/web/public/icon.jpg` and `channels/telegram-bot/assets/icon.jpg`.
- Skill playbooks created: `safe-usdc-yield`, `crash-shield`, `smart-dca`.

## Next (in order)
1. Vault: add deposit/position accounting from token accounts, real CPI strategy execution path, events, and negative LiteSVM tests.
2. SDK: Codama/Kit client from IDL; typed instruction builders.
3. Agent-core MCP tools: Pyth/Kamino/Jupiter read adapters + simulate + policy engine.
4. Telegram bot MVP: vault/rules/status/approve flow with simulation+approval gate.
5. Web dashboard: framework-kit wallet connect, rule sliders, session delegation.
6. Surfpool fork tests, Helius webhooks, Kora sponsorship, audit before mainnet.
