// Run with: node --test scripts/media-kind.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { mediaKind, showsMedia } from "../src/services/mediaKind.ts";

const tab = (pageUrl, o = {}) => ({ origin: "extension", pageUrl, isPlaying: true, duration: 300, ...o });
const player = (source, o = {}) => ({ origin: "gsmtc", source, isPlaying: true, duration: 300, ...o });
const all = (kind, sessions) => sessions.forEach((s) => assert.equal(mediaKind(s), kind, JSON.stringify(s)));

test("tabs, as the extension reports them", () => {
  all("video", [
    tab("https://www.youtube.com/watch?v=a", { duration: 20 }),
    tab("https://www.instagram.com/p/x/", { duration: 1500 }),
    tab("https://www.twitch.tv/videos/1", { duration: 9000 }),
    tab("https://www.netflix.com/watch/1", { duration: 5000 }),
  ]);
  all("live", [
    tab("https://www.youtube.com/watch?v=a", { isLive: true, duration: 0 }),
    tab("https://www.instagram.com/a/live/", { isLive: true }),
    tab("https://www.twitch.tv/x", { isLive: true }),
  ]);
  all("short", [
    tab("https://www.youtube.com/shorts/abc", { duration: 40 }),
    tab("https://www.instagram.com/reel/x/", { duration: 900 }),
    tab("https://www.instagram.com/"),
    tab("https://www.twitch.tv/x/clip/y", { duration: 30 }),
  ]);
  all("music", [tab("https://open.spotify.com/track/1"), tab("https://music.youtube.com/watch?v=1"), tab("https://soundcloud.com/a/b")]);
});

test("players and browsers without the extension, as Windows reports them", () => {
  all("music", [player("Spotify.exe"), player("vlc.exe", { duration: 0 })]);
  all("video", [
    player("Chrome", { artist: "x.com", duration: 1200 }),
    player("MSEdge", { artist: "www.hotstar.com", duration: 7200 }),
    player("Chrome", { artist: "notx.com", duration: 100 }),
    player("Chrome", { title: "My shorts collection", duration: 178 }),
  ]);
  all("short", [
    player("Chrome.UserData.Profile1", { artist: "x.com", duration: 45 }),
    player("Chrome", { artist: "www.tiktok.com" }),
    player("Chrome", { artist: "ding.example", duration: 8 }),
    player("Chrome", { title: "Best game #edit #shorts #foryou", duration: 178 }),
  ]);
});

test("what you chose to see, and how long a paused one stays", () => {
  const now = 1e12;
  const video = tab("https://www.youtube.com/watch?v=a");
  const reel = tab("https://www.instagram.com/reel/x/");
  const song = tab("https://open.spotify.com/t", { isPlaying: false });
  assert.deepEqual([showsMedia(reel, "all", now, now), showsMedia(reel, "long", now, now), showsMedia(video, "music", now, now), showsMedia(song, "music", now, now)], [true, false, false, true]);
  const paused = { ...video, isPlaying: false };
  assert.equal(showsMedia(paused, "long", now - 60_000, now), true);
  assert.equal(showsMedia(paused, "long", now - 601_000, now), false);
  assert.equal(showsMedia(video, "long", now - 601_000, now), true, "still playing");
  assert.equal(showsMedia(song, "long", now - 9e6, now), true, "music stays");
});
