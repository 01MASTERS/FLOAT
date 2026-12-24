import React, { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Loader2,
  Mail,
  RefreshCw,
  X,
} from "lucide-react";
import {
  AntigravityTaskItem,
  ChromeDownloadItem,
  dismissAntigravityTask,
  gmailRefresh,
  GmailStatus,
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
  antigravityTasks?: AntigravityTaskItem[];
  gmail?: GmailStatus | null;
  onOpenSettings?: (section?: string) => void;
}

type ActivityTab = "notifs" | "gmail" | "live";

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

/** Unified Activity view: Windows notifications, Gmail unread threads, Chrome downloads & Antigravity tasks. */
export const FloatNotificationsView: React.FC<FloatNotificationsViewProps> = ({
  notifications,
  onDismiss,
  onClearAll,
  chromeDownloads = [],
  antigravityTasks = [],
  gmail = null,
  onOpenSettings,
}) => {
  const liveCount = chromeDownloads.length + antigravityTasks.length;
  const gmailCount = gmail?.messages.length ?? 0;
  const [tab, setTab] = useState<ActivityTab>(() =>
    notifications.length > 0 ? "notifs" : liveCount > 0 ? "live" : gmailCount > 0 ? "gmail" : "notifs"
  );
  const [syncingMail, setSyncingMail] = useState(false);

  const refreshMail = () => {
    setSyncingMail(true);
    gmailRefresh()
      .catch(() => {})
      .finally(() => setSyncingMail(false));
  };

  return (
    <div className="view notifs-view">
      <div className="view-header notifs-header">
        <span className="view-title">Activity</span>
        <div className="segmented notifs-seg" role="tablist" aria-label="Activity filter">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "notifs"}
            className={tab === "notifs" ? "active" : ""}
            onClick={() => setTab("notifs")}
            data-no-drag="true"
          >
            Notifs{notifications.length > 0 ? ` · ${notifications.length}` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "gmail"}
            className={tab === "gmail" ? "active" : ""}
            onClick={() => setTab("gmail")}
            data-no-drag="true"
          >
            Gmail{gmailCount > 0 ? ` · ${gmailCount}` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "live"}
            className={tab === "live" ? "active" : ""}
            onClick={() => setTab("live")}
            data-no-drag="true"
          >
            Live{liveCount > 0 ? ` · ${liveCount}` : ""}
          </button>
        </div>

        {tab === "notifs" && notifications.length > 0 && (
          <button
            type="button"
            className="view-action"
            onClick={(e) => {
              e.stopPropagation();
              onClearAll();
            }}
            data-no-drag="true"
          >
            Clear all
          </button>
        )}
        {tab === "gmail" && gmail?.connected && (
          <button
            type="button"
            className="view-action notif-icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              refreshMail();
            }}
            disabled={syncingMail}
            title="Refresh Gmail"
            data-no-drag="true"
          >
            <RefreshCw size={12.5} className={syncingMail ? "notif-spin" : ""} />
          </button>
        )}
      </div>

      {tab === "notifs" &&
        (notifications.length === 0 ? (
          <div className="view-empty">No notifications</div>
        ) : (
          <div className="notif-list" data-no-drag="true">
            <AnimatePresence initial={false}>
              {notifications.map((item) => (
                <motion.div
                  key={item.id}
                  layout="position"
                  initial={{ opacity: 0, y: 8, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, x: -18, scale: 0.96, height: 0, marginBottom: 0, paddingTop: 0, paddingBottom: 0 }}
                  transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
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
          </div>
        ))}

      {tab === "gmail" &&
        (!gmail?.connected ? (
          <div className="view-empty notif-empty-cta">
            <span>Connect Gmail in Setup Guide to see unread emails here.</span>
            {onOpenSettings && (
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
        ) : gmail.messages.length === 0 ? (
          <div className="view-empty">{gmail.error ? gmail.error : "Inbox zero — no unread emails"}</div>
        ) : (
          <div className="notif-list" data-no-drag="true">
            {gmail.messages.map((msg) => (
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
                    <span className="notif-meta">{relativeTime(msg.internalDateMs || Date.now())}</span>
                  </div>
                  <span className="notif-body">
                    <strong>{msg.from}</strong>
                    {msg.snippet ? ` — ${msg.snippet}` : ""}
                  </span>
                </div>
                <ExternalLink size={12} className="notif-ext" />
              </button>
            ))}
          </div>
        ))}

      {tab === "live" &&
        (liveCount === 0 ? (
          <div className="view-empty">No active downloads or tasks</div>
        ) : (
          <div className="notif-list" data-no-drag="true">
            <AnimatePresence initial={false}>
              {chromeDownloads.map((dl) => {
                const pct = dl.total > 0 ? Math.min(100, Math.round((dl.received / dl.total) * 100)) : 0;
                const meta = [dl.total > 0 ? `${pct}%` : null, formatRate(dl.speedBps), formatEta(dl.etaSec)]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <motion.div
                    key={`dl-${dl.id}`}
                    layout="position"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96, height: 0, marginBottom: 0, paddingTop: 0, paddingBottom: 0 }}
                    transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
                    className="notif-row notif-live-row"
                  >
                    <span className="notif-badge-icon download">
                      <ArrowDownToLine size={14} strokeWidth={2.2} />
                    </span>
                    <div className="notif-text">
                      <div className="notif-top">
                        <span className="notif-title">{dl.name}</span>
                        <span className="notif-meta">{meta || (dl.state === "paused" ? "Paused" : "Downloading")}</span>
                      </div>
                      <div className="notif-progress-track">
                        <span className="notif-progress-fill download" style={{ width: `${Math.max(4, pct)}%` }} />
                      </div>
                    </div>
                    {dl.path && dl.state === "complete" && (
                      <button
                        type="button"
                        className="notif-dismiss always"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDownload(dl.path, true);
                        }}
                        aria-label="Show in folder"
                        data-no-drag="true"
                      >
                        <FolderOpen size={11} />
                      </button>
                    )}
                  </motion.div>
                );
              })}

              {antigravityTasks.map((t) => {
                const pct = t.progress != null ? Math.round(Math.min(1, Math.max(0, t.progress)) * 100) : null;
                return (
                  <motion.div
                    key={`task-${t.id}`}
                    layout="position"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96, height: 0, marginBottom: 0, paddingTop: 0, paddingBottom: 0 }}
                    transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
                    className="notif-row notif-live-row"
                  >
                    <span className={`notif-badge-icon task-${t.status}`}>
                      {t.status === "done" ? (
                        <CheckCircle2 size={14} strokeWidth={2.2} />
                      ) : t.status === "failed" ? (
                        <AlertCircle size={14} strokeWidth={2.2} />
                      ) : (
                        <Loader2 size={14} strokeWidth={2.2} className="notif-spin" />
                      )}
                    </span>
                    <div className="notif-text">
                      <div className="notif-top">
                        <span className="notif-title">{t.title}</span>
                        <span className="notif-meta">
                          {t.status === "done" ? "Done" : t.status === "failed" ? "Failed" : pct != null ? `${pct}%` : "Running"}
                        </span>
                      </div>
                      {t.detail && <span className="notif-body">{t.detail}</span>}
                      {t.status === "running" && pct != null && (
                        <div className="notif-progress-track">
                          <span className="notif-progress-fill task" style={{ width: `${Math.max(4, pct)}%` }} />
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="notif-dismiss"
                      onClick={(e) => {
                        e.stopPropagation();
                        dismissAntigravityTask(t.id);
                      }}
                      aria-label={`Dismiss ${t.title}`}
                      data-no-drag="true"
                    >
                      <X size={12} strokeWidth={2.4} />
                    </button>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        ))}
    </div>
  );
};

export default FloatNotificationsView;
