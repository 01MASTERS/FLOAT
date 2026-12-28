import React from "react";
import { Hammer } from "lucide-react";
import { AppIcon } from "./AppIcon";
import "./AgentMark.css";

export type AgentId = "claude" | "antigravity" | "build";

/** Who is doing the work; anything else comes from your own scripts. */
export const agentOf = (taskId: string): AgentId =>
  taskId.startsWith("claude:") ? "claude" : taskId.startsWith("agy:") ? "antigravity" : "build";

export const AGENT_NAME: Record<AgentId, string> = { claude: "Claude", antigravity: "Antigravity", build: "Build" };

const RAYS = Array.from({ length: 12 }, (_, i) => i * 30);

/** The agent's mark, in its own colour (.agent-* sets --agent). */
export const AgentIcon: React.FC<{ agent: AgentId; size?: number }> = ({ agent, size = 16 }) =>
  agent === "antigravity" ? (
    // The installed app's own icon; the drawn one only until it's there.
    <AppIcon appId="Google.AntigravityIDE" size={Math.round(size * 1.15)} fallback={<DrawnIcon agent={agent} size={size} />} />
  ) : (
    <DrawnIcon agent={agent} size={size} />
  );

const DrawnIcon: React.FC<{ agent: AgentId; size: number }> = ({ agent, size }) => {
  if (agent === "build") return <Hammer className="agent-icon agent-build" size={size} strokeWidth={2.2} aria-hidden="true" />;
  return (
    <svg className={`agent-icon agent-${agent}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {agent === "claude" ? (
        // A hand-drawn sunburst: rays of uneven length.
        <g stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
          {RAYS.map((deg, i) => (
            <path key={deg} d={`M12 9.4V${[2, 3.4, 2.6][i % 3]}`} transform={`rotate(${deg + (i % 2) * 4} 12 12)`} />
          ))}
        </g>
      ) : (
        <path d="M3.5 20.5C7 18.5 8 4 12 4s5 14.5 8.5 16.5" fill="none" stroke="url(#agy-hue)" strokeWidth="3.8" strokeLinecap="round" />
      )}
      {agent === "antigravity" && <AgyHue />}
    </svg>
  );
};

const AgyHue: React.FC = () => (
  <defs>
    <linearGradient id="agy-hue" gradientUnits="userSpaceOnUse" x1="2" y1="0" x2="22" y2="0">
      <stop offset="0" stopColor="#4c8dff" />
      <stop offset="0.5" stopColor="#8f7bff" />
      <stop offset="1" stopColor="#ff8a65" />
    </linearGradient>
  </defs>
);

export type PetMood = "working" | "done" | "failed" | "idle" | "sleep" | "dance" | "party";

/**
 * The agent's pixel pet. It scuttles (Claude's) or hovers (Antigravity's)
 * while it works, hops when it's done and lies flat when it failed. `lively`
 * keeps it moving; otherwise it settles after a few seconds, because an
 * animation that runs for a whole task costs CPU. Remount it to wake it.
 */
export const AgentPet: React.FC<{ agent: AgentId; mood?: PetMood; height?: number; lively?: boolean }> = ({
  agent,
  mood = "working",
  height = 20,
  lively = false,
}) => {
  if (agent === "build") return <AgentIcon agent="build" size={height * 0.8} />;
  const eyes = (xs: [number, number], y: number) => (
    <g className="pet-eyes" fill="#17120f">
      {xs.map((x) => (mood === "failed" || mood === "sleep" ? <rect key={x} x={x - 0.5} y={y + 1} width="2" height="0.7" /> : <rect key={x} x={x} y={y} width="1" height="2" />))}
    </g>
  );
  return (
    <svg
      className={`agent-pet agent-${agent} ${mood} ${lively ? "lively" : ""}`}
      width={(height * 16) / 12}
      height={height}
      viewBox="0 0 16 12"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {agent === "claude" ? (
        <g className="pet-body" fill="currentColor">
          <g className="pet-legs a">
            <rect x="4" y="9" width="1" height="3" />
            <rect x="9" y="9" width="1" height="3" />
          </g>
          <g className="pet-legs b">
            <rect x="6" y="9" width="1" height="3" />
            <rect x="11" y="9" width="1" height="3" />
          </g>
          <rect x="3" y="2" width="10" height="8" />
          <rect className="pet-arm left" x="1" y="5" width="2" height="2" />
          <rect className="pet-arm right" x="13" y="5" width="2" height="2" />
          {eyes([5, 10], 4)}
        </g>
      ) : (
        <>
          <rect className="pet-shadow" x="5" y="11" width="6" height="1" fill="#fff" opacity="0.18" />
          {/* An arch, like the app's mark, floating off the ground. */}
          <g className="pet-body" fill="url(#agy-pet-hue)">
            <path d="M6 0h4v1h2v2h1v3h1v3h-3V8h-1V7H6v1H5v1H2V6h1V3h1V1h2z" />
            {eyes([6, 9], 3)}
          </g>
          <defs>
            <linearGradient id="agy-pet-hue" gradientUnits="userSpaceOnUse" x1="2" y1="0" x2="14" y2="0">
              <stop offset="0" stopColor="#4c8dff" />
              <stop offset="0.5" stopColor="#8f7bff" />
              <stop offset="1" stopColor="#ff8a65" />
            </linearGradient>
          </defs>
        </>
      )}
    </svg>
  );
};
