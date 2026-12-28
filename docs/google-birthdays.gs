// Your Google Calendar birthdays as an iCal link for FLOAT. Google leaves them
// out of a calendar's secret iCal address. This only reads; it changes nothing.
// Needs Services > Google Calendar API. Deploy as a web app: execute as you, access Anyone.
function doGet() {
  const day = 24 * 60 * 60 * 1000;
  const birthdays = Calendar.Events.list("primary", {
    eventTypes: ["birthday"],
    singleEvents: true,
    maxResults: 2500,
    timeMin: new Date(Date.now() - day).toISOString(),
    timeMax: new Date(Date.now() + 365 * day).toISOString(),
  }).items || [];
  const text = (s) => s.replace(/[\\,;]/g, "\\$&").replace(/\s+/g, " ");
  const date = (s) => s.replace(/-/g, "");
  const lines = birthdays.flatMap((b) => [
    "BEGIN:VEVENT",
    `UID:${b.id}`,
    `SUMMARY:${text(b.summary || "Birthday")}`,
    `DTSTART;VALUE=DATE:${date(b.start.date)}`,
    `DTEND;VALUE=DATE:${date(b.end.date)}`,
    "END:VEVENT",
  ]);
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:FLOAT Birthdays", ...lines, "END:VCALENDAR"].join("\r\n");
  return ContentService.createTextOutput(ics).setMimeType(ContentService.MimeType.ICAL);
}
