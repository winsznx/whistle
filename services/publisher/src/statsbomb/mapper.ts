import { TEAM, type PlayKindName, type TeamCode } from "@whistle/shared";
import { timestampToMs, type StatsBombEvent } from "./types.js";

/** A Play derived from one real StatsBomb event (PRD 15.1.3). BET_START is synthesised later by the timeline. */
export interface MappedPlay {
  kind: Exclude<PlayKindName, "LISTED" | "BET_START">;
  team: TeamCode;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  second: number;
  period: number;
  /** Time within the period in ms, from the event `timestamp`. */
  periodMs: number;
  /** StatsBomb event id. */
  sourceId: string;
}

export interface MappedMatch {
  plays: MappedPlay[];
  /** Duration of each played period in ms (from its `Half End` timestamp). Index 0 is period 1. */
  periodDurationsMs: number[];
  finalScore: { home: number; away: number };
}

const RED_CARDS = new Set(["Red Card", "Second Yellow"]);
/** Period 5 is a penalty shoot-out: its shots never change the match score. */
const SHOOTOUT_PERIOD = 5;

export class MappingError extends Error {
  override name = "MappingError";
}

export function mapEvents(events: readonly StatsBombEvent[], homeTeam: string, awayTeam: string): MappedMatch {
  const sorted = [...events].sort((a, b) => a.index - b.index);
  const teamCode = (name: string): TeamCode => {
    if (name === homeTeam) return TEAM.home;
    if (name === awayTeam) return TEAM.away;
    throw new MappingError(`event team ${name} is neither ${homeTeam} nor ${awayTeam}`);
  };
  const opponent = (code: TeamCode): TeamCode => (code === TEAM.home ? TEAM.away : TEAM.home);

  const periodEnds = new Map<number, number>();
  for (const e of sorted) {
    if (e.type.name === "Half End" && e.period < SHOOTOUT_PERIOD && !periodEnds.has(e.period)) {
      periodEnds.set(e.period, timestampToMs(e.timestamp));
    }
  }
  const lastPeriod = Math.max(0, ...periodEnds.keys());
  if (lastPeriod < 2) throw new MappingError("match has fewer than two completed periods");

  const plays: MappedPlay[] = [];
  const startedPeriods = new Set<number>();
  const endedPeriods = new Set<number>();
  let homeGoals = 0;
  let awayGoals = 0;

  const push = (e: StatsBombEvent, kind: MappedPlay["kind"], team: TeamCode): void => {
    plays.push({
      kind,
      team,
      homeGoals,
      awayGoals,
      minute: e.minute,
      second: e.second,
      period: e.period,
      periodMs: timestampToMs(e.timestamp),
      sourceId: e.id,
    });
  };
  const score = (team: TeamCode): void => {
    if (team === TEAM.home) homeGoals += 1;
    else awayGoals += 1;
  };

  for (const e of sorted) {
    if (e.period >= SHOOTOUT_PERIOD) continue;
    switch (e.type.name) {
      case "Half Start": {
        if (startedPeriods.has(e.period)) break;
        startedPeriods.add(e.period);
        if (e.period === 1) push(e, "KICK_OFF", TEAM.none);
        else if (e.period === 2) push(e, "SECOND_HALF", TEAM.none);
        break;
      }
      case "Half End": {
        if (endedPeriods.has(e.period)) break;
        endedPeriods.add(e.period);
        if (e.period === lastPeriod) push(e, "FULL_TIME", TEAM.none);
        else if (e.period === 1) push(e, "HALF_TIME", TEAM.none);
        break;
      }
      case "Shot": {
        const shot = e.shot;
        if (!shot) break;
        const team = teamCode(e.team.name);
        const isGoal = shot.outcome.name === "Goal";
        if (shot.type.name === "Penalty") {
          if (isGoal) score(team);
          push(e, isGoal ? "PENALTY_SCORED" : "PENALTY_MISSED", isGoal ? team : TEAM.none);
        } else if (isGoal) {
          score(team);
          push(e, "GOAL", team);
        }
        break;
      }
      case "Own Goal Against": {
        const credited = opponent(teamCode(e.team.name));
        score(credited);
        push(e, "OWN_GOAL", credited);
        break;
      }
      case "Foul Committed": {
        const fouler = teamCode(e.team.name);
        if (e.foul_committed?.penalty === true) push(e, "PENALTY_AWARDED", opponent(fouler));
        if (RED_CARDS.has(e.foul_committed?.card?.name ?? "")) push(e, "RED_CARD", fouler);
        break;
      }
      case "Bad Behaviour": {
        if (RED_CARDS.has(e.bad_behaviour?.card?.name ?? "")) push(e, "RED_CARD", teamCode(e.team.name));
        break;
      }
      default:
        break;
    }
  }

  const periodDurationsMs: number[] = [];
  for (let p = 1; p <= lastPeriod; p += 1) {
    const end = periodEnds.get(p);
    if (end === undefined) throw new MappingError(`period ${p} has no Half End`);
    periodDurationsMs.push(end);
  }
  if (plays[0]?.kind !== "KICK_OFF") throw new MappingError("first Play is not KICK_OFF");
  if (plays.at(-1)?.kind !== "FULL_TIME") throw new MappingError("last Play is not FULL_TIME");
  return { plays, periodDurationsMs, finalScore: { home: homeGoals, away: awayGoals } };
}
