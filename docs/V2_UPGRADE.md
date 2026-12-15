# GripMint v2 upgrade

Program ID (devnet): `AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv`

## What changed

- New instruction `set_assets` creates/updates the `VaultAssets` PDA (`["vault-assets", vault]`).
- New instruction `execute_strategy_v2` derives equity from pinned USDC/wSOL token accounts + a Pyth `PriceUpdateV2` account, enforces freshness/confidence, daily loss, and position caps, then emits the decision hash.
- `Vault` layout is unchanged. Existing vaults keep working; they must call `set_assets` once before using v2.
- Program dependencies now use Anchor `1.2.2` + `pyth-solana-receiver-sdk = "2.0.0"`.
- `packages/sdk` has `setAssetsIx`, `executeStrategyV2Ix`, `deriveVaultAssets`, and `decodeVaultAssetsAccount`.
- `agent-core` has `/vault/set-assets` and `/vault/execute-strategy-v2`; `/chat` and autonomy return `decisionHashHex` / `decisionHashBytes`.

## V3 hardening (contract upgrade)

- **Rule validation on init**: `initialize_vault` now runs the same validator as `set_rules`. It rejects `max_position_bps = 0`, values above 10,000 bps, negative/oversized cooldowns (max 7 days), empty/duplicate/over-8 allowlists.
- **Bounded sessions**: `delegate_session` rejects the default key, requires a future expiry, and caps it at 30 days. `expires_at = 0` now means a 7-day default instead of never. `is_session_valid` requires `expires_at > now`.
- **Asset-aware sizing**: `StrategyParamsV2` adds `asset` (`Usdc` | `Wsol`). `execute_strategy_v2` converts wSOL input to USDC 6dp notional with the conservative Pyth bound before applying the position cap, and rejects amounts that exceed the vault's actual balance of the selected asset.
- **Decision-bound transfers**: `execute_transfer` now takes `decision_hash` and the `VaultAssets` PDA. The hash must equal the most recent `execute_strategy_v2` approval and is cleared after the transfer, so the same approval cannot execute twice.
- **CPI execution**: `execute_strategy_v2` accepts `execute_via_cpi`, `ix_data`, and remaining accounts. When enabled it signs for the vault-authority PDA, invokes the owner-whitelisted target, rejects writable unpinned vault-owned token accounts, reloads the pinned USDC/wSOL accounts, enforces `spent_in <= amount_in`, requires the pinned accounts to have no delegate/close authority and an unchanged owner/mint, and enforces `E_post > 0` plus `E_pre - E_post <= E_pre * daily_loss_bps / 10_000`. Attestation-only calls still support the two-step `execute_transfer` flow.
- **Replay separation**: `VaultAssets.last_decision_pending` distinguishes a pending approval from the most recently executed hash. A CPI execution consumes the hash, and an attestation approval can only be consumed by `execute_transfer`.
- **Migration**: `migrate_assets` grows pre-upgrade `VaultAssets` accounts by one byte, preserving existing configuration and clearing the new pending flag.
- **Destination allowlist**: a session-key transfer may only send to the vault owner or to the vault's configured token accounts. A compromised session key cannot drain funds to an attacker-controlled account.
- **Smaller fixes**: zero-amount `deposit`/`withdraw_owner` are rejected, `withdraw_owner` emits an event, cooldown math uses `saturating_sub`, and `set_assets` caps oracle freshness at 60s and confidence at 200 bps.

Existing vaults keep the same `Vault` layout, but `VaultAssets` grows by one byte for `last_decision_pending`. Existing vaults must call `migrate_assets` once before using v2/transfer after the upgrade. Sessions delegated with `expires_at = 0` under the old “never expires” semantics must be re-delegated once. `execute_transfer` callers must pass `decision_hash` plus the `vault_assets` account, and `execute_strategy_v2` callers must include the new params fields.

## Build + test (local)

```bash
npm run typecheck
npm run test:agent
npm run eval:agent
npm run test:program
npm run build:program
```

`test:program` runs 25 LiteSVM/unit tests (19 in the production-only suite), including conservative equity math and `set_assets`.

## Upgrade devnet

These commands need the program upgrade authority keypair, devnet SOL, and `--provider.cluster devnet`. Review the built `.so` first; do not run them from CI without the authority.

```bash
npm run build:program && anchor program upgrade target/deploy/gripmint_vault.so --program-id AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv --provider.cluster devnet
anchor idl upgrade AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv -f target/idl/gripmint_vault.json --provider.cluster devnet
```

Then configure each vault (owner signs):

```bash
POST /vault/set-assets
{
  "owner": "<owner pubkey>",
  "usdcMint": "<USDC mint>",
  "wsolMint": "So11111111111111111111111111111111111111112",
  "usdcAccount": "<vault USDC token account>",
  "wsolAccount": "<vault wSOL token account>",
  "solFeedId": "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  "maxOracleAgeSec": 30,
  "maxConfBps": 200
}
```

Use the actual devnet USDC mint if it differs from mainnet. The account addresses must be the exact vault-owned token accounts; they are pinned in `VaultAssets`.

## Known limits

- CPI execution is generic: the owner whitelists the target program, so that program remains the trust boundary. The on-chain guard now binds the actual input-token spend to `amount_in` and restricts writes to the pinned accounts, but it does not parse the target program's `ix_data`. A future version could add typed adapters or an owner-committed payload hash.
- `execute_transfer` binds to the approved decision hash but not to the exact amount/target encoded in that off-chain decision. The destination allowlist plus the daily-loss/position caps bound the blast radius; a future version should commit the full execution tuple on-chain.
- Replay protection covers the most recent decision hash only (not a multi-entry ring). The off-chain breaker keeps a 24h executed-hash set.
- `execute_transfer` still measures daily loss in the transferred token's units; a USD-denominated portfolio drawdown check should use `VaultAssets` + Pyth.
- The legacy `execute_strategy` still trusts caller `current_equity`; it is compiled out of production builds.
- TEE signing, instruction introspection, on-chain skill CID whitelisting, and on-chain performance-fee splitting are not implemented.
