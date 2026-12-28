import React, { useEffect, useState } from "react";
import { formatTimer } from "../../activities/timerStore";
import { Recording } from "../../platform";
import "./RecordingHud.css";

export const RECORDER = { snip: "Snipping Tool", obs: "OBS" } as const;

/** "0:12", ticking. */
export const RecordingTime: React.FC<{ recording: Recording }> = ({ recording: { since, paused } }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (paused) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [since, paused]);
  return <span className="recording-time">{formatTimer(Math.max(0, now - since))}</span>;
};

/** Snipping Tool or OBS records the screen: how long, and the way to end it. */
export const RecordingHud: React.FC<{ recording: Recording; onStop: () => Promise<void> }> = ({ recording, onStop }) => {
  const [stopping, setStopping] = useState(false);
  return (
    <div className={`status-hud recording-hud ${recording.paused ? "paused" : ""}`} title={`${RECORDER[recording.by]} is recording`}>
      <span className="recording-dot" />
      <span className="status-hud-label">{stopping ? "Saving…" : recording.paused ? "Paused" : "Recording"}</span>
      <RecordingTime recording={recording} />
      <button
        type="button"
        className="recording-stop"
        disabled={stopping}
        onClick={(e) => {
          e.stopPropagation();
          setStopping(true);
          onStop().finally(() => setStopping(false));
        }}
        data-no-drag="true"
        aria-label="Stop recording"
      >
        <span className="recording-square" />
        Stop
      </button>
    </div>
  );
};
