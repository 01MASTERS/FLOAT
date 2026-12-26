import React, { useEffect, useState } from "react";
import { ArrowDownCircle } from "lucide-react";
import type { IdleClock } from "../../services/settings";
import { timeText, useClock } from "./clock";
import { LittleTree } from "./Winter";

interface IdleNotchProps {
  isPreview: boolean;
  hasUnread: boolean;
  clock?: IdleClock;
  newVersion?: string | null;
  christmas?: boolean;
}

// Time and date take turns this often when both are shown.
const TURN_MS = 4000;

const dateText = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

/** The notch with nothing live: blank at rest (or the time, if chosen), time and date on hover. */
export const IdleNotch: React.FC<IdleNotchProps> = ({ isPreview, hasUnread, clock = "off", newVersion = null, christmas = false }) => {
  const [showDate, setShowDate] = useState(false);
  const resting = !isPreview && clock !== "off";
  const { now, seconds } = useClock(isPreview || resting);
  const alternate = resting && clock === "timeDate";

  useEffect(() => {
    if (!alternate) return;
    const timer = setInterval(() => setShowDate((d) => !d), TURN_MS);
    return () => {
      clearInterval(timer);
      setShowDate(false);
    };
  }, [alternate]);

  const update = newVersion && (
    <ArrowDownCircle className="idle-notch-update" size={14} strokeWidth={2.4} role="img" aria-label={`FLOAT ${newVersion} is available`} />
  );

  if (!isPreview) {
    return (
      <>
        {resting && (
          <span className="idle-clock" aria-label={`${timeText(now)}, ${dateText(now)}`}>
            <span className={`idle-clock-text ${showDate ? "" : "on"}`}>{timeText(now, seconds)}</span>
            {clock === "timeDate" && <span className={`idle-clock-text ${showDate ? "on" : ""}`}>{dateText(now)}</span>}
          </span>
        )}
        {update}
        {hasUnread && <span className="idle-notch-unread" aria-label="Unread notifications" />}
        {christmas && (
          <span className="idle-notch-tree">
            <LittleTree height={25} />
          </span>
        )}
      </>
    );
  }

  return (
    <div className="idle-notch-preview">
      <span className="idle-notch-time">
        {timeText(now, seconds)}
      </span>
      <span className="idle-notch-date">
        {dateText(now)}
        {update}
        {hasUnread && <span className="idle-notch-unread inline" aria-label="Unread notifications" />}
      </span>
    </div>
  );
};

export default IdleNotch;
