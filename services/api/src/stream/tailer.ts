import { z } from "zod";
import {
  playKindSchema,
  sseBetSchema,
  sseGuidedSchema,
  sseMirroredSchema,
  ssePlaySchema,
  sseRunSchema,
  sseTickSchema,
  type Deployments,
  type SseEventType,
} from "@whistle/shared";
import type { BetRow, Db, GuidedStepRow, HopRow, OfferRow, PlayRow, RunRow, TickRow } from "@whistle/shared/db";
import { healthSnapshot } from "../health.js";
import { playStatus } from "../play-status.js";
import { toBetItem, toSseOffer } from "../records.js";

export interface StreamEvent {
  id: number;
  type: SseEventType;
  data: unknown;
}

export type StreamListener = (event: StreamEvent) => void;

export interface TailerOptions {
  pollMs?: number;
  ringSize?: number;
  healthMinIntervalMs?: number;
  batch?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}

const TERMINAL_BET_STATES = new Set(["VOIDED", "LOST", "CLAIMED"]);
const TERMINAL_OFFER_STATES = new Set(["CANCELLED", "SETTLED"]);

const tickEntriesSchema = z.array(
  z.object({
    matchId: z.number().int(),
    seq: z.number().int(),
    open: z.boolean(),
    fairOdds: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
  }),
);

function betKey(row: Pick<BetRow, "chain_id" | "market" | "bet_id">): string {
  return `${row.chain_id}:${row.market}:${row.bet_id}`;
}

function betSignature(row: BetRow): string {
  return [row.state, row.void_reason, row.matched_ms, row.final_tx, row.payout, row.match_id, row.odds].join("|");
}

function offerSignature(row: OfferRow): string {
  return [row.state, row.lapsed_seq, row.match_id].join("|");
}

/**
 * Produces the SSE stream by tailing SQLite (BUILD_SPEC): one poll loop per API process, every 250 ms, keyed on
 * autoincrement ids or rowids. Bets and offers change in place, so rows that can still change are watched by
 * signature. `PRAGMA data_version` skips polls when no other connection has committed.
 */
export class DbTailer {
  private readonly listeners = new Set<StreamListener>();
  private readonly ring: StreamEvent[] = [];
  private nextId = 1;
  private timer: NodeJS.Timeout | null = null;
  private dataVersion = -1;
  private cursor = { plays: 0, ticks: 0, hops: 0, guided: 0, runs: 0, health: 0, bets: 0, offers: 0 };
  private readonly watchedBets = new Map<string, string>();
  private readonly watchedOffers = new Map<string, string>();
  private readonly openRuns = new Map<string, number | null>();
  private healthPending = false;
  private lastHealthMs = 0;
  private readonly opts: Required<Omit<TailerOptions, "onError">> & Pick<TailerOptions, "onError">;

  constructor(
    private readonly db: Db,
    private readonly deployments: () => Deployments | null,
    opts: TailerOptions = {},
  ) {
    this.opts = {
      pollMs: opts.pollMs ?? 250,
      ringSize: opts.ringSize ?? 1_000,
      healthMinIntervalMs: opts.healthMinIntervalMs ?? 5_000,
      batch: opts.batch ?? 500,
      now: opts.now ?? Date.now,
      onError: opts.onError,
    };
    this.prime();
  }

  private max(sql: string): number {
    const v = this.db.prepare(sql).pluck().get();
    return typeof v === "number" ? v : 0;
  }

  private prime(): void {
    this.cursor = {
      plays: this.max("SELECT MAX(id) FROM plays"),
      ticks: this.max("SELECT MAX(rowid) FROM ticks"),
      hops: this.max("SELECT MAX(id) FROM hops"),
      guided: this.max("SELECT MAX(id) FROM guided_steps"),
      runs: this.max("SELECT MAX(rowid) FROM runs"),
      health: this.max("SELECT MAX(rowid) FROM health"),
      bets: this.max("SELECT MAX(rowid) FROM bets"),
      offers: this.max("SELECT MAX(rowid) FROM offers"),
    };
    for (const row of this.db.prepare("SELECT * FROM bets WHERE state NOT IN ('VOIDED','LOST','CLAIMED') OR state IS NULL").all() as BetRow[]) {
      this.watchedBets.set(betKey(row), betSignature(row));
    }
    for (const row of this.db.prepare("SELECT * FROM offers WHERE state NOT IN ('CANCELLED','SETTLED') OR state IS NULL").all() as OfferRow[]) {
      this.watchedOffers.set(`${row.chain_id}:${row.offer_id}`, offerSignature(row));
    }
    for (const row of this.db.prepare("SELECT id, ended_ms FROM runs WHERE ended_ms IS NULL").all() as Pick<RunRow, "id" | "ended_ms">[]) {
      this.openRuns.set(row.id, row.ended_ms);
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.pollOnce();
      } catch (err) {
        this.opts.onError?.(err);
      }
    }, this.opts.pollMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  subscribe(listener: StreamListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  /** Events after `lastId` still held in the replay buffer, for `Last-Event-ID` reconnects. */
  since(lastId: number): StreamEvent[] {
    return this.ring.filter((e) => e.id > lastId);
  }

  get lastEventId(): number {
    return this.nextId - 1;
  }

  private emit(type: SseEventType, data: unknown): void {
    const event: StreamEvent = { id: this.nextId++, type, data };
    this.ring.push(event);
    if (this.ring.length > this.opts.ringSize) this.ring.shift();
    for (const listener of this.listeners) listener(event);
  }

  pollOnce(): void {
    const version = this.db.pragma("data_version", { simple: true });
    const changed = version !== this.dataVersion;
    this.dataVersion = typeof version === "number" ? version : -1;
    if (changed) {
      this.pollRuns();
      this.pollPlays();
      this.pollTicks();
      this.pollHops();
      this.pollBets();
      this.pollOffers();
      this.pollGuided();
      if (this.max("SELECT MAX(rowid) FROM health") > this.cursor.health) {
        this.cursor.health = this.max("SELECT MAX(rowid) FROM health");
        this.healthPending = true;
      }
    }
    const now = this.opts.now();
    if (this.healthPending && now - this.lastHealthMs >= this.opts.healthMinIntervalMs) {
      this.healthPending = false;
      this.lastHealthMs = now;
      this.emit("health", healthSnapshot(this.db, this.deployments(), now));
    }
  }

  private playPayload(row: PlayRow): unknown {
    const kind = playKindSchema.safeParse(row.kind);
    if (!kind.success) return null;
    const parsed = ssePlaySchema.safeParse({
      matchId: row.match_id,
      seq: row.seq,
      kind: kind.data,
      team: row.team,
      homeGoals: row.home_goals,
      awayGoals: row.away_goals,
      minute: row.minute,
      open: row.open === 1,
      status: playStatus(this.db, row),
      trueMs: row.true_ms,
      postedMs: row.feed_block_ms,
      feedTx: row.feed_tx,
    });
    return parsed.success ? parsed.data : null;
  }

  private pollPlays(): void {
    const rows = this.db.prepare("SELECT * FROM plays WHERE id > ? ORDER BY id LIMIT ?").all(this.cursor.plays, this.opts.batch) as PlayRow[];
    for (const row of rows) {
      this.cursor.plays = row.id;
      const payload = this.playPayload(row);
      if (payload) this.emit("play", payload);
    }
  }

  private pollTicks(): void {
    const rows = this.db
      .prepare("SELECT rowid AS rid, * FROM ticks WHERE rowid > ? ORDER BY rowid LIMIT ?")
      .all(this.cursor.ticks, this.opts.batch) as Array<TickRow & { rid: number }>;
    for (const row of rows) {
      this.cursor.ticks = row.rid;
      if (!row.entries) continue;
      const entries = tickEntriesSchema.safeParse(JSON.parse(row.entries));
      if (!entries.success) continue;
      const parsed = sseTickSchema.safeParse({ publisherMs: row.publisher_ms, feedTx: row.feed_tx, matches: entries.data });
      if (parsed.success) this.emit("tick", parsed.data);
    }
  }

  private pollHops(): void {
    const rows = this.db.prepare("SELECT * FROM hops WHERE id > ? ORDER BY id LIMIT ?").all(this.cursor.hops, this.opts.batch * 2) as HopRow[];
    const feedMs = this.db.prepare("SELECT block_ms FROM hops WHERE origin_tx = ? AND hop = 'feed'").pluck();
    const playOf = this.db.prepare("SELECT * FROM plays WHERE feed_tx = ? LIMIT 1");
    for (const row of rows) {
      this.cursor.hops = row.id;
      if (row.hop === "feed") {
        if (row.kind !== "play") continue;
        const play = playOf.get(row.origin_tx) as PlayRow | undefined;
        const payload = play ? this.playPayload({ ...play, feed_block_ms: play.feed_block_ms ?? row.block_ms }) : null;
        if (payload) this.emit("play", payload);
        continue;
      }
      if (row.block_ms === null) continue;
      const origin = feedMs.get(row.origin_tx);
      const play = row.kind === "play" ? (playOf.get(row.origin_tx) as PlayRow | undefined) : undefined;
      const parsed = sseMirroredSchema.safeParse({
        originTx: row.origin_tx,
        kind: row.kind,
        hop: row.hop,
        chainId: row.chain_id,
        tx: row.tx,
        blockMs: row.block_ms,
        deltaMs: typeof origin === "number" ? row.block_ms - origin : null,
        ...(play ? { matchId: play.match_id, seq: play.seq } : {}),
      });
      if (parsed.success) this.emit("mirrored", parsed.data);
    }
  }

  private emitBet(row: BetRow): void {
    const item = toBetItem(row);
    if (!item) return;
    const parsed = sseBetSchema.safeParse(item);
    if (parsed.success) this.emit("bet", parsed.data);
  }

  private pollBets(): void {
    const fresh = this.db
      .prepare("SELECT rowid AS rid, * FROM bets WHERE rowid > ? ORDER BY rowid LIMIT ?")
      .all(this.cursor.bets, this.opts.batch) as Array<BetRow & { rid: number }>;
    const seen = new Set<string>();
    for (const row of fresh) {
      this.cursor.bets = row.rid;
      const key = betKey(row);
      seen.add(key);
      if (!TERMINAL_BET_STATES.has(row.state)) this.watchedBets.set(key, betSignature(row));
      this.emitBet(row);
    }
    if (this.watchedBets.size === 0) return;
    const watched = this.db.prepare("SELECT * FROM bets WHERE state NOT IN ('VOIDED','LOST','CLAIMED') OR state IS NULL").all() as BetRow[];
    const stillOpen = new Set<string>();
    for (const row of watched) {
      const key = betKey(row);
      stillOpen.add(key);
      if (seen.has(key)) continue;
      const sig = betSignature(row);
      if (this.watchedBets.get(key) !== sig) {
        this.watchedBets.set(key, sig);
        this.emitBet(row);
      }
    }
    const one = this.db.prepare("SELECT * FROM bets WHERE chain_id = ? AND market = ? AND bet_id = ?");
    for (const key of [...this.watchedBets.keys()]) {
      if (stillOpen.has(key)) continue;
      this.watchedBets.delete(key);
      if (seen.has(key)) continue;
      const [chainId, market, betId] = key.split(":");
      const row = one.get(Number(chainId), market, Number(betId)) as BetRow | undefined;
      if (row) this.emitBet(row);
    }
  }

  private pollOffers(): void {
    const fresh = this.db
      .prepare("SELECT rowid AS rid, * FROM offers WHERE rowid > ? ORDER BY rowid LIMIT ?")
      .all(this.cursor.offers, this.opts.batch) as Array<OfferRow & { rid: number }>;
    const seen = new Set<string>();
    for (const row of fresh) {
      this.cursor.offers = row.rid;
      const key = `${row.chain_id}:${row.offer_id}`;
      seen.add(key);
      if (!TERMINAL_OFFER_STATES.has(row.state)) this.watchedOffers.set(key, offerSignature(row));
      const payload = toSseOffer(row);
      if (payload) this.emit("offer", payload);
    }
    if (this.watchedOffers.size === 0) return;
    const one = this.db.prepare("SELECT * FROM offers WHERE chain_id = ? AND offer_id = ?");
    for (const [key, sig] of [...this.watchedOffers]) {
      if (seen.has(key)) continue;
      const [chainId, offerId] = key.split(":");
      const row = one.get(Number(chainId), Number(offerId)) as OfferRow | undefined;
      if (!row) continue;
      const next = offerSignature(row);
      if (next === sig) continue;
      if (TERMINAL_OFFER_STATES.has(row.state)) this.watchedOffers.delete(key);
      else this.watchedOffers.set(key, next);
      const payload = toSseOffer(row);
      if (payload) this.emit("offer", payload);
    }
  }

  private emitRun(row: Pick<RunRow, "id" | "mode" | "started_ms" | "ended_ms">): void {
    const parsed = sseRunSchema.safeParse({ runId: row.id, mode: row.mode, startedMs: row.started_ms, endedMs: row.ended_ms });
    if (parsed.success) this.emit("run", parsed.data);
  }

  private pollRuns(): void {
    const fresh = this.db
      .prepare("SELECT rowid AS rid, id, mode, started_ms, ended_ms FROM runs WHERE rowid > ? ORDER BY rowid")
      .all(this.cursor.runs) as Array<RunRow & { rid: number }>;
    for (const row of fresh) {
      this.cursor.runs = row.rid;
      if (row.ended_ms === null) this.openRuns.set(row.id, null);
      this.emitRun(row);
    }
    if (this.openRuns.size === 0) return;
    const one = this.db.prepare("SELECT id, mode, started_ms, ended_ms FROM runs WHERE id = ?");
    for (const id of [...this.openRuns.keys()]) {
      const row = one.get(id) as RunRow | undefined;
      if (!row || row.ended_ms === null) continue;
      this.openRuns.delete(id);
      this.emitRun(row);
    }
  }

  private pollGuided(): void {
    const rows = this.db
      .prepare(
        `SELECT s.*, r.match_id FROM guided_steps s LEFT JOIN guided_runs r ON r.id = s.guided_id
         WHERE s.id > ? ORDER BY s.id LIMIT ?`,
      )
      .all(this.cursor.guided, this.opts.batch) as Array<GuidedStepRow & { match_id: number | null }>;
    for (const row of rows) {
      this.cursor.guided = row.id;
      const parsed = sseGuidedSchema.safeParse({
        guidedId: row.guided_id,
        matchId: row.match_id,
        step: row.step,
        atMs: row.at_ms,
        ...(row.chain_id === null ? {} : { chainId: row.chain_id }),
        ...(row.tx === null ? {} : { tx: row.tx }),
        ...(row.detail === null ? {} : { detail: row.detail }),
      });
      if (parsed.success) this.emit("guided", parsed.data);
    }
  }
}
