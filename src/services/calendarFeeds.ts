import type { CalendarFeedConfig } from "./settings";

/** Google leaves birthdays out of a calendar's iCal address, so they come from a link of their own. */
export type CalendarLink = "main" | "birthdays";

const NEW_FEED: Record<CalendarLink, Omit<CalendarFeedConfig, "url">> = {
  main: { id: "default", label: "Primary", enabled: true, color: "#0a84ff" },
  birthdays: { id: "birthdays", label: "Birthdays", enabled: true, color: "#ff9f0a" },
};

const is = (link: CalendarLink) => (feed: CalendarFeedConfig) => (feed.id === "birthdays") === (link === "birthdays");

export const feedOf = (feeds: CalendarFeedConfig[], link: CalendarLink) => feeds.find(is(link));

/** The feeds with one link set to `url`; "" removes it. */
export function withLink(feeds: CalendarFeedConfig[], link: CalendarLink, url: string): CalendarFeedConfig[] {
  const old = feedOf(feeds, link);
  if (!url) return feeds.filter((f) => f !== old);
  const feed = { ...(old ?? NEW_FEED[link]), url, enabled: true };
  return old ? feeds.map((f) => (f === old ? feed : f)) : [...feeds, feed];
}
