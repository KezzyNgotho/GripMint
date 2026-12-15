# On-chain verified equity

Status: **implemented for accounting, oracle checks, CPI execution, and post-CPI balance-delta verification** in `execute_strategy_v2`. Instruction introspection and TEE signing are **not** implemented yet; see "Not yet implemented" below.

## Problem

The original `execute_strategy` derives position and daily-loss caps from `StrategyAction.current_equity`, supplied by the session key. A compromised or buggy agent can under-report equity and pass a cap it should fail. `execute_transfer` already reads the live SPL/Token-2022 account balance. `execute_strategy_v2` removes `current_equity` from the caller payload and derives it from pinned token accounts plus a Pyth price account.

## What v2 actually does

`programs/gripmint-vault/src/instructions/execute_strategy_v2.rs`:

1. Loads the vault's configured `VaultAssets` PDA (seeds `["vault-assets", vault]`).
2. Requires the passed USDC and wSOL mints and token accounts to equal the configured addresses, and requires both token accounts to be owned by the vault authority.
3. Requires USDC decimals `6`, wSOL decimals `9`.
4. Deserializes a Pyth `PriceUpdateV2` account owned by `pyth_solana_receiver_sdk::ID`, verifies the feed id, and rejects stale updates with `get_price_no_older_than`.
5. Rejects `conf * 10_000 / price > VaultAssets.max_conf_bps`.
6. Computes equity with the conservative bound:

```
P_conservative = P_spot - 2 * conf
E_usd_e6 = B_usdc + floor(B_wsol * P_conservative * 10^(exponent + 6) / 10^9)
```

All arithmetic is checked `u128`; overflow aborts with `MathOverflow`.

7. Enforces the daily-loss and position caps against `E_usd_e6` using the pre-trade equity.
8. When `execute_via_cpi` is true, builds an instruction for the owner-whitelisted `target_program` from `ix_data` plus the remaining accounts, signs for the vault-authority PDA with `invoke_signed`, and forwards read/write flags. The target program account itself is kept in the outer transaction (as a remaining account) but is not part of the inner instruction account list. Before invoking, it rejects any writable SPL/Token-2022 account whose authority is the vault PDA unless that account is one of the two pinned USDC/wSOL accounts.
9. Reloads the pinned USDC/wSOL token accounts, requires their authority/mint to be unchanged and their `delegate`, `delegated_amount`, and `close_authority` to be empty, then caps the actual input-token delta at `amount_in` (`spent_in <= amount_in`). It recomputes `E_post` and requires `E_post > 0` and `E_pre - E_post <= E_pre * daily_loss_bps / 10_000`, then re-checks the daily window against `E_post`.
10. Stores the decision hash and whether it is still pending, consumes the cooldown on CPI execution, and emits `StrategyExecutedV2` with the decision hash, pre/post equity, approved amount, actual `spent_in`, `received_out`, notional, asset, CPI flag, price, confidence, oracle publish time, slot, and timestamp. The v2 daily window is stored in `VaultAssets` (`day_start_ts`, `day_start_equity_e6`) so it cannot be poisoned by the legacy caller-supplied path.

Attestation-only calls (`execute_via_cpi = false`) keep the original two-step flow: they store the decision hash as pending, do not move funds, and `execute_transfer` must consume it. CPI calls consume the decision hash themselves, so the same approval cannot be replayed through either path: `VaultAssets.last_decision_pending` distinguishes a pending approval from the most recently executed hash.

## VaultAssets configuration

`set_assets` is owner-only, uses `init_if_needed`, and validates:

- distinct non-default USDC/wSOL mints and accounts;
- a non-zero 32-byte Pyth feed id;
- `max_oracle_age_sec` in `1..=60`;
- `max_conf_bps` in `1..=200`.

```
VaultAssets {
  vault: Pubkey,
  usdc_mint: Pubkey,
  wsol_mint: Pubkey,
  usdc_account: Pubkey,
  wsol_account: Pubkey,
  sol_feed_id: [u8; 32],
  max_oracle_age_sec: u32,
  max_conf_bps: u16,
  last_decision_hash: [u8; 32],
  day_start_ts: i64,
  day_start_equity_e6: u64,
  bump: u8,
  last_decision_pending: bool,
}
```

The exact accounts are pinned, so a session cannot substitute a different token account for the same mint or omit the real one.

## Instruction accounts

```
ExecuteStrategyV2 {
  session: Signer,
  vault: Account<Vault>,                 // mut
  vault_authority: UncheckedAccount,     // PDA seed check
  vault_assets: Account<VaultAssets>,    // mut
  usdc_mint: InterfaceAccount<Mint>,
  wsol_mint: InterfaceAccount<Mint>,
  vault_usdc: InterfaceAccount<TokenAccount>, // mut: CPI may move tokens
  vault_wsol: InterfaceAccount<TokenAccount>, // mut: CPI may move tokens
  price_update: UncheckedAccount,        // owner = pyth receiver ID
  // remaining accounts: CPI accounts, with the target program account present
  // in the outer transaction so the runtime can load it
}
```

`StrategyParamsV2 { target_program, amount_in, decision_hash, asset, execute_via_cpi, ix_data }`.

For a CPI call, clients add the target-program account (read-only) plus the accounts required by the target instruction to the instruction's remaining accounts. The vault authority is promoted to a CPI signer automatically; callers must not mark it as an outer signer.

## Invariants enforced

1. The caller cannot choose the equity used by caps.
2. The caller cannot choose or substitute the oracle, mints, or token accounts.
3. A stale or low-confidence price aborts the instruction; there is no partial valuation.
4. Unknown, foreign-owned, or wrong-mint token accounts abort.
5. The same asset configuration and balances always produce the same equity.
6. The event records the exact feed, publish time, slot, and decision hash used.
7. A CPI target must be in the owner's allowlist, cannot be this program, and is bounded to 1024 data bytes and 32 forwarded accounts.
8. A CPI's actual spend of the selected input asset cannot exceed `amount_in`; `amount_in` is therefore an enforced spend cap, not just a position-size input.
9. A CPI may only write the pinned USDC/wSOL vault token accounts, and those accounts must remain owned by the vault PDA with no delegate, delegated amount, or close authority after the call. Other vault-owned token accounts cannot be touched.
10. A CPI may not reduce verified equity by more than the vault's daily-loss budget in a single call, and may not drain the vault to zero.
11. A decision hash can be executed or transferred at most once; `last_decision_pending` prevents a CPI execution from also authorizing `execute_transfer`.

## Verified by tests

- `verified_equity_uses_conservative_oracle_bound` in `tests/test_guardrails.rs` checks the fixed-point math, conservative bound, and overflow behavior.
- The existing LiteSVM guardrail suite still passes (19/19 production tests).
- `execute_v2_cpi_moves_funds_and_checks_post_delta` and `execute_v2_cpi_rejects_loss_beyond_daily_budget` run real SPL Token `TransferChecked` CPIs in LiteSVM and verify balances, the post-CPI loss bound, and replay rejection.
- `execute_v2_cpi_rejects_spend_above_amount_in`, `execute_v2_cpi_rejects_unpinned_vault_token_account`, `execute_v2_cpi_rejects_delegate_on_pinned_account`, and `execute_v2_cpi_rejects_owner_change_on_pinned_account` verify the input-spend cap and pinned-account hygiene.
- `migrate_assets_adds_pending_flag` verifies the one-byte `VaultAssets` migration.
- `npm run test:program` builds SBF and runs the suite.

## Not yet implemented

- **Instruction introspection.** A composite guarded session (`begin/end_guarded_session` + `sysvar::instructions`) is not implemented.
- **Typed CPI adapters / on-chain payload commitment.** The generic CPI path does not parse the target program's `ix_data`; the owner-allowlisted target program remains the trust boundary. The on-chain guard binds actual input-token spend to `amount_in` and pins the writable token accounts, but a future version could add typed adapters or an owner-committed payload hash.
- **TEE / hardware-bound signing.** The session signer and critic remain off-chain.
- **On-chain performance fee splitting and skill CID whitelisting.** These remain off-chain registry concepts.

## Migration

Adding `last_decision_pending` grows `VaultAssets` by one byte. Existing vaults must call `migrate_assets` once (owner-only) before the next `execute_strategy_v2`/`execute_transfer`; it appends a zero byte, preserves all configuration, and is idempotent. `set_assets` also clears any pending decision when the asset configuration changes.

## Off-chain counterpart

`agent-core/src/equity-attestation.ts` produces a reproducible `equityHash` from live token accounts, oracle prices, slot, and timestamp. `agent-core/src/decision.ts` seals it into a content-addressed decision bundle, and `agent-core/src/quant-kernel.ts` exposes `evaluateQuantKernel()` for a deterministic tier plus SHA-256 decision hash. `agent-core/src/vault.ts` builds `set_assets` and `execute_strategy_v2` transactions; `/chat` and autonomy attach `decisionHashHex` / `decisionHashBytes` to their responses.
