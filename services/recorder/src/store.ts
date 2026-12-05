import type { Database } from "better-sqlite3";
import { shouldTransition, type BetState } from "./bet-state.js";

export type HopName = "feed" | "reactive" | "relay_base" | "relay_unichain";
export type OriginKind = "play" | "tick";

export interface HopRow {
  originTx: string;
  kind: OriginKind;
  hop: HopName;
  chainId: number;
  tx: string;
  block: number;
  blockMs: number;
  seenMs: number;
}

export interface FeedPlayRow {
  matchId: number;
  seq: number;
  kind: string;
  team: number;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  open: boolean;
  status: string;
  publisherMs: number;
  feedTx: string;
  feedBlock: number;
  feedBlockMs: number;
  sourceRef: string;
}

export interface FeedTickRow {
  feedTx: string;
  publisherMs: number;
  feedBlock: number;
  feedBlockMs: number;
  matchCount: number;
  /** JSON array of `TickEntryJson` from `@whistle/shared/db`. */
  entries: string;
}

export interface MatchListedRow {
  matchId: number;
  home: string;
  away: string;
  kickoffMs: number;
  preMatchOdds: readonly [number, number, number];
}

export interface BetKey {
  chainId: number;
  market: string;
  betId: number;
}

export interface BetQueuedRow extends BetKey {
  kind: "book" | "exchange_take";
  isControl: boolean;
  bettor: string;
  botTag: string | null;
  matchId: number | null;
  outcome: number | null;
  stake: bigint;
  odds: number | null;
  seq: number;
  queuedMs: number;
  dueMs: number;
  queueTx: string;
}

export interface BetTransition {
  state: BetState;
  voidReason?: string | null;
  matchedMs?: number | null;
  clearingTickMs?: number | null;
  settledMs?: number | null;
  payout?: bigint | null;
  finalTx?: string | null;
}

export interface OfferRow {
  chainId: number;
  offerId: number;
  maker: string;
  botTag: string | null;
  matchId: number;
  outcome: number;
  side: string;
  odds: number;
  size: bigint;
  persistence: string;
  seqPosted: number;
  postTx: string;
}

export interface MissRow {
  originTx: string | null;
  chainId: number;
  kind: string;
  detail: string;
  atMs: number;
}

export interface HealthRow {
  atMs: number;
  target: string;
  chainId: number;
  reserves: string | null;
  debt: string | null;
  balance: string | null;
  heartbeatAgeMs: number | null;
}

export interface StoredOffer {
  match_id: number;
  outcome: number;
  odds: number;
  side: string;
}

export interface FeedHopRecord {
  origin_tx: string;
  kind: OriginKind;
  block_ms: number;
  hops: string;
}

/** All recorder writes. The recorder is the only writer of hops, bets, offers, misses and health. */
export class RecorderStore {
  constructor(private readonly db: Database) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS recorder_cursors (chain_id INTEGER PRIMARY KEY, block INTEGER NOT NULL, updated_ms INTEGER NOT NULL)",
    );
  }

  loadCursor(chainId: number): number | null {
    const row = this.db.prepare("SELECT block FROM recorder_cursors WHERE chain_id = ?").get(chainId) as
      | { block: number }
      | undefined;
    return row?.block ?? null;
  }

  saveCursor(chainId: number, block: number, atMs: number): void {
    this.db
      .prepare(
        "INSERT INTO recorder_cursors (chain_id, block, updated_ms) VALUES (?, ?, ?) ON CONFLICT(chain_id) DO UPDATE SET block = excluded.block, updated_ms = excluded.updated_ms",
      )
      .run(chainId, block, atMs);
  }

  /** Inserts or corrects a hop. Keeps the first local receive time. Returns true when the row is new. */
  upsertHop(row: HopRow): boolean {
    const existing = this.db.prepare("SELECT id FROM hops WHERE origin_tx = ? AND hop = ?").get(row.originTx, row.hop);
    this.db
      .prepare(
        `INSERT INTO hops (origin_tx, kind, hop, chain_id, tx, block, block_ms, seen_ms)
         VALUES (@originTx, @kind, @hop, @chainId, @tx, @block, @blockMs, @seenMs)
         ON CONFLICT(origin_tx, hop) DO UPDATE SET tx = excluded.tx, block = excluded.block, block_ms = excluded.block_ms`,
      )
      .run(row);
    return existing === undefined;
  }

  upsertFeedPlay(row: FeedPlayRow): void {
    this.db
      .prepare(
        `INSERT INTO plays (match_id, seq, kind, team, home_goals, away_goals, minute, open, status, publisher_ms, feed_tx, feed_block, feed_block_ms, source_ref)
         VALUES (@matchId, @seq, @kind, @team, @homeGoals, @awayGoals, @minute, @open, @status, @publisherMs, @feedTx, @feedBlock, @feedBlockMs, @sourceRef)
         ON CONFLICT(match_id, seq) DO UPDATE SET
           feed_tx = excluded.feed_tx, feed_block = excluded.feed_block, feed_block_ms = excluded.feed_block_ms,
           kind = COALESCE(plays.kind, excluded.kind), team = COALESCE(plays.team, excluded.team),
           home_goals = COALESCE(plays.home_goals, excluded.home_goals), away_goals = COALESCE(plays.away_goals, excluded.away_goals),
           minute = COALESCE(plays.minute, excluded.minute), open = COALESCE(plays.open, excluded.open),
           status = COALESCE(plays.status, excluded.status), publisher_ms = COALESCE(plays.publisher_ms, excluded.publisher_ms),
           source_ref = COALESCE(plays.source_ref, excluded.source_ref)`,
      )
      .run({ ...row, open: row.open ? 1 : 0 });
  }

  upsertFeedTick(row: FeedTickRow): void {
    this.db
      .prepare(
        `INSERT INTO ticks (feed_tx, publisher_ms, feed_block, feed_block_ms, match_count, entries)
         VALUES (@feedTx, @publisherMs, @feedBlock, @feedBlockMs, @matchCount, @entries)
         ON CONFLICT(feed_tx) DO UPDATE SET feed_block = excluded.feed_block, feed_block_ms = excluded.feed_block_ms,
           publisher_ms = COALESCE(ticks.publisher_ms, excluded.publisher_ms),
           match_count = COALESCE(ticks.match_count, excluded.match_count),
           entries = COALESCE(ticks.entries, excluded.entries)`,
      )
      .run(row);
  }

  upsertMatchListed(row: MatchListedRow): void {
    this.db
      .prepare(
        `INSERT INTO matches (id, home, away, kickoff_ms, pre_home, pre_draw, pre_away, source)
         VALUES (@matchId, @home, @away, @kickoffMs, @preHome, @preDraw, @preAway, 'feed')
         ON CONFLICT(id) DO UPDATE SET home = COALESCE(matches.home, excluded.home), away = COALESCE(matches.away, excluded.away),
           kickoff_ms = COALESCE(matches.kickoff_ms, excluded.kickoff_ms), pre_home = COALESCE(matches.pre_home, excluded.pre_home),
           pre_draw = COALESCE(matches.pre_draw, excluded.pre_draw), pre_away = COALESCE(matches.pre_away, excluded.pre_away)`,
      )
      .run({
        matchId: row.matchId,
        home: row.home,
        away: row.away,
        kickoffMs: row.kickoffMs,
        preHome: row.preMatchOdds[0],
        preDraw: row.preMatchOdds[1],
        preAway: row.preMatchOdds[2],
      });
  }

  betState(key: BetKey): string | null {
    const row = this.db
      .prepare("SELECT state FROM bets WHERE chain_id = ? AND market = ? AND bet_id = ?")
      .get(key.chainId, key.market, key.betId) as { state: string | null } | undefined;
    return row?.state ?? null;
  }

  upsertBetQueued(row: BetQueuedRow): void {
    this.db
      .prepare(
        `INSERT INTO bets (chain_id, market, bet_id, kind, is_control, bettor, bot_tag, match_id, outcome, stake, odds, seq, queued_ms, due_ms, state, queue_tx)
         VALUES (@chainId, @market, @betId, @kind, @isControl, @bettor, @botTag, @matchId, @outcome, @stake, @odds, @seq, @queuedMs, @dueMs, 'QUEUED', @queueTx)
         ON CONFLICT(chain_id, market, bet_id) DO UPDATE SET kind = excluded.kind, is_control = excluded.is_control,
           bettor = excluded.bettor, bot_tag = excluded.bot_tag, match_id = COALESCE(excluded.match_id, bets.match_id),
           outcome = COALESCE(excluded.outcome, bets.outcome), stake = excluded.stake, odds = COALESCE(excluded.odds, bets.odds),
           seq = excluded.seq, queued_ms = excluded.queued_ms, due_ms = excluded.due_ms, queue_tx = excluded.queue_tx,
           state = COALESCE(bets.state, 'QUEUED')`,
      )
      .run({ ...row, isControl: row.isControl ? 1 : 0 });
  }

  /** Applies a forward state change. Creates a placeholder row if the queue log was not seen. */
  transitionBet(key: BetKey, kind: "book" | "exchange_take", change: BetTransition): boolean {
    const current = this.betState(key);
    if (!shouldTransition(current, change.state)) return false;
    this.db
      .prepare(
        `INSERT INTO bets (chain_id, market, bet_id, kind, state, void_reason, matched_ms, clearing_tick_ms, settled_ms, payout, final_tx)
         VALUES (@chainId, @market, @betId, @kind, @state, @voidReason, @matchedMs, @clearingTickMs, @settledMs, @payout, @finalTx)
         ON CONFLICT(chain_id, market, bet_id) DO UPDATE SET state = excluded.state,
           void_reason = COALESCE(excluded.void_reason, bets.void_reason),
           matched_ms = COALESCE(excluded.matched_ms, bets.matched_ms),
           clearing_tick_ms = COALESCE(excluded.clearing_tick_ms, bets.clearing_tick_ms),
           settled_ms = COALESCE(excluded.settled_ms, bets.settled_ms),
           payout = COALESCE(excluded.payout, bets.payout),
           final_tx = COALESCE(excluded.final_tx, bets.final_tx)`,
      )
      .run({
        ...key,
        kind,
        state: change.state,
        voidReason: change.voidReason ?? null,
        matchedMs: change.matchedMs ?? null,
        clearingTickMs: change.clearingTickMs ?? null,
        settledMs: change.settledMs ?? null,
        payout: change.payout ?? null,
        finalTx: change.finalTx ?? null,
      });
    return true;
  }

  betAmounts(key: BetKey): { stake: number; odds: number } | null {
    const row = this.db
      .prepare("SELECT stake, odds FROM bets WHERE chain_id = ? AND market = ? AND bet_id = ? AND stake IS NOT NULL AND odds IS NOT NULL")
      .get(key.chainId, key.market, key.betId) as { stake: number; odds: number } | undefined;
    return row ?? null;
  }

  takeBettor(key: BetKey): string | null {
    const row = this.db
      .prepare("SELECT bettor FROM bets WHERE chain_id = ? AND market = ? AND bet_id = ?")
      .get(key.chainId, key.market, key.betId) as { bettor: string | null } | undefined;
    return row?.bettor ?? null;
  }

  upsertOffer(row: OfferRow): void {
    this.db
      .prepare(
        `INSERT INTO offers (chain_id, offer_id, maker, bot_tag, match_id, outcome, side, odds, size, persistence, seq_posted, state, post_tx)
         VALUES (@chainId, @offerId, @maker, @botTag, @matchId, @outcome, @side, @odds, @size, @persistence, @seqPosted, 'LIVE', @postTx)
         ON CONFLICT(chain_id, offer_id) DO UPDATE SET maker = excluded.maker, bot_tag = excluded.bot_tag,
           match_id = excluded.match_id, outcome = excluded.outcome, side = excluded.side, odds = excluded.odds,
           size = excluded.size, persistence = excluded.persistence, seq_posted = excluded.seq_posted,
           post_tx = excluded.post_tx, state = COALESCE(offers.state, 'LIVE')`,
      )
      .run(row);
  }

  setOfferState(chainId: number, offerId: number, state: "LAPSED" | "CANCELLED", lapsedSeq: number | null): void {
    this.db
      .prepare(
        `INSERT INTO offers (chain_id, offer_id, state, lapsed_seq) VALUES (?, ?, ?, ?)
         ON CONFLICT(chain_id, offer_id) DO UPDATE SET state = excluded.state, lapsed_seq = COALESCE(excluded.lapsed_seq, offers.lapsed_seq)`,
      )
      .run(chainId, offerId, state, lapsedSeq);
  }

  offer(chainId: number, offerId: number): StoredOffer | null {
    const row = this.db
      .prepare("SELECT match_id, outcome, odds, side FROM offers WHERE chain_id = ? AND offer_id = ? AND match_id IS NOT NULL")
      .get(chainId, offerId) as StoredOffer | undefined;
    return row ?? null;
  }

  insertMiss(row: MissRow): void {
    this.db
      .prepare("INSERT INTO misses (origin_tx, chain_id, kind, detail, at_ms) VALUES (@originTx, @chainId, @kind, @detail, @atMs)")
      .run(row);
  }

  hasMiss(originTx: string, chainId: number, kinds: readonly string[]): boolean {
    const placeholders = kinds.map(() => "?").join(",");
    const row = this.db
      .prepare(`SELECT 1 FROM misses WHERE origin_tx = ? AND chain_id = ? AND kind IN (${placeholders}) LIMIT 1`)
      .get(originTx, chainId, ...kinds);
    return row !== undefined;
  }

  /** A callback that arrives after it was reported missing becomes a late callback. */
  markLate(originTx: string, chainId: number, missingKind: string, lateKind: string, detail: string): void {
    this.db
      .prepare("UPDATE misses SET kind = ?, detail = ? WHERE origin_tx = ? AND chain_id = ? AND kind = ?")
      .run(lateKind, detail, originTx, chainId, missingKind);
  }

  feedBlockMs(originTx: string): number | null {
    const row = this.db.prepare("SELECT block_ms FROM hops WHERE origin_tx = ? AND hop = 'feed'").get(originTx) as
      | { block_ms: number }
      | undefined;
    return row?.block_ms ?? null;
  }

  /** Destination hops already recorded for a feed transaction (their poller may run ahead of the feed's). */
  destinationHops(originTx: string): string[] {
    return this.db.prepare("SELECT hop FROM hops WHERE origin_tx = ? AND hop != 'feed'").pluck().all(originTx) as string[];
  }

  recentFeedHops(sinceMs: number): FeedHopRecord[] {
    return this.db
      .prepare(
        `SELECT f.origin_tx, f.kind, f.block_ms,
           COALESCE((SELECT group_concat(h.hop) FROM hops h WHERE h.origin_tx = f.origin_tx AND h.hop != 'feed'), '') AS hops
         FROM hops f WHERE f.hop = 'feed' AND f.block_ms >= ?`,
      )
      .all(sinceMs) as FeedHopRecord[];
  }

  insertHealth(row: HealthRow): void {
    this.db
      .prepare(
        `INSERT INTO health (at_ms, target, chain_id, reserves, debt, balance, heartbeat_age_ms)
         VALUES (@atMs, @target, @chainId, @reserves, @debt, @balance, @heartbeatAgeMs)`,
      )
      .run(row);
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }
}
