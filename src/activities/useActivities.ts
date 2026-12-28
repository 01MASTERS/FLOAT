import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MediaSession } from "../platform/media";
import { Activity, ActivityKind, ActivityPriority } from "./types";

interface TransientTimer {
  timer?: ReturnType<typeof setTimeout>;
  start: () => ReturnType<typeof setTimeout>;
  onExpire?: () => void;
}

/** Messages wait for their turn under a banner that outranks them. Everything
 *  else is only news for a moment, seen or not. */
const WAITS_TO_BE_SEEN: ReadonlySet<ActivityKind> = new Set(["notification", "gmail", "catchUp", "card"]);

/** One of a kind at a time, except cards, which are told apart by id. */
const keyOf = (a: Activity): string => (a.kind === "card" ? a.id : a.kind);

/**
 * Owns the island's activity stack.
 *
 * Ongoing activities (media) are derived from props; transient ones
 * (notifications, and later HUDs) are pushed with a lifetime. A transient of
 * the same kind replaces the previous one and restarts its timer.
 */
export function useActivities(media: MediaSession | null, ongoing: Activity[] = [], panelOpen = false) {
  const [transients, setTransients] = useState<Activity[]>([]);
  const timers = useRef(new Map<string, TransientTimer>());

  const clearTimer = (key: string) => {
    const entry = timers.current.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      timers.current.delete(key);
    }
    return entry;
  };

  /** End a transient early, by its kind or a card by its id. Runs its onExpire, as if it had timed out. */
  const dismissKind = useCallback((key: string) => {
    const entry = clearTimer(key);
    setTransients((prev) => prev.filter((a) => keyOf(a) !== key));
    entry?.onExpire?.();
  }, []);

  const show = useCallback(
    (activity: Activity, lifetimeMs: number, onExpire?: () => void) => {
      const key = keyOf(activity);
      clearTimer(key);
      setTransients((prev) => [activity, ...prev.filter((a) => keyOf(a) !== key)]);
      const start = () =>
        setTimeout(() => {
          timers.current.delete(key);
          setTransients((prev) => prev.filter((a) => keyOf(a) !== key));
          onExpire?.();
        }, lifetimeMs);
      timers.current.set(key, { timer: WAITS_TO_BE_SEEN.has(activity.kind) ? undefined : start(), start, onExpire });
    },
    []
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((entry) => clearTimeout(entry.timer));
      map.clear();
    };
  }, []);

  const activities = useMemo(() => {
    const list: Activity[] = [...transients, ...ongoing];
    if (media?.hasMedia) {
      list.push({ kind: "media", id: `media:${media.id}`, priority: ActivityPriority.media, session: media });
    }
    return list.sort((a, b) => b.priority - a.priority);
  }, [transients, ongoing, media]);

  // A message's time only runs while it is the one on show. The open panel
  // hides popups: a reminder, or Claude waiting for an answer, is held until it closes.
  const primary = activities[0] ?? null;
  useEffect(() => {
    const entry = primary && WAITS_TO_BE_SEEN.has(primary.kind) ? timers.current.get(keyOf(primary)) : undefined;
    if (!entry || (panelOpen && primary?.kind === "card" && primary.priority >= ActivityPriority.reminder)) return;
    entry.timer = entry.start();
    return () => clearTimeout(entry.timer);
  }, [primary, panelOpen]);

  return {
    activities,
    primary,
    secondary: activities[1] ?? null,
    show,
    dismissKind,
  };
}
