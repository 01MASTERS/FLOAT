// Run with: node --test scripts/when.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { parseWhen, whenText } from "../src/services/when.ts";

// A Monday, half past two in the afternoon.
const now = new Date(2026, 11, 28, 14, 30);
const at = (day, h, m = 0) => new Date(2026, 11, day, h, m).getTime();
const reads = (text, title, due) => assert.deepEqual(parseWhen(text, now), { title, due }, text);

test("times in a task", () => {
  reads("call mom at 6pm", "call mom", at(28, 18));
  reads("Call mom at 6", "Call mom", at(28, 18));
  reads("standup 9:15 am", "standup", at(29, 9, 15));
  reads("at 18:30 leave for the train", "leave for the train", at(28, 18, 30));
  reads("tea in 20 min", "tea", now.getTime() + 20 * 60_000);
  reads("check the oven in an hour", "check the oven", now.getTime() + 3_600_000);
  reads("renew it in 2 days", "renew it", now.getTime() + 2 * 86_400_000);
  reads("pay rent tomorrow", "pay rent", at(29, 9));
  reads("pay rent tomorrow at 5", "pay rent", at(29, 17));
  reads("gym tomorrow 7am", "gym", at(29, 7));
  reads("movie tonight", "movie", at(28, 20));
  reads("movie tonight at 9", "movie", at(28, 21));
  reads("submit report on Friday at 11 am", "submit report", at(32, 11));
  reads("water plants monday", "water plants", at(35, 9));
  reads("lunch at noon", "lunch", at(29, 12));
  reads("reply to Sam at 2pm", "reply to Sam", at(29, 14));
});

test("what only looks like a time stays a task", () => {
  for (const text of ["Buy 2 lamps", "Meet at 5 Star Cafe", "Read chapter 12", "Fix bug in 3 files", "Book room 101", "Sing"]) {
    reads(text, text, null);
  }
  reads("today", "today", null);
  reads("in 20 min", "in 20 min", now.getTime() + 20 * 60_000);
});

test("says when in few words", () => {
  const time = (h, m = 0) => new Date(2026, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  assert.equal(whenText(at(28, 18), now), time(18));
  assert.equal(whenText(at(29, 9), now), `Tomorrow ${time(9)}`);
  assert.equal(whenText(at(27, 9), now), `Yesterday ${time(9)}`);
  assert.match(whenText(at(32, 9), now), /^Fri /);
  // The day and month in the order your language has them.
  assert.match(whenText(at(60, 9), now), /^(Jan 29|29 Jan), /);
});
