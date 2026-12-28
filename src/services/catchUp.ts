import type { AntigravityTaskItem, MailMessage, NotificationItem } from "../platform";
import type { PastFileOp } from "./fileHistory";

/** One thing you missed, and where to find it. */
export interface CatchUpItem {
  where: "agents" | "notifs" | "gmail" | "files";
  text: string;
  /** Agents: the run, or one of them, for its mark. */
  taskId?: string;
  /** Notifications that all came from one app: one of them, for its icon. */
  from?: NotificationItem;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What happened since you were gone (Unix ms), what needs you first. */
export function catchUp(
  since: number,
  news: { tasks: AntigravityTaskItem[]; notifications: NotificationItem[]; mail: MailMessage[]; files: PastFileOp[] },
  agentName: (taskId: string) => string
): CatchUpItem[] {
  const items: CatchUpItem[] = [];

  const over = news.tasks.filter((t) => t.updatedAt > since && (t.status === "done" || t.status === "failed"));
  const agents = (runs: AntigravityTaskItem[], one: string, many = one) => {
    if (runs.length === 0) return;
    items.push({ where: "agents", taskId: runs[0].id, text: runs.length === 1 ? `${agentName(runs[0].id)} ${one}` : `${runs.length} agents ${many}` });
  };
  agents(over.filter((t) => t.question), "has a question", "have questions");
  agents(over.filter((t) => !t.question && t.status === "failed"), "failed");
  agents(over.filter((t) => !t.question && t.status === "done"), "finished");

  const notes = news.notifications.filter((n) => n.timestamp > since);
  if (notes.length > 0) {
    const from = notes.every((n) => n.appName === notes[0].appName) ? notes[0] : undefined;
    items.push({ where: "notifs", from, text: from ? `${notes.length} from ${from.appName}` : count(notes.length, "notification") });
  }

  const mails = news.mail.filter((m) => m.receivedMs > since).length;
  if (mails > 0) items.push({ where: "gmail", text: count(mails, "email") });

  const files = news.files.filter((f) => f.at > since);
  const failed = files.filter((f) => f.download?.failed).length;
  const downloads = files.filter((f) => f.download).length - failed;
  const jobs = files.filter((f) => f.op).length;
  if (downloads > 0) items.push({ where: "files", text: count(downloads, "download") });
  if (failed > 0) items.push({ where: "files", text: `${count(failed, "download")} failed` });
  if (jobs > 0) items.push({ where: "files", text: count(jobs, "file job") });
  return items;
}
