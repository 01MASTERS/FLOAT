import React, { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Cake,
  Calendar,
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  MapPin,
  RefreshCw,
  Video,
} from "lucide-react";
import {
  CalendarDayGroup,
  extractMeetingLink,
  forceRefreshCalendar,
  formatEventTimeRange,
  formatRelativeStatus,
  getEventOpenUrl,
  groupEventsByDate,
  useCalendarStore,
} from "../../services/calendar";
import { CalendarEvent, openBrowserUrl } from "../../platform";
import "./CalendarView.css";

export interface CalendarViewProps {
  onOpenTasks: () => void;
  onOpenSettings: () => void;
}

type CalendarFilter = "all" | "meetings" | "birthdays" | "tasks";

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
  const showFeed = new Set(filteredEvents.map((e) => e.feedLabel).filter(Boolean)).size > 1;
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

  const handleRefresh = (e: React.MouseEvent) => {
    e.stopPropagation();
    forceRefreshCalendar();
  };

  return (
    <div className="view calendar-view">
      <div className="view-header calendar-header">
        <span className="view-title">Calendar</span>
        {events.length > 0 && (
          <div className="segmented calendar-filter" role="tablist" aria-label="Filter calendar">
            <button
              type="button"
              role="tab"
              aria-selected={filter === "all"}
              className={filter === "all" ? "active" : ""}
              onClick={() => setFilter("all")}
              data-no-drag="true"
            >
              All
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "meetings"}
              className={filter === "meetings" ? "active" : ""}
              onClick={() => setFilter("meetings")}
              data-no-drag="true"
            >
              Events
            </button>
            {counts.birthdays > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={filter === "birthdays"}
                className={filter === "birthdays" ? "active" : ""}
                onClick={() => setFilter("birthdays")}
                data-no-drag="true"
              >
                Birthdays
              </button>
            )}
            {counts.tasks > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={filter === "tasks"}
                className={filter === "tasks" ? "active" : ""}
                onClick={() => setFilter("tasks")}
                data-no-drag="true"
              >
                Tasks
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          className={`calendar-refresh-btn ${isLoading ? "loading" : ""}`}
          onClick={handleRefresh}
          disabled={isLoading}
          data-no-drag="true"
          aria-label="Refresh calendar feeds"
          title="Refresh calendar"
        >
          <RefreshCw size={12.5} strokeWidth={2.2} className={isLoading ? "spin" : ""} />
        </button>
      </div>

      {!hasFeedsConfigured ? (
        <div className="view-empty calendar-empty-welcome">
          <div className="calendar-empty-icon">
            <Calendar size={24} strokeWidth={1.6} />
          </div>
          <div className="calendar-empty-title">No calendars connected</div>
          <div className="calendar-empty-desc">
            Add your Google Calendar, Outlook, or iCloud private ICS link in Settings to see events here.
          </div>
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
        <div className="view-empty calendar-empty-schedule">
          <div className="calendar-empty-icon">
            <CalendarDays size={24} strokeWidth={1.6} />
          </div>
          <div className="calendar-empty-title">
            {filter === "all" ? "Clear schedule" : `No ${filter} upcoming`}
          </div>
          <div className="calendar-empty-desc">
            {filter === "all"
              ? "Nothing scheduled in the next 30 days."
              : "Try switching back to All to see everything."}
          </div>
        </div>
      ) : (
        <div className="calendar-agenda-stream" data-no-drag="true">
          <AnimatePresence initial={false}>
            {dayGroups.map((group) => {
              const items = [...group.allDayEvents, ...group.timedEvents];
              return (
                <section key={group.id} className="calendar-day-section">
                  <div className="calendar-date-header">
                    <span className={group.diffDays <= 0 ? "today" : ""}>{group.title}</span>
                    <span className="calendar-day-count">{items.length}</span>
                  </div>

                  <div className="calendar-day-items">
                    {items.map((event, idx) => (
                      <CalendarEventRow
                        key={`${event.kind}-${event.start}-${event.title}-${idx}`}
                        event={event}
                        nowMs={nowMs}
                        today={group.diffDays <= 0}
                        showFeed={showFeed}
                        onOpenTasks={onOpenTasks}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
};

interface CalendarEventRowProps {
  event: CalendarEvent;
  nowMs: number;
  today: boolean;
  showFeed: boolean;
  onOpenTasks: () => void;
}

const CalendarEventRow: React.FC<CalendarEventRowProps> = ({
  event,
  nowMs,
  today,
  showFeed,
  onOpenTasks,
}) => {
  const isTask = event.kind === "task";
  const isBirthday = event.kind === "birthday";
  const isAllDay = event.allDay || event.kind === "all_day";
  const isOngoing = !event.allDay && event.start <= nowMs && event.end > nowMs;
  const link = extractMeetingLink(event);

  const accentColor =
    event.feedColor ||
    (isBirthday ? "var(--orange)" : isTask ? "var(--focus)" : "var(--tint)");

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
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
      className={`calendar-event-row ${isTask ? "is-task" : ""} ${isBirthday ? "is-birthday" : ""} ${isOngoing ? "is-ongoing" : ""}`}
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
      <span className="calendar-row-stripe" style={{ backgroundColor: accentColor }} />

      <span className="calendar-kind-icon" style={{ color: accentColor }}>
        {isBirthday ? (
          <Cake size={13} strokeWidth={2.2} />
        ) : isTask ? (
          <CheckCircle2 size={13} strokeWidth={2.2} />
        ) : isAllDay ? (
          <CalendarDays size={13} strokeWidth={2.2} />
        ) : (
          <Calendar size={13} strokeWidth={2.2} />
        )}
      </span>

      <div className="calendar-event-main">
        <span className="calendar-event-title">{event.title}</span>
        {showFeed && event.feedLabel && <span className="calendar-feed-label">{event.feedLabel}</span>}
      </div>

      {link && (
        <button
          type="button"
          className="calendar-location-pill"
          onClick={(e) => {
            e.stopPropagation();
            openBrowserUrl(link.url);
          }}
          data-no-drag="true"
          title={`Open ${link.label}`}
        >
          {link.type === "meet" || link.type === "zoom" || link.type === "teams" ? (
            <Video size={10} strokeWidth={2.4} />
          ) : link.type === "map" ? (
            <MapPin size={10} strokeWidth={2.4} />
          ) : (
            <ExternalLink size={10} strokeWidth={2.4} />
          )}
          <span>{link.label}</span>
        </button>
      )}

      <div className="calendar-time-group">
        <span className="calendar-time-range">{formatEventTimeRange(event)}</span>
        {/* On other days it would only repeat the day's heading. */}
        {today && (
          <span
            className={`calendar-relative-badge ${isOngoing ? "ongoing" : isBirthday ? "birthday" : isAllDay ? "all-day" : ""}`}
          >
            {formatRelativeStatus(event, nowMs)}
          </span>
        )}
      </div>
    </motion.div>
  );
};

export default CalendarView;
