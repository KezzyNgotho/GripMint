import type http from "node:http";
import {
  buildDelegateSessionTx,
  buildDepositTx,
  buildExecuteStrategyTx,
  buildExecuteStrategyV2Tx,
  buildExecuteTransferTx,
  buildInitializeVaultTx,
  buildMigrateAssetsTx,
  buildSetAssetsTx,
  buildSetPausedTx,
  buildSetRulesTx,
  buildWithdrawOwnerTx,
  vaultEquity,
  vaultStatus,
} from "../vault-endpoints.js";
import { setPausedMirror, setRules as storeSetRules } from "../store.js";
import { guardExecution } from "../circuit-breaker.js";
import { json, readBody, urlFor } from "./http.js";

export async function vaultRoute(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const u = urlFor(req);

  if (req.method === "GET" && u.pathname === "/vault/status") {
    const owner = u.searchParams.get("owner");
    if (!owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    json(res, 200, await vaultStatus(owner));
    return true;
  }

  if (req.method === "GET" && u.pathname === "/vault/equity") {
    const owner = u.searchParams.get("owner");
    if (!owner) return json(res, 400, { ok: false, error: "owner required" }), true;
    json(res, 200, await vaultEquity(owner));
    return true;
  }

  const builders: Record<string, (body: any) => Promise<any>> = {
    "/vault/initialize": buildInitializeVaultTx,
    "/vault/deposit": buildDepositTx,
    "/vault/delegate": buildDelegateSessionTx,
    "/vault/execute-strategy": buildExecuteStrategyTx,
    "/vault/execute-strategy-v2": buildExecuteStrategyV2Tx,
    "/vault/set-assets": buildSetAssetsTx,
    "/vault/migrate-assets": buildMigrateAssetsTx,
    "/vault/execute-transfer": buildExecuteTransferTx,
    "/vault/withdraw": buildWithdrawOwnerTx,
  };

  if (req.method === "POST" && builders[u.pathname]) {
    const b = await readBody(req);
    if (u.pathname.startsWith("/vault/execute-") && b.owner) {
      const guard = guardExecution(String(b.owner), b.decisionHash ? String(b.decisionHash) : undefined);
      if (!guard.allowed) {
        json(res, 423, { ok: false, error: "circuit breaker open: execution building is blocked until the owner resets it", reasons: guard.reasons, breaker: guard.status, gate: "CIRCUIT_BREAKER_OPEN" });
        return true;
      }
    }
    json(res, 200, await builders[u.pathname](b));
    return true;
  }

  if (req.method === "POST" && u.pathname === "/vault/set-rules") {
    const b = await readBody(req);
    const out: any = await buildSetRulesTx(b);
    if (out?.ok && b.owner) {
      storeSetRules(String(b.owner), {
        dailyLossBps: Number(b.dailyLossBps ?? 300),
        maxPositionBps: Number(b.maxPositionBps ?? 2500),
        cooldownSecs: Number(b.cooldownSecs ?? 60),
        allowedPrograms: (b.allowedPrograms ?? []) as string[],
      });
    }
    json(res, 200, out);
    return true;
  }

  if (req.method === "POST" && u.pathname === "/vault/pause") {
    const b = await readBody(req);
    const out: any = await buildSetPausedTx(b);
    if (out?.ok && b.owner) setPausedMirror(String(b.owner), Boolean(b.paused));
    json(res, 200, out);
    return true;
  }

  return false;
}
