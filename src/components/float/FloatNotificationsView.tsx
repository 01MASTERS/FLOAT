import React, { useEffect, useState, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowDownToLine, Clock3, FolderOpen, Pause, Play, Reply, Share2, X } from "lucide-react";
import {
  ChromeDownloadItem,
  controlChromeDownload,
  FileOp,
  MailMessage,
  MailStatus,
  NotificationItem,
  openBrowserUrl,
  openDownload,
  openNotificationApp,
  replyToNotification,
} from "../../platform";
import { isDone, PastDownload, PastFileOp, pastTitle } from "../../services/fileHistory";
import { loadSettings, subscribeToSettings } from "../../services/settings";
import { CopyCode } from "./CopyCode";
import { AppIcon, DoneTick, GmailIcon, OriginIcon } from "./AppIcon";
import { FILE_OP_ICONS } from "./StatusHud";
import "./FloatNotificationsView.css";

interface FloatNotificationsViewProps {
  notifications: NotificationItem[];
  onDismiss: (id: number) => void;
  onClearAll: () => void;
  chromeDownloads?: ChromeDownloadItem[];
  /** Files being copied, moved, extracted... right now. */
  fileOps?: FileOp[];
  /** The ones that are over, newest first. */
  fileHistory?: PastFileOp[];
  onDismissFileOp: (id: string) => void;
  onClearFileHistory: () => void;
  mail?: MailStatus | null;
  onClearMail: () => void;
  onSnooze?: (item: NotificationItem) => void;
  onDismissMail: (id: string) => void;
  onOpenSettings?: (section?: string) => void;
  /** Open with the reply box of this notification. */
  replyTo?: number | null;
  /** Open on this tab rather than on what is most pressing. */
  section?: ActivityTab;
}

export type ActivityTab = "notifs" | "gmail" | "files";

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

/** Where a row is in the list. Rows slide when it changes and are left alone
 *  otherwise: measuring them at every tick of a download made them quiver. */
interface Placed {
  place: string;
}

const listMotion = {
  initial: { opacity: 0, y: 8, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
};
const listEase = [0.32, 0.72, 0, 1] as const;
// "Clear all" sweeps down the rows you can see; the rest go with the last one.
const CLEAR_STAGGER_S = 0.055;
const CLEAR_ROWS = 5;
// How long "Sent" stays before the answered notification leaves.
const SENT_MS = 900;

/** A row swept off to the side; with "Clear all", one after the other. */
type RowExit = ReturnType<typeof rowExit>;
const rowExit = (index: number, clearing: boolean) => ({
  opacity: 0,
  x: 72,
  scale: 0.94,
  filter: "blur(5px)",
  height: 0,
  marginBottom: 0,
  paddingTop: 0,
  paddingBottom: 0,
  transition: {
    duration: 0.32,
    ease: listEase,
    // The gap closes once the row is on its way out.
    height: { duration: 0.24, ease: listEase, delay: 0.1 + (clearing ? Math.min(index, CLEAR_ROWS) * CLEAR_STAGGER_S : 0) },
    delay: clearing ? Math.min(index, CLEAR_ROWS) * CLEAR_STAGGER_S : 0,
  },
});

/** Clears just this row. */
const DismissButton: React.FC<{ label: string; title: string; onDismiss: () => void }> = ({ label, title, onDismiss }) => (
  <button
    type="button"
    className="notif-dismiss"
    onClick={(e) => {
      e.stopPropagation();
      onDismiss();
    }}
    aria-label={label}
    title={title}
    data-no-drag="true"
  >
    <X size={12} strokeWidth={2.4} />
  </button>
);

/** One notification: a click opens its app, and WhatsApp's can be answered here. */
const NotificationRow: React.FC<Placed & { item: NotificationItem; exit: RowExit; replying: boolean; onReply: (open: boolean) => void; onSnooze?: () => void; onDismiss: () => void }> = ({
  place,
  item,
  onSnooze,
  exit,
  replying,
  onReply,
  onDismiss,
}) => {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  const send = () => {
    if (!text.trim() || state !== "idle") return;
    setState("sending");
    setError(null);
    const sent = item.copyReply
      ? navigator.clipboard.writeText(text.trim()).then(() => openNotificationApp(item.appId, item.appName, item.launchArgs))
      : replyToNotification(item, text);
    sent
      .then(() => {
        setState("sent");
        setTimeout(() => {
          onReply(false);
          onDismiss();
        }, SENT_MS);
      })
      .catch((e) => {
        // What you typed stays, to try again.
        setState("idle");
        setError(String(e));
      });
  };

  return (
    <motion.div
      layout="position"
      layoutDependency={place}
      {...listMotion}
      exit={exit}
      transition={{ duration: 0.22, ease: listEase }}
      className="notif-row"
      onClick={() => {
        if (replying) return;
        openNotificationApp(item.appId, item.appName, item.launchArgs);
        onDismiss();
      }}
      title={replying ? undefined : `Open ${item.appName || "app"}`}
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
        {(item.canReply || item.code || onSnooze) && !replying && (
          <span className="notif-actions">
            {item.code && <CopyCode code={item.code} className="notif-reply-open" />}
            {item.canReply && (
              <button
                type="button"
                className="notif-reply-open"
                onClick={(e) => {
                  e.stopPropagation();
                  onReply(true);
                }}
                data-no-drag="true"
              >
                <Reply size={12} strokeWidth={2.4} />
                Reply
              </button>
            )}
            {onSnooze && (
              <button
                type="button"
                className="notif-reply-open"
                onClick={(e) => {
                  e.stopPropagation();
                  onSnooze();
                }}
                title="Bring it back in an hour"
                data-no-drag="true"
              >
                <Clock3 size={12} strokeWidth={2.4} />
                In 1 hour
              </button>
            )}
          </span>
        )}
        {replying && (
          <form
            className="notif-reply"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Esc puts the box away, not the whole panel.
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
                if (e.key === "Escape") onReply(false);
              }}
              disabled={state !== "idle"}
              maxLength={2000}
              placeholder={item.copyReply ? "Write here, then paste it in the chat (Ctrl+V)" : `Reply to ${item.title || item.appName}`}
              aria-label={`Reply to ${item.title || item.appName}`}
              data-no-drag="true"
            />
            <button type="submit" disabled={!text.trim() || state !== "idle"} data-no-drag="true">
              {item.copyReply ? (state === "sent" ? "Copied" : "Copy and open") : state === "sending" ? "Sending…" : state === "sent" ? "Sent" : "Send"}
            </button>
          </form>
        )}
        {error && <span className="notif-reply-error" role="alert">{error}</span>}
      </div>
      {!replying && <DismissButton label={`Clear notification from ${item.appName}`} title="Clear" onDismiss={onDismiss} />}
    </motion.div>
  );
};

const MailRow: React.FC<Placed & { msg: MailMessage; exit: RowExit; onDismiss: () => void }> = ({ place, msg, exit, onDismiss }) => (
  <motion.div
    layout="position"
      layoutDependency={place}
    {...listMotion}
    exit={exit}
    transition={{ duration: 0.22, ease: listEase }}
    className="notif-row"
    onClick={() => openBrowserUrl(msg.url)}
    title={`Open "${msg.subject}" in Gmail`}
  >
    <GmailIcon size={28} />
    <div className="notif-text">
      <div className="notif-top">
        <span className="notif-title">{msg.subject}</span>
        <span className="notif-meta">{relativeTime(msg.receivedMs)}</span>
      </div>
      <span className="notif-body">
        <strong>{msg.from}</strong>
        {msg.snippet ? ` · ${msg.snippet}` : ""}
      </span>
      {msg.code && (
        <span className="notif-actions">
          <CopyCode code={msg.code} className="notif-reply-open" />
        </span>
      )}
    </div>
    <DismissButton label={`Clear "${msg.subject}"`} title="Clear here. It stays unread in Gmail" onDismiss={onDismiss} />
  </motion.div>
);

const EMPTY: Record<ActivityTab, string> = { notifs: "No notifications", gmail: "No new mail", files: "No downloads or file jobs yet" };

/** What needs a look: Windows and browser notifications, unread Gmail, and
 *  downloads, on a tab each or in one list (Settings › Notifications). */
export const FloatNotificationsView: React.FC<FloatNotificationsViewProps> = ({
  notifications,
  onDismiss,
  onSnooze,
  onClearAll,
  chromeDownloads = [],
  fileOps = [],
  fileHistory = [],
  onDismissFileOp,
  onClearFileHistory,
  mail = null,
  onClearMail,
  onDismissMail,
  onOpenSettings,
  replyTo = null,
  section,
}) => {
  const mailCount = mail?.unreadCount ?? 0;
  const [single, setSingle] = useState(() => loadSettings().singleActivityList);
  useEffect(() => subscribeToSettings((s) => setSingle(s.singleActivityList)), []);
  const [tab, setTab] = useState<ActivityTab>(() =>
    section
      ? section
      : replyTo !== null
      ? "notifs"
      : fileOps.length > 0 || chromeDownloads.some((d) => d.state === "in_progress") || (notifications.length === 0 && chromeDownloads.length > 0)
      ? "files"
      : notifications.length === 0 && mailCount > 0
      ? "gmail"
      : notifications.length === 0 && fileHistory.length > 0
      ? "files"
      : "notifs"
  );
  const [clearing, setClearing] = useState(false);
  const [replying, setReplying] = useState<number | null>(replyTo);

  const shows = (which: ActivityTab) => single || tab === which;
  const mails = shows("gmail") && mail?.signedIn ? mail.messages : [];
  // A newer message from the same chat takes the old one away; not while you answer it.
  const answering = useRef<NotificationItem | null>(null);
  answering.current = replying === null ? null : notifications.find((n) => n.id === replying) ?? answering.current;
  const kept = answering.current && !notifications.includes(answering.current) ? [answering.current] : [];
  const notifs = shows("notifs") ? [...kept, ...notifications] : [];
  const downloads = shows("files") ? chromeDownloads : [];
  const jobs = shows("files") ? fileOps : [];
  const past = shows("files") ? fileHistory : [];
  // What is moving first, then the newest of the rest.
  const timed = [
    ...notifs.map((item) => ({ at: item.timestamp, item })),
    ...mails.map((msg) => ({ at: msg.receivedMs, msg })),
    ...past.map((job) => ({ at: job.at, job })),
  ];
  timed.sort((a, b) => b.at - a.at);
  // An open reply box pushes the rows below it down as well.
  const placeOf = (i: number) => `${jobs.length + downloads.length + i}:${replying}`;
  const needsMailSetup = !single && tab === "gmail" && !mail?.signedIn;

  const tabButton = (id: ActivityTab, label: string, count: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      className={tab === id ? "active" : ""}
      onClick={() => {
        setClearing(false);
        setTab(id);
      }}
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
        {!single && (
          <div className="segmented notifs-seg" role="tablist" aria-label="Activity filter">
            {tabButton("notifs", "Notifications", notifications.length)}
            {tabButton("gmail", "Gmail", mailCount)}
            {tabButton("files", "Files", chromeDownloads.length + fileOps.length)}
          </div>
        )}
        {timed.length > 0 && (
          <button
            type="button"
            className="view-action"
            onClick={(e) => {
              e.stopPropagation();
              // Rows leave with the timing they were last drawn with.
              setClearing(true);
              requestAnimationFrame(() => {
                if (notifs.length > 0) onClearAll();
                if (mails.length > 0) onClearMail();
                if (past.length > 0) onClearFileHistory();
              });
            }}
            title={mails.length > 0 ? "Mail is only hidden here. It stays unread in Gmail." : undefined}
            data-no-drag="true"
          >
            Clear all
          </button>
        )}
      </div>

      {needsMailSetup ? (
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
      ) : (
        // Keyed by tab, so switching tabs doesn't sweep the old one's rows away.
        <div key={single ? "all" : tab} className="notif-list" data-no-drag="true">
          {/* The list stays while its rows leave, so the last one and "Clear all" animate too. */}
          <AnimatePresence initial={false} onExitComplete={() => setClearing(false)}>
            {jobs.map((op, i) => (
              <FileJobRow key={`f${op.id}`} place={String(i)} op={op} />
            ))}
            {downloads.map((dl, i) => (
              <DownloadRow key={`d${dl.id}`} place={String(jobs.length + i)} dl={dl} />
            ))}
            {timed.map((entry, i) =>
              "msg" in entry ? (
                <MailRow
                  key={`m${entry.msg.id}`}
                  place={placeOf(i)}
                  msg={entry.msg}
                  exit={rowExit(i, clearing)}
                  onDismiss={() => onDismissMail(entry.msg.id)}
                />
              ) : "job" in entry ? (
                <PastRow
                  key={`h${entry.job.id}`}
                  place={placeOf(i)}
                  job={entry.job}
                  exit={rowExit(i, clearing)}
                  onDismiss={() => onDismissFileOp(entry.job.id)}
                />
              ) : (
                <NotificationRow
                  key={`n${entry.item.id}`}
                  place={placeOf(i)}
                  item={entry.item}
                  exit={rowExit(i, clearing)}
                  replying={replying === entry.item.id}
                  onReply={(open) => setReplying(open ? entry.item.id : null)}
                  onSnooze={onSnooze && (() => onSnooze(entry.item))}
                  onDismiss={() => onDismiss(entry.item.id)}
                />
              )
            )}
          </AnimatePresence>
          {jobs.length + downloads.length + timed.length === 0 && !clearing && (
            <div className="view-empty notif-empty">{single ? "You're all caught up" : EMPTY[tab]}</div>
          )}
        </div>
      )}
    </div>
  );
};

/** A job another program runs: it can be followed here, not paused. */
const FileJobRow: React.FC<Placed & { op: FileOp }> = ({ place, op }) => {
  const Icon = FILE_OP_ICONS[op.kind];
  return (
    <motion.div
      layout="position"
      layoutDependency={place}
      {...listMotion}
      exit={rowExit(0, false)}
      transition={{ duration: 0.22, ease: listEase }}
      className="notif-row notif-live-row"
    >
      <OriginIcon app={op.app} size={28}>
        <span className="notif-badge-icon download">
          <Icon size={14} strokeWidth={2.2} />
        </span>
      </OriginIcon>
      <div className="notif-text">
        <div className="notif-top">
          <span className="notif-title" title={op.title}>{op.title}</span>
          <span className="notif-meta">{[op.percent !== null ? `${op.percent}%` : null, op.left].filter(Boolean).join(" · ") || "Starting…"}</span>
        </div>
        <div className="notif-progress-track">
          <span className="notif-progress-fill download" style={{ width: `${Math.max(4, op.percent ?? 0)}%` }} />
        </div>
      </div>
    </motion.div>
  );
};

const DoneLine: React.FC<{ label?: string }> = ({ label = "Done" }) => (
  <span className="notif-done">
    <DoneTick blue />
    {label}
  </span>
);

type PastRowProps = Placed & { exit: RowExit; onDismiss: () => void };

const PastRow: React.FC<PastRowProps & { job: PastFileOp }> = ({ job, ...row }) =>
  job.download ? <PastDownloadRow download={job.download} at={job.at} {...row} /> : <PastJobRow op={job.op} at={job.at} {...row} />;

/** A download that is over: a click opens it, for as long as it is where it was. */
const PastDownloadRow: React.FC<PastRowProps & { download: PastDownload; at: number }> = ({ place, download: { name, path, app, nearby, failed }, at, exit, onDismiss }) => {
  const [gone, setGone] = useState(false);
  const Icon = nearby ? Share2 : ArrowDownToLine;
  const open = (reveal: boolean) => openDownload(path, reveal).then((ok) => setGone(!ok));
  return (
    <motion.div
      layout="position"
      layoutDependency={place}
      {...listMotion}
      exit={exit}
      transition={{ duration: 0.22, ease: listEase }}
      className="notif-row"
      onClick={failed ? undefined : () => open(false)}
      style={failed ? { cursor: "default" } : undefined}
      title={failed ? undefined : `Open ${name}`}
    >
      <OriginIcon app={app} size={28}>
        <span className="notif-badge-icon download">
          <Icon size={14} strokeWidth={2.2} />
        </span>
      </OriginIcon>
      <div className="notif-text">
        <div className="notif-top">
          <span className="notif-title" title={name}>{name}</span>
          <span className="notif-meta">{relativeTime(at)}</span>
        </div>
        {failed ? (
          <span className="notif-body">Didn't finish</span>
        ) : gone ? (
          <span className="notif-body">It isn't there any more</span>
        ) : (
          <span className="notif-actions">
            <DoneLine label={nearby ? "Received" : "Downloaded"} />
            <button
              type="button"
              className="notif-reply-open"
              onClick={(e) => {
                e.stopPropagation();
                open(true);
              }}
              data-no-drag="true"
            >
              <FolderOpen size={12} strokeWidth={2.4} />
              Show in folder
            </button>
          </span>
        )}
      </div>
      <DismissButton label={`Clear "${name}"`} title="Clear" onDismiss={onDismiss} />
    </motion.div>
  );
};

/** A job that is over. It can't be opened: Windows only names its folders. */
const PastJobRow: React.FC<PastRowProps & { op: FileOp; at: number }> = ({ place, op, at, exit, onDismiss }) => {
  const Icon = FILE_OP_ICONS[op.kind];
  const title = pastTitle(op);
  // Cancelled, or too quick to be seen finishing: there is no telling which.
  const state = op.percent !== null ? `Last seen at ${op.percent}%` : "Ended";
  return (
    <motion.div
      layout="position"
      layoutDependency={place}
      {...listMotion}
      exit={exit}
      transition={{ duration: 0.22, ease: listEase }}
      className="notif-row"
    >
      <OriginIcon app={op.app} size={28}>
        <span className="notif-badge-icon download">
          <Icon size={14} strokeWidth={2.2} />
        </span>
      </OriginIcon>
      <div className="notif-text">
        <div className="notif-top">
          <span className="notif-title" title={title}>{title}</span>
          <span className="notif-meta">{relativeTime(at)}</span>
        </div>
        {isDone(op) ? <DoneLine /> : <span className="notif-body">{state}</span>}
      </div>
      <DismissButton label={`Clear "${title}"`} title="Clear" onDismiss={onDismiss} />
    </motion.div>
  );
};

const DownloadRow: React.FC<Placed & { dl: ChromeDownloadItem }> = ({ place, dl }) => {
  const paused = dl.state === "paused";
  const complete = dl.state === "complete";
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
      layoutDependency={place}
      {...listMotion}
      exit={{ opacity: 0, scale: 0.96, height: 0, marginBottom: 0, paddingTop: 0, paddingBottom: 0 }}
      transition={{ duration: 0.22, ease: listEase }}
      className="notif-row notif-live-row"
    >
      <OriginIcon app={dl.app} size={28}>
        <span className="notif-badge-icon download">
          <ArrowDownToLine size={14} strokeWidth={2.2} />
        </span>
      </OriginIcon>
      <div className="notif-text">
        <div className="notif-top">
          <span className="notif-title">{dl.name}</span>
          {!complete && <span className="notif-meta">{meta || "Downloading"}</span>}
        </div>
        {complete ? (
          <DoneLine />
        ) : (
          <div className="notif-progress-track">
            <span className={`notif-progress-fill download ${paused ? "paused" : ""}`} style={{ width: `${Math.max(4, pct)}%` }} />
          </div>
        )}
      </div>
      {complete ? (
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
