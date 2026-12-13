---
name: safe-usdc-yield
description: Route idle USDC into whitelisted Solana lending/yield venues within vault guardrails.
---
# Safe USDC Yield

## When to use
- User asks to earn/grow USDC safely, park idle stablecoins, or rebalance to better yield.

## Inputs
- vault pubkey, owner risk profile, amount USDC, current balances, Pyth prices, venue APY/liquidity.

## Checklist (must pass in order)
1. Confirm cluster is devnet unless user explicitly approved mainnet.
2. Read vault rules: `daily_loss_bps`, `max_position_bps`, `allowed_programs`, cooldown, session expiry.
3. Fetch venue data (Kamino/Marginfi/Jupiter route) and Pyth freshness/confidence.
4. Reject if protocol not whitelisted, amount exceeds position cap, cooldown active, or daily loss breached.
5. Build bounded tx (`execute_strategy`) with explicit amount + target program; simulate.
6. Present summary (venue, amount, est. APY, risk, fees, simulation result). Require explicit user approval.
7. On approval, send via scoped session key; report tx signature + post-balance.

## Hard limits
- Never withdraw to non-owner address. Never exceed on-chain caps. No leverage/unwhitelisted venues.
