import { matchStatusSchema, type MatchStatusName } from "@whistle/shared";
import type { Db, PlayRow } from "@whistle/shared/db";

const STATUS_AFTER: Partial<Record<string, MatchStatusName>> = {
  LISTED: "SCHEDULED",
  KICK_OFF: "LIVE",
  SECOND_HALF: "LIVE",
  HALF_TIME: "HALF_TIME",
  FULL_TIME: "FINISHED",
  ABANDONED: "ABANDONED",
};

/**
 * Match status after a Play: the stored value when the publisher or recorder wrote one, else derived from the
 * kind as in PRD 14.2 (`postPlay` derives status from kind; other kinds keep the previous status).
 */
export function playStatus(db: Db, play: Pick<PlayRow, "match_id" | "seq" | "kind" | "status">): MatchStatusName {
  const stored = matchStatusSchema.safeParse(play.status);
  if (stored.success) return stored.data;
  const direct = STATUS_AFTER[play.kind];
  if (direct) return direct;
  const prior = db
    .prepare(
      `SELECT kind, status FROM plays WHERE match_id = ? AND seq < ?
       AND (status IS NOT NULL OR kind IN ('LISTED','KICK_OFF','SECOND_HALF','HALF_TIME','FULL_TIME','ABANDONED'))
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(play.match_id, play.seq) as { kind: string; status: string | null } | undefined;
  if (!prior) return "LIVE";
  const priorStored = matchStatusSchema.safeParse(prior.status);
  if (priorStored.success) return priorStored.data;
  return STATUS_AFTER[prior.kind] ?? "LIVE";
}
