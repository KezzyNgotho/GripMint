# Devnet Vault E2E

This proves the core path: **AI/agent builds tx -> simulate -> explicit approval -> session/owner signs -> vault enforces on-chain**.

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
