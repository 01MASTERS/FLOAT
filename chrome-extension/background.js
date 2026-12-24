/* FLOAT Companion service worker (MV3).
 * Relays media tabs and Chrome downloads to FLOAT on 127.0.0.1. It sleeps
 * unless a media tab or a download is active, plus one short check a minute
 * so FLOAT can find it again after a restart. */

const DEFAULT_PORT = 47823;
const tabMedia = new Map();
const downloadSpeeds = new Map();
let commandLoopRunning = false;
let downloadTimer = null;

async function getConfig() {
  const res = await chrome.storage.local.get(["port", "token", "enabled"]);
  return {
    port: Number(res.port) || DEFAULT_PORT,
    token: typeof res.token === "string" ? res.token.trim() : "",
    enabled: res.enabled !== false,
  };
}

async function bridgePost(path, body, cfg) {
  cfg ??= await getConfig();
  if (!cfg.enabled || !cfg.token) return null;
  try {
    const resp = await fetch(`http://127.0.0.1:${cfg.port}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) return null;
    return await resp.json().catch(() => null);
  } catch {
    return null;
  }
}

// --- Media tabs ---

/** Chrome stops this worker when idle and its memory goes with it, so each
 *  start asks the open tabs what they are playing. */
const tabsReady = (async () => {
  const matches = chrome.runtime.getManifest().content_scripts[0].matches;
  const tabs = await chrome.tabs.query({ url: matches });
  await Promise.all(
    tabs.map(async (tab) => {
      const snap = await chrome.tabs.sendMessage(tab.id, { type: "report" }).catch(() => null);
      if (snap && !tabMedia.has(tab.id)) tabMedia.set(tab.id, snap);
    })
  );
})().catch(() => {});

async function pushMedia() {
  await tabsReady;
  const sessions = [];
  for (const [tabId, snap] of tabMedia) {
    if (snap.hasMedia) sessions.push({ ...snap, tabId });
  }
  const resp = await bridgePost("/api/media/sync", { sessions });
  if (Array.isArray(resp?.commands)) resp.commands.forEach(handleCommand);
  if (resp && sessions.length > 0) startCommandWait();
}

async function handleCommand(cmd) {
  if (typeof cmd?.tabId !== "number") return;
  if (cmd.action === "focusTab") {
    const tab = await chrome.tabs.update(cmd.tabId, { active: true }).catch(() => null);
    if (tab) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return;
  }
  chrome.tabs
    .sendMessage(cmd.tabId, { type: "media-command", action: cmd.action, position: cmd.position })
    .catch(() => {
      tabMedia.delete(cmd.tabId);
      pushMedia();
    });
}

/** One request that FLOAT answers when a button is pressed (or after 20 s). */
async function startCommandWait() {
  if (commandLoopRunning) return;
  commandLoopRunning = true;
  try {
    while (tabMedia.size > 0) {
      const cfg = await getConfig();
      if (!cfg.enabled || !cfg.token) break;
      const resp = await fetch(`http://127.0.0.1:${cfg.port}/api/commands/wait`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
      });
      if (!resp.ok) break;
      const data = await resp.json();
      if (Array.isArray(data.commands)) data.commands.forEach(handleCommand);
    }
  } catch {
    // FLOAT closed; the next media event or minute check reconnects.
  } finally {
    commandLoopRunning = false;
  }
}

function forgetTab(tabId) {
  if (tabMedia.delete(tabId)) pushMedia();
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "media-update" && sender.tab?.id != null) {
    if (msg.payload) {
      tabMedia.set(sender.tab.id, msg.payload);
      pushMedia();
    } else {
      forgetTab(sender.tab.id);
    }
  } else if (msg?.type === "pair-updated") {
    getConfig().then((cfg) => {
      if (cfg.enabled) return syncAll();
      // Turned off: take this browser's tabs and downloads out of the island.
      const last = { ...cfg, enabled: true };
      bridgePost("/api/media/sync", { sessions: [] }, last);
      bridgePost("/api/downloads/sync", { downloads: [] }, last);
    });
  }
});

chrome.tabs.onRemoved.addListener(forgetTab);

// --- Downloads ---

const fileName = (d) => (d.filename || d.url || "Download").split(/[\\/]/).pop() || "Download";

async function pushActiveDownloads() {
  clearTimeout(downloadTimer);
  downloadTimer = null;
  const items = await chrome.downloads.search({ state: "in_progress" });
  const now = Date.now();
  const downloads = items.map((d) => {
    const received = d.bytesReceived || 0;
    const total = Math.max(0, d.totalBytes);
    const prev = downloadSpeeds.get(d.id);
    let speedBps = prev?.speedBps ?? 0;
    if (d.paused) {
      speedBps = 0;
    } else if (prev && now - prev.at >= 500) {
      const current = Math.max(0, received - prev.bytes) / ((now - prev.at) / 1000);
      // Smoothed, so the time left doesn't jump about.
      speedBps = prev.speedBps ? prev.speedBps * 0.6 + current * 0.4 : current;
    }
    if (!prev || now - prev.at >= 500) downloadSpeeds.set(d.id, { bytes: received, at: now, speedBps });
    return {
      id: String(d.id),
      name: fileName(d),
      path: d.filename || "",
      received,
      total,
      speedBps: Math.round(speedBps),
      etaSec: speedBps > 0 && total > received ? Math.round((total - received) / speedBps) : null,
      state: d.paused ? "paused" : "in_progress",
    };
  });
  await bridgePost("/api/downloads/sync", { downloads });
  // Chrome sends no event for bytes received, so progress has to be read;
  // only while something is actually downloading.
  if (items.some((d) => !d.paused)) {
    clearTimeout(downloadTimer);
    downloadTimer = setTimeout(pushActiveDownloads, 1000);
  }
}

chrome.downloads.onCreated.addListener(pushActiveDownloads);
chrome.downloads.onChanged.addListener(async (delta) => {
  const state = delta.state?.current;
  if (state === "complete" || state === "interrupted") {
    downloadSpeeds.delete(delta.id);
    const [d] = await chrome.downloads.search({ id: delta.id });
    // Cancelling a download is not news to the person who did it.
    if (d && d.error !== "USER_CANCELED") {
      await bridgePost("/api/downloads/sync", {
        completed: {
          id: String(d.id),
          name: fileName(d),
          path: d.filename || "",
          received: d.bytesReceived || 0,
          total: Math.max(0, d.totalBytes),
          speedBps: 0,
          etaSec: null,
          state,
        },
      });
    }
  }
  pushActiveDownloads();
});
chrome.downloads.onErased.addListener((id) => {
  downloadSpeeds.delete(id);
  pushActiveDownloads();
});

// --- Staying linked ---

function syncAll() {
  return Promise.all([pushMedia(), pushActiveDownloads()]);
}

// Shows as "Connected" in FLOAT's Setup Guide, and picks up where it left off
// when FLOAT was restarted.
chrome.alarms.create("float-link", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(syncAll);
chrome.runtime.onStartup.addListener(syncAll);

// Tabs that were open before the extension was installed or updated have no
// (or an orphaned) content script yet.
chrome.runtime.onInstalled.addListener(async () => {
  const { matches, js } = chrome.runtime.getManifest().content_scripts[0];
  for (const tab of await chrome.tabs.query({ url: matches })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: js }).catch(() => {});
  }
});
