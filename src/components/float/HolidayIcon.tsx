import React from "react";
import { BookOpen, Egg, Flag, Flame, Ghost, Gift, Heart, MoonStar, Palette, PartyPopper, Pi, Snowflake, Sparkles, Star, Wheat } from "lucide-react";
import type { HolidayIconId } from "../../services/holidays";

const ICONS: Record<HolidayIconId, [React.ComponentType<{ className?: string; size?: number; strokeWidth?: number; color?: string }>, string]> = {
  snow: [Snowflake, "#a9d4ff"],
  gift: [Gift, "#ff7b72"],
  party: [PartyPopper, "#ffd27a"],
  flag: [Flag, "#ff9f43"],
  lamp: [Flame, "#ffb340"],
  colors: [Palette, "#ff6fb5"],
  moon: [MoonStar, "#7fe0b0"],
  heart: [Heart, "#ff6b81"],
  egg: [Egg, "#c8b6ff"],
  ghost: [Ghost, "#ff9f43"],
  lantern: [Flame, "#ff5a4f"],
  thanks: [Wheat, "#e8b45a"],
  book: [BookOpen, "#7fb0ff"],
  pi: [Pi, "#7fb0ff"],
  star: [Star, "#ffd27a"],
};

/** The day's icon, or a sparkle on an ordinary one. */
export const HolidayIcon: React.FC<{ icon: HolidayIconId | null; size?: number; className?: string }> = ({ icon, size = 16, className }) => {
  const [Icon, color] = icon ? ICONS[icon] : [Sparkles, "#ffd27a"];
  return <Icon className={className} size={size} strokeWidth={2.2} color={color} />;
};
