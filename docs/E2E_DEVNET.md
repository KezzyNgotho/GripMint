# Devnet Vault E2E

This proves the core path: **AI/agent builds tx -> simulate -> explicit approval -> session/owner signs -> vault enforces on-chain**.

## 0) IDL
```bash
npm run build:program
anchor idl build -o target/idl/gripmint_vault.json
cp target/idl/gripmint_vault.json packages/sdk/idl.json
# first time only (then use `anchor idl upgrade`)
anchor idl init -f target/idl/gripmint_vault.json AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv \
  --provider.cluster devnet --provider.wallet ~/.config/solana/id.json
anchor idl fetch AnmERdRwktajhvp6fRcqwg1nBFbdGsJug3o3fcBQ8Unv --provider.cluster devnet
```

## 1) Run agent API
```bash
cd agent-core
npm install
SOLANA_CLUSTER=devnet SOLANA_RPC_URL=https://api.devnet.solana.com npm run dev
```

## 2) Build unsigned vault txs (API)
```bash
curl -s -X POST http://127.0.0.1:8787/vault/initialize -H 'content-type: application/json' \
  -d '{"owner":"<OWNER_PUBKEY>","dailyLossBps":300,"maxPositionBps":2500,"cooldownSecs":60,"allowedPrograms":["11111111111111111111111111111111"]}'

curl -s -X POST http://127.0.0.1:8787/vault/delegate -H 'content-type: application/json' \
  -d '{"owner":"<OWNER_PUBKEY>","sessionKey":"<SESSION_PUBKEY>","expiresAt":0,"canRebalance":true}'

# live equity derived from vault token accounts
curl -s 'http://127.0.0.1:8787/vault/equity?owner=<OWNER_PUBKEY>'

# one-time upgrade: grow an existing VaultAssets account with the pending flag
curl -s -X POST http://127.0.0.1:8787/vault/migrate-assets -H 'content-type: application/json' \
  -d '{"owner":"<OWNER_PUBKEY>"}'
```
Then simulate via `/simulate` and only send with explicit approval gate.

## 3) Full scripted E2E (devnet only, requires local keypairs)
```bash
# create session keypair (no seed phrase prompt)
solana-keygen new -o /tmp/gripmint-session.json --no-bip39-passphrase

OWNER_KEYPAIR_PATH=~/.config/solana/id.json \
SESSION_KEYPAIR_PATH=/tmp/gripmint-session.json \
SOLANA_CLUSTER=devnet SOLANA_RPC_URL=https://api.devnet.solana.com \
npx tsx agent-core/src/e2e-vault-devnet.ts --confirm I_APPROVE_SEND
```
Script does: airdrop owner -> initialize_vault -> delegate_session -> execute_strategy (guarded) -> prints signatures/status/vault state. It refuses without `I_APPROVE_SEND`.

## 4) Control-plane E2E (pause/resume)
```bash
OWNER_KEYPAIR_PATH=~/.config/solana/id.json \
SESSION_KEYPAIR_PATH=/tmp/gripmint-session.json \
SOLANA_RPC_URL=https://api.devnet.solana.com \
npx tsx agent-core/src/e2e-control-devnet.ts --confirm I_APPROVE_SEND
```
Exercises: set_rules -> delegate -> pause -> (execute blocked) -> resume -> execute -> receipts.

## 5) Telegram
`/link <OWNER>` then `/status`, `/equity`, `/delegate <SESSION_PUBKEY>`, `/deposit <amount>`,
`/execute <TARGET_PROGRAM> <amount> [equityUsd]`, `/pause`, `/resume`, `/receipts`.
`/deposit`, `/withdraw` and `/execute` need `MINT`, `VAULT_TOKEN_ACCOUNT`, `OWNER_TOKEN_ACCOUNT`
and (for execute) `SESSION_PUBKEY` on the bot host; sending still requires `ALLOW_SEND=true` on agent-core.

## 6) Autonomy (proposal-only)
```bash
AUTONOMY_ENABLED=true AUTONOMY_OWNERS=<OWNER_PUBKEY> AUTONOMY_INTERVAL_MS=900000 npm run dev
curl -s http://127.0.0.1:8787/autonomy/status
```
The loop never signs or sends; every action still needs simulation + explicit approval.
