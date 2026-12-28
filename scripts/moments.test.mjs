// Trips, birthdays, scores, snoozed messages and the day in one line.
// Run with: node --test scripts/moments.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { birthdayName, daysUntil, wishUrl } from "../src/services/birthdays.ts";
import { countToday, loadDays, markRecapped, recap, recapDue } from "../src/services/day.ts";
import { scoreLine, scoreNews } from "../src/services/scores.ts";
import { snooze, SNOOZE_MS, takeSnoozed } from "../src/services/snoozed.ts";
import { leftText, travelStage, tripOf } from "../src/services/travel.ts";

const stored = new Map();
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
const HOUR = 3_600_000;

test("trips are read from what Gmail puts in the calendar", () => {
  const event = (title, o = {}) => ({ title, allDay: false, kind: "meeting", ...o });
  assert.deepEqual(tripOf(event("Train to New Delhi (12310)")), { by: "train", to: "New Delhi", code: "12310" });
  assert.deepEqual(tripOf(event("Flight to Goa (6E 2045)")), { by: "flight", to: "Goa", code: "6E 2045" });
  assert.deepEqual(tripOf(event("✈ Flight IX 12")), { by: "flight", to: "✈ Flight IX 12", code: null });
  assert.equal(tripOf(event("Training at 5")), null);
  assert.equal(tripOf(event("Book flight to Goa")), null);
  assert.equal(tripOf(event("Train to Pune", { allDay: true })), null);
});

test("a trip is told the evening before an early one, and on the day", () => {
  const early = new Date(2027, 0, 3, 6, 20).getTime();
  assert.equal(travelStage(early, new Date(2027, 0, 2, 17)), null);
  assert.equal(travelStage(early, new Date(2027, 0, 2, 19)), "eve");
  assert.equal(travelStage(early, new Date(2027, 0, 3, 4)), "day");
  assert.equal(travelStage(early, new Date(2027, 0, 3, 5, 30)), null, "the countdown has it from here");
  const evening = new Date(2027, 0, 3, 19).getTime();
  assert.equal(travelStage(evening, new Date(2027, 0, 2, 20)), null);
  assert.equal(travelStage(evening, new Date(2027, 0, 3, 9)), null, "too early to matter");
  assert.equal(travelStage(evening, new Date(2027, 0, 3, 14)), "day");
  assert.deepEqual([200, 45, 120].map((m) => leftText(m * 60_000)), ["3 h 20 min", "45 min", "2 h"]);
});

test("birthdays: whose, how soon, and a wish", () => {
  const names = ["Aarav's birthday", "Meera’s 30th Birthday", "Happy birthday Kabir!", "Birthday of Zoya", "Birthday"];
  assert.deepEqual(names.map(birthdayName), ["Aarav", "Meera", "Kabir", "Zoya", ""]);
  assert.equal(decodeURIComponent(wishUrl("Aarav Shah's birthday").split("text=")[1]), "Happy birthday, Aarav! 🎂🎉");
  assert.equal(decodeURIComponent(wishUrl("Birthday").split("text=")[1]), "Happy birthday! 🎂🎉");
  assert.equal(daysUntil(new Date(2027, 0, 2).getTime(), new Date(2026, 11, 30, 23, 59)), 3);
});

test("scores: only real news", () => {
  const match = (state, a, b, summary = "") => ({ id: "1", league: "", state, summary, start: 0, url: null, teams: [{ name: "India", short: "IND", score: a, winner: false }, { name: "Australia", short: "AUS", score: b, winner: false }] });
  const cricket = (a, b) => scoreNews(a, b, "cricket");
  assert.equal(cricket(match("in", "182/4 (18.2 ov)", ""), match("in", "183/5 (18.4 ov)", "")), "Wicket! India");
  assert.equal(cricket(match("in", "182/4 (18.2 ov)", ""), match("in", "190/4 (19 ov)", "")), null);
  assert.equal(cricket(match("in", "247/9", ""), match("in", "247 & 12/1 (3 ov)", "")), null, "a new innings isn't a wicket");
  assert.equal(cricket(match("in", "247 & 105/8 (30 ov)", "267"), match("in", "247 & 105/9 (31 ov)", "267")), "Wicket! India");
  assert.equal(cricket(match("pre", "", ""), match("in", "0/0", "")), "It has started");
  assert.equal(cricket(match("in", "1", "2"), match("post", "1", "2", "Australia won by 5 runs")), "Australia won by 5 runs");
  assert.equal(scoreNews(match("in", "1", "1"), match("in", "2", "1"), "soccer"), "Goal! India");
  assert.equal(cricket(null, match("in", "1/1", "")), null);
  assert.equal(scoreLine(match("in", "182/4 (18.2 ov)", "210/6")), "IND 182/4 (18.2 ov) · AUS 210/6");
  assert.equal(scoreLine(match("pre", "", "")), "IND v AUS");
});

test("the day in one line, and on Sunday the week", () => {
  const saturday = new Date(2027, 0, 2, 22);
  const sunday = new Date(2027, 0, 3, 22);
  countToday({ tasks: 1 }, saturday);
  countToday({ tasks: 1, runs: 1 }, saturday);
  countToday({ tasks: 1 }, saturday);
  countToday({ tasks: -1, musicMs: 2 * HOUR }, saturday);
  assert.equal(recap(loadDays(), saturday), "Today: 2 tasks done, 1 agent run, 2 hours of music");
  countToday({ tasks: 4, musicMs: HOUR / 2 }, sunday);
  assert.equal(recap(loadDays(), sunday), "Your week: 6 tasks done, 1 agent run, 2.5 hours of music");
  assert.equal(recap(loadDays(), new Date(2027, 0, 5, 22)), null, "nothing happened");
  assert.equal(recapDue(new Date(2027, 0, 2, 20)), false);
  assert.equal(recapDue(saturday), true);
  markRecapped(saturday);
  assert.equal(recapDue(saturday), false);
  for (let d = 1; d < 20; d++) countToday({ tasks: 1 }, new Date(2027, 1, d));
  assert.equal(loadDays().length, 7);
});

test("a snoozed message comes back once, when its hour is over", () => {
  const message = { appId: "wa", appName: "WhatsApp", iconUrl: undefined, title: "Aditi", body: "Tonight?", launchArgs: "chat" };
  snooze({ ...message, id: 5, code: "1234" }, 1000);
  assert.equal(takeSnoozed(1000 + SNOOZE_MS - 1), null);
  const back = takeSnoozed(1000 + SNOOZE_MS);
  assert.deepEqual([back.title, back.launchArgs, back.code], ["Aditi", "chat", undefined]);
  assert.equal(takeSnoozed(1000 + 2 * SNOOZE_MS), null);
});
