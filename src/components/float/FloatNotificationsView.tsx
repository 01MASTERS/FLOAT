import React, { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowDownToLine, ExternalLink, FolderOpen, Mail, Pause, Play, X } from "lucide-react";
import {
  ChromeDownloadItem,
  controlChromeDownload,
  MailStatus,
  NotificationItem,
  openBrowserUrl,
  openDownload,
  openNotificationApp,
} from "../../platform";
import { AppIcon } from "./AppIcon";
import "./FloatNotificationsView.css";

interface FloatNotificationsViewProps {
  notifications: NotificationItem[];
  onDismiss: (id: number) => void;
  onClearAll: () => void;
  chromeDownloads?: ChromeDownloadItem[];
  mail?: MailStatus | null;
  onClearMail: () => void;
  onOpenSettings?: (section?: string) => void;
}

type ActivityTab = "notifs" | "gmail" | "downloads";

function relativeTime(timestamp: number): string {
  const mins = Math.floor(Math.max(0, Date.now() - timestamp) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function formatRate(bps: number): string {
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return "";
}

function formatEta(sec: number | null): string {
  if (!sec || sec <= 0) return "";
  if (sec < 60) return `${sec}s left`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s left`;
}

const listMotion = {
  initial: { opacity: 0, y: 8, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
};
const listEase = [0.32, 0.72, 0, 1] as const;
// "Clear all" sweeps down the rows you can see; the rest go with the last one.
const CLEAR_STAGGER_S = 0.045;
const CLEAR_ROWS = 5;

/** What needs a look: Windows and browser notifications, unread Gmail, and downloads. */
export const FloatNotificationsView: React.FC<FloatNotificationsViewProps> = ({
  notifications,
  onDismiss,
  onClearAll,
  chromeDownloads = [],
  mail = null,
  onClearMail,
  onOpenSettings,
}) => {
  const mailCount = mail?.unreadCount ?? 0;
  const [tab, setTab] = useState<ActivityTab>(() =>
    chromeDownloads.some((d) => d.state === "in_progress") || (notifications.length === 0 && chromeDownloads.length > 0)
      ? "downloads"
      : notifications.length === 0 && mailCount > 0
      ? "gmail"
      : "notifs"
  );
  const [clearing, setClearing] = useState(false);

  const tabButton = (id: ActivityTab, label: string, count: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      className={tab === id ? "active" : ""}
      onClick={() => setTab(id)}
      data-no-drag="true"
    >
      {label}
      {count > 0 ? ` · ${count}` : ""}
    </button>
  );

  return (
    <div className="view notifs-view">
      <div className="view-header notifs-header">
        <span className="view-title">Activity</span>
        <div className="segmented notifs-seg" role="tablist" aria-label="Activity filter">
          {tabButton("notifs", "Notifications", notifications.length)}
          {tabButton("gmail", "Gmail", mailCount)}
          {tabButton("downloads", "Downloads", chromeDownloads.length)}
        </div>

        {tab === "notifs" && notifications.length > 0 && (
          <button
            type="button"
            className="view-action"
            onClick={(e) => {
              e.stopPropagation();
              // Rows leave with the timing they were last drawn with.
              setClearing(true);
              requestAnimationFrame(onClearAll);
            }}
            data-no-drag="true"
          >
            Clear all
          </button>
        )}
        {tab === "gmail" && mail?.signedIn && mail.messages.length > 0 && (
          <button
            type="button"
            className="view-action"
            onClick={(e) => {
              e.stopPropagation();
              onClearMail();
            }}
            title="Hide these here. They stay unread in Gmail."
            data-no-drag="true"
          >
            Clear all
          </button>
        )}
      </div>

      {tab === "notifs" && (
        <div className="notif-list" data-no-drag="true">
          {/* The list stays while its rows leave, so the last one and "Clear all" animate too. */}
          <AnimatePresence initial={false} onExitComplete={() => setClearing(false)}>
            {notifications.map((item, i) => (
              <motion.div
                key={item.id}
                layout="position"
                {...listMotion}
                exit={{
                  opacity: 0,
                  x: 28,
                  scale: 0.96,
                  height: 0,
                  marginBottom: 0,
                  paddingTop: 0,
                  paddingBottom: 0,
                  transition: { duration: 0.26, ease: listEase, delay: clearing ? Math.min(i, CLEAR_ROWS) * CLEAR_STAGGER_S : 0 },
                }}
                transition={{ duration: 0.22, ease: listEase }}
                  className="notif-row"
                  onClick={() => {
                    openNotificationApp(item.appId, item.appName, item.launchArgs);
                    onDismiss(item.id);
                  }}
                  title={`Open ${item.appName || "app"}`}
                >
                  <AppIcon appId={item.appId} appName={item.appName} iconUrl={item.iconUrl} size={28} />
                  <div className="notif-text">
                    <div className="notif-top">
                      <span className="notif-title">{item.title || item.appName || "Notification"}</span>
                      <span className="notif-meta">
                        {item.title ? `${item.appName} · ` : ""}
                        {relativeTime(item.timestamp)}
                      </span>
                    </div>
                    {item.body && <span className="notif-body">{item.body}</span>}
                  </div>
                  <button
                    type="button"
                    className="notif-dismiss"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDismiss(item.id);
                    }}
                    aria-label={`Dismiss notification from ${item.appName}`}
                    data-no-drag="true"
                  >
                    <X size={12} strokeWidth={2.4} />
                  </button>
                </motion.div>
              ))}
          </AnimatePresence>
          {notifications.length === 0 && !clearing && <div className="view-empty notif-empty">No notifications</div>}
        </div>
      )}

      {tab === "gmail" &&
        (!mail?.signedIn ? (
          <div className="view-empty notif-empty-cta">
            <span>
              {mail?.checked
                ? "Sign in to Gmail in the browser that has the FLOAT extension."
                : "Unread mail shows here once the FLOAT extension is in your browser."}
            </span>
            {onOpenSettings && !mail?.checked && (
              <button
                type="button"
                className="chip"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings("setup");
                }}
                data-no-drag="true"
              >
                Open Setup Guide
              </button>
            )}
          </div>
        ) : mail.messages.length === 0 ? (
          <div className="view-empty">No new mail</div>
        ) : (
          <div className="notif-list" data-no-drag="true">
            {mail.messages.map((msg) => (
              <button
                key={msg.id}
                type="button"
                className="notif-row notif-click-row"
                onClick={(e) => {
                  e.stopPropagation();
                  openBrowserUrl(msg.url);
                }}
                title={`Open "${msg.subject}" in Gmail`}
                data-no-drag="true"
              >
                <span className="notif-badge-icon gmail">
                  <Mail size={14} strokeWidth={2.2} />
                </span>
                <div className="notif-text">
                  <div className="notif-top">
                    <span className="notif-title">{msg.subject}</span>
                    <span className="notif-meta">{relativeTime(msg.receivedMs)}</span>
                  </div>
                  <span className="notif-body">
                    <strong>{msg.from}</strong>
                    {msg.snippet ? ` · ${msg.snippet}` : ""}
                  </span>
                </div>
                <ExternalLink size={12} className="notif-ext" />
              </button>
            ))}
          </div>
        ))}

      {tab === "downloads" && (
        <div className="notif-list" data-no-drag="true">
          <AnimatePresence initial={false}>
            {chromeDownloads.map((dl) => (
              <DownloadRow key={dl.id} dl={dl} />
            ))}
          </AnimatePresence>
          {chromeDownloads.length === 0 && <div className="view-empty notif-empty">No downloads in progress</div>}
        </div>
      )}
    </div>
  );
};

const DownloadRow: React.FC<{ dl: ChromeDownloadItem }> = ({ dl }) => {
  const paused = dl.state === "paused";
  const pct = dl.total > 0 ? Math.min(100, Math.round((dl.received / dl.total) * 100)) : 0;
  const meta = [paused ? "Paused" : null, dl.total > 0 ? `${pct}%` : null, formatRate(dl.speedBps), formatEta(dl.etaSec)]
    .filter(Boolean)
    .join(" · ");
  const button = (label: string, icon: React.ReactNode, onClick: () => void) => (
    <button
      type="button"
      className="notif-dismiss always"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-label={`${label} ${dl.name}`}
      title={label}
      data-no-drag="true"
    >
      {icon}
    </button>
  );
  return (
    <motion.div
      layout="position"
      {...listMotion}
      exit={{ opacity: 0, scale: 0.96, height: 0, marginBottom: 0, paddingTop: 0, paddingBottom: 0 }}
      transition={{ duration: 0.22, ease: listEase }}
      className="notif-row notif-live-row"
    >
      <span className="notif-badge-icon download">
        <ArrowDownToLine size={14} strokeWidth={2.2} />
      </span>
      <div className="notif-text">
        <div className="notif-top">
          <span className="notif-title">{dl.name}</span>
          <span className="notif-meta">{meta || "Downloading"}</span>
        </div>
        <div className="notif-progress-track">
          <span className={`notif-progress-fill download ${paused ? "paused" : ""}`} style={{ width: `${Math.max(4, pct)}%` }} />
        </div>
      </div>
      {dl.state === "complete" ? (
        dl.path && button("Show in folder", <FolderOpen size={11} />, () => openDownload(dl.path, true))
      ) : (
        <>
          {button(
            paused ? "Resume" : "Pause",
            paused ? <Play size={10} fill="currentColor" strokeWidth={0} /> : <Pause size={10} fill="currentColor" strokeWidth={0} />,
            () => controlChromeDownload(dl.id, paused ? "resume" : "pause")
          )}
          {button("Cancel", <X size={12} strokeWidth={2.4} />, () => controlChromeDownload(dl.id, "cancel"))}
        </>
      )}
    </motion.div>
  );
};

export default FloatNotificationsView;
