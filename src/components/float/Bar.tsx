import React from "react";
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
  onPointerDown?: () => void;
  icon: React.ReactNode;
  children?: React.ReactNode;
}> = ({ className, label, caption, value, shown, fill = value, onChange, onPointerDown, icon, children }) => (
  <div className={`cc-bar ${className}`} style={{ "--cc-fill": `${fill}%` } as React.CSSProperties} data-no-drag="true">
    <input type="range" min={0} max={100} value={value} onPointerDown={onPointerDown} onChange={(e) => onChange(Number(e.target.value))} onClick={(e) => e.stopPropagation()} aria-label={label} />
    {icon}
    <span className="cc-bar-text">
      <span className="cc-connection-label">{label}</span>
      {caption && <span className="cc-connection-caption">{caption}</span>}
    </span>
    <span className="cc-bar-value">{shown ?? value}</span>
    {children}
  </div>
);
