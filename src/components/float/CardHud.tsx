import React, { useRef } from "react";
import { BellRing, Bus, Cake, CloudOff, Coffee, Laptop, Plane, RadioTower, TrainFront, Trophy, Usb, Video, Wifi, WifiOff } from "lucide-react";
import { CardActivity, CardIconId } from "../../activities/types";
import { AgentIcon } from "./AgentMark";
import { AppIcon } from "./AppIcon";
import "./CardHud.css";

const ICONS: Record<Exclude<CardIconId, "claude">, [React.ComponentType<{ className?: string; strokeWidth?: number }>, string]> = {
  wifi: [Wifi, "blue"],
  offline: [WifiOff, "gray"],
  noInternet: [CloudOff, "orange"],
  hotspot: [RadioTower, "green"],
  airplane: [Plane, "orange"],
  awake: [Coffee, "orange"],
  usb: [Usb, "blue"],
  device: [Laptop, "green"],
  reminder: [BellRing, "blue"],
  train: [TrainFront, "blue"],
  flight: [Plane, "blue"],
  bus: [Bus, "blue"],
  birthday: [Cake, "orange"],
  score: [Trophy, "gold"],
  video: [Video, "red"],
};

export const CardIcon: React.FC<{ icon: CardIconId }> = ({ icon }) => {
  if (icon === "claude") return <span className="card-icon agent-claude"><AgentIcon agent="claude" size={16} /></span>;
  const [Icon, tone] = ICONS[icon];
  return (
    <span className={`card-icon ${tone}`}>
      <Icon className="status-hud-icon" strokeWidth={2.2} />
    </span>
  );
};

/** Pressed this far, a picture is being dragged out rather than clicked. */
const DRAG_PX = 6;

const Picture: React.FC<{ src: string; onDragOut?: () => void }> = ({ src, onDragOut }) => {
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <img
      className="card-picture"
      src={src}
      alt=""
      draggable={false}
      data-no-drag="true"
      title={onDragOut ? "Drag it into any app" : undefined}
      onPointerDown={(e) => {
        start.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!start.current || Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) < DRAG_PX) return;
        start.current = null;
        onDragOut?.();
      }}
      onPointerUp={() => (start.current = null)}
    />
  );
};

/** A card that pops up under the pointer mustn't take a click meant for what was there. */
const ARMED_MS = 500;

/** A popup with something to press. */
export const CardHud: React.FC<{ card: CardActivity; onDone: () => void }> = ({ card, onDone }) => {
  const shownAt = useRef(Date.now());
  return (
    <div className="status-hud card-hud">
      {card.picture ? (
        <Picture src={card.picture} onDragOut={card.onDragOut} />
      ) : card.app ? (
        <AppIcon appId={card.app.appId} appName={card.app.appName} iconUrl={card.app.iconUrl} size={28} />
      ) : (
        card.icon && <CardIcon icon={card.icon} />
      )}
      <div className="status-hud-text-col status-hud-grow">
        <span className="status-hud-label card-line">{card.title}</span>
        {card.sub && <span className="status-hud-sublabel card-line" title={card.sub}>{card.sub}</span>}
      </div>
      {card.actions?.map(({ label, primary, run }) => (
        <button
          key={label}
          type="button"
          className={`status-hud-btn ${primary ? "primary" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            if (Date.now() - shownAt.current < ARMED_MS) return;
            onDone();
            run();
          }}
          data-no-drag="true"
        >
          {label}
        </button>
      ))}
    </div>
  );
};
