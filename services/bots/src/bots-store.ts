import { snipePnl } from "@whistle/evidence";
import { insertGuidedStep, insertSnipe, type Db, type GuidedStepRow, type NewSnipe } from "@whistle/shared/db";
import type { GuidedStepName } from "@whistle/shared";

export interface LiveMatch {
  matchId: number;
  isGuided: boolean;
}

export interface DbOffer {
  offer_id: number;
  maker: string;
  outcome: number;
  side: string;
  odds: number;
  size: number;
}

export interface QueuedHead {
  chain_id: number;
  market: string;
  kind: "book" | "exchange_take";
  match_id: number;
  due_ms: number;
}

const LIVE_WINDOW_MS = 15 * 60_000;
const FINAL_SNIPE_RESULTS = ["VOIDED", "LOST", "CLAIMED", "WON", "REJECTED", "REVERTED"];

/** Database access for the bots service. Bots write `snipes` and `guided_steps` only (BUILD_SPEC). */
export class BotsStore {
  constructor(private readonly db: Db) {}

  /** Matches whose latest Play leaves them live (or at half-time) and that posted within the last 15 minutes. */
  liveMatches(nowMs: number): LiveMatch[] {
    const rows = this.db
      .prepare(
        `SELECT p.match_id, p.kind, p.status, COALESCE(m.is_guided, 0) AS is_guided
         FROM plays p
         JOIN (SELECT match_id, MAX(seq) AS seq FROM plays GROUP BY match_id) l ON l.match_id = p.match_id AND l.seq = p.seq
         LEFT JOIN matches m ON m.id = p.match_id
         WHERE COALESCE(p.feed_block_ms, p.sent_ms, p.true_ms, 0) >= ?`,
      )
      .all(nowMs - LIVE_WINDOW_MS) as Array<{ match_id: number; kind: string; status: string | null; is_guided: number }>;
    return rows
      .filter((r) => (r.status ? r.status === "LIVE" || r.status === "HALF_TIME" : !["LISTED", "FULL_TIME", "ABANDONED"].includes(r.kind)))
      .map((r) => ({ matchId: r.match_id, isGuided: r.is_guided === 1 }));
  }

  /** Live LAY offers on an outcome as indexed by the recorder, best price first. */
  backOffers(chainId: number, matchId: number, outcome: number): DbOffer[] {
    return this.db
      .prepare(
        `SELECT offer_id, maker, outcome, side, odds, size FROM offers
         WHERE chain_id = ? AND match_id = ? AND outcome = ? AND side = 'LAY' AND state = 'LIVE' ORDER BY odds DESC`,
      )
      .all(chainId, matchId, outcome) as DbOffer[];
  }

  myLiveOffers(chainId: number, maker: string, matchId: number): DbOffer[] {
    return this.db
      .prepare(
        "SELECT offer_id, maker, outcome, side, odds, size FROM offers WHERE chain_id = ? AND lower(maker) = lower(?) AND match_id = ? AND state = 'LIVE'",
      )
      .all(chainId, maker, matchId) as DbOffer[];
  }

  /** Per market and match, the earliest bet-delay end among bets the recorder still sees QUEUED. */
  queuedHeads(): QueuedHead[] {
    return this.db
      .prepare(
        `SELECT chain_id, market, kind, match_id, MIN(due_ms) AS due_ms FROM bets
         WHERE state = 'QUEUED' AND due_ms IS NOT NULL GROUP BY chain_id, market, kind, match_id`,
      )
      .all() as QueuedHead[];
  }

  /** Local time the recorder last saved its scan cursor for a chain, or null if it never has. */
  recorderCursorMs(chainId: number): number | null {
    const v = this.db.prepare("SELECT updated_ms FROM recorder_cursors WHERE chain_id = ?").pluck().get(chainId);
    return typeof v === "number" ? v : null;
  }

  insertSnipe(snipe: NewSnipe): number {
    return insertSnipe(this.db, snipe);
  }

  finishSnipe(id: number, betId: bigint | null, result: string): void {
    this.db.prepare("UPDATE snipes SET bet_id = ?, result = ? WHERE id = ?").run(betId === null ? null : Number(betId), result, id);
  }

  guidedStep(guidedId: string, step: GuidedStepName, atMs: number, chainId: number | null, tx: string | null, detail: string | null): void {
    insertGuidedStep(this.db, { guided_id: guidedId, at_ms: atMs, step, chain_id: chainId, tx, detail });
  }

  guidedSteps(guidedId: string): GuidedStepRow[] {
    return this.db.prepare("SELECT * FROM guided_steps WHERE guided_id = ? ORDER BY id").all(guidedId) as GuidedStepRow[];
  }

  runEnded(runId: string): boolean {
    const v = this.db.prepare("SELECT ended_ms FROM runs WHERE id = ?").pluck().get(runId);
    return typeof v === "number";
  }

  /**
   * Copies the bet outcome of every open snipe into `snipes.result` and `pnl`, and links it to the Play it sniped
   * (same match, same true event time). The evidence builder recomputes from `bets`; this keeps the table readable.
   */
  reconcileSnipes(): number {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.match_id, s.true_ms, s.play_seq, b.kind, b.state, b.stake, b.odds, b.payout
         FROM snipes s JOIN bets b ON b.chain_id = s.chain_id AND b.market = lower(s.market) AND b.bet_id = s.bet_id
         WHERE s.bet_id IS NOT NULL AND (s.result IS NULL OR s.result NOT IN (${FINAL_SNIPE_RESULTS.map(() => "?").join(",")}) OR s.play_seq IS NULL)`,
      )
      .all(...FINAL_SNIPE_RESULTS) as Array<{
      id: number;
      match_id: number;
      true_ms: number;
      play_seq: number | null;
      kind: string | null;
      state: string | null;
      stake: number | null;
      odds: number | null;
      payout: number | null;
    }>;
    const update = this.db.prepare(
      `UPDATE snipes SET result = ?, pnl = ?,
         play_seq = COALESCE(play_seq, (SELECT seq FROM plays WHERE match_id = ? AND true_ms = ? ORDER BY seq LIMIT 1))
       WHERE id = ?`,
    );
    let changed = 0;
    for (const r of rows) {
      if (!r.state) continue;
      const pnl = snipePnl(r);
      update.run(r.state, pnl === null ? null : Number(pnl), r.match_id, r.true_ms, r.id);
      changed += 1;
    }
    return changed;
  }
}
