import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const playKindForGoal = z.enum(["GOAL", "OWN_GOAL", "PENALTY_SCORED"]);

export const replayMatchSchema = z.object({
  statsbombId: z.number().int(),
  date: z.string(),
  home: z.string(),
  away: z.string(),
  homeGoals: z.number().int(),
  awayGoals: z.number().int(),
  /** Closing HOME, DRAW, AWAY decimal odds from the football-data.co.uk CSV. */
  closingOdds: z.tuple([z.number(), z.number(), z.number()]),
  counts: z.object({
    goals: z.number().int(),
    penalties: z.number().int(),
    redCards: z.number().int(),
    ownGoals: z.number().int(),
  }),
  /** The match's last goal: the guided run replays it, so the score after it is the real final score. */
  lastGoal: z.object({
    kind: playKindForGoal,
    team: z.union([z.literal(1), z.literal(2)]),
    minute: z.number().int(),
    second: z.number().int(),
    period: z.number().int(),
    sourceId: z.string(),
    homeGoalsBefore: z.number().int(),
    awayGoalsBefore: z.number().int(),
  }),
  why: z.string(),
});

export const replaySetSchema = z.object({
  competition: z.object({ id: z.number().int(), seasonId: z.number().int(), name: z.string(), season: z.string() }),
  odds: z.object({ csv: z.string().url(), columns: z.string(), notes: z.string().url() }),
  rule: z.string(),
  matches: z.array(replayMatchSchema).min(1),
});

export type ReplayMatch = z.infer<typeof replayMatchSchema>;
export type ReplaySet = z.infer<typeof replaySetSchema>;

export function loadReplaySet(dataDir: string): ReplaySet {
  return replaySetSchema.parse(JSON.parse(readFileSync(join(dataDir, "replay-set.json"), "utf8")));
}

export function findReplayMatch(set: ReplaySet, statsbombId: number): ReplayMatch {
  const match = set.matches.find((m) => m.statsbombId === statsbombId);
  if (!match) throw new Error(`StatsBomb match ${statsbombId} is not in data/replay-set.json`);
  return match;
}

export const teamAliasesSchema = z.object({
  description: z.string(),
  aliases: z.record(z.string(), z.string()),
});

export function loadTeamAliases(dataDir: string): Record<string, string> {
  return teamAliasesSchema.parse(JSON.parse(readFileSync(join(dataDir, "team-aliases.json"), "utf8"))).aliases;
}
