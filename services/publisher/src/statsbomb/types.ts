import { z } from "zod";

/**
 * The subset of StatsBomb open-data event fields the mapper reads. Field names checked against real files
 * (events/3754348.json and others, open-data master, December 2026): `period`, `timestamp` ("HH:MM:SS.mmm" within the
 * period), `minute`, `second`, `type.name`, `team.name`, `shot.type.name`, `shot.outcome.name`,
 * `foul_committed.penalty`, `foul_committed.card.name`, `bad_behaviour.card.name`.
 */
const named = z.object({ name: z.string() });

export const statsBombEventSchema = z.object({
  id: z.string(),
  index: z.number().int(),
  period: z.number().int(),
  timestamp: z.string().regex(/^\d{2}:\d{2}:\d{2}\.\d{3}$/),
  minute: z.number().int(),
  second: z.number().int(),
  type: named,
  team: z.object({ id: z.number().int(), name: z.string() }),
  shot: z.object({ type: named, outcome: named }).optional(),
  foul_committed: z.object({ penalty: z.boolean().optional(), card: named.optional() }).optional(),
  bad_behaviour: z.object({ card: named.optional() }).optional(),
});

export type StatsBombEvent = z.infer<typeof statsBombEventSchema>;

export const statsBombMatchSchema = z.object({
  match_id: z.number().int(),
  match_date: z.string(),
  kick_off: z.string().nullable(),
  home_team: z.object({ home_team_id: z.number().int(), home_team_name: z.string() }),
  away_team: z.object({ away_team_id: z.number().int(), away_team_name: z.string() }),
  home_score: z.number().int(),
  away_score: z.number().int(),
});

export type StatsBombMatch = z.infer<typeof statsBombMatchSchema>;

export const statsBombCompetitionSchema = z.object({
  competition_id: z.number().int(),
  season_id: z.number().int(),
  competition_name: z.string(),
  season_name: z.string(),
  match_available: z.string().nullable(),
});

export type StatsBombCompetition = z.infer<typeof statsBombCompetitionSchema>;

/** Event types the mapper consumes. Everything else is dropped before parsing. */
export const MAPPED_EVENT_TYPES = new Set([
  "Half Start",
  "Half End",
  "Shot",
  "Foul Committed",
  "Bad Behaviour",
  "Own Goal Against",
  "Own Goal For",
]);

/** Parses a raw events array, keeping only event types the mapper reads. Throws if a kept event lacks a field. */
export function parseEvents(raw: unknown): StatsBombEvent[] {
  if (!Array.isArray(raw)) throw new Error("StatsBomb events file is not an array");
  return raw
    .filter((e): e is { type: { name: string } } => typeof e === "object" && e !== null && MAPPED_EVENT_TYPES.has((e as { type?: { name?: string } }).type?.name ?? ""))
    .map((e) => statsBombEventSchema.parse(e));
}

/** "HH:MM:SS.mmm" to milliseconds. */
export function timestampToMs(timestamp: string): number {
  const [hh, mm, rest] = timestamp.split(":");
  const [ss, ms] = (rest ?? "").split(".");
  return ((Number(hh) * 60 + Number(mm)) * 60 + Number(ss)) * 1000 + Number(ms);
}
