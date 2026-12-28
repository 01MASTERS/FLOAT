import React from "react";
import { motion } from "framer-motion";
import { Activity } from "../../activities/types";
import { useAlbumArt } from "./useAlbumArt";
import { OriginIcon } from "./AppIcon";
import { AudioBars } from "./AudioBars";
import { TimerIcon } from "./Timer";
import { FILE_OP_ICONS } from "./StatusHud";
import { AgentIcon, agentOf } from "./AgentMark";
import { ArrowDownToLine, CalendarClock, Trophy } from "lucide-react";
import { TRAVEL_ICONS } from "./Meeting";
import { CardIcon } from "./CardHud";
import "./SplitBubble.css";

interface SplitBubbleProps {
  activity: Activity;
  size: number;
  gap: number;
  /** Hanging from the top edge (square top) rather than floating (round). */
  docked: boolean;
  onClick: () => void;
}

/** Minimal view of the secondary activity, detached beside the pill. */
export const SplitBubble: React.FC<SplitBubbleProps> = ({ activity, size, gap, docked, onClick }) => {
  return (
    <motion.button
      type="button"
      className="split-bubble"
      style={{ width: size, height: size, left: `calc(100% + ${gap}px)`, borderRadius: docked ? `0 0 ${size / 2}px ${size / 2}px` : "50%" }}
      initial={{ x: -(size + gap), scale: 0.4, opacity: 0, originY: 0 }}
      animate={{ x: 0, scale: 1, opacity: 1 }}
      exit={{ x: -(size + gap), scale: 0.4, opacity: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 30, mass: 0.8 }}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      data-no-drag="true"
      aria-label={activity.kind === "media" ? "Open media" : "Open activity"}
    >
      {activity.kind === "media" ? (
        <MediaMinimal activity={activity} />
      ) : activity.kind === "timer" ? (
        <TimerIcon />
      ) : activity.kind === "meeting" ? (
        <MeetingIcon by={activity.by} />
      ) : activity.kind === "recording" ? (
        <span className="recording-dot" />
      ) : activity.kind === "score" ? (
        <Trophy size={16} strokeWidth={2.2} color="#ffd60a" />
      ) : activity.kind === "card" && activity.icon ? (
        <CardIcon icon={activity.icon} />
      ) : activity.kind === "chromeDownload" || activity.kind === "antigravityTask" || activity.kind === "fileOp" ? (
        <WorkIcon work={activity} />
      ) : (
        <span className="split-bubble-dot" />
      )}
    </motion.button>
  );
};

const MeetingIcon: React.FC<{ by?: keyof typeof TRAVEL_ICONS }> = ({ by }) => {
  const Icon = by ? TRAVEL_ICONS[by] : CalendarClock;
  return <Icon size={16} strokeWidth={2.2} color={by ? "var(--tint)" : "var(--red)"} />;
};

/** A download or task in progress, as small as it gets. */
export type Work = Extract<Activity, { kind: "chromeDownload" | "antigravityTask" | "fileOp" }>;
export const WorkIcon: React.FC<{ work: Work }> = ({ work }) => {
  if (work.kind === "antigravityTask") return <AgentIcon agent={agentOf(work.taskId)} size={18} />;
  const Icon = work.kind === "fileOp" ? FILE_OP_ICONS[work.op.kind] : ArrowDownToLine;
  return (
    <OriginIcon app={work.kind === "fileOp" ? work.op.app : work.app} size={20}>
      <Icon size={16} strokeWidth={2.2} color="var(--tint)" />
    </OriginIcon>
  );
};

const MediaMinimal: React.FC<{ activity: Extract<Activity, { kind: "media" }> }> = ({ activity }) => {
  const art = useAlbumArt(activity.session);
  const playing = activity.session.isPlaying;
  return (
    <>
      {art && <img className="split-bubble-art" src={art} alt="" draggable={false} />}
      <AudioBars className={`split-bubble-eq ${art ? "over-art" : ""}`} barClass="split-bubble-bar" count={4} playing={playing} />
    </>
  );
};

export default SplitBubble;
