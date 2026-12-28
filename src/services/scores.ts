export interface Match {
  id: string;
  league: string;
  state: "pre" | "in" | "post";
  /** "Stumps", "45'", "FT", "India won by 5 wickets"... */
  summary: string;
  start: number;
  url: string | null;
  teams: { name: string; short: string; score: string; winner: boolean }[];
}
export type Sport = "off" | "cricket" | "soccer";

/** Wickets down in the innings being played: "247 & 105/9 (31 ov)" -> 9. */
const wickets = (score: string) => Number(score.split("&").pop()!.match(/\/(\d+)/)?.[1] ?? 0);
const innings = (score: string) => score.split("&").length;

/** "IND 182/4 (18.2 ov) · AUS 210/6" */
export const scoreLine = (m: Match): string => m.teams.map((t) => [t.short, t.score].filter(Boolean).join(" ")).join(m.state === "pre" ? " v " : " · ");

/** What just happened between two looks at the same match, or null. */
export function scoreNews(before: Match | null, now: Match, sport: Sport): string | null {
  if (!before || before.id !== now.id) return null;
  if (before.state === "pre" && now.state === "in") return "It has started";
  if (before.state === "in" && now.state === "post") return now.summary || "Full time";
  if (now.state !== "in") return null;
  for (const [i, team] of now.teams.entries()) {
    const was = before.teams[i];
    if (sport === "soccer" && Number(team.score) > Number(was.score)) return `Goal! ${team.name}`;
    if (sport === "cricket" && innings(team.score) === innings(was.score) && wickets(team.score) > wickets(was.score)) return `Wicket! ${team.name}`;
  }
  return null;
}
