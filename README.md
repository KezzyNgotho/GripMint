# GripMint

Autonomous non-custodial Solana wealth agent (devnet MVP scaffold).

## What exists
- `programs/gripmint-vault/` — Anchor PDA vault with rule/session guardrails (owner-only withdraw, whitelisted targets, caps/cooldown/session checks).
- `skills/` — `SKILL.md` playbooks (`safe-usdc-yield`, `crash-shield`, `smart-dca`).
- `agent-core/` — planner + policy preflight + MCP tool stubs + `/plan` API.
- `channels/telegram-bot/` — Telegram MVP (`/start /rules /status /approve`, approval-gated planning).
- `apps/web/public/icon.jpg` — mascot/icon asset.

## Build / test
```bash
cargo test -p gripmint-vault
cargo build-sbf --manifest-path programs/gripmint-vault/Cargo.toml --sbf-out-dir target/deploy --arch v0
```

## Run MVP services
```bash
cd agent-core && npm i && npm run dev
# new terminal
cd channels/telegram-bot && npm i && cp .env.example .env # set TELEGRAM_BOT_TOKEN
npm run dev
```

Safety: devnet default, no key custody, simulation + explicit approval required before any send.
