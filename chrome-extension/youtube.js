/* Runs as part of YouTube's page, where its player can be asked: the page
 * itself only shows whether a video is live once it has started, and a badge
 * from the last video can still be around. content.js asks with an event and
 * reads the answer from an attribute; both happen before the event returns. */
document.addEventListener("float-player-ask", () => {
  let answer = null;
  try {
    const player = document.getElementById(location.pathname.startsWith("/shorts/") ? "shorts-player" : "movie_player");
    const video = player.getVideoData();
    const progress = player.getProgressState();
    if (video.video_id) {
      answer = {
        id: video.video_id,
        title: video.title || "",
        author: video.author || "",
        live: Boolean(video.isLive),
        // Some streams can't be wound back.
        fixed: Boolean(video.isLive) && video.allowLiveDvr === false,
        behind: progress.isAtLiveHead ? 0 : Math.max(0, progress.seekableEnd - progress.current) || 0,
      };
    }
  } catch {
    // Not a page with a player, or YouTube changed it: content.js looks at the page then.
  }
  document.documentElement.dataset.floatPlayer = JSON.stringify(answer);
});
