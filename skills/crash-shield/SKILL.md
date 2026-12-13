---
name: crash-shield
description: Defensive de-risk skill that moves exposure to USDC when volatility/drawdown risk spikes.
---
# Crash Shield

## When to use
- Volatility spike, rapid drawdown, or user asks to protect capital.

## Checklist
1. Verify Pyth price movement/confidence and vault equity vs `day_start_equity`.
2. Confirm target route is whitelisted (USDC/stable route only).
3. Compute max allowed action under daily-loss/position caps; prefer partial de-risk.
4. Build + simulate exit/swap-to-USDC tx; show reason, amount, slippage, simulation.
5. Require explicit user approval (or pre-approved policy flag in vault settings) before send.
6. Execute via session key; emit alert and pause further risk actions if loss cap approached.
