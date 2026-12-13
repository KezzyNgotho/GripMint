# Integrations (current)

## Live now
- **Jupiter**: real `/quote` + `/build-swap` (unsigned tx) via `JUPITER_BASE_URL` (default `https://api.jup.ag/swap/v1`).
- **Solana RPC**: real `simulateTransaction` + gated `sendTransaction` via `SOLANA_RPC_URL`/`SOLANA_CLUSTER`.
- **Kamino**: best-effort public reachability/metrics fetch (APY normalization TODO).
- **Price**: Pyth Hermes attempted; SOL/USD fallback to CoinGecko when Pyth endpoint is unavailable; USDC static $1.

## Safety gates
- No key custody. `/build-swap` returns unsigned tx + `approvalId`.
- `/send` requires prior simulation + `confirm="I_APPROVE_SEND"` + `ALLOW_SEND=true`.
- Devnet default (`SOLANA_CLUSTER=devnet`).

## Env
- `SOLANA_CLUSTER=devnet|mainnet-beta`
- `SOLANA_RPC_URL=...`
- `JUPITER_BASE_URL=https://api.jup.ag/swap/v1`
- `ALLOW_SEND=false` (keep false until real approval UX + signer)
- `SESSION_KEYPAIR_PATH=` (optional; session key only)
- `KORA_RPC_URL=` (optional, sponsorship integration TODO)
