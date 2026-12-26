// Run with: node --test scripts/holidays.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { holidayOn } from "../src/services/holidays.ts";

const on = (date, zone = "Europe/London") => holidayOn(new Date(`${date}T12:00:00`), zone)?.name ?? null;

test("fixed days, and the ones that belong to a country", () => {
  assert.equal(on("2026-12-26"), "Boxing Day");
  assert.equal(on("2027-01-26", "Asia/Kolkata"), "Republic Day");
  assert.equal(on("2027-01-26"), null);
  assert.equal(on("2026-12-28"), null);
});

test("days that move", () => {
  assert.equal(on("2027-03-28"), "Easter");
  assert.equal(on("2028-04-16"), "Easter");
  assert.equal(on("2027-05-09"), "Mother's Day");
  assert.equal(on("2027-06-20"), "Father's Day");
  assert.equal(on("2027-10-29", "Asia/Kolkata"), "Diwali");
  assert.equal(on("2027-02-06"), "Lunar New Year");
  assert.equal(on("2026-03-20"), "Eid al-Fitr");
  assert.equal(on("2026-03-21", "Asia/Kolkata"), "Eid al-Fitr");
});
