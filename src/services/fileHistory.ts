import type { FileOp } from "../platform";

/** A download that is over. */
export interface PastDownload {
  name: string;
  path: string;
  /** The browser, as a path. */
  app: string | null;
  nearby: boolean;
  failed: boolean;
}

/** File jobs and downloads that are over, newest first, for the Activity tab. Kept on this PC. */
export type PastFileOp = { id: string; at: number } & ({ op: FileOp; download?: undefined } | { op?: undefined; download: PastDownload });

const KEY = "float_file_history";
const MAX = 50;
// Windows closes a progress window without a last word: this far along, it finished.
const DONE_PERCENT = 95;
// The browser and the Downloads folder both report a file, seconds apart.
const SAME_DOWNLOAD_MS = 60_000;

export const isDone = (op: FileOp) => (op.percent ?? 0) >= DONE_PERCENT;

const PAST: Record<string, string> = {
  Copying: "Copied", Moving: "Moved", Deleting: "Deleted", Recycling: "Recycled", Extracting: "Extracted", Unpacking: "Unpacked",
  Compressing: "Compressed", Adding: "Added", Creating: "Created", Updating: "Updated", Archiving: "Archived",
};

/** "Copying 3 items from a to b" -> "Copied 3 items from a to b", once it's done. */
export const pastTitle = (op: FileOp) => (isDone(op) ? op.title.replace(/^\w+/, (verb) => PAST[verb] ?? verb) : op.title);

export function loadFileHistory(): PastFileOp[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function save(history: PastFileOp[]): PastFileOp[] {
  try {
    localStorage.setItem(KEY, JSON.stringify(history));
  } catch {
    // Remembered until the next restart.
  }
  return history;
}

export const addToFileHistory = (ops: FileOp[], at = Date.now()) =>
  save([...ops.map((op) => ({ id: `${at}:${op.id}`, op, at })), ...loadFileHistory()].slice(0, MAX));

export function addDownloadToHistory(download: PastDownload, at = Date.now()): PastFileOp[] {
  const same = (past: PastFileOp) => past.download?.path === download.path && at - past.at < SAME_DOWNLOAD_MS;
  const history = loadFileHistory();
  const told = history.find(same)?.download;
  const entry = { id: `${at}:${download.path}`, at, download: { ...download, app: download.app ?? told?.app ?? null, nearby: download.nearby || !!told?.nearby } };
  return save([entry, ...history.filter((past) => !same(past))].slice(0, MAX));
}

export const removeFromFileHistory = (id: string) => save(loadFileHistory().filter((past) => past.id !== id));

export const clearFileHistory = () => save([]);
