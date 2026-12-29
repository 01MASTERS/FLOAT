// Run with: node --test scripts/hello.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { chooseHello, countLateNight, doneLine, timerLine, workingLine } from "../src/services/hello.ts";

const at = (time, day = "2027-01-13") => new Date(`${day}T${time}:00`); // a Wednesday
const quiet = { moment: "hello", sittingMs: 0, now: at("10:00"), name: "Ada", holiday: null, awayMs: 10 * 60_000, lateNights: 0, battery: null, next: null, calendarClear: false, openTasks: null, weather: null, artist: null };
/** Everything it could say here. */
function lines(change, recent = []) {
  const out = new Set();
  let n = 0;
  const random = () => ((n = (n * 16807 + 11) % 2147483647) / 2147483647);
  for (let i = 0; i < 400; i++) out.add(chooseHello({ ...quiet, ...change }, recent, random).text);
  return [...out];
}
const says = (change, pattern) => assert.ok(lines(change).some((l) => pattern.test(l)), `${pattern} in ${JSON.stringify(lines(change))}`);
const onlySays = (change, pattern) => lines(change).forEach((l) => assert.match(l, pattern));

test("holidays come first, then what is urgent", () => {
  const holiday = { name: "Christmas Day", icon: "snow", messages: ["Merry Christmas{}!"] };
  onlySays({ holiday }, /^Merry Christmas, Ada!$/);
  onlySays({ holiday, battery: { percent: 9, charging: false } }, /^Merry Christmas/);
  assert.ok(!lines({ holiday, moment: "during" }).some((l) => /Christmas/.test(l)), "said once, not all day");
  onlySays({ battery: { percent: 9, charging: false } }, /9%/);
  onlySays({ next: { title: "Standup", start: at("10:10").getTime() } }, /^Standup in 10 min/);
  says({ battery: { percent: 9, charging: true } }, /Good morning/);
});

test("reads the room", () => {
  says({ awayMs: 5 * 86_400_000 }, /5 days, Ada! I missed you/);
  says({ awayMs: 60_000 }, /Back already/);
  says({ awayMs: 9 * 3_600_000, now: at("08:00") }, /Slept well/);
  // Only a night away was sleep: not a morning out, nor an afternoon back at the desk.
  for (const s of [{ awayMs: 6 * 3_600_000, now: at("15:00") }, { awayMs: 5 * 3_600_000, now: at("14:00") }, { awayMs: 4 * 3_600_000, now: at("09:30") }])
    lines({ awayMs: s.awayMs, now: s.now }).forEach((l) => assert.doesNotMatch(l, /Slept|clean slate|Up and at it/));
  says({ awayMs: 45 * 60_000, now: at("13:00") }, /lunch/);
  says({ openTasks: 0 }, /All tasks done/);
  says({ openTasks: 12 }, /12 tasks, Ada\. Pick one/);
  says({ calendarClear: true }, /No meetings left/);
  says({ next: { title: "Design review with the whole team", start: at("12:30").getTime() } }, /Design review with the… at|Free until/);
  says({ weather: { sky: "rain", celsius: 20, text: "20°" } }, /Rain/);
  says({ weather: { sky: "clear", celsius: 41, text: "41°" } }, /41° outside/);
  says({ now: at("02:00"), lateNights: 4 }, /Night 4 past midnight/);
  says({ now: at("10:00", "2027-01-16") }, /Saturday/);
});

test("each part of the day has its own words, for hellos and for dropping by", () => {
  const seen = new Map();
  for (const moment of ["hello", "during"]) {
    for (const time of ["03:00", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00", "23:30"]) {
      const said = lines({ moment, awayMs: null, now: at(time) });
      assert.ok(said.length >= 2, `${moment} ${time}`);
      seen.set(`${moment} ${time}`, said.sort().join());
    }
  }
  assert.equal(new Set(seen.values()).size, 16);
  says({ moment: "during", awayMs: null, sittingMs: 3.5 * 3_600_000 }, /3 hours straight, Ada/);
  assert.ok(!lines({ sittingMs: 3.5 * 3_600_000 }).some((l) => /hours straight/.test(l)), "not as a greeting");
});

test("doesn't repeat itself, and never leaves a gap for a missing name", () => {
  const first = lines({ openTasks: 1 });
  assert.ok(first.includes("Just one task left, Ada. Easy"));
  assert.ok(!lines({ openTasks: 1 }, ["Just one task left{}. Easy"]).includes("Just one task left, Ada. Easy"));
  lines({ name: "", awayMs: 5 * 86_400_000, openTasks: 3, calendarClear: true }).forEach((l) => assert.doesNotMatch(l, /[{}]|undefined|NaN| ,/));
});

test("counts late nights in a row", () => {
  const one = countLateNight(null, at("01:00", "2027-01-31"));
  assert.deepEqual(one, { day: "2027-01-31", count: 1 });
  assert.equal(countLateNight(one, at("03:00", "2027-01-31")).count, 1);
  assert.equal(countLateNight(one, at("00:30", "2027-02-01")).count, 2);
  assert.equal(countLateNight(one, at("00:30", "2027-02-03")).count, 1);
  assert.equal(countLateNight(one, at("14:00", "2027-02-01")), one);
});

test("words for a run follow how it went", () => {
  assert.equal(workingLine("claude", 1000, "x"), workingLine("claude", 90_000, "x"));
  assert.notEqual(workingLine("claude", 1000, "x"), workingLine("claude", 900_000, "x"));
  assert.match(doneLine({ elapsedMs: 5 * 60_000, steps: 8, hour: 14, name: "" }, "x"), /8/);
  assert.match(doneLine({ elapsedMs: 5 * 60_000, steps: 8, hour: 2, name: "Ada" }, "x"), /bed|Sleep/);
  assert.equal(timerLine(5 * 60_000), "Tea's ready?");
});
