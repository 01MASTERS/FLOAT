import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Cake, RefreshCw } from "lucide-react";
import {
  CalendarDayGroup,
  extractMeetingLink,
  forceRefreshCalendar,
  formatRelativeStatus,
  getEventOpenUrl,
  groupEventsByDate,
  useCalendarStore,
} from "../../services/calendar";
import { CalendarEvent, openBrowserUrl } from "../../platform";
import { wishUrl } from "../../services/birthdays";
import "./CalendarView.css";

export interface CalendarViewProps {
  onOpenTasks: () => void;
  onOpenSettings: () => void;
}

type CalendarFilter = "all" | "meetings" | "birthdays" | "tasks";
const FILTERS: [CalendarFilter, string][] = [
  ["all", "All"],
  ["meetings", "Events"],
  ["birthdays", "Birthdays"],
  ["tasks", "Tasks"],
];

const accentOf = (event: CalendarEvent) =>
  event.feedColor || (event.kind === "birthday" ? "var(--orange)" : event.kind === "task" ? "var(--focus)" : "var(--tint)");

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export const CalendarView: React.FC<CalendarViewProps> = ({
  onOpenTasks,
  onOpenSettings,
}) => {
  const { events, isLoading, hasFeedsConfigured } = useCalendarStore();
  const [filter, setFilter] = useState<CalendarFilter>("all");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // 15-second clock tick to keep relative status badges fresh
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  const filteredEvents = useMemo(() => {
    if (filter === "all") return events;
    return events.filter((ev) => {
      if (filter === "birthdays") return ev.kind === "birthday";
      if (filter === "tasks") return ev.kind === "task";
      return ev.kind !== "birthday" && ev.kind !== "task";
    });
  }, [events, filter]);

  // Which calendar an event is from only matters with several.
  const showFeed = new Set(filteredEvents.filter((e) => e.kind !== "birthday").map((e) => e.feedLabel).filter(Boolean)).size > 1;
  const dayGroups: CalendarDayGroup[] = useMemo(
    () => groupEventsByDate(filteredEvents, nowMs),
    [filteredEvents, nowMs]
  );

  const counts = useMemo(() => {
    let birthdays = 0;
    let tasks = 0;
    for (const ev of events) {
      if (ev.kind === "birthday") birthdays++;
      else if (ev.kind === "task") tasks++;
    }
    return { total: events.length, birthdays, tasks };
  }, [events]);

  const next = useMemo(
    () => events.find((ev) => ev.kind !== "birthday" && ev.kind !== "task" && !ev.allDay && ev.end > nowMs) ?? null,
    [events, nowMs]
  );

  const isFree = filter === "all" || events.length === 0;

  // The days the list shows right now are lit in the month.
  const agendaRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState<ReadonlySet<string>>(new Set());
  const days = dayGroups.map((g) => g.id).join();
  useEffect(() => {
    const agenda = agendaRef.current;
    if (!agenda) return setInView(new Set());
    const seen = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) seen[isIntersecting ? "add" : "delete"]((target as HTMLElement).dataset.day!);
        setInView(new Set(seen));
      },
      // A day counts once its first event is there, not just its heading.
      { root: agenda, rootMargin: "-30px 0px" }
    );
    agenda.querySelectorAll("[data-day]").forEach((day) => observer.observe(day));
    return () => observer.disconnect();
  }, [days]);

  const goTo = (id: string) => {
    const day = agendaRef.current?.querySelector<HTMLElement>(`[data-day="${id}"]`);
    if (!day) return;
    agendaRef.current?.scrollTo({ top: day.offsetTop });
    day.animate({ background: ["var(--fill-3)", "transparent"] }, 900);
  };

  return (
    <div className="view calendar-view">
      <Month nowMs={nowMs} groups={dayGroups} inView={inView} onPick={goTo} />
      <div className="calendar-side">
        {hasFeedsConfigured && (
          <div className="view-header calendar-header">
            {events.length > 0 && (
              <div className="segmented calendar-filter" role="tablist" aria-label="Filter calendar">
                {FILTERS.filter(([f]) => (f !== "birthdays" || counts.birthdays > 0) && (f !== "tasks" || counts.tasks > 0)).map(([f, label]) => (
                  <button
                    key={f}
                    type="button"
                    role="tab"
                    aria-selected={filter === f}
                    className={filter === f ? "active" : ""}
                    onClick={() => setFilter(f)}
                    data-no-drag="true"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="calendar-refresh-btn"
              onClick={(e) => {
                e.stopPropagation();
                forceRefreshCalendar();
              }}
              disabled={isLoading}
              data-no-drag="true"
              aria-label="Refresh calendar feeds"
              title="Refresh calendar"
            >
              <RefreshCw size={12.5} strokeWidth={2.2} className={isLoading ? "spin" : ""} />
            </button>
          </div>
        )}

        {!hasFeedsConfigured ? (
          <div className="calendar-empty">
            <span className="calendar-empty-title">Connect your calendar</span>
            <span>Paste the private link of your Google, Outlook or iCloud calendar in Settings, and what's coming up shows here.</span>
            <button
              type="button"
              className="calendar-empty-btn"
              onClick={(e) => {
                e.stopPropagation();
                onOpenSettings();
              }}
              data-no-drag="true"
            >
              Open Settings
            </button>
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="calendar-empty">
            <span className="calendar-empty-title">{isFree ? "Nothing coming up" : `No ${filter === "meetings" ? "events" : filter} coming up`}</span>
            <span>{isFree ? "The next 30 days are free." : "Choose All to see the rest."}</span>
          </div>
        ) : (
          <div ref={agendaRef} className="calendar-agenda" data-no-drag="true">
            <AnimatePresence initial={false}>
              {dayGroups.map((group) => (
                <section key={group.id} data-day={group.id} className="calendar-day">
                  <span className={`calendar-day-title ${group.diffDays <= 0 ? "today" : ""}`}>{group.title}</span>
                  {[...group.allDayEvents, ...group.timedEvents].map((event, idx) => (
                    <CalendarEventRow
                      place={filteredEvents.indexOf(event)}
                      key={`${event.kind}-${event.start}-${event.title}-${idx}`}
                      event={event}
                      nowMs={nowMs}
                      today={group.diffDays <= 0}
                      isNext={event === next}
                      showFeed={showFeed}
                      onOpenTasks={onOpenTasks}
                    />
                  ))}
                </section>
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  );
};

/** The first day of the week here: 0 is Sunday. */
function weekStart(): number {
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7;
}

/** Five weeks from this one on: the 30 days that FLOAT reads. A day with dots takes the list there. */
const Month: React.FC<{ nowMs: number; groups: CalendarDayGroup[]; inView: ReadonlySet<string>; onPick: (id: string) => void }> = ({ nowMs, groups, inView, onPick }) => {
  const today = new Date(nowMs);
  const back = (today.getDay() - weekStart() + 7) % 7;
  const cells = Array.from({ length: 35 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - back + i));
  const monthOf = (d: Date) => d.toLocaleDateString([], { month: "long" });
  const [first, last] = [monthOf(today), monthOf(cells[34])];
  return (
    <div className="calendar-month">
      <span className="view-title calendar-month-title">{first === last ? first : `${first} – ${last}`}</span>
      <div className="calendar-grid">
        {cells.slice(0, 7).map((d) => (
          <span key={d.getDay()} className="calendar-weekday" aria-hidden="true">
            {d.toLocaleDateString([], { weekday: "narrow" })}
          </span>
        ))}
        {cells.map((d, i) => {
          const id = `day-${d.getTime()}`;
          const group = groups.find((g) => g.id === id);
          const events = group ? [...group.allDayEvents, ...group.timedEvents] : [];
          const className = `calendar-cell ${i < back ? "past" : i === back ? "today" : ""} ${inView.has(id) ? "in-view" : ""}`;
          if (!group) {
            return (
              <span key={id} className={className} aria-hidden={i !== back} aria-current={i === back ? "date" : undefined}>
                <span className="calendar-number">{d.getDate()}</span>
              </span>
            );
          }
          return (
            <button
              key={id}
              type="button"
              className={className}
              onClick={(e) => {
                e.stopPropagation();
                onPick(id);
              }}
              data-no-drag="true"
              aria-current={i === back ? "date" : undefined}
              aria-label={`${d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}: ${events.map((e) => e.title).join(", ")}`}
              title={events.map((e) => e.title).join("\n")}
            >
              <span className="calendar-number">{d.getDate()}</span>
              <span className="calendar-dots">
                {[...new Set(events.map(accentOf))].slice(0, 3).map((color) => (
                  <span key={color} style={{ background: color }} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

interface CalendarEventRowProps {
  /** Where it is in the list; it slides only when this changes. */
  place: number;
  event: CalendarEvent;
  nowMs: number;
  today: boolean;
  /** The next one with a time. */
  isNext: boolean;
  showFeed: boolean;
  onOpenTasks: () => void;
}

const CalendarEventRow: React.FC<CalendarEventRowProps> = ({
  place,
  event,
  nowMs,
  today,
  isNext,
  showFeed,
  onOpenTasks,
}) => {
  const isTask = event.kind === "task";
  const isBirthday = event.kind === "birthday";
  const isAllDay = event.allDay || event.kind === "all_day";
  const isOngoing = !event.allDay && event.start <= nowMs && event.end > nowMs;
  const link = extractMeetingLink(event);

  // On other days the day's heading says when.
  const status = today && !isAllDay ? formatRelativeStatus(event, nowMs) : null;
  const sub = isBirthday ? (/birthday/i.test(event.title) ? "" : "Birthday") : [status, showFeed && event.feedLabel].filter(Boolean).join(" · ");

  const handleOpenEvent = (e?: React.MouseEvent | React.KeyboardEvent) => {
    e?.stopPropagation();
    if (isTask && !event.eventUrl) {
      onOpenTasks();
      return;
    }
    openBrowserUrl(getEventOpenUrl(event));
  };

  return (
    <motion.div
      layout="position"
      layoutDependency={place}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
      className={`calendar-event ${isOngoing ? "ongoing" : isNext ? "next" : ""}`}
      onClick={handleOpenEvent}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleOpenEvent(e);
        }
      }}
      role="button"
      tabIndex={0}
      data-no-drag="true"
      title={
        isTask && !event.eventUrl
          ? `${event.title} (Open Tasks)`
          : `${event.title} (Open in Google Calendar)`
      }
    >
      <span className="calendar-time">
        {isBirthday ? (
          <Cake size={17} strokeWidth={1.9} color={accentOf(event)} />
        ) : isAllDay ? (
          "All day"
        ) : (
          <>
            {clock(event.start)}
            <span>{clock(event.end)}</span>
          </>
        )}
      </span>
      <span className="calendar-stripe" style={{ background: accentOf(event) }} />
      <span className="calendar-event-main">
        <span className="calendar-event-title">{event.title}</span>
        {sub && <span className="calendar-event-sub">{sub}</span>}
      </span>

      {link ? (
        <button
          type="button"
          className="calendar-link"
          onClick={(e) => {
            e.stopPropagation();
            openBrowserUrl(link.url);
          }}
          data-no-drag="true"
          title={`Open ${link.label}`}
        >
          {link.label}
        </button>
      ) : isBirthday && today ? (
        <button
          type="button"
          className="calendar-link"
          onClick={(e) => {
            e.stopPropagation();
            openBrowserUrl(wishUrl(event.title));
          }}
          data-no-drag="true"
          title="Opens WhatsApp with a wish; you choose the chat and press send"
        >
          Send a wish
        </button>
      ) : null}
    </motion.div>
  );
};

export default CalendarView;
