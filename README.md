# GripMint

Autonomous non-custodial Solana wealth agent (devnet MVP).

## What exists
- `programs/gripmint-vault/` — Anchor PDA vault: 11 instructions incl. `set_paused`, `set_assets`, and `execute_strategy_v2`; owner-only withdraw, whitelisted targets, caps/cooldown/session/pause checks, SPL + Token-2022 transfer CPIs. v2 derives equity on-chain from pinned USDC/wSOL accounts + Pyth `PriceUpdateV2` with a conservative `spot - 2*conf` bound, can CPI into an owner-whitelisted target with an input-spend cap, pinned-account hygiene, and a post-CPI equity/loss check, and supports a one-byte `migrate_assets` upgrade.
- `target/idl/gripmint_vault.json` + `packages/sdk/` — regenerated IDL (initialized on devnet) and typed instruction builders / vault decoder.
- `agent-core/` — planner (LLM or deterministic), policy preflight, mint/amber/coral tiers, durable state, receipts, live equity from vault token accounts, gated tx build/simulate/send, optional Kora sponsorship, autonomy loop + Helius webhook.
- `channels/telegram-bot/` — `/start /rules /status /equity /link /pause /resume /delegate /deposit /withdraw /execute /receipts /quote /build /simulate /approve_send`.
- `apps/web/public/icon.jpg` — mascot/icon; the dashboard itself is served by agent-core at `/`.
- `skills/` — `SKILL.md` playbooks (`safe-usdc-yield`, `crash-shield`, `smart-dca`, `wealth-guide`).
- `knowledge/protocols.md` — protocol risk/yield mechanics (Kamino, Marginfi, Jupiter, Pyth, Token-2022).
- `agent-core/src/wealth.ts` — goal -> three vault configurations + exact `set_rules` parameters.
- `agent-core/src/critic.ts` — deterministic adversarial auditor (injection, oracle, caps, cooldown, decimals, quant veto, liquidity reserve); run on every `/chat` plan and autonomy tick; a block downgrades the tier to coral.
- `agent-core/src/quant-kernel.ts` — net-of-friction rebalance hurdle, Pyth confidence/freshness band, Kelly-bounded sizing, and the v2 `evaluateQuantKernel()` verifiable tier + SHA-256 decision hash.
- `agent-core/src/decision.ts` + `equity-attestation.ts` — canonical decision bundles, SHA-256 decision hashes, content-addressed persistence, Memo binding, and reproducible equity snapshots.
- `agent-core/src/memory.ts` — three-tier memory: constitutional (`SECURITY.md`), episodic user profile, procedural skill telemetry/versioning.
- `agent-core/src/skill-registry.ts` — staked skill reputation, tiers, TVL caps, fee splits, and breach slashing.
- `agent-core/src/eval-agent.ts` — Agent Gym: 30-day replay + 116 deterministic attacks + 1,200 seeded fuzz vectors + 600 quant property cases + 1,000 synthetic market shocks; writes `EVAL_REPORT.json`, `EVAL_REPORT.md`, and hash-pinned `EVAL_PROOF.json`.
- `docs/ONCHAIN_EQUITY.md` — implemented v2 on-chain equity/oracle path from SPL/Token-2022 balances + Pyth `PriceUpdateV2`, plus the remaining CPI/TEE work.

## Build / test
```bash
npm install
npm run typecheck
npm run test:agent                 # node:test via tsx (planner/policy/tiers/wealth/critic/red-team/fuzz/quant/memory/registry)
npm run eval:agent                 # Agent Gym -> EVAL_REPORT.json/.md, EVAL_SCORECARD.md, EVAL_PROOF.json
npm run build:program              # cargo build-sbf (SBPF v3) -> target/deploy
npm run test:program               # builds SBPF v0 then runs LiteSVM tests (25)
```
## Run MVP services
```bash
cd agent-core && npm i && npm run dev
# new terminal
cd channels/telegram-bot && npm i && cp .env.example .env # set TELEGRAM_BOT_TOKEN
npm run dev
```
Dashboard + API: http://localhost:8787 (`/config`, `/chat`, `/vault/equity`, `/decisions`, `/decision/:hash`, `/decision/verify`, `/equity/attest`, `/autonomy/status`, ...).

## Safety
Devnet default, no key custody, simulation + explicit approval required before any send (`ALLOW_SEND=true` + `confirm=I_APPROVE_SEND`). The autonomy loop is proposal-only.
