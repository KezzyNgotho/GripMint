import { config } from "./config.js";
import { buildExecuteStrategyTx, buildSetRulesTx, vaultStatus } from "./vault-endpoints.js";
import { loadSessionSigner } from "./vault.js";
import { rpcCall } from "./tx.js";
import { addReceipt, explorerTxUrl } from "./store.js";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ERROR_NAMES = [
  "Unauthorized",
  "SessionNotActive",
  "SessionExpired",
  "ScopeNotAllowed",
  "ProtocolNotWhitelisted",
  "DailyLimitExceeded",
  "PositionLimitExceeded",
  "CooldownNotElapsed",
  "InvalidRule",
  "MathOverflow",
];
const ERROR_MESSAGES: Record<string, string> = {
  Unauthorized: "The vault is paused or the caller is unauthorized.",
  SessionNotActive: "This session key is not delegated on-chain.",
  SessionExpired: "The delegated session key has expired.",
  ScopeNotAllowed: "The session key is not allowed to rebalance.",
  ProtocolNotWhitelisted: "The target program is not on the vault allowlist.",
  DailyLimitExceeded: "This action would breach the daily loss cap.",
  PositionLimitExceeded: "This action is larger than the position cap.",
  CooldownNotElapsed: "The cooldown between actions has not elapsed.",
  InvalidRule: "The rule configuration is invalid.",
  MathOverflow: "Arithmetic overflow.",
};

type Blocked = { code: number | null; name: string; message: string };

function describeError(err: any, logs: string[]): Blocked {
  const inner = Array.isArray(err?.InstructionError) ? err.InstructionError[1] : null;
  const custom = typeof inner?.Custom === "number" ? inner.Custom : null;
  if (custom !== null) {
    const name = ERROR_NAMES[custom - 6000] || `Custom${custom}`;
    return { code: custom, name, message: ERROR_MESSAGES[name] || "On-chain program rejected the transaction." };
  }
  const line = logs.find((l) => /Error Code:|Error Number:/.test(l));
  if (line) {
    const name = line.match(/Error Code: (\w+)/)?.[1];
    const code = Number(line.match(/Error Number: (\d+)/)?.[1]);
    if (name) return { code: Number.isFinite(code) ? code : null, name, message: ERROR_MESSAGES[name] || line };
  }
  return { code: null, name: "InstructionError", message: "On-chain program rejected the transaction." };
}

async function sendRaw(base64: string) {
  const r: any = await rpcCall("sendTransaction", [base64, { encoding: "base64", skipPreflight: true }], config.rpcUrl);
  if (r?.error) throw new Error(r.error.message || "sendTransaction failed");
  return r.result as string;
}

async function waitFor(signature: string, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r: any = await rpcCall("getSignatureStatuses", [[signature], { searchTransactionHistory: true }], config.rpcUrl);
    const v = r?.result?.value?.[0];
    if (v && (v.err || v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) return v;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

async function fetchLogs(signature: string) {
  for (let i = 0; i < 4; i++) {
    const r: any = await rpcCall("getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }], config.rpcUrl);
    const logs = r?.result?.meta?.logMessages;
    if (Array.isArray(logs)) return logs as string[];
    await new Promise((r) => setTimeout(r, 1500));
  }
  return [] as string[];
}

export async function runGuardrailTest(owner: string, kind = "whitelist") {
  if (!owner) return { ok: false, error: "owner required" };
  if (!config.sessionKeypairPath) return { ok: false, error: "SESSION_KEYPAIR_PATH required for a live on-chain proof" };

  const vs: any = await vaultStatus(owner);
  if (!vs?.exists) return { ok: false, error: "vault not initialized for this owner" };
  const st = vs.state || {};
  if (!st.sessionActive) return { ok: false, error: "session key is not delegated on-chain; cannot attempt an action" };

  const session = await loadSessionSigner();
  if (!session) return { ok: false, error: "session keypair could not be loaded" };
  const sessionKey = String(session.address);
  const allowed: string[] = (st.allowedPrograms || []).filter(Boolean);
  const dayStart = Number(st.dayStartEquity || 0) || 1000;

  let target = TOKEN_PROGRAM;
  let amount = 1;
  let currentEquity = dayStart;
  let label = "a non-whitelisted program";
  if (kind === "position") {
    target = allowed[0] || SYSTEM_PROGRAM;
    amount = dayStart;
    currentEquity = dayStart;
    label = "an oversized position";
  } else if (kind === "daily") {
    target = allowed[0] || SYSTEM_PROGRAM;
    amount = 1;
    currentEquity = Math.max(1, Math.floor(dayStart / 2));
    label = "a daily loss breach";
  }

  let changedCooldown: number | null = null;
  try {
    if (kind !== "whitelist") {
      const cooldown = Number(st.cooldownSecs || 0);
      if (cooldown > 0) {
        changedCooldown = cooldown;
        const reset = await buildSetRulesTx({
          owner,
          dailyLossBps: st.dailyLossBps,
          maxPositionBps: st.maxPositionBps,
          cooldownSecs: 0,
          allowedPrograms: allowed,
          sign: true,
        });
        if (!reset.ok) return { ok: false, error: "could not prepare rules: " + ((reset as any).error || "build failed") };
        const rSig = await sendRaw(reset.base64);
        const rStatus = await waitFor(rSig);
        if (rStatus?.err) return { ok: false, error: "could not reset cooldown for the test", signature: rSig };
      }
      const warm = await buildExecuteStrategyTx({
        owner,
        sessionKey,
        targetProgram: allowed[0] || SYSTEM_PROGRAM,
        amount: 0,
        currentEquity: dayStart,
        expectedOutAmount: 0,
        sign: true,
      });
      if (warm.ok) {
        const wSig = await sendRaw(warm.base64);
        await waitFor(wSig);
      }
    }

    const built = await buildExecuteStrategyTx({
      owner,
      sessionKey,
      targetProgram: target,
      amount,
      currentEquity,
      expectedOutAmount: 0,
      sign: true,
    });
    if (!built.ok) return { ok: false, error: (built as any).error || "could not build test transaction" };

    const signature = await sendRaw(built.base64);
    const status = await waitFor(signature);
    const logs = await fetchLogs(signature);
    const explorerUrl = explorerTxUrl(config.cluster, signature);

    if (changedCooldown) {
      try {
        const restore = await buildSetRulesTx({
          owner,
          dailyLossBps: st.dailyLossBps,
          maxPositionBps: st.maxPositionBps,
          cooldownSecs: changedCooldown,
          allowedPrograms: allowed,
          sign: true,
        });
        if (restore.ok) {
          const rSig = await sendRaw(restore.base64);
          await waitFor(rSig);
        }
      } catch {}
      changedCooldown = null;
    }

    if (!status) return { ok: false, error: "transaction not confirmed in time", signature, explorerUrl };

    if (status.err) {
      const error = describeError(status.err, logs);
      addReceipt(owner, {
        signature,
        kind: "guardrail_test",
        summary: `On-chain guardrail blocked ${label}: ${error.name}`,
        tier: "coral",
      });
      return {
        ok: true,
        blocked: true,
        tier: "coral",
        label,
        error,
        signature,
        explorerUrl,
        logs: logs.slice(-10),
      };
    }

    return {
      ok: false,
      blocked: false,
      error: { name: "NotBlocked", message: "The transaction was accepted on-chain; the guardrail did not block it." },
      signature,
      explorerUrl,
    };
  } catch (e: any) {
    return { ok: false, error: e?.message || "guardrail test failed" };
  }
}
