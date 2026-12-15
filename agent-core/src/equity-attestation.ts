import { config } from "./config.js";
import { vaultEquity } from "./vault-endpoints.js";
import { rpcCall } from "./tx.js";
import { canonicalJson, sha256Hex } from "./decision.js";

export type EquityAccountSnapshot = {
  tokenAccount: string;
  mint: string;
  amount: string;
  uiAmount: number;
  decimals: number | null;
  priceUsd: number;
  valueUsd: number;
};

export type EquitySnapshot = {
  version: 1;
  cluster: string;
  owner: string;
  vault: string;
  vaultAuthority: string;
  slot: number | null;
  capturedAt: string;
  solPriceUsd: number;
  totalUsd: number;
  accounts: EquityAccountSnapshot[];
};

export type EquityAttestation = EquitySnapshot & { equityHash: string };

export function computeEquityHash(snapshot: EquitySnapshot): string {
  return sha256Hex(canonicalJson(snapshot));
}

export function sealEquitySnapshot(snapshot: EquitySnapshot): EquityAttestation {
  return { ...snapshot, equityHash: computeEquityHash(snapshot) };
}

export function verifyEquityAttestation(attestation: EquityAttestation): boolean {
  if (!attestation || attestation.version !== 1) return false;
  if (typeof attestation.equityHash !== "string" || !/^[0-9a-f]{64}$/.test(attestation.equityHash)) return false;
  const { equityHash, ...snapshot } = attestation;
  return computeEquityHash(snapshot as EquitySnapshot) === equityHash;
}

async function currentSlot(): Promise<number | null> {
  try {
    const res: any = await rpcCall("getSlot", [{ commitment: "confirmed" }]);
    const slot = Number(res?.result);
    return Number.isFinite(slot) ? slot : null;
  } catch {
    return null;
  }
}

export async function buildEquityAttestation(owner: string): Promise<EquityAttestation> {
  const eq: any = await vaultEquity(owner);
  const slot = await currentSlot();
  const accounts: EquityAccountSnapshot[] = (eq?.accounts ?? []).map((a: any) => ({
    tokenAccount: String(a.tokenAccount),
    mint: String(a.mint),
    amount: String(a.amount),
    uiAmount: Number(a.uiAmount),
    decimals: a.decimals === undefined ? null : Number(a.decimals),
    priceUsd: Number(a.priceUsd),
    valueUsd: Number(a.valueUsd),
  }));
  const snapshot: EquitySnapshot = {
    version: 1,
    cluster: config.cluster,
    owner: String(owner),
    vault: String(eq?.vault ?? ""),
    vaultAuthority: String(eq?.vaultAuthority ?? ""),
    slot,
    capturedAt: new Date().toISOString(),
    solPriceUsd: Number(eq?.solPriceUsd ?? 0),
    totalUsd: Number(eq?.totalUsd ?? 0),
    accounts,
  };
  return sealEquitySnapshot(snapshot);
}
