import React from "react";
import type { IslandPet as Pet } from "../../services/settings";
import { AgentPet, PetMood } from "./AgentMark";
import "./IslandPet.css";

const CONFETTI = ["#ff453a", "#ffd60a", "#34c759", "#0a84ff", "#bf5af2", "#ff9f0a"];

/** Late at night it sleeps. */
export const isNight = (d = new Date()) => d.getHours() >= 23 || d.getHours() < 6;

/** The pet that lives on the island: awake, asleep, dancing, or celebrating. */
export const IslandPet: React.FC<{ pet: Pet; mood: Extract<PetMood, "idle" | "sleep" | "dance" | "party">; height?: number }> = ({ pet, mood, height = 17 }) =>
  pet === "off" ? null : (
    <span className={`island-pet ${mood}`} aria-hidden="true">
      <AgentPet agent={pet} mood={mood} height={height} lively={mood === "dance"} />
      {mood === "sleep" && <span className="island-pet-z">z</span>}
      {mood === "party" && CONFETTI.map((color, i) => <i key={color} style={{ background: color, "--turn": `${i * 60 - 30}deg` } as React.CSSProperties} />)}
    </span>
  );
