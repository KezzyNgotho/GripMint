# Integrations (current)

## Live now
- **Jupiter**: real `/quote` + `/build-swap` (unsigned tx) via `JUPITER_BASE_URL` (default `https://api.jup.ag/swap/v1`).
- **Solana RPC**: real `simulateTransaction` + gated `sendTransaction` via `SOLANA_RPC_URL`/`SOLANA_CLUSTER`.
- **Vault equity**: `GET /vault/equity?owner=` reads the vault PDA authority's SPL + Token-2022 accounts, values USDC at $1 and wSOL via Pyth, and sums USD. `/chat` uses it when `equityUsd` is omitted.
- **Kamino**: best-effort public reachability/metrics fetch (APY normalization TODO).
- **Marginfi**: TODO (needs SDK/RPC integration).
- **Price**: Pyth Hermes attempted; SOL/USD fallback to CoinGecko when Pyth is unavailable; USDC static $1.
- **Kora (optional sponsorship)**: set `KORA_RPC_URL`; `GET /kora/payer` returns the payer; with `KORA_SPONSOR_ALL=true` signed vault txs are built with the Kora payer and `/send` uses `signAndSendTransaction`.
- **Helius webhook**: `POST /webhook/helius?owner=<pubkey>`; optional `HELIUS_WEBHOOK_SECRET` (Bearer or `?secret=`). Produces agent proposals only.
- **Autonomy loop**: `AUTONOMY_ENABLED=true` with `AUTONOMY_OWNERS` (or `AUTONOMY_CHANNEL`) evaluates the intent on an interval and stores the tier; **proposal-only**, never sends.

## Safety gates
- No key custody. `/build-swap` returns unsigned tx + `approvalId`.
- `/send` requires prior simulation + `confirm="I_APPROVE_SEND"` + `ALLOW_SEND=true`.
- Devnet default (`SOLANA_CLUSTER=devnet`).

## Env
- `SOLANA_CLUSTER=devnet|mainnet-beta`
- `SOLANA_RPC_URL=...`
- `JUPITER_BASE_URL=https://api.jup.ag/swap/v1`
- `ALLOW_SEND=false` (keep false until real approval UX + signer)
- `OWNER_KEYPAIR_PATH=` / `SESSION_KEYPAIR_PATH=` (optional local signers)
- `GRIPMINT_STATE_PATH=` (defaults to the repo root)
- `KORA_RPC_URL=` / `KORA_SPONSOR_ALL=false`
- `AUTONOMY_ENABLED=false` / `AUTONOMY_INTERVAL_MS` / `AUTONOMY_OWNERS` / `AUTONOMY_CHANNEL` / `AUTONOMY_NOTIFY_URL`
- `HELIUS_WEBHOOK_SECRET=`
