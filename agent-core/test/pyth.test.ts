import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPostSolUsdPriceUpdateTx, fetchSolUsdUpdate } from "../src/pyth.js";

test("fetchSolUsdUpdate fails clearly without HERMES_API_KEY", async () => {
  const prev = process.env.HERMES_API_KEY;
  delete process.env.HERMES_API_KEY;
  try {
    const { config } = await import("../src/config.js");
    const saved = config.hermesApiKey;
    (config as any).hermesApiKey = "";
    try {
      const r = await fetchSolUsdUpdate();
      assert.equal(r.ok, false);
      assert.match((r as any).error, /HERMES_API_KEY/);
    } finally {
      (config as any).hermesApiKey = saved;
    }
  } finally {
    if (prev !== undefined) process.env.HERMES_API_KEY = prev;
  }
});

test("buildPostSolUsdPriceUpdateTx fails clearly without a poster keypair", async () => {
  const { config } = await import("../src/config.js");
  const savedSession = config.sessionKeypairPath;
  const savedOwner = config.ownerKeypairPath;
  (config as any).sessionKeypairPath = "";
  (config as any).ownerKeypairPath = "";
  try {
    const r = await buildPostSolUsdPriceUpdateTx();
    assert.equal(r.ok, false);
    assert.match((r as any).error, /poster keypair/);
  } finally {
    (config as any).sessionKeypairPath = savedSession;
    (config as any).ownerKeypairPath = savedOwner;
  }
});

test("buildPostSolUsdPriceUpdateTx surfaces hermes error when signer present but no API key", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gripmint-pyth-"));
  const kpPath = path.join(dir, "kp.json");
  fs.writeFileSync(kpPath, JSON.stringify(Array.from(Buffer.alloc(32, 9))));
  try {
    const { config } = await import("../src/config.js");
    const saved = config.hermesApiKey;
    (config as any).hermesApiKey = "";
    try {
      const r = await buildPostSolUsdPriceUpdateTx({ signerPath: kpPath });
      assert.equal(r.ok, false);
      assert.match((r as any).error, /HERMES_API_KEY|hermes/i);
    } finally {
      (config as any).hermesApiKey = saved;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
