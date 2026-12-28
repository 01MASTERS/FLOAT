// Run with: node --test scripts/birthdays.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { feedOf, withLink } from "../src/services/calendarFeeds.ts";

const main = { id: "default", label: "Primary", url: "https://a/basic.ics", enabled: true, color: "#0a84ff" };

test("the birthdays link sits beside the calendar link", () => {
  const both = withLink([main], "birthdays", "https://b/exec");
  assert.equal(feedOf(both, "main").url, "https://a/basic.ics");
  assert.equal(feedOf(both, "birthdays").url, "https://b/exec");
  assert.equal(feedOf(both, "birthdays").label, "Birthdays");
  assert.deepEqual(withLink(both, "birthdays", ""), [main]);
});

test("either link can be changed or removed without touching the other", () => {
  const both = withLink([main], "birthdays", "https://b/exec");
  const changed = withLink(both, "main", "https://c/basic.ics");
  assert.equal(changed.length, 2);
  assert.equal(feedOf(changed, "main").url, "https://c/basic.ics");
  const only = withLink(both, "main", "");
  assert.equal(feedOf(only, "main"), undefined);
  assert.equal(feedOf(only, "birthdays").url, "https://b/exec");
});

test("the Google script answers with a calendar of the birthdays", () => {
  let asked;
  const context = {
    Calendar: {
      Events: {
        list: (id, options) => {
          asked = { id, ...options };
          return {
            items: [
              { id: "x_20270102", summary: "Sam, Jr's birthday", start: { date: "2027-01-02" }, end: { date: "2027-01-03" } },
              { id: "y_20270210", start: { date: "2027-02-10" }, end: { date: "2027-02-11" } },
            ],
          };
        },
      },
    },
    ContentService: { MimeType: { ICAL: "ICAL" }, createTextOutput: (body) => ({ setMimeType: (type) => ({ body, type }) }) },
  };
  const source = readFileSync(new URL("../docs/google-birthdays.gs", import.meta.url), "utf8");
  const { body, type } = vm.runInNewContext(`${source}; doGet()`, context);
  assert.equal(type, "ICAL");
  assert.equal(asked.id, "primary");
  assert.deepEqual([...asked.eventTypes], ["birthday"]);
  assert.equal(asked.singleEvents, true);
  assert.match(body, /^BEGIN:VCALENDAR\r\n/);
  assert.match(body, /END:VCALENDAR$/);
  assert.match(body, /SUMMARY:Sam\\, Jr's birthday\r\nDTSTART;VALUE=DATE:20270102\r\nDTEND;VALUE=DATE:20270103\r\n/);
  assert.match(body, /SUMMARY:Birthday\r\nDTSTART;VALUE=DATE:20270210\r\n/);
});
