// Run with: node --test scripts/updates.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loadUpdateCheck, pendingUpdate, saveUpdateCheck } from "../src/services/updates.ts";

const stored = new Map();
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };

test("an update stays known until it is the running version", () => {
  assert.equal(pendingUpdate("3.4.0"), null);
  saveUpdateCheck({ at: 5, latest: "3.10.0" });
  assert.equal(pendingUpdate("3.9.0"), "3.10.0");
  saveUpdateCheck({ dismissed: "3.10.0" });
  assert.equal(pendingUpdate("3.9.0"), "3.10.0", "Later only puts the offer away");
  assert.deepEqual(loadUpdateCheck(), { at: 5, dismissed: "3.10.0", latest: "3.10.0" });
  assert.equal(pendingUpdate("3.10.0"), null);
  assert.equal(pendingUpdate("3.11.0"), null);
  stored.set("float_update_check_v1", "{ damaged");
  assert.equal(pendingUpdate("3.4.0"), null);
});
