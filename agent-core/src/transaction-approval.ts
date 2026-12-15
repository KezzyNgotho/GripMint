import crypto from "node:crypto";

export type PendingApproval = {
  id: string;
  kind: string;
  createdAt: number;
  expiresAt: number;
  txHash: string;
  simulated: boolean;
  owner?: string;
  summary?: string;
};

export function txHash(serializedTxBase64: string): string {
  return crypto.createHash("sha256").update(serializedTxBase64).digest("hex");
}

export class TransactionApprovalStore {
  private readonly entries = new Map<string, PendingApproval>();

  constructor(private readonly ttlMs = 5 * 60 * 1000) {}

  create(input: { kind: string; serializedTxBase64: string; owner?: string; summary?: string }): PendingApproval {
    const now = Date.now();
    const id = crypto.randomUUID();
    const entry: PendingApproval = {
      id,
      kind: input.kind,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      txHash: txHash(input.serializedTxBase64),
      simulated: false,
      owner: input.owner,
      summary: input.summary,
    };
    this.entries.set(id, entry);
    return entry;
  }

  get(id: string): PendingApproval | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(id);
      return null;
    }
    return entry;
  }

  markSimulated(id: string, serializedTxBase64: string): PendingApproval | null {
    const entry = this.get(id);
    if (!entry || entry.txHash !== txHash(serializedTxBase64)) return null;
    entry.simulated = true;
    return entry;
  }

  consume(id: string, serializedTxBase64: string): PendingApproval | null {
    const entry = this.get(id);
    if (!entry || !entry.simulated) return null;
    if (entry.txHash !== txHash(serializedTxBase64)) return null;
    this.entries.delete(id);
    return entry;
  }

  clearExpired(now = Date.now()) {
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(id);
    }
  }
}
