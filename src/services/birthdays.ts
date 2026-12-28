/** "Aarav's birthday" -> "Aarav". */
export const birthdayName = (title: string): string =>
  title
    .replace(/[’']s\s+(?:\d+(?:st|nd|rd|th)\s+)?(?:birthday|bday)\b.*$/i, "")
    .replace(/\b(?:happy\s+)?(?:birthday|bday)\b(?:\s+of)?/i, "")
    .replace(/[^\p{L}\p{N}\s.'-]/gu, "")
    .trim();

/** WhatsApp with a wish ready to send; you pick the chat and press send. */
export function wishUrl(title: string): string {
  const name = birthdayName(title).split(/\s+/)[0];
  return `https://wa.me/?text=${encodeURIComponent(`Happy birthday${name ? `, ${name}` : ""}! 🎂🎉`)}`;
}

/** Days from today to the day of `start`, by the calendar. */
export function daysUntil(start: number, now: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(new Date(start)) - day(now)) / 86_400_000);
}
