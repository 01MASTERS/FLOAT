// Run with: node --test scripts/memory-use.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { gridLines, stretches } from "../src/services/memoryUse.ts";

const every30s = (from, count, bytes = () => 100) => Array.from({ length: count }, (_, i) => [from + i * 30_000, bytes(i)]);

test("a day fits the graph and keeps its peak", () => {
  const lines = stretches(every30s(0, 2880, (i) => (i === 1000 ? 999 : 100)), 0, 2880 * 30_000);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length <= 121);
  assert.ok(lines[0].some(([, bytes]) => bytes === 999));
});

test("sleep leaves a hole, and what is older than the range is left out", () => {
  const samples = [...every30s(0, 10), ...every30s(3_600_000, 10)];
  assert.deepEqual(stretches(samples, 0, 4_000_000).length, 2);
  assert.deepEqual(stretches(samples, 3_600_000, 4_000_000).length, 1);
  assert.deepEqual(stretches([[5, 1]], 5, 5), [[[5, 1]]], "the very first moment");
});

test("round grid lines that hold the highest value", () => {
  assert.deepEqual(gridLines(66), [0, 25, 50, 75]);
  assert.deepEqual(gridLines(200), [0, 50, 100, 150, 200]);
  assert.deepEqual(gridLines(4100), [0, 2000, 4000, 6000]);
  assert.deepEqual(gridLines(0), [0, 10]);
});
