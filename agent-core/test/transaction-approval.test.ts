import test from "node:test";
import assert from "node:assert/strict";
import { TransactionApprovalStore, txHash } from "../src/transaction-approval.js";

test("approval binds exact transaction and expires", () => {
  const store = new TransactionApprovalStore(10);
  const approval = store.create({ kind: "vault", serializedTxBase64: "AAAA", owner: "owner", summary: "pause" });
  assert.equal(store.get(approval.id)?.txHash, txHash("AAAA"));
  assert.equal(store.markSimulated(approval.id, "BBBB"), null);
  assert.equal(store.consume(approval.id, "AAAA"), null);
  assert.equal(store.markSimulated(approval.id, "AAAA")?.simulated, true);
  assert.equal(store.consume(approval.id, "AAAA")?.id, approval.id);
  assert.equal(store.consume(approval.id, "AAAA"), null);
});

test("approval cannot outlive ttl or accept altered transaction", () => {
  const store = new TransactionApprovalStore(60_000);
  const approval = store.create({ kind: "swap", serializedTxBase64: "original" });
  assert.equal(store.get(approval.id)?.txHash, txHash("original"));
  assert.equal(store.markSimulated(approval.id, "altered"), null);
  approval.expiresAt = Date.now() - 1;
  assert.equal(store.get(approval.id), null);
});
