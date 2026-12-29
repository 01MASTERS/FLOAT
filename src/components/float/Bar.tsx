import React, { useState } from "react";
import "./ControlCenter.css";

/** The whole bar is the slider, as on a phone. */
export const Bar: React.FC<{
  className: string;
  label: string;
  caption?: string;
  value: number;
  shown?: string;
  /** How full it looks, when that isn't its value (muted). */
  fill?: number;
  onChange: (value: number) => void;
  /** From the first real move until it is let go; a mere click isn't one. */
  onDrag?: (dragging: boolean) => void;
  icon: React.ReactNode;
  children?: React.ReactNode;
}> = ({ className, label, caption, value, shown, fill = value, onChange, onDrag, icon, children }) => {
  const [dragging, setDragging] = useState(false);
  const press = ({ clientX }: React.PointerEvent) => {
    let moved = false;
    const drag = (on: boolean) => {
      moved = on;
      setDragging(on);
      onDrag?.(on);
    };
    const move = (e: PointerEvent) => !moved && Math.abs(e.clientX - clientX) > 3 && drag(true);
    // On the window: a drag usually ends off the slider.
    const ends = ["pointerup", "pointercancel", "blur"];
    const end = () => {
      window.removeEventListener("pointermove", move);
      ends.forEach((type) => window.removeEventListener(type, end));
      if (moved) drag(false);
    };
    window.addEventListener("pointermove", move);
    ends.forEach((type) => window.addEventListener(type, end));
  };
  return (
    <div className={`cc-bar ${className} ${dragging ? "dragging" : ""}`} style={{ "--cc-fill": `${fill}%` } as React.CSSProperties} data-no-drag="true">
      <input type="range" min={0} max={100} value={value} onPointerDown={press} onChange={(e) => onChange(Number(e.target.value))} onClick={(e) => e.stopPropagation()} aria-label={label} />
      {icon}
      <span className="cc-bar-text">
        <span className="cc-connection-label">{label}</span>
        {caption && <span className="cc-connection-caption">{caption}</span>}
      </span>
      <span className="cc-bar-value">{shown ?? value}</span>
      {children}
    </div>
  );
};
