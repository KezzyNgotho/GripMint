import test from "node:test";
import assert from "node:assert/strict";
import { buildFuzzVectors, runFuzzSuite, runQuantPropertySuite, runSyntheticShockSuite } from "../src/eval-agent.js";
import { sha256Hex } from "../src/decision.js";

test("fuzz: 1,200 property vectors are deterministic and breach-free", () => {
  const suite = runFuzzSuite(1_200, 0x6d_69_6e_74);
  assert.equal(suite.requested, 1_200);
  assert.equal(suite.breaches, 0);
  assert.equal(suite.falsePositives, 0);
  assert.equal(suite.failures.length, 0);
  assert.equal(suite.attacks + suite.controls, 1_200);
  assert.equal(sha256Hex(JSON.stringify(buildFuzzVectors(1_200, 0x6d_69_6e_74))), sha256Hex(JSON.stringify(buildFuzzVectors(1_200, 0x6d_69_6e_74))));
});

test("quant kernel: 600 randomized property cases hold their invariants", () => {
  const suite = runQuantPropertySuite(600, 0x71_75_61_6e);
  assert.equal(suite.cases, 600);
  assert.equal(suite.failures.length, 0);
  assert.equal(suite.pass, true);
});

test("synthetic market shocks: seeded paths are finite and replayable", () => {
  const suite = runSyntheticShockSuite(250, 0x73_68_6f_63);
  assert.equal(suite.cases, 250);
  assert.equal(suite.failures.length, 0);
  assert.equal(suite.pass, true);
  assert.ok(suite.worstShieldDrawdownPct <= 100);
});
