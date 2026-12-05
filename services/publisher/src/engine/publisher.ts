import type { MatchStatusName, PlayKindName, RunMode, TeamCode } from "@whistle/shared";
import { insertMatch, insertPlay, insertTick, setFeedBlockMs, setMatchStatus, type Db } from "@whistle/shared/db";
import type { Address, Hex } from "viem";
import {
  encodeListMatch,
  encodePostPlay,
  encodeTick,
  FEED_GAS,
  sourceRefHash,
  tickGas,
  type ChainReader,
  type OddsTriple,
  type TickEntry,
} from "../chain/feed.js";
import type { TxOutcome, TxSubmitter } from "../chain/nonce-manager.js";
import { systemClock, type Clock } from "../clock.js";
import { silentLogger, type Logger } from "../log.js";
import {
  DEFAULT_ODDS_PARAMS,
  fairOdds,
  inPlayProbabilities,
  outcomeProbabilities,
  preMatchModel,
  toScaledOdds,
  type OddsModelParams,
  type Triple,
} from "../odds/model.js";

export const MAX_TICK_ENTRIES = 8;
const FINAL_STATUSES = new Set<MatchStatusName>(["FINISHED", "ABANDONED"]);
const TICKED_STATUSES = new Set<MatchStatusName>(["LIVE", "HALF_TIME", "FINISHED", "ABANDONED"]);

export interface LiveMatch {
  matchId: number;
  runId: string;
  isGuided: boolean;
  home: string;
  away: string;
  rates: { home: number; away: number };
  status: MatchStatusName;
  seq: number;
  open: boolean;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  redCardsHome: number;
  redCardsAway: number;
  secondHalf: boolean;
  /** Current match minute from the replay clock; falls back to the last posted minute. */
  minuteNow: (() => number) | null;
  lastTickedMs: number;
  /** While true a final match keeps being ticked (the guided run waits for relays to mirror FULL_TIME). */
  hold: boolean;
  /** Heartbeats still owed to a final match before it leaves the tick set. */
  extraTicks: number;
}

export interface ListMatchInput {
  matchId: number;
  runId: string;
  isGuided: boolean;
  home: string;
  away: string;
  kickoffMs: number;
  /** Text hashed into the feed's `sourceRef`, e.g. "statsbomb:3754348". */
  sourceRef: string;
  /** Closing HOME, DRAW, AWAY decimal odds; the model fits goal rates to them. */
  closingOdds: Triple;
  statsbombId: number | null;
  source: string;
  label: string | null;
  feedLagMs: number | null;
  mode: RunMode;
}

export interface PlayInput {
  kind: Exclude<PlayKindName, "LISTED">;
  team: TeamCode;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  open: boolean;
  /** Source event reference text, hashed on-chain and stored as text in `plays.source_ref`. */
  sourceRef: string;
  /** Wall time of the real event, or null for synthetic Plays. */
  trueMs: number | null;
  /** Wall time the Play was due to be posted (true time + feed lag). */
  intendedPostMs: number;
  redCardsHome?: number;
  redCardsAway?: number;
  secondHalf?: boolean;
}

export interface PlayMeta {
  publisherTsMs: number;
}

export interface TickMeta {
  publisherTsMs: number;
  entries: TickEntry[];
}

export function statusAfter(kind: PlayKindName, current: MatchStatusName): MatchStatusName {
  if (kind === "KICK_OFF" || kind === "SECOND_HALF") return "LIVE";
  if (kind === "HALF_TIME") return "HALF_TIME";
  if (kind === "FULL_TIME") return "FINISHED";
  if (kind === "ABANDONED") return "ABANDONED";
  return current;
}

export interface PublisherDeps {
  submitter: TxSubmitter;
  feed: Address;
  db: Db;
  reader: ChainReader | null;
  clock?: Clock;
  log?: Logger;
  tickIntervalMs: number;
  oddsParams?: OddsModelParams;
}

/**
 * Owns the feed: lists matches, posts Plays and sends one heartbeat for every live match each tick interval. All
 * transactions go through one submitter, so calldata is always built against confirmed on-chain state.
 */
export class Publisher {
  private readonly matches = new Map<number, LiveMatch>();
  private readonly dropWaiters = new Map<number, Array<() => void>>();
  private readonly reservedIds = new Set<number>();
  private lastTsMs = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tickInFlight: Promise<void> | null = null;
  private lastTickConfirmedMs: number | null = null;
  private readonly clock: Clock;
  private readonly log: Logger;
  private readonly params: OddsModelParams;

  constructor(private readonly deps: PublisherDeps) {
    this.clock = deps.clock ?? systemClock;
    this.log = deps.log ?? silentLogger;
    this.params = deps.oddsParams ?? DEFAULT_ODDS_PARAMS;
  }

  /** Aligns the strictly increasing publisher clock with the feed's last accepted timestamp. */
  async init(): Promise<void> {
    if (this.deps.reader) this.lastTsMs = Math.max(this.lastTsMs, await this.deps.reader.lastPublisherTsMs());
  }

  get lastTickMs(): number | null {
    return this.lastTickConfirmedMs;
  }

  liveMatches(): LiveMatch[] {
    return [...this.matches.values()];
  }

  getMatch(matchId: number): LiveMatch | undefined {
    return this.matches.get(matchId);
  }

  /** Reserves a feed match id in [from, to), consulting both the database and ids handed out in this process. */
  allocateMatchId(from: number, to: number): number {
    const row = this.deps.db.prepare("SELECT MAX(id) AS id FROM matches WHERE id >= ? AND id < ?").get(from, to) as { id: number | null };
    let next = row.id === null ? from : row.id + 1;
    while (this.reservedIds.has(next)) next += 1;
    if (next >= to) throw new RangeError(`match id range [${from}, ${to}) exhausted`);
    this.reservedIds.add(next);
    return next;
  }

  /** Strictly increasing publisher timestamp (F-01 AC4). */
  nextPublisherTs(): number {
    this.lastTsMs = Math.max(this.clock.nowMs(), this.lastTsMs + 1);
    return this.lastTsMs;
  }

  preMatchOdds(closing: Triple): { rates: { home: number; away: number }; fair: OddsTriple } {
    const { rates } = preMatchModel(closing, this.params);
    const probabilities = outcomeProbabilities(rates.home, rates.away, 0, 0, this.params.maxGoals);
    return { rates: { home: rates.home, away: rates.away }, fair: toScaledOdds(fairOdds(probabilities, this.params)) };
  }

  async listMatch(input: ListMatchInput, intendedPostMs = this.clock.nowMs()): Promise<TxOutcome<PlayMeta>> {
    const { rates, fair } = this.preMatchOdds(input.closingOdds);
    const sourceRef = sourceRefHash(input.sourceRef);
    insertMatch(this.deps.db, {
      id: input.matchId,
      statsbomb_id: input.statsbombId,
      home: input.home,
      away: input.away,
      kickoff_ms: input.kickoffMs,
      pre_home: fair[0],
      pre_draw: fair[1],
      pre_away: fair[2],
      source: input.source,
      status: "NONE",
      run_id: input.runId,
      is_guided: input.isGuided ? 1 : 0,
      label: input.label,
      feed_lag_ms: input.feedLagMs,
      mode: input.mode,
    });
    const outcome = await this.deps.submitter.submit<PlayMeta>({
      label: `listMatch ${input.matchId}`,
      lane: "ordered",
      build: () => {
        const publisherTsMs = this.nextPublisherTs();
        const data = encodeListMatch(
          { matchId: input.matchId, home: input.home, away: input.away, kickoffMs: input.kickoffMs, sourceRef, preMatchOdds: fair },
          publisherTsMs,
        );
        return { request: { to: this.deps.feed, data, gas: FEED_GAS.listMatch }, meta: { publisherTsMs } };
      },
    });
    if (!outcome) throw new Error("listMatch job was skipped");

    this.matches.set(input.matchId, {
      matchId: input.matchId,
      runId: input.runId,
      isGuided: input.isGuided,
      home: input.home,
      away: input.away,
      rates,
      status: "SCHEDULED",
      seq: 1,
      open: true,
      homeGoals: 0,
      awayGoals: 0,
      minute: 0,
      redCardsHome: 0,
      redCardsAway: 0,
      secondHalf: false,
      minuteNow: null,
      lastTickedMs: 0,
      hold: false,
      extraTicks: 0,
    });
    setMatchStatus(this.deps.db, input.matchId, "SCHEDULED");
    insertPlay(this.deps.db, {
      run_id: input.runId,
      match_id: input.matchId,
      seq: 1,
      kind: "LISTED",
      team: 0,
      home_goals: 0,
      away_goals: 0,
      minute: 0,
      open: 1,
      true_ms: null,
      intended_post_ms: intendedPostMs,
      sent_ms: outcome.sentMs,
      feed_tx: outcome.hash,
      feed_block: Number(outcome.blockNumber),
      feed_block_ms: null,
      source_ref: input.sourceRef,
      status: "SCHEDULED",
      publisher_ms: outcome.meta.publisherTsMs,
    });
    this.fillBlockTime(outcome.hash, outcome.blockNumber);
    return outcome;
  }

  /** Registers a match that is already listed on-chain (resume after a restart). */
  adopt(match: Omit<LiveMatch, "lastTickedMs" | "hold" | "extraTicks">): void {
    this.reservedIds.add(match.matchId);
    this.matches.set(match.matchId, { ...match, lastTickedMs: 0, hold: false, extraTicks: FINAL_STATUSES.has(match.status) ? 1 : 0 });
  }

  setMinuteSource(matchId: number, minuteNow: () => number): void {
    const match = this.matches.get(matchId);
    if (match) match.minuteNow = minuteNow;
  }

  async postPlay(matchId: number, play: PlayInput): Promise<TxOutcome<PlayMeta>> {
    const match = this.matches.get(matchId);
    if (!match) throw new Error(`match ${matchId} is not live in this publisher`);
    const sourceRef = sourceRefHash(play.sourceRef);
    const outcome = await this.deps.submitter.submit<PlayMeta>({
      label: `${play.kind} ${matchId}`,
      lane: "ordered",
      build: () => {
        const publisherTsMs = this.nextPublisherTs();
        const data = encodePostPlay(
          {
            matchId,
            kind: play.kind,
            team: play.team,
            homeGoals: play.homeGoals,
            awayGoals: play.awayGoals,
            minute: play.minute,
            open: play.open,
            sourceRef,
          },
          publisherTsMs,
        );
        return { request: { to: this.deps.feed, data, gas: FEED_GAS.postPlay }, meta: { publisherTsMs } };
      },
    });
    if (!outcome) throw new Error(`${play.kind} job was skipped`);

    match.seq += 1;
    match.status = statusAfter(play.kind, match.status);
    match.open = play.open;
    match.homeGoals = play.homeGoals;
    match.awayGoals = play.awayGoals;
    match.minute = play.minute;
    if (play.redCardsHome !== undefined) match.redCardsHome = play.redCardsHome;
    if (play.redCardsAway !== undefined) match.redCardsAway = play.redCardsAway;
    if (play.secondHalf !== undefined) match.secondHalf = play.secondHalf;
    if (play.kind === "HALF_TIME" || play.kind === "SECOND_HALF") match.secondHalf = true;
    if (FINAL_STATUSES.has(match.status)) match.extraTicks = 1;

    setMatchStatus(this.deps.db, matchId, match.status);
    insertPlay(this.deps.db, {
      run_id: match.runId,
      match_id: matchId,
      seq: match.seq,
      kind: play.kind,
      team: play.team,
      home_goals: play.homeGoals,
      away_goals: play.awayGoals,
      minute: play.minute,
      open: play.open ? 1 : 0,
      true_ms: play.trueMs,
      intended_post_ms: play.intendedPostMs,
      sent_ms: outcome.sentMs,
      feed_tx: outcome.hash,
      feed_block: Number(outcome.blockNumber),
      feed_block_ms: null,
      source_ref: play.sourceRef,
      status: match.status,
      publisher_ms: outcome.meta.publisherTsMs,
    });
    this.fillBlockTime(outcome.hash, outcome.blockNumber);
    return outcome;
  }

  /** Keeps a finished match in the heartbeat set until `release` (guided run waiting for relays). */
  hold(matchId: number): void {
    const match = this.matches.get(matchId);
    if (match) match.hold = true;
  }

  /** Lets a held match leave the heartbeat set after one more confirmed heartbeat. */
  release(matchId: number): void {
    const match = this.matches.get(matchId);
    if (!match) return;
    match.hold = false;
    match.extraTicks = Math.max(1, match.extraTicks);
  }

  /** Drops a match without further heartbeats (failed listing or a match that was never live). */
  forget(matchId: number): void {
    if (this.matches.delete(matchId)) this.notifyDropped(matchId);
  }

  /** Resolves once the match has left the heartbeat set. */
  whenDropped(matchId: number): Promise<void> {
    if (!this.matches.has(matchId)) return Promise.resolve();
    return new Promise((resolve) => {
      const waiters = this.dropWaiters.get(matchId) ?? [];
      waiters.push(resolve);
      this.dropWaiters.set(matchId, waiters);
    });
  }

  fairOddsFor(match: LiveMatch): OddsTriple {
    const minute = match.minuteNow ? Math.max(match.minute, match.minuteNow()) : match.minute;
    const probabilities = inPlayProbabilities(
      match.rates,
      {
        status: match.status,
        minute,
        homeGoals: match.homeGoals,
        awayGoals: match.awayGoals,
        redCardsHome: match.redCardsHome,
        redCardsAway: match.redCardsAway,
        secondHalf: match.secondHalf,
      },
      this.params,
    );
    return toScaledOdds(fairOdds(probabilities, this.params));
  }

  private tickable(): LiveMatch[] {
    return [...this.matches.values()]
      .filter((m) => TICKED_STATUSES.has(m.status) && (!FINAL_STATUSES.has(m.status) || m.hold || m.extraTicks > 0))
      .sort((a, b) => a.lastTickedMs - b.lastTickedMs || a.matchId - b.matchId)
      .slice(0, MAX_TICK_ENTRIES);
  }

  startTicking(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => this.tickNow(), this.deps.tickIntervalMs);
  }

  stopTicking(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
  }

  /** Sends one heartbeat unless one is already queued or in flight (heartbeats coalesce under backpressure). */
  tickNow(): Promise<void> | null {
    if (this.tickInFlight || this.tickable().length === 0) return null;
    this.tickInFlight = this.sendTick()
      .catch((err: unknown) => this.log.error({ err: String(err) }, "heartbeat failed"))
      .finally(() => {
        this.tickInFlight = null;
      });
    return this.tickInFlight;
  }

  private async sendTick(): Promise<void> {
    const outcome = await this.deps.submitter.submit<TickMeta>({
      label: "tick",
      lane: "tick",
      build: () => {
        const due = this.tickable();
        if (due.length === 0) return null;
        const entries: TickEntry[] = due.map((m) => ({ matchId: m.matchId, seq: m.seq, open: m.open, fairOdds: this.fairOddsFor(m) }));
        const publisherTsMs = this.nextPublisherTs();
        return {
          request: { to: this.deps.feed, data: encodeTick(entries, publisherTsMs), gas: tickGas(entries.length) },
          meta: { publisherTsMs, entries },
        };
      },
    });
    if (!outcome) return;
    const { entries, publisherTsMs } = outcome.meta;
    this.lastTickConfirmedMs = publisherTsMs;
    const first = this.matches.get(entries[0]?.matchId ?? -1);
    insertTick(this.deps.db, {
      feed_tx: outcome.hash,
      run_id: first?.runId ?? null,
      publisher_ms: publisherTsMs,
      sent_ms: outcome.sentMs,
      feed_block: Number(outcome.blockNumber),
      feed_block_ms: null,
      match_count: entries.length,
      entries: JSON.stringify(entries),
    });
    this.fillBlockTime(outcome.hash, outcome.blockNumber);
    for (const entry of entries) {
      const match = this.matches.get(entry.matchId);
      if (!match) continue;
      match.lastTickedMs = publisherTsMs;
      if (FINAL_STATUSES.has(match.status) && !match.hold && entry.seq === match.seq) {
        match.extraTicks -= 1;
        if (match.extraTicks <= 0) {
          this.matches.delete(match.matchId);
          this.notifyDropped(match.matchId);
        }
      }
    }
  }

  private notifyDropped(matchId: number): void {
    for (const resolve of this.dropWaiters.get(matchId) ?? []) resolve();
    this.dropWaiters.delete(matchId);
  }

  private fillBlockTime(hash: Hex, blockNumber: bigint): void {
    const reader = this.deps.reader;
    if (!reader) return;
    reader
      .blockTimestampMs(blockNumber)
      .then((ms) => setFeedBlockMs(this.deps.db, hash, ms))
      .catch((err: unknown) => this.log.warn({ err: String(err), hash }, "could not read feed block time"));
  }
}
