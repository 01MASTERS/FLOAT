import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Calendar, Clock3 } from "lucide-react";
import { MediaSession } from "../../platform/media";
import { MediaWidgetPill } from "./MediaWidgetPill";
import { OrbNotificationState } from "./FloatOrb";
import { AppIcon } from "./AppIcon";
import { CopyCode } from "./CopyCode";
import { openNotificationApp, removeNotification } from "../../platform";
import { VolumeHud } from "./VolumeHud";
import { IdleNotch } from "./IdleNotch";
import type { Season } from "../../services/messages";
import type { IdleClock, IslandPet } from "../../services/settings";
import { wishUrl } from "../../services/birthdays";
import { CalendarAlertActivity, MeetingActivity, StatusActivity, TimerActivity, UpdateActivity, VolumeActivity } from "../../activities/types";
import { UpdatePill } from "./UpdatePill";
import { MeetingPill } from "./Meeting";
import { openBrowserUrl } from "../../platform";
import { TimerPill } from "./Timer";
import { DropZone } from "./Shelf";
import { StatusHud } from "./StatusHud";
import type { CatchUpItem } from "../../services/catchUp";
import "./FloatPill.css";

interface FloatPillProps {
  onClick: () => void;
  media: MediaSession | null;
  sessionCount?: number;
  isPreview?: boolean;
  notification?: OrbNotificationState | null;
  isNotificationActive?: boolean;
  onDismissNotification?: () => void;
  onReplyNotification?: (id: number) => void;
  showPresence?: boolean;
  showContent?: boolean;
  idleClock?: IdleClock;
  /** A newer FLOAT that is out, or null. */
  newVersion?: string | null;
  season?: Season | null;
  volume?: VolumeActivity | null;
  status?: StatusActivity | null;
  /** What you missed: show one of them in the panel. */
  onOpenNews?: (where: CatchUpItem["where"]) => void;
  /** A button on a card was pressed (its id). */
  onCardDone?: (id: string) => void;
  onStopRecording?: () => Promise<void>;
  onSnoozeNotification?: () => void;
  pet?: IslandPet;
  timer?: TimerActivity | null;
  meeting?: MeetingActivity | null;
  onDismissMeeting?: () => void;
  update?: UpdateActivity | null;
  onUpdateLater?: () => void;
  onUpdateBusy?: (busy: boolean) => void;
  calendarAlert?: CalendarAlertActivity | null;
  onDismissAlert?: () => void;
  /** Files are being dragged over the notch (count), or null. */
  dropCount?: number | null;
  onVolumeChange?: (state: { level: number; muted: boolean }) => void;
}

export const FloatPill: React.FC<FloatPillProps> = ({
  onClick,
  media,
  sessionCount = 1,
  isPreview = false,
  notification,
  isNotificationActive = false,
  onDismissNotification,
  onReplyNotification,
  showPresence = true,
  showContent = true,
  idleClock = "off",
  newVersion = null,
  season = null,
  volume = null,
  status = null,
  onOpenNews = () => {},
  onCardDone = () => {},
  onStopRecording = async () => {},
  onSnoozeNotification,
  pet = "off",
  timer = null,
  meeting = null,
  onDismissMeeting = () => {},
  update = null,
  onUpdateLater = () => {},
  onUpdateBusy = () => {},
  calendarAlert = null,
  onDismissAlert,
  dropCount = null,
  onVolumeChange = () => {},
}) => {
  const hasPresence = showPresence && !!notification?.hasNotification;
  // What the notch is showing; a change crossfades with a blur, Apple-style.
  const contentKey = dropCount
    ? "drop"
    : volume
    ? "volume"
    : status
    ? `status-${status.kind === "card" ? status.id : status.kind}`
    : update
    ? "update"
    : meeting
    ? "meeting"
    : timer
    ? "timer"
    : calendarAlert
    ? `calendar-alert-${calendarAlert.alertType}`
    : isNotificationActive && hasPresence
    ? "notification"
    : media?.hasMedia
    ? "media"
    : isPreview
    ? "idle-preview"
    : "idle";

  return (
    // Plain on purpose: the shell animates the size. A layoutId here would have
    // the content measured, and nudged by the page's 85% scale, at every update.
    <div
      className={`float-pill-container island-glass ${isPreview ? 'preview-active' : ''} ${isNotificationActive ? 'notif-active' : ''}`}
      onClick={onClick}
    >
      <div className="float-pill-content">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={contentKey}
            className="float-pill-swap"
            initial={{ opacity: 0, scale: 0.92, y: contentKey === "notification" ? 4 : 0, filter: "blur(8px)" }}
            animate={{ opacity: 1, scale: 1, y: 0, filter: "blur(0px)" }}
            exit={{ opacity: 0, scale: 0.9, y: contentKey === "notification" ? -6 : 0, filter: "blur(6px)" }}
            transition={{ duration: 0.24, ease: [0.32, 0.72, 0, 1] }}
          >
        {dropCount ? (
          <DropZone count={dropCount} />
        ) : volume ? (
          <VolumeHud activity={volume} onChange={onVolumeChange} />
        ) : status ? (
          <StatusHud activity={status} onOpenNews={onOpenNews} onDone={onCardDone} onStopRecording={onStopRecording} />
        ) : update ? (
          <UpdatePill activity={update} onLater={onUpdateLater} onBusy={onUpdateBusy} />
        ) : meeting ? (
          <MeetingPill activity={meeting} onDismiss={onDismissMeeting} />
        ) : timer ? (
          <TimerPill state={timer.state} />
        ) : calendarAlert ? (
          <div className={`float-pill-calendar-alert ${calendarAlert.alertType}`}>
            <div className="cal-alert-icon-wrap">
              {calendarAlert.alertType === "birthday" ? (
                <span className="cal-alert-cake" aria-hidden="true">🎂</span>
              ) : (
                <div className="cal-alert-cat-icon">
                  <Calendar size={15} strokeWidth={2.4} />
                  {calendarAlert.event.feedColor && (
                    <span
                      className="cal-alert-dot"
                      style={{ backgroundColor: calendarAlert.event.feedColor }}
                    />
                  )}
                </div>
              )}
            </div>
            <div className="cal-alert-text">
              <span className="cal-alert-title">{calendarAlert.event.title}</span>
              <span className="cal-alert-sub">
                {calendarAlert.alertType === "birthday"
                  ? "Birthday today!"
                  : calendarAlert.alertType === "meeting_5m"
                  ? "Starts in 5m"
                  : "Starting now"}
              </span>
            </div>
            {calendarAlert.alertType === "birthday" && (
              <button
                type="button"
                className="cal-alert-join-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  openBrowserUrl(wishUrl(calendarAlert.event.title));
                  onDismissAlert?.();
                }}
                data-no-drag="true"
                title="Opens WhatsApp with a wish; you choose the chat and press send"
              >
                Send a wish
              </button>
            )}
            {calendarAlert.meetingLink && (
              <button
                type="button"
                className="cal-alert-join-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  openBrowserUrl(calendarAlert.meetingLink!.url);
                  onDismissAlert?.();
                }}
                data-no-drag="true"
                title={`Join ${calendarAlert.meetingLink.label}`}
              >
                {calendarAlert.meetingLink.type === "meet" ? "Join Meet"
                  : calendarAlert.meetingLink.type === "zoom" ? "Join Zoom"
                  : calendarAlert.meetingLink.type === "teams" ? "Join Teams"
                  : "Join"}
              </button>
            )}
          </div>
        ) : isNotificationActive && hasPresence ? (
          <div
            className="float-pill-notification-banner"
            onClick={(e) => {
              e.stopPropagation();
              openNotificationApp(notification.appId, notification.appName, notification.launchArgs);
              if (typeof notification.notificationId === "number") {
                removeNotification(notification.notificationId);
              }
              onDismissNotification?.();
            }}
            style={{ cursor: "pointer" }}
            title={`Open ${notification.appName || "app"}`}
          >
            <div className="pill-notif-app-indicator">
              {showContent ? (
                <AppIcon appId={notification.appId} appName={notification.appName} iconUrl={notification.iconUrl} size={28} />
              ) : (
                <span className="pill-notif-dot" />
              )}
            </div>
            <div className="pill-notif-text-block">
              {showContent && (notification.title || notification.body) ? (
                <>
                  <span className="pill-notif-heading">
                    {notification.title || notification.appName || "Notification"}
                  </span>
                  <span className="pill-notif-body">
                    {notification.title ? notification.body || notification.appName : notification.body}
                  </span>
                </>
              ) : (
                <>
                  <span className="pill-notif-heading">{notification.appName || "Notification"}</span>
                  <span className="pill-notif-body">New notification</span>
                </>
              )}
            </div>
            {notification.code && <CopyCode key={notification.notificationId} code={notification.code} hidden={!showContent} className="status-hud-btn" />}
            {showContent && notification.canReply && typeof notification.notificationId === "number" ? (
              <button
                type="button"
                className="status-hud-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onReplyNotification?.(notification.notificationId!);
                }}
                data-no-drag="true"
              >
                Reply
              </button>
            ) : null}
            {onSnoozeNotification && (
              <button
                type="button"
                className="status-hud-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onSnoozeNotification();
                }}
                data-no-drag="true"
                aria-label="Remind me in 1 hour"
                title="Remind me in 1 hour"
              >
                <Clock3 size={12} strokeWidth={2.4} />1 h
              </button>
            )}
            {onDismissNotification && (
              <button
                type="button"
                className="pill-notif-close-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  if (typeof notification?.notificationId === "number") {
                    removeNotification(notification.notificationId);
                  }
                  onDismissNotification();
                }}
                aria-label="Dismiss notification"
                data-no-drag="true"
              >
                ✕
              </button>
            )}
          </div>
        ) : media?.hasMedia ? (
          <MediaWidgetPill media={media} sessionCount={sessionCount} isPreview={isPreview} pet={pet} />
        ) : (
          <IdleNotch isPreview={isPreview} hasUnread={hasPresence} clock={idleClock} newVersion={newVersion} season={season} pet={pet} />
        )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
};

export default FloatPill;
