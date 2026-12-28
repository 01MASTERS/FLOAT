/* FLOAT Companion service worker (MV3).
 * Relays media tabs, Chrome downloads and unread Gmail to FLOAT on 127.0.0.1.
 * There is nothing to set up: FLOAT recognises this extension by its id, which
 * the browser puts on every request. The worker sleeps unless a media tab or a
 * download is active, plus one short check a minute. */

const FLOAT = "http://127.0.0.1:47823";
const tabMedia = new Map();
const downloadSpeeds = new Map();
let commandLoopRunning = false;
let downloadTimer = null;
let downloadCount = 0;

const isEnabled = async () => (await chrome.storage.local.get("enabled")).enabled !== false;

/** Tells this browser, or this profile of it, from another one that is linked too. */
const clientId = (async () => {
  const { client } = await chrome.storage.local.get("client");
  if (client) return client;
  const fresh = crypto.randomUUID();
  await chrome.storage.local.set({ client: fresh });
  return fresh;
})();

/** Send something to FLOAT; its answer, or null when FLOAT isn't running. */
async function bridgePost(path, body) {
  try {
    const resp = await fetch(FLOAT + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return resp.ok ? await resp.json() : null;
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
  if (!(await isEnabled())) return;
  await tabsReady;
  const sessions = [];
  const left = [];
  for (const [tabId, snap] of tabMedia) {
    if (snap.hasMedia) sessions.push({ ...snap, tabId });
    left.push(...(snap.left ?? []));
  }
  const resp = await bridgePost("/api/media/sync", { client: await clientId, sessions, left });
  if (Array.isArray(resp?.commands)) resp.commands.forEach(handleCommand);
  if (resp && sessions.length > 0) startCommandWait();
}

const DOWNLOAD_ACTIONS = {
  pauseDownload: (id) => chrome.downloads.pause(id),
  resumeDownload: (id) => chrome.downloads.resume(id),
  cancelDownload: (id) => chrome.downloads.cancel(id),
};

async function handleCommand(cmd) {
  if (typeof cmd?.target !== "number") return;
  if (DOWNLOAD_ACTIONS[cmd.action]) {
    // It may have finished meanwhile.
    await DOWNLOAD_ACTIONS[cmd.action](cmd.target).catch(() => {});
    pushActiveDownloads();
    return;
  }
  if (cmd.action === "focusTab") {
    const tab = await chrome.tabs.update(cmd.target, { active: true }).catch(() => null);
    if (tab) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return;
  }
  chrome.tabs
    .sendMessage(cmd.target, { type: "media-command", action: cmd.action, position: cmd.position })
    .catch(() => {
      tabMedia.delete(cmd.target);
      pushMedia();
    });
}

/** One request that FLOAT answers when a button is pressed (or after 20 s). */
async function startCommandWait() {
  if (commandLoopRunning) return;
  commandLoopRunning = true;
  try {
    while ((tabMedia.size > 0 || downloadCount > 0) && (await isEnabled())) {
      const data = await bridgePost("/api/commands/wait", { client: await clientId });
      if (!data) break; // FLOAT closed; the next media event or minute check reconnects.
      if (Array.isArray(data.commands)) data.commands.forEach(handleCommand);
    }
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
  } else if (msg?.type === "enabled-changed") {
    isEnabled().then(async (on) => {
      if (on) return syncAll();
      // Turned off: take what this browser showed out of the island.
      bridgePost("/api/media/sync", { client: await clientId, sessions: [] });
      bridgePost("/api/downloads/sync", { downloads: [] });
      bridgePost("/api/mail/sync", {});
    });
  }
});

chrome.tabs.onRemoved.addListener(forgetTab);

// --- Downloads ---

const fileName = (d) => (d.filename || d.url || "Download").split(/[\\/]/).pop() || "Download";

async function pushActiveDownloads() {
  clearTimeout(downloadTimer);
  downloadTimer = null;
  if (!(await isEnabled())) return;
  const items = await chrome.downloads.search({ state: "in_progress" });
  downloadCount = items.length;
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
  const resp = await bridgePost("/api/downloads/sync", { downloads });
  // Listen for Pause and Resume.
  if (resp && items.length > 0) startCommandWait();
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
    if (d && d.error !== "USER_CANCELED" && (await isEnabled())) {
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

// --- Gmail ---

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (text) =>
  text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
    dec || hex ? String.fromCodePoint(dec ? Number(dec) : parseInt(hex, 16)) : ENTITIES[name] ?? all
  );
const xmlTag = (xml, name) => unescapeXml(xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? "").trim();

/** Workers have no XML parser, and Gmail's feed is this simple. */
function parseMailFeed(xml) {
  return {
    signedIn: true,
    unreadCount: Number(xmlTag(xml, "fullcount")) || 0,
    messages: [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, entry]) => ({
      id: unescapeXml(entry.match(/<link[^>]*href="([^"]*)"/)?.[1] ?? "").match(/[?&]message_id=([0-9a-f]+)/i)?.[1] ?? "",
      from: xmlTag(entry, "name") || xmlTag(entry, "email"),
      subject: xmlTag(entry, "title") || "(no subject)",
      snippet: xmlTag(entry, "summary"),
      receivedMs: Date.parse(xmlTag(entry, "issued")) || Date.now(),
    })),
  };
}

/** Gmail's own list of unread mail, for whoever is signed in to this browser.
 *  shortcut: the first signed-in account only; read /u/1/ and on for more. */
async function pushMail() {
  if (!(await isEnabled()) || !navigator.onLine) return;
  const resp = await fetch("https://mail.google.com/mail/u/0/feed/atom", { cache: "no-store" }).catch(() => null);
  if (resp && !resp.ok && resp.status !== 401 && resp.status !== 403) return; // Google is busy: keep what FLOAT has.
  await bridgePost("/api/mail/sync", resp?.ok ? parseMailFeed(await resp.text()) : { signedIn: false });
}

// --- Staying linked ---

async function syncAll() {
  // Gmail is only asked when FLOAT is there to show it.
  if (!(await isEnabled()) || !(await bridgePost("/api/ping", {}))) return;
  await Promise.all([pushMedia(), pushActiveDownloads(), pushMail()]);
}

// Shows as "Connected" in FLOAT's Setup Guide, and picks up where it left off
// when FLOAT was restarted.
chrome.alarms.create("float-link", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(syncAll);
chrome.runtime.onStartup.addListener(syncAll);

// Tabs that were open before the extension was installed or updated have no
// (or an orphaned) content script yet.
chrome.runtime.onInstalled.addListener(async () => {
  for (const { matches, js, world } of chrome.runtime.getManifest().content_scripts) {
    for (const tab of await chrome.tabs.query({ url: matches })) {
      chrome.scripting.executeScript({ target: { tabId: tab.id }, files: js, world }).catch(() => {});
    }
  }
  syncAll();
});
