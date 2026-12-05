import { randomUUID } from "node:crypto";
import { errorText } from "@whistle/shared";
import { insertRun, type Db } from "@whistle/shared/db";
import { systemClock, type Clock } from "../clock.js";
import type { Publisher } from "../engine/publisher.js";
import type { RunParams, TruthSink } from "../engine/replay-runner.js";
import { silentLogger, type Logger } from "../log.js";
import { fairOdds, outcomeProbabilities, type Triple } from "../odds/model.js";
import { diffMatch, fetchLiveMatches, initialState, providerOdds, type FdMatch, type FootballDataClientOptions, type LivePlay, type LiveState } from "./football-data.js";

export const LIVE_MATCH_ID_RANGE = [10_000, 100_000] as const;
/** 20 calls per minute on the livescores plan (football-data.org pricing, December 2026): one call every 3.1 s. */
export const LIVE_POLL_MS = 3_100;
/**
 * Goal rates used when the provider returns no odds (the odds add-on is a separate purchase): roughly the home and away
 * goals per match of a top European league. Labelled as a prior in `matches.source`.
 */
const PRIOR_RATES = { home: 1.5, away: 1.2 };

interface Tracked {
  matchId: number;
  state: LiveState;
  betStartTimer: ReturnType<typeof setTimeout> | null;
}

export interface LiveAdapterDeps {
  publisher: Publisher;
  truth: TruthSink;
  db: Db;
  client: FootballDataClientOptions;
  params: RunParams;
  maxMatches: number;
  clock?: Clock;
  log?: Logger;
}

/**
 * Live adapter for football-data.org v4 (PRD 15.1.5). Disabled unless `LIVE_ADAPTER_ENABLED`. Lists each live match on
 * first sight, then posts the Plays found by diffing consecutive polls. Feed lag is measured, not modelled: `true_ms`
 * is the provider's `lastUpdated`.
 */
export class LiveAdapter {
  private readonly tracked = new Map<number, Tracked>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private runId: string | null = null;
  private stopped = false;
  private readonly clock: Clock;
  private readonly log: Logger;

  constructor(private readonly deps: LiveAdapterDeps) {
    this.clock = deps.clock ?? systemClock;
    this.log = (deps.log ?? silentLogger).child({ component: "live" });
  }

  start(): void {
    this.stopped = false;
    void this.poll();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    for (const t of this.tracked.values()) if (t.betStartTimer) clearTimeout(t.betStartTimer);
  }

  private ensureRun(): string {
    if (this.runId) return this.runId;
    this.runId = `run-${randomUUID()}`;
    insertRun(this.deps.db, {
      id: this.runId,
      started_ms: this.clock.nowMs(),
      mode: "live",
      feed_lag_ms: null,
      tick_interval_ms: this.deps.params.tickIntervalMs,
      bet_delay_ms: this.deps.params.betDelayMs,
      skew_ms: this.deps.params.skewMs,
      git_commit: this.deps.params.gitCommit,
      notes: "live football-data.org v4",
    });
    return this.runId;
  }

  async poll(): Promise<void> {
    try {
      const { matches, remaining } = await fetchLiveMatches(this.deps.client, this.clock.nowMs());
      if (remaining !== null && remaining <= 1) this.log.warn({ remaining }, "football-data.org request budget nearly used");
      for (const match of matches) await this.handle(match);
    } catch (err) {
      this.log.error({ err: errorText(err) }, "live poll failed");
    } finally {
      if (!this.stopped) this.timer = setTimeout(() => void this.poll(), LIVE_POLL_MS);
    }
  }

  async handle(match: FdMatch): Promise<void> {
    let tracked = this.tracked.get(match.id);
    if (!tracked) {
      const live = ["IN_PLAY", "PAUSED", "EXTRA_TIME", "PENALTY_SHOOTOUT"].includes(match.status);
      const active = [...this.tracked.values()].filter((t) => t.state.phase !== "finished" && t.state.phase !== "abandoned").length;
      if (!live || active >= this.deps.maxMatches) return;
      tracked = await this.list(match);
      if (!tracked) return;
    }
    const { plays, state } = diffMatch(tracked.state, match, this.clock.nowMs());
    tracked.state = state;
    for (const play of plays) await this.post(tracked, play);
  }

  private async list(match: FdMatch): Promise<Tracked | undefined> {
    const { publisher } = this.deps;
    const runId = this.ensureRun();
    const matchId = publisher.allocateMatchId(...LIVE_MATCH_ID_RANGE);
    const fromProvider = providerOdds(match);
    const hasOdds = fromProvider !== null;
    const closing: Triple = fromProvider ?? fairOdds(outcomeProbabilities(PRIOR_RATES.home, PRIOR_RATES.away));
    try {
      await publisher.listMatch({
        matchId,
        runId,
        isGuided: false,
        home: match.homeTeam.name ?? `Team ${match.homeTeam.id}`,
        away: match.awayTeam.name ?? `Team ${match.awayTeam.id}`,
        kickoffMs: Date.parse(match.utcDate),
        sourceRef: `football-data:${match.id}`,
        closingOdds: closing,
        statsbombId: null,
        source: hasOdds ? "football-data.org" : "football-data.org (prior odds)",
        label: null,
        feedLagMs: null,
        mode: "live",
      });
    } catch (err) {
      this.log.error({ err: errorText(err), providerId: match.id }, "could not list live match");
      return undefined;
    }
    const tracked: Tracked = { matchId, state: initialState(), betStartTimer: null };
    this.tracked.set(match.id, tracked);
    return tracked;
  }

  private async post(tracked: Tracked, play: LivePlay): Promise<void> {
    if (tracked.betStartTimer) {
      clearTimeout(tracked.betStartTimer);
      tracked.betStartTimer = null;
    }
    const runId = this.ensureRun();
    if (play.kind !== "KICK_OFF") {
      this.deps.truth.broadcast({ type: "truth", runId, matchId: tracked.matchId, playKind: play.kind, team: play.team, trueMs: play.providerMs });
    }
    try {
      await this.deps.publisher.postPlay(tracked.matchId, {
        kind: play.kind,
        team: play.team,
        homeGoals: play.homeGoals,
        awayGoals: play.awayGoals,
        minute: play.minute,
        open: play.open,
        sourceRef: play.sourceRef,
        trueMs: play.providerMs,
        intendedPostMs: this.clock.nowMs(),
        redCardsHome: tracked.state.redHome,
        redCardsAway: tracked.state.redAway,
      });
    } catch (err) {
      this.log.error({ err: errorText(err), kind: play.kind, matchId: tracked.matchId }, "live play not posted");
      return;
    }
    const reopens = ["GOAL", "OWN_GOAL", "PENALTY_SCORED", "RED_CARD", "VAR_DECISION"].includes(play.kind);
    if (!reopens) return;
    tracked.betStartTimer = setTimeout(() => {
      tracked.betStartTimer = null;
      const current = this.deps.publisher.getMatch(tracked.matchId);
      if (!current || current.open || current.status !== "LIVE") return;
      this.deps.publisher
        .postPlay(tracked.matchId, {
          kind: "BET_START",
          team: 0,
          homeGoals: current.homeGoals,
          awayGoals: current.awayGoals,
          minute: current.minute,
          open: true,
          sourceRef: `synthetic:bet_start:${play.sourceRef}`,
          trueMs: null,
          intendedPostMs: this.clock.nowMs(),
        })
        .catch((err: unknown) => this.log.error({ err: errorText(err), matchId: tracked.matchId }, "live bet start not posted"));
    }, this.deps.params.reopenDelayMs);
  }
}
