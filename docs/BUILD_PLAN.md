# GripMint Build Plan (execution)

## Done
- Solana MCP installed globally (`solana-mcp` -> https://solana.com).
- Anchor workspace initialized; `gripmint-vault` compiles for SBF v3 (`npm run build:program`).
- Icon asset in `apps/web/public/icon.jpg` and `channels/telegram-bot/assets/icon.jpg`.
- Skill playbooks: `safe-usdc-yield`, `crash-shield`, `smart-dca`.
- Vault: all 8 instructions (incl. `set_paused`), real SPL/Token-2022 transfer CPIs, events, LiteSVM tests (7).
- IDL regenerated and **initialized on devnet**; typed SDK builders + account decoder in `packages/sdk`.
- Agent core: planner, preflight, tiers, durable state, receipts, `/chat` equity derivation, `/vault/equity`, gated send.
- Jupiter quote/swap, RPC simulate/send, Pyth/CoinGecko price, Kamino reachability.
- Telegram bot command surface (deposit/withdraw/delegate/execute/pause/resume/receipts/quote/build/simulate/approve_send).
- Web dashboard served by agent-core; autonomy loop + Helius webhook; optional Kora sponsorship; CI.

## Next
1. Replace Kamino/Marginfi stubs with live APY + execution routes; add Pyth freshness/confidence gates.
2. Make on-chain strategy equity authoritative (account/oracle) instead of session-supplied.
3. Wallet-standard/passkey signing in the dashboard; managed custody (Keychain/KMS/MPC).
4. Surfpool fork tests, Helius event mapping (vault -> owner), monitoring, audit before mainnet.
