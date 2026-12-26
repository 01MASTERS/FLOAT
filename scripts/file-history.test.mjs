// Run with: node --test scripts/file-history.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { addToFileHistory, clearFileHistory, loadFileHistory, pastTitle, removeFromFileHistory } from "../src/services/fileHistory.ts";

const stored = new Map();
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
const op = (id, title, percent) => ({ id, kind: "copy", title, percent, left: null, app: "" });

test("only a job seen near its end counts as done", () => {
  assert.equal(pastTitle(op("1", "Copying 3 items from a to b", 97)), "Copied 3 items from a to b");
  assert.equal(pastTitle(op("1", "Copying 3 items from a to b", 40)), "Copying 3 items from a to b");
  assert.equal(pastTitle(op("1", "Deleting 3 items", null)), "Deleting 3 items");
  assert.equal(pastTitle(op("1", "Kopieren von 3 Elementen", 100)), "Kopieren von 3 Elementen");
});

test("keeps the newest, survives a restart and clears one or all", () => {
  for (let i = 0; i < 60; i++) addToFileHistory([op("same", `Copying ${i}`, 100)], i);
  assert.equal(loadFileHistory().length, 50);
  assert.equal(loadFileHistory()[0].op.title, "Copying 59");
  assert.equal(new Set(loadFileHistory().map((p) => p.id)).size, 50, "Windows reuses its ids");
  assert.equal(removeFromFileHistory(loadFileHistory()[0].id)[0].op.title, "Copying 58");
  assert.deepEqual(clearFileHistory(), []);
  stored.set("float_file_history", "{ damaged");
  assert.deepEqual(loadFileHistory(), []);
});
