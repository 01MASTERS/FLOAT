import type { MediaSession } from "../platform/media";

/** What a session is, as far as it can be told. */
export type MediaKind = "music" | "live" | "video" | "short";

/** What the island shows: everything with sound that you opened, all but
 *  short clips, or only music and the players on this PC. */
export type MediaScope = "all" | "long" | "music";

/** Sites that are for listening. */
const MUSIC_SITES = ["music.youtube.com", "spotify.com", "soundcloud.com", "music.apple.com", "music.amazon", "jiosaavn.com", "gaana.com", "deezer.com", "tidal.com", "bandcamp.com", "pandora.com", "audiomack.com", "mixcloud.com"];
/** Endless feeds: a clip there plays because it scrolled by. */
const FEEDS = ["instagram.com", "tiktok.com", "x.com", "twitter.com", "facebook.com", "threads.net", "threads.com", "reddit.com", "snapchat.com", "pinterest.", "linkedin.com", "9gag.com", "tumblr.com", "bsky.app", "sharechat.com", "mojapp.in", "web.whatsapp.com", "web.telegram.org"];
/** The same feeds and chats as apps on this PC. */
const FEED_APPS = /instagram|tiktok|facebook|whatsapp|telegram|snapchat|twitter|threads/i;
const BROWSERS = /chrome|msedge|brave|vivaldi|opera|firefox|308046b0af4a39cb/i;

/** In a feed, anything under this is a clip rather than something you sat down for. */
const FEED_LONG_S = 10 * 60;
const CLIP_S = 60;
/** A web video paused this long was left, not put on hold. Music waits for you. */
const LEFT_MS = 10 * 60_000;

function siteOf(s: MediaSession): { host: string; path: string } {
  try {
    const url = new URL(s.pageUrl ?? "");
    return { host: url.hostname, path: url.pathname };
  } catch {
    // Without the extension a page that says nothing of itself is known to
    // Windows by its address, where the artist would be.
    return { host: /^[\w-]+(\.[\w-]+)+$/.test(s.artist ?? "") ? s.artist!.toLowerCase() : "", path: "" };
  }
}

const on = (host: string, sites: string[]) => sites.some((site) => host === site || host.endsWith(`.${site}`) || (site.endsWith(".") && host.includes(site)) || (site === "music.amazon" && host.startsWith(site)));

export function mediaKind(s: MediaSession): MediaKind {
  if (s.isLive) return "live";
  const length = s.duration ?? 0;
  if (s.origin !== "extension" && !BROWSERS.test(s.source ?? "")) return FEED_APPS.test(s.source ?? "") && length < FEED_LONG_S ? "short" : "music";
  const { host, path } = siteOf(s);
  if (on(host, MUSIC_SITES)) return "music";
  if (/^\/(shorts|reels?|stories|clips?)(\/|$)/.test(path) || /\/(reel|clip)\//.test(path)) return "short";
  // All there is to tell a YouTube Short by without the extension.
  if (/#shorts?\b/i.test(s.title ?? "") && length < FEED_LONG_S) return "short";
  if (on(host, FEEDS)) return length < FEED_LONG_S ? "short" : "video";
  // A page you opened to watch is one, however long it runs; elsewhere a few seconds are an effect or an ad.
  if (host.endsWith("youtube.com")) return "video";
  return length > 0 && length < CLIP_S ? "short" : "video";
}

const SHOWS: Record<MediaScope, MediaKind[]> = {
  all: ["music", "live", "video", "short"],
  long: ["music", "live", "video"],
  music: ["music"],
};

/** Whether the island and the panel show it. `playedAt`: when it was last seen playing. */
export function showsMedia(s: MediaSession, scope: MediaScope, playedAt: number | undefined, now: number): boolean {
  const kind = mediaKind(s);
  if (!SHOWS[scope].includes(kind)) return false;
  return s.isPlaying || kind === "music" || playedAt === undefined || now - playedAt < LEFT_MS;
}
