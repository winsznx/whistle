import type { PlayKindName, TeamCode } from "@whistle/shared";
import { z } from "zod";
import { OPEN_AFTER } from "../replay/timeline.js";

/**
 * football-data.org v4 match list (https://docs.football-data.org/general/v4/match.html, lookup_tables.html,
 * policies.html; checked December 2026). `status=LIVE` expands to IN_PLAY and PAUSED. List items are folded: goals
 * and bookings appear only with the `X-Unfold-Goals` / `X-Unfold-Bookings` request headers and a plan that includes
 * them, and `minute` may be absent, so every deep field is optional here.
 */
const teamRef = z.object({ id: z.number().int(), name: z.string().nullable().optional() }).loose();
const scorePair = z.object({ home: z.number().int().nullable(), away: z.number().int().nullable() });

export const fdMatchSchema = z
  .object({
    id: z.number().int(),
    utcDate: z.string(),
    status: z.enum([
      "SCHEDULED",
      "TIMED",
      "IN_PLAY",
      "PAUSED",
      "EXTRA_TIME",
      "PENALTY_SHOOTOUT",
      "FINISHED",
      "SUSPENDED",
      "POSTPONED",
      "CANCELLED",
      "AWARDED",
    ]),
    minute: z.number().int().nullable().optional(),
    injuryTime: z.number().int().nullable().optional(),
    lastUpdated: z.string(),
    competition: z.object({ code: z.string().nullable().optional() }).loose().optional(),
    homeTeam: teamRef,
    awayTeam: teamRef,
    score: z
      .object({
        winner: z.enum(["HOME_TEAM", "AWAY_TEAM", "DRAW"]).nullable().optional(),
        duration: z.string().nullable().optional(),
        fullTime: scorePair,
        halfTime: scorePair.optional(),
      })
      .loose(),
    goals: z
      .array(
        z.object({ minute: z.number().int().nullable().optional(), type: z.enum(["REGULAR", "OWN", "PENALTY"]), team: teamRef }).loose(),
      )
      .optional(),
    bookings: z
      .array(z.object({ minute: z.number().int().nullable().optional(), team: teamRef, card: z.enum(["YELLOW", "YELLOW_RED", "RED"]) }).loose())
      .optional(),
    odds: z
      .union([z.object({ homeWin: z.number(), draw: z.number(), awayWin: z.number() }).loose(), z.object({ msg: z.string() }).loose()])
      .optional(),
  })
  .loose();

export const fdMatchesResponseSchema = z.object({ matches: z.array(fdMatchSchema) }).loose();

export type FdMatch = z.infer<typeof fdMatchSchema>;

const providerOddsSchema = z.object({ homeWin: z.number().gt(1), draw: z.number().gt(1), awayWin: z.number().gt(1) });

/** HOME, DRAW, AWAY decimal odds when the plan includes the odds add-on, else null. */
export function providerOdds(match: FdMatch): [number, number, number] | null {
  const parsed = providerOddsSchema.safeParse(match.odds);
  return parsed.success ? [parsed.data.homeWin, parsed.data.draw, parsed.data.awayWin] : null;
}

export type Phase = "pre" | "first" | "half_time" | "second" | "finished" | "abandoned";

export interface LivePlay {
  kind: Exclude<PlayKindName, "LISTED" | "BET_START">;
  team: TeamCode;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  open: boolean;
  sourceRef: string;
  /** Provider `lastUpdated` in Unix ms: the best available true time for live data. */
  providerMs: number;
}

/** What the adapter remembers about one match between polls. */
export interface LiveState {
  phase: Phase;
  homeGoals: number;
  awayGoals: number;
  goalsSeen: number;
  redHome: number;
  redAway: number;
  /** True once a HALF_TIME has been seen, so the next IN_PLAY is the second half. */
  hadHalfTime: boolean;
}

export function initialState(): LiveState {
  return { phase: "pre", homeGoals: 0, awayGoals: 0, goalsSeen: 0, redHome: 0, redAway: 0, hadHalfTime: false };
}

function phaseOf(match: FdMatch, hadHalfTime: boolean): Phase {
  switch (match.status) {
    case "SCHEDULED":
    case "TIMED":
      return "pre";
    case "IN_PLAY":
    case "EXTRA_TIME":
    case "PENALTY_SHOOTOUT":
      return hadHalfTime ? "second" : "first";
    case "PAUSED":
      return "half_time";
    case "FINISHED":
    case "AWARDED":
      return "finished";
    default:
      return "abandoned";
  }
}

function minuteOf(match: FdMatch, nowMs: number): number {
  if (typeof match.minute === "number") return Math.min(130, Math.max(0, match.minute + (match.injuryTime ?? 0)));
  return Math.min(130, Math.max(0, Math.floor((nowMs - Date.parse(match.utcDate)) / 60_000)));
}

/**
 * Turns two consecutive snapshots of one match into Plays, in the order they must be posted: kick-off first, then
 * score and card changes, then half-time or full-time. A score that drops by exactly one is a VAR_DECISION (goal
 * disallowed), the only decrease the feed accepts.
 */
export function diffMatch(state: LiveState, next: FdMatch, nowMs: number): { plays: LivePlay[]; state: LiveState } {
  const providerMs = Date.parse(next.lastUpdated);
  const minute = minuteOf(next, nowMs);
  const nextPhase = phaseOf(next, state.hadHalfTime);
  const s: LiveState = { ...state };
  const plays: LivePlay[] = [];
  const push = (kind: LivePlay["kind"], team: TeamCode): void => {
    plays.push({
      kind,
      team,
      homeGoals: s.homeGoals,
      awayGoals: s.awayGoals,
      minute,
      open: OPEN_AFTER[kind],
      sourceRef: `football-data:${next.id}:${kind}:${s.homeGoals}-${s.awayGoals}:${s.redHome}-${s.redAway}`,
      providerMs,
    });
  };

  const liveNow = nextPhase !== "pre";
  if (s.phase === "pre" && liveNow && nextPhase !== "abandoned") {
    push("KICK_OFF", 0);
    s.phase = "first";
  }
  if (s.phase === "half_time" && nextPhase === "second") {
    push("SECOND_HALF", 0);
    s.phase = "second";
  }

  const home = next.score.fullTime.home ?? 0;
  const away = next.score.fullTime.away ?? 0;
  const newGoals = (next.goals ?? []).slice(s.goalsSeen);
  const goalKind = (index: number): LivePlay["kind"] => {
    const type = newGoals[index]?.type;
    if (type === "PENALTY") return "PENALTY_SCORED";
    if (type === "OWN") return "OWN_GOAL";
    return "GOAL";
  };
  let goalIndex = 0;
  while (s.homeGoals < home) {
    s.homeGoals += 1;
    push(goalKind(goalIndex), 1);
    goalIndex += 1;
  }
  while (s.awayGoals < away) {
    s.awayGoals += 1;
    push(goalKind(goalIndex), 2);
    goalIndex += 1;
  }
  if (s.homeGoals - home === 1 && away === s.awayGoals) {
    s.homeGoals -= 1;
    push("VAR_DECISION", 1);
  } else if (s.awayGoals - away === 1 && home === s.homeGoals) {
    s.awayGoals -= 1;
    push("VAR_DECISION", 2);
  }
  s.goalsSeen = Math.max(s.goalsSeen, next.goals?.length ?? 0);

  const reds = (next.bookings ?? []).filter((b) => b.card === "RED" || b.card === "YELLOW_RED");
  const redHome = reds.filter((b) => b.team.id === next.homeTeam.id).length;
  const redAway = reds.filter((b) => b.team.id === next.awayTeam.id).length;
  while (s.redHome < redHome) {
    s.redHome += 1;
    push("RED_CARD", 1);
  }
  while (s.redAway < redAway) {
    s.redAway += 1;
    push("RED_CARD", 2);
  }

  if ((s.phase === "first" || s.phase === "second") && nextPhase === "half_time") {
    push("HALF_TIME", 0);
    s.phase = "half_time";
    s.hadHalfTime = true;
  }
  if (s.phase !== "finished" && s.phase !== "abandoned" && s.phase !== "pre") {
    if (nextPhase === "finished") {
      push("FULL_TIME", 0);
      s.phase = "finished";
    } else if (nextPhase === "abandoned") {
      push("ABANDONED", 0);
      s.phase = "abandoned";
    }
  }
  return { plays, state: s };
}

export interface FootballDataClientOptions {
  apiKey: string;
  baseUrl?: string;
  competitions: string[];
  fetchImpl?: typeof fetch;
}

/**
 * Fetches yesterday's and today's matches (UTC) in one call, so a tracked match is still seen after it leaves the
 * LIVE filter at full time. Sends the unfold headers so goals and bookings are included when the plan allows.
 */
export async function fetchLiveMatches(
  options: FootballDataClientOptions,
  nowMs: number,
): Promise<{ matches: FdMatch[]; remaining: number | null }> {
  const url = new URL(`${options.baseUrl ?? "https://api.football-data.org"}/v4/matches`);
  const day = (offset: number): string => new Date(nowMs + offset * 86_400_000).toISOString().slice(0, 10);
  url.searchParams.set("dateFrom", day(-1));
  url.searchParams.set("dateTo", day(1));
  if (options.competitions.length > 0) url.searchParams.set("competitions", options.competitions.join(","));
  const res = await (options.fetchImpl ?? fetch)(url, {
    headers: { "X-Auth-Token": options.apiKey, "X-Unfold-Goals": "true", "X-Unfold-Bookings": "true" },
  });
  if (res.status === 429) throw new Error("football-data.org rate limit reached (429)");
  if (!res.ok) throw new Error(`football-data.org ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const remainingHeader =
    res.headers.get("X-Requests-Available-Minute") ?? res.headers.get("X-Requests-Available") ?? res.headers.get("X-RequestsAvailable");
  return { matches: fdMatchesResponseSchema.parse(await res.json()).matches, remaining: remainingHeader ? Number(remainingHeader) : null };
}
