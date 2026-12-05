import type { PlayKindName, TeamCode } from "@whistle/shared";
import type { MappedMatch, MappedPlay } from "../statsbomb/mapper.js";

export type ReplayMode = "full" | "windows";

export interface TimelineOptions {
  mode: ReplayMode;
  /** Modelled time from the real event to the feed posting it (PRD F-07 AC2). */
  feedLagMs: number;
  /** Bet start follows a goal, penalty outcome or red card after this delay. */
  reopenDelayMs: number;
  /** Half-time is compressed to this length (PRD 15.1.2). */
  halfTimeMs: number;
  /** Windows mode keeps real speed from -windowMs to +windowMs around each Play. */
  windowMs: number;
  /** Time from listing the match to kick-off. */
  leadInMs: number;
}

export const DEFAULT_TIMELINE_OPTIONS: Omit<TimelineOptions, "mode"> = {
  feedLagMs: 1500,
  reopenDelayMs: 4000,
  halfTimeMs: 60_000,
  windowMs: 180_000,
  leadInMs: 10_000,
};

export interface TimelinePlay {
  kind: Exclude<PlayKindName, "LISTED">;
  team: TeamCode;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  open: boolean;
  /** Offset from run start of the real event, or null for a synthetic BET_START. */
  trueAtMs: number | null;
  /** Offset from run start at which the feed posts this Play. */
  postAtMs: number;
  /** "statsbomb:<event id>" or "synthetic:bet_start:<parent event id>". */
  sourceRef: string;
  redCardsHome: number;
  redCardsAway: number;
  secondHalf: boolean;
}

export interface Segment {
  /** Match-time interval, in ms since kick-off with half-time compressed. */
  matchStartMs: number;
  matchEndMs: number;
  /** Run offset at which this segment starts. */
  runStartMs: number;
}

export interface Timeline {
  mode: ReplayMode;
  options: TimelineOptions;
  plays: TimelinePlay[];
  segments: Segment[];
  kickoffAtMs: number;
  /** Offset of the FULL_TIME post. */
  endAtMs: number;
  /** Match minute shown at a run offset (StatsBomb convention: 45 at the start of the second half). */
  minuteAt(offsetMs: number): number;
  secondHalfAt(offsetMs: number): boolean;
}

/** Open flag after each kind, PRD 14.1. */
export const OPEN_AFTER: Record<Exclude<PlayKindName, "LISTED">, boolean> = {
  KICK_OFF: true,
  GOAL: false,
  OWN_GOAL: false,
  PENALTY_AWARDED: false,
  PENALTY_SCORED: false,
  PENALTY_MISSED: false,
  RED_CARD: false,
  VAR_CHECK: false,
  VAR_DECISION: false,
  HALF_TIME: false,
  SECOND_HALF: true,
  FULL_TIME: false,
  ABANDONED: false,
  BET_START: true,
};

/** Kinds after which the market reopens with BET_START after `reopenDelayMs`. */
const REOPENS = new Set<PlayKindName>(["GOAL", "OWN_GOAL", "PENALTY_SCORED", "PENALTY_MISSED", "RED_CARD", "VAR_DECISION"]);
const PERIOD_BASE_MINUTE = [0, 45, 90, 105];

export function buildTimeline(mapped: MappedMatch, options: TimelineOptions): Timeline {
  const durations = mapped.periodDurationsMs;
  const periodStarts: number[] = [];
  let cursor = 0;
  for (const duration of durations) {
    periodStarts.push(cursor);
    cursor += duration + options.halfTimeMs;
  }
  const matchEndMs = (periodStarts.at(-1) ?? 0) + (durations.at(-1) ?? 0);
  const matchMsOf = (p: MappedPlay): number => (periodStarts[p.period - 1] ?? 0) + p.periodMs;

  const intervals: Array<[number, number]> =
    options.mode === "full"
      ? [[0, matchEndMs]]
      : mapped.plays.map((p) => {
          const m = matchMsOf(p);
          return [Math.max(0, m - options.windowMs), Math.min(matchEndMs, m + options.windowMs)];
        });
  intervals.sort((a, b) => a[0] - b[0]);
  const segments: Segment[] = [];
  let runCursor = options.leadInMs;
  for (const [start, end] of intervals) {
    const last = segments.at(-1);
    if (last && start <= last.matchEndMs) {
      if (end > last.matchEndMs) {
        runCursor += end - last.matchEndMs;
        last.matchEndMs = end;
      }
      continue;
    }
    segments.push({ matchStartMs: start, matchEndMs: end, runStartMs: runCursor });
    runCursor += end - start;
  }

  const runOffsetOf = (matchMs: number): number => {
    const seg = segments.find((s) => matchMs >= s.matchStartMs && matchMs <= s.matchEndMs);
    if (!seg) throw new Error(`match time ${matchMs} falls outside every replay window`);
    return seg.runStartMs + (matchMs - seg.matchStartMs);
  };

  const matchMsAt = (offsetMs: number): number => {
    if (offsetMs <= options.leadInMs) return 0;
    let found = segments[0];
    for (const seg of segments) if (offsetMs >= seg.runStartMs) found = seg;
    if (!found) return 0;
    return Math.min(found.matchEndMs, found.matchStartMs + (offsetMs - found.runStartMs));
  };

  const minuteAtMatchMs = (matchMs: number): number => {
    for (let i = durations.length - 1; i >= 0; i -= 1) {
      const start = periodStarts[i]!;
      if (matchMs >= start) {
        const within = Math.min(matchMs - start, durations[i]!);
        return (PERIOD_BASE_MINUTE[i] ?? 0) + Math.floor(within / 60_000);
      }
    }
    return 0;
  };
  const firstHalfEnd = durations[0] ?? 0;

  const plays: TimelinePlay[] = [];
  let pending: TimelinePlay | null = null;
  let penaltyPending = false;
  let redHome = 0;
  let redAway = 0;

  for (const p of mapped.plays) {
    const matchMs = matchMsOf(p);
    const trueAtMs = runOffsetOf(matchMs);
    const postAtMs = trueAtMs + options.feedLagMs;
    if (pending) {
      if (pending.postAtMs < postAtMs) plays.push(pending);
      pending = null;
    }
    if (p.kind === "RED_CARD") {
      if (p.team === 1) redHome += 1;
      else redAway += 1;
    }
    if (p.kind === "PENALTY_AWARDED") penaltyPending = true;
    if (p.kind === "PENALTY_SCORED" || p.kind === "PENALTY_MISSED") penaltyPending = false;

    const play: TimelinePlay = {
      kind: p.kind,
      team: p.team,
      homeGoals: p.homeGoals,
      awayGoals: p.awayGoals,
      minute: p.minute,
      open: OPEN_AFTER[p.kind],
      trueAtMs,
      postAtMs,
      sourceRef: `statsbomb:${p.sourceId}`,
      redCardsHome: redHome,
      redCardsAway: redAway,
      secondHalf: matchMs >= firstHalfEnd,
    };
    plays.push(play);

    if (REOPENS.has(p.kind) && !penaltyPending) {
      const at = postAtMs + options.reopenDelayMs;
      pending = {
        ...play,
        kind: "BET_START",
        team: 0,
        open: true,
        trueAtMs: null,
        postAtMs: at,
        minute: Math.max(p.minute, minuteAtMatchMs(matchMsAt(at - options.feedLagMs))),
        sourceRef: `synthetic:bet_start:${p.sourceId}`,
      };
    }
  }
  if (pending) plays.push(pending);

  const kickoff = plays.find((p) => p.kind === "KICK_OFF");
  const fullTime = plays.findLast((p) => p.kind === "FULL_TIME");
  if (!kickoff || !fullTime) throw new Error("timeline needs KICK_OFF and FULL_TIME");

  return {
    mode: options.mode,
    options,
    plays,
    segments,
    kickoffAtMs: kickoff.trueAtMs ?? kickoff.postAtMs,
    endAtMs: fullTime.postAtMs,
    minuteAt: (offsetMs) => minuteAtMatchMs(matchMsAt(offsetMs - options.feedLagMs)),
    secondHalfAt: (offsetMs) => matchMsAt(offsetMs - options.feedLagMs) >= firstHalfEnd,
  };
}
