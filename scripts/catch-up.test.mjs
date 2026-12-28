// Run with: node --test scripts/catch-up.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { catchUp } from "../src/services/catchUp.ts";

const GONE = 1000;
const nothing = { tasks: [], notifications: [], mail: [], files: [] };
const name = (id) => (id.startsWith("claude:") ? "Claude" : "Build");
const lines = (news) => catchUp(GONE, { ...nothing, ...news }, name).map((i) => i.text);
const task = (id, status, updatedAt = 2000, question = null) => ({ id, status, updatedAt, question });
const note = (appName, timestamp = 2000) => ({ appName, timestamp });

test("only what happened since you left, and nothing when nothing did", () => {
  assert.deepEqual(lines({}), []);
  assert.deepEqual(
    lines({ tasks: [task("claude:1", "done", 900), task("claude:2", "running")], notifications: [note("Slack", 900)], mail: [{ receivedMs: 900 }], files: [{ at: 900, download: {} }] }),
    []
  );
});

test("one line for each kind, what needs you first", () => {
  assert.deepEqual(
    lines({
      tasks: [task("claude:1", "done"), task("b", "failed"), task("claude:2", "done", 2000, "Shall I?")],
      notifications: [note("WhatsApp"), note("WhatsApp"), note("Slack", 900)],
      mail: [{ receivedMs: 2000 }],
      files: [{ at: 2000, download: { failed: false } }, { at: 2000, download: { failed: true } }, { at: 2000, op: {} }],
    }),
    ["Claude has a question", "Build failed", "Claude finished", "2 from WhatsApp", "1 email", "1 download", "1 download failed", "1 file job"]
  );
});

test("counts several apps and several agents together", () => {
  assert.deepEqual(lines({ tasks: [task("claude:1", "done"), task("b", "done")], notifications: [note("WhatsApp"), note("Slack")] }), ["2 agents finished", "2 notifications"]);
});
