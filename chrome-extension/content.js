/* Lightweight, event-driven media detector for FLOAT Companion (MV3).
 * Listens to the page's own media and navigation events; it only ticks while
 * a video or audio element is playing. */
(() => {
  // Set by a script this page already has, unless its extension was reloaded.
  if (window.__floatCompanionAlive?.()) return;
  const alive = () => Boolean(chrome.runtime?.id);
  window.__floatCompanionAlive = alive;

  const host = location.hostname;
  const platform = host.includes("youtube.com")
    ? "youtube"
    : host.includes("instagram.com")
    ? "instagram"
    : host.includes("twitch.tv")
    ? "twitch"
    : host.includes("spotify.com")
    ? "spotify"
    : "web";

  let lastSignature = "";
  let playTickTimer = null;
  let trackedEl = null;

  // What has been heard. Feeds are full of videos that only preload or play
  // muted by themselves; those aren't something you are watching.
  const heard = new WeakSet();
  const isPlaying = (el) => !el.paused && !el.ended && el.readyState >= 2;

  function findPrimaryMedia() {
    const els = Array.from(document.querySelectorAll("video, audio"));
    for (const el of els) if (isPlaying(el) && !el.muted && el.volume > 0) heard.add(el);
    const byArea = (a, b) => areaOf(b) - areaOf(a);
    const known = els.filter((el) => heard.has(el));
    const playing = known.filter(isPlaying).sort(byArea)[0];
    if (playing) return playing;
    // Paused: still yours to resume, unless the page has put the video away.
    return known.filter((el) => el.readyState >= 1 && (el instanceof HTMLAudioElement || areaOf(el) > 0)).sort(byArea)[0] || null;
  }

  function areaOf(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r.width * r.height : 0;
  }

  function extractYouTubeInfo(el) {
    const ms = navigator.mediaSession?.metadata;
    const urlParams = new URLSearchParams(location.search);
    const vid = urlParams.get("v");
    const isShort = location.pathname.startsWith("/shorts/");
    const title =
      ms?.title ||
      document.querySelector("h1.ytd-watch-metadata yt-formatted-string")?.textContent?.trim() ||
      document.title.replace(/\s*-\s*YouTube$/, "").trim();
    const artist =
      ms?.artist ||
      document.querySelector("#channel-name a")?.textContent?.trim() ||
      "YouTube";
    // The player marks its clock as live; the badge itself is in every video,
    // hidden, and is "disabled" exactly when you are at the live edge.
    const isLive = Boolean(document.querySelector(".ytp-time-display.ytp-live")) || el.duration === Infinity;
    let thumbnailUrl =
      ms?.artwork?.[ms.artwork.length - 1]?.src ||
      (vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : undefined);
    if (isShort && !thumbnailUrl) {
      thumbnailUrl = document.querySelector("meta[property='og:image']")?.content;
    }
    return { title, artist, isLive, thumbnailUrl };
  }

  function extractInstagramInfo(el) {
    const article = el.closest("article") || el.closest("main") || document;
    const ms = navigator.mediaSession?.metadata;
    const author =
      ms?.artist ||
      article.querySelector("header a")?.textContent?.trim() ||
      "Instagram";
    const isLive = /\/live(\/|$)/.test(location.pathname) || el.duration === Infinity;
    const caption =
      ms?.title ||
      article.querySelector("h1")?.textContent?.trim() ||
      document.title.replace(/\s*•\s*Instagram.*$/i, "").trim();
    const thumbnailUrl =
      el.poster ||
      ms?.artwork?.[0]?.src ||
      document.querySelector("meta[property='og:image']")?.content ||
      undefined;
    return {
      title: caption ? caption.slice(0, 120) : isLive ? `${author} Live` : "Instagram Video",
      artist: author,
      isLive,
      thumbnailUrl,
    };
  }

  function extractGenericInfo(el) {
    const ms = navigator.mediaSession?.metadata;
    const isLive =
      el.duration === Infinity ||
      (platform === "twitch" && Boolean(document.querySelector(".live-indicator-container, [data-a-target='player-overlay-live-indicator']")));
    const title = ms?.title || document.title.trim() || platform;
    const artist = ms?.artist || (platform === "twitch" ? "Twitch" : host.replace(/^www\./, ""));
    const thumbnailUrl =
      ms?.artwork?.[ms.artwork.length - 1]?.src ||
      el.poster ||
      document.querySelector("meta[property='og:image']")?.content ||
      undefined;
    return { title, artist, isLive, thumbnailUrl };
  }

  // YouTube's timeline ends an hour after the live moment. Its badge tells when
  // playback is live; from there the edge moves on with the clock.
  let youTubeEdge = null;
  function liveEdgeOf(el) {
    if (platform !== "youtube") return el.seekable.length > 0 ? el.seekable.end(el.seekable.length - 1) : undefined;
    const badge = document.querySelector(".ytp-live-badge");
    if (badge?.disabled || youTubeEdge?.page !== location.href) {
      youTubeEdge = { page: location.href, position: el.currentTime, at: Date.now() };
    }
    return Math.max(el.currentTime, youTubeEdge.position + (Date.now() - youTubeEdge.at) / 1000);
  }

  function readSnapshot() {
    const el = findPrimaryMedia();
    if (!el) return null;
    trackedEl = el;
    const info =
      platform === "youtube"
        ? extractYouTubeInfo(el)
        : platform === "instagram"
        ? extractInstagramInfo(el)
        : extractGenericInfo(el);

    const hasFiniteDur = !info.isLive && Number.isFinite(el.duration) && el.duration > 0;
    const dvrMax = info.isLive ? liveEdgeOf(el) : undefined;
    const dvrPos = dvrMax !== undefined ? el.currentTime : undefined;

    return {
      hasMedia: Boolean(info.title),
      isPlaying: !el.paused && !el.ended,
      isMuted: Boolean(el.muted || el.volume === 0),
      isLive: Boolean(info.isLive),
      title: info.title || "",
      artist: info.artist || "",
      platform,
      source: platform === "youtube" ? "YouTube" : platform === "instagram" ? "Instagram" : platform === "twitch" ? "Twitch" : platform === "spotify" ? "Spotify Web" : "Chrome",
      thumbnailUrl: info.thumbnailUrl || null,
      pageUrl: location.href,
      position: hasFiniteDur ? el.currentTime : dvrPos ?? null,
      duration: hasFiniteDur ? el.duration : 0,
      liveEdge: dvrMax ?? null,
      canSeek: hasFiniteDur || Boolean(dvrMax && dvrMax > 0),
      canMute: true,
      canPlayPause: true,
      canGoNext: platform === "youtube" || platform === "spotify" || Boolean(document.querySelector(".ytp-next-button")),
      canGoPrev: platform === "youtube" || platform === "spotify" || Boolean(document.querySelector(".ytp-prev-button")),
    };
  }

  function syncPlayTimer(isPlaying) {
    if (isPlaying && !playTickTimer) {
      playTickTimer = setInterval(() => emitSnapshot(false), 1500);
    } else if (!isPlaying && playTickTimer) {
      clearInterval(playTickTimer);
      playTickTimer = null;
    }
  }

  const send = (payload) => {
    // After an extension update this copy can't reach it any more.
    if (alive()) chrome.runtime.sendMessage({ type: "media-update", payload }).catch(() => {});
    else syncPlayTimer(false);
  };

  function emitSnapshot(force = false) {
    const snap = readSnapshot();
    if (!snap) {
      syncPlayTimer(false);
      if (lastSignature !== "none") {
        lastSignature = "none";
        send(null);
      }
      return;
    }
    syncPlayTimer(snap.isPlaying);
    const sig = JSON.stringify([
      snap.isPlaying,
      snap.isMuted,
      snap.isLive,
      snap.title,
      snap.artist,
      snap.thumbnailUrl,
      Math.floor((snap.position ?? 0)),
      Math.floor(snap.duration ?? 0),
    ]);
    if (!force && sig === lastSignature) return;
    lastSignature = sig;
    send(snap);
  }

  function attachEvents() {
    for (const evt of ["play", "playing", "pause", "emptied", "ended", "volumechange", "seeked", "loadedmetadata", "durationchange"]) {
      document.addEventListener(evt, () => emitSnapshot(true), true);
    }
    // YouTube and Instagram change pages without loading one.
    document.addEventListener("yt-navigate-finish", () => emitSnapshot(true));
    window.navigation?.addEventListener("navigatesuccess", () => emitSnapshot(true));
    // Leaving the page ends its media; the Back button can bring it back.
    window.addEventListener("pagehide", () => {
      syncPlayTimer(false);
      lastSignature = "none";
      send(null);
    });
    window.addEventListener("pageshow", (e) => e.persisted && emitSnapshot(true));
  }

  /** The button, if the page shows it and it does something. */
  const usable = (selector) => {
    const btn = document.querySelector(selector);
    return btn && btn.offsetParent !== null && !btn.disabled && btn.getAttribute("aria-disabled") !== "true" ? btn : null;
  };

  /** YouTube's "go live" button, on a stream that isn't at the live edge. */
  const usableLiveBadge = () => document.querySelector(".ytp-time-display.ytp-live .ytp-live-badge:not(:disabled)");

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "report") return sendResponse(readSnapshot());
    if (msg?.type !== "media-command") return;
    const el = findPrimaryMedia() || trackedEl;
    if (!el) return sendResponse({ ok: false });

    switch (msg.action) {
      case "playPause":
        if (el.paused) el.play().catch(() => {});
        else el.pause();
        break;
      case "toggleMute":
        el.muted = !el.muted;
        break;
      case "seek":
        if (typeof msg.position === "number" && Number.isFinite(msg.position)) {
          const live = usableLiveBadge();
          // Its own button lands exactly on the live moment.
          if (live && msg.position >= liveEdgeOf(el) - 3) live.click();
          else el.currentTime = Math.max(0, msg.position);
        }
        break;
      case "next": {
        const btn = usable(".ytp-next-button") || usable('[data-testid="control-button-skip-forward"]');
        if (btn) btn.click();
        break;
      }
      case "prev": {
        // YouTube only shows Previous inside a playlist; otherwise start over.
        const btn = usable(".ytp-prev-button") || usable('[data-testid="control-button-skip-back"]');
        if (btn) btn.click();
        else el.currentTime = 0;
        break;
      }
      default:
        break;
    }
    setTimeout(() => emitSnapshot(true), 80);
    sendResponse({ ok: true });
  });

  attachEvents();
  emitSnapshot(true);
})();
