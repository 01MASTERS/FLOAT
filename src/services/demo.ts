import { emit, listen, UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { AntigravityTaskItem, ChromeDownloadItem, dismissAntigravityTask, FileOp } from "../platform";

/**
 * Sample runs, started in Settings › Live Status and played by the island, so
 * they go on when Settings closes. They send the same messages the real things
 * do: what you see is the real display, with made-up work behind it.
 */
export type DemoKind = "claude" | "antigravity" | "build" | "download" | "extract" | "copy" | "move" | "message" | "day" | "newYear";

/** Sent to the window itself: say something now (useHello.ts). */
export const SAY_NOW = "float-say-now";

/** Sent to the window itself: the day in one line, now (useHello.ts). */
export const RECAP_NOW = "float-recap-now";

/** Sent to the window itself: dress up for New Year for a moment (FloatShell.tsx). */
export const DRESS_UP = "float-dress-up";

const REQUEST = "float-demo";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const TASKS = { claude: ["claude:sample", "Sample: add dark mode"], antigravity: ["agy:sample", "Sample: tidy the login page"], build: ["sample-build", "Sample: release build"] } as const;
const STEPS = [["Read the project", "Reading App.tsx"], ["Make the change", "Editing styles.css"], ["Run the tests", "Running npm test"], ["Write it up", "Writing the summary"]];

async function playTask(kind: keyof typeof TASKS) {
  const [id, title] = TASKS[kind];
  const startedAt = Date.now();
  const send = (done: number, status: AntigravityTaskItem["status"]) => {
    // Your own builds report a percentage; agents keep a checklist.
    const steps = kind === "build" ? [] : STEPS.map(([name], i) => ({ title: name, status: i < done ? "completed" : i === done ? "in_progress" : "pending" }));
    const task = { id, title, status, progress: done / STEPS.length, detail: status === "running" ? STEPS[done][1] : null, steps, startedAt, updatedAt: Date.now(), ...(kind === "build" ? {} : { tokens: 9_400 * (done + 1), context: 38_000 + 9_400 * done }) };
    return invoke("demo_task", { task });
  };
  for (let done = 0; done < STEPS.length; done++) {
    await send(done, "running");
    await wait(3000);
  }
  await send(STEPS.length, "done");
  await wait(10_000);
  await dismissAntigravityTask(id);
}

const FILE_TITLES = {
  extract: "Extracting 240 items from Sample photos.zip to Desktop",
  copy: "Copying 240 sample items from Downloads to Documents",
  move: "Moving 240 sample items from Desktop to Pictures",
};

async function playFiles(kind: keyof typeof FILE_TITLES) {
  for (let percent = 0; percent <= 100; percent += 5) {
    const left = percent > 10 && percent < 100 ? `About ${Math.ceil((100 - percent) / 10)} seconds` : null;
    const op: FileOp = { id: "sample", kind, title: FILE_TITLES[kind], percent, left, app: "C:\\Windows\\explorer.exe" };
    await emit("file-ops-changed", [op]);
    await wait(500);
  }
  await emit("file-ops-changed", []);
}

async function playDownload() {
  const total = 48 * 1024 * 1024;
  const item = (received: number, state: ChromeDownloadItem["state"]): ChromeDownloadItem => ({
    id: "sample", name: "FLOAT sample download.txt", path: "", received, total, speedBps: total / 10,
    etaSec: Math.ceil(((total - received) / total) * 10), state, app: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  });
  // An empty report first: FLOAT doesn't announce what was there from the start.
  await emit("chrome-downloads-changed", []);
  for (let part = 0; part <= 20; part++) {
    await emit("chrome-downloads-changed", [item((total * part) / 20, "in_progress")]);
    await wait(500);
  }
  await emit("chrome-downloads-changed", []);
  const path = await invoke<string>("demo_download");
  await emit("chrome-download-completed", { ...item(total, "complete"), path });
}

const PLAY: Record<DemoKind, () => Promise<void>> = {
  claude: () => playTask("claude"),
  antigravity: () => playTask("antigravity"),
  build: () => playTask("build"),
  download: playDownload,
  extract: () => playFiles("extract"),
  copy: () => playFiles("copy"),
  move: () => playFiles("move"),
  message: async () => void window.dispatchEvent(new Event(SAY_NOW)),
  day: async () => void window.dispatchEvent(new Event(RECAP_NOW)),
  newYear: async () => void window.dispatchEvent(new Event(DRESS_UP)),
};

/** From Settings: ask the island to play one. */
export const requestDemo = (kind: DemoKind) => emit(REQUEST, kind);

/** In the island: play what Settings asks for, each kind once at a time. */
export function playDemosOnRequest(): Promise<UnlistenFn> {
  const playing = new Set<DemoKind>();
  return listen<DemoKind>(REQUEST, ({ payload: kind }) => {
    if (playing.has(kind) || !PLAY[kind]) return;
    playing.add(kind);
    PLAY[kind]()
      .catch((e) => console.error("sample run failed:", e))
      .finally(() => playing.delete(kind));
  });
}
