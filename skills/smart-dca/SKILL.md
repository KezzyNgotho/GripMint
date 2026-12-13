---
name: smart-dca
description: Buy assets gradually on schedule/dips within strict vault spending and loss caps.
---
# Smart DCA

## When to use
- User asks to DCA/buy dips with fixed budget and risk limits.

## Checklist
1. Confirm asset, budget, interval, max slippage, and stop conditions.
2. Check vault rules + remaining daily budget; enforce cooldown.
3. Pull Pyth price and Jupiter quote; reject stale oracle/wide slippage.
4. Build bounded swap tx; simulate; present exact in/out/min-out/fees.
5. Require explicit approval for first run and policy changes; scheduled runs only within pre-approved caps.
6. Log execution; skip and alert when any guardrail fails.
