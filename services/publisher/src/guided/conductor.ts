import { randomUUID } from "node:crypto";
import { CHAIN, condensedReplayLabel, errorText, type GuidedRun, type GuidedStepName, type OutcomeName } from "@whistle/shared";
import {
  endRun,
  getActiveGuidedRun,
  getGuidedSteps,
  insertGuidedRun,
  insertGuidedStep,
  insertRun,
  updateGuidedRun,
  type Db,
  type GuidedRunRow,
} from "@whistle/shared/db";
import type { Hex } from "viem";
import type { ChainReader, HouseBookLimits } from "../chain/feed.js";
import { systemClock, type Clock } from "../clock.js";
import { silentLogger, type Logger } from "../log.js";
import { fairOdds, inPlayProbabilities, preMatchModel } from "../odds/model.js";
import { RealTimeScheduler, type ScheduledAction } from "../replay/real-time.js";
import type { ReplayMatch, ReplaySet } from "../replay/replay-set.js";
import { FinalPlayNotMirroredError, MIRROR_CHAINS, type Publisher } from "../engine/publisher.js";
import type { RunParams, TruthSink } from "../engine/replay-runner.js";

export const GUIDED_MATCH_ID_RANGE = [900_000, 1_000_000] as const;

/** Offsets from the start of a guided run (BUILD_SPEC "Guided run"). */
export interface GuidedTimings {
  kickoffAtMs: number;
  goalTrueAtMs: number;
  fullTimeAtMs: number;
  feedLagMs: number;
  reopenDelayMs: number;
  mirrorPollMs: number;
  /** Includes the final-Play reposts: the first after `finalRepostAfterMs`, the rest spread until this deadline. */
  mirrorTimeoutMs: number;
  finalRepostAfterMs: number;
  /** How long `done` waits for the bots service to settle the books and claim on every chain. */
  botsTimeoutMs: number;
  /** Deadline for the vault and book reads that size the guided goal; past it the run uses the fallback pick. */
  houseReadTimeoutMs: number;
  /** How long the run waits, after FULL_TIME is mirrored, for the match to leave the heartbeat set. */
  dropTimeoutMs: number;
}

export const DEFAULT_GUIDED_TIMINGS: GuidedTimings = {
  kickoffAtMs: 2_000,
  goalTrueAtMs: 30_000,
  fullTimeAtMs: 50_000,
  feedLagMs: 1_500,
  reopenDelayMs: 4_000,
  mirrorPollMs: 500,
  mirrorTimeoutMs: 60_000,
  finalRepostAfterMs: 30_000,
  botsTimeoutMs: 45_000,
  houseReadTimeoutMs: 5_000,
  dropTimeoutMs: 30_000,
};

/** Stakes in USDC base units: the demo wallet's guided bet per book and the courtside snipe per market. */
export interface GuidedStakes {
  guided: bigint;
  snipe: bigint;
}

export const DEFAULT_GUIDED_STAKES: GuidedStakes = { guided: 500_000n, snipe: 1_000_000n };


export interface GuidedDeps {
  publisher: Publisher;
  truth: TruthSink;
  db: Db;
  reader: ChainReader | null;
  replaySet: ReplaySet;
  params: RunParams;
  clock?: Clock;
  log?: Logger;
  timings?: Partial<GuidedTimings>;
  stakes?: GuidedStakes;
}

function winnerOf(match: ReplayMatch): OutcomeName {
  if (match.homeGoals > match.awayGoals) return "HOME";
  if (match.homeGoals < match.awayGoals) return "AWAY";
  return "DRAW";
}

/**
 * A replay-set match can host the guided run when its last goal leaves the scorer winning, so the guided bet and the
 * courtside snipe back the same, eventual winner.
 */
export function isGuidedEligible(match: ReplayMatch): boolean {
  return winnerOf(match) === (match.lastGoal.team === 1 ? "HOME" : "AWAY");
}

/** The scorer's model fair decimal odds just before the last goal: the price the guided bet and the snipe get. */
export function preGoalScorerOdds(match: ReplayMatch): number {
  const goal = match.lastGoal;
  const before = inPlayProbabilities(preMatchModel(match.closingOdds).rates, {
    status: "LIVE",
    minute: goal.minute,
    homeGoals: goal.homeGoalsBefore,
    awayGoals: goal.awayGoalsBefore,
    redCardsHome: 0,
    redCardsAway: 0,
    secondHalf: goal.period >= 2,
  });
  return fairOdds(before)[goal.team === 1 ? 0 : 2];
}

const ODDS_ONE = 10_000;
const MIN_BOOK_ODDS = 10_100;

/** `OddsMath.bookOdds`: fair odds after the house margin, x 10_000, floored at 1.0100. */
export function bookOddsFor(fair: number, marginBps: number): number {
  return Math.max(MIN_BOOK_ODDS, Math.floor((Math.round(fair * ODDS_ONE) * ODDS_ONE) / (ODDS_ONE + marginBps)));
}

/** What one book must lock if both the guided bet and the snipe back the scorer at `bookOdds` (`OddsMath.liability`). */
export function guidedLiability(stakes: GuidedStakes, bookOdds: number): bigint {
  const lock = (stake: bigint): bigint => (stake * BigInt(bookOdds - ODDS_ONE) + BigInt(ODDS_ONE - 1)) / BigInt(ODDS_ONE);
  return lock(stakes.guided) + lock(stakes.snipe);
}

/** The tightest of the house books: the least any one of them can lose on an outcome, and the lowest margin. */
export interface HouseBudget {
  budget: bigint;
  marginBps: number;
}

export function houseBudget(limits: readonly HouseBookLimits[]): HouseBudget {
  if (limits.length === 0) throw new GuidedRunError("no house book limits to size the guided goal");
  const perBook = limits.map((l) => (l.freeAssets < l.maxExposurePerOutcome ? l.freeAssets : l.maxExposurePerOutcome));
  return {
    budget: perBook.reduce((min, b) => (b < min ? b : min)),
    marginBps: Math.min(...limits.map((l) => l.marginBps)),
  };
}

/** Share of the house budget the guided liability may use, in bps; the rest absorbs other bets on the same outcome. */
const GUIDED_BUDGET_SHARE_BPS = 9_000n;

/**
 * The most informative real goal the house can cover: among eligible matches, the highest pre-goal scorer odds whose
 * liability on both stakes fits 90% of the tightest book's budget. If none fits, the lowest-odds eligible match, which
 * keeps the liability smallest. Null when no match is eligible.
 */
export function pickGuidedMatch(matches: readonly ReplayMatch[], house: HouseBudget, stakes: GuidedStakes): ReplayMatch | null {
  const ranked = matches
    .filter(isGuidedEligible)
    .map((match) => ({ match, fair: preGoalScorerOdds(match) }))
    .sort((a, b) => a.fair - b.fair);
  if (ranked.length === 0) return null;
  const allowance = (house.budget * GUIDED_BUDGET_SHARE_BPS) / 10_000n;
  const fits = ranked.filter(({ fair }) => guidedLiability(stakes, bookOddsFor(fair, house.marginBps)) <= allowance);
  return (fits.at(-1) ?? ranked[0]!).match;
}

/** Without house reads the guided run keeps to goals priced at or below these odds, which the default caps cover. */
export const FALLBACK_MAX_SCORER_ODDS = 20;

/** The pick used when the house cannot be read: rotate through eligible matches priced within the fallback cap. */
export function fallbackGuidedMatch(matches: readonly ReplayMatch[], runCount: number): ReplayMatch {
  const capped = matches.filter((m) => isGuidedEligible(m) && preGoalScorerOdds(m) <= FALLBACK_MAX_SCORER_ODDS);
  const pool = capped.length > 0 ? capped : matches;
  return pool[runCount % pool.length]!;
}

export class GuidedRunError extends Error {
  override name = "GuidedRunError";
}

/**
 * Conducts the guided run: a condensed replay of the last goal of a real match. One at a time; a failed transaction
 * marks the run failed with its reason, abandons the feed match so queued bets refund, and releases the lock.
 */
export class GuidedConductor {
  private active: { id: string; done: Promise<void> } | null = null;
  private starting: Promise<GuidedRun> | null = null;
  private readonly clock: Clock;
  private readonly log: Logger;
  private readonly timings: GuidedTimings;
  private readonly stakes: GuidedStakes;

  constructor(private readonly deps: GuidedDeps) {
    this.clock = deps.clock ?? systemClock;
    this.log = (deps.log ?? silentLogger).child({ component: "guided" });
    this.timings = { ...DEFAULT_GUIDED_TIMINGS, ...deps.timings };
    this.stakes = deps.stakes ?? DEFAULT_GUIDED_STAKES;
  }

  /** The run in progress, if any. */
  get current(): string | null {
    return this.active?.id ?? null;
  }

  view(id: string): GuidedRun | null {
    const row = this.deps.db.prepare("SELECT * FROM guided_runs WHERE id = ?").get(id) as GuidedRunRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      matchId: row.match_id,
      status: row.status,
      startedMs: row.started_ms,
      endedMs: row.ended_ms,
      detail: row.detail,
      steps: getGuidedSteps(this.deps.db, id).map((s) => ({
        atMs: s.at_ms,
        step: s.step,
        chainId: s.chain_id as GuidedRun["steps"][number]["chainId"],
        tx: s.tx,
        detail: s.detail,
      })),
    };
  }

  /** Marks guided runs left queued or running by a previous process as failed. */
  failStale(reason: string): string[] {
    const stale: string[] = [];
    for (let row = getActiveGuidedRun(this.deps.db); row && row.id !== this.active?.id; row = getActiveGuidedRun(this.deps.db)) {
      updateGuidedRun(this.deps.db, row.id, { status: "failed", detail: reason, ended_ms: this.clock.nowMs(), step: "failed" });
      insertGuidedStep(this.deps.db, { guided_id: row.id, at_ms: this.clock.nowMs(), step: "failed", chain_id: null, tx: null, detail: reason });
      stale.push(row.id);
    }
    return stale;
  }

  /** Starts a guided run, or returns the one already running or starting. */
  start(): Promise<GuidedRun> {
    const running = this.active ? this.view(this.active.id) : null;
    if (running) return Promise.resolve(running);
    this.starting ??= this.begin().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async begin(): Promise<GuidedRun> {
    const { db, publisher, replaySet } = this.deps;
    const house = await this.readHouseBudget();
    const count = (db.prepare("SELECT COUNT(*) AS n FROM guided_runs").get() as { n: number }).n;
    const match = (house && pickGuidedMatch(replaySet.matches, house, this.stakes)) ?? fallbackGuidedMatch(replaySet.matches, count);
    this.log.info(
      { statsbombId: match.statsbombId, scorerOdds: preGoalScorerOdds(match), budget: house?.budget.toString() ?? null, marginBps: house?.marginBps ?? null },
      "guided goal picked",
    );
    const id = `guided-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    const matchId = publisher.allocateMatchId(...GUIDED_MATCH_ID_RANGE);
    const startedMs = this.clock.nowMs();
    insertRun(db, {
      id: runId,
      started_ms: startedMs,
      mode: "windows",
      feed_lag_ms: this.timings.feedLagMs,
      tick_interval_ms: this.deps.params.tickIntervalMs,
      bet_delay_ms: this.deps.params.betDelayMs,
      skew_ms: this.deps.params.skewMs,
      git_commit: this.deps.params.gitCommit,
      notes: `guided ${id} statsbomb:${match.statsbombId} last goal ${match.lastGoal.minute}'`,
    });
    insertGuidedRun(db, {
      id,
      run_id: runId,
      match_id: matchId,
      requested_ms: startedMs,
      started_ms: startedMs,
      ended_ms: null,
      status: "running",
      step: null,
      detail: null,
    });
    const done = this.conduct(id, runId, matchId, match, startedMs)
      .catch((err: unknown) => this.log.error({ guidedId: id, err: errorText(err) }, "guided run ended with an error"))
      .finally(() => {
        this.active = null;
      });
    this.active = { id, done };
    const view = this.view(id);
    if (!view) throw new GuidedRunError(`guided run ${id} was not written`);
    return view;
  }

  /** The tightest house book, or null (with a warning) when the vaults and books cannot be read in time. */
  private async readHouseBudget(): Promise<HouseBudget | null> {
    const { reader } = this.deps;
    if (!reader) {
      this.log.warn("no chain reader; guided goal picked without the house budget");
      return null;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutMs = this.timings.houseReadTimeoutMs;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`house reads took longer than ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      return houseBudget(await Promise.race([reader.houseLimits(), timeout]));
    } catch (err) {
      this.log.warn({ err: errorText(err) }, "house reads failed; guided goal picked by the fallback rotation");
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Resolves when the active run (if any) has finished, successfully or not. */
  async settled(): Promise<void> {
    await this.active?.done;
  }

  private step(id: string, step: GuidedStepName, tx: Hex | null = null, detail: string | null = null): void {
    const atMs = this.clock.nowMs();
    insertGuidedStep(this.deps.db, { guided_id: id, at_ms: atMs, step, chain_id: tx ? CHAIN.unichainSepolia : null, tx, detail });
    updateGuidedRun(this.deps.db, id, { step });
  }

  private async conduct(id: string, runId: string, matchId: number, match: ReplayMatch, startedMs: number): Promise<void> {
    const { publisher, truth } = this.deps;
    const t = this.timings;
    const goal = match.lastGoal;
    const scorer = goal.team === 1 ? "home" : "away";
    const kickoffMinute = Math.max(0, goal.minute - 1);
    const leadSeconds = (t.goalTrueAtMs - t.kickoffAtMs) / 1000;
    const goalMatchSeconds = goal.minute * 60 + goal.second;
    const anchorMono = this.clock.monoMs();
    const scheduler = new RealTimeScheduler(this.clock);
    const log = this.log.child({ guidedId: id, matchId, statsbombId: match.statsbombId });

    let failure: string | null = null;
    let listed = false;
    let final = false;
    let rejectFailure: (reason: Error) => void = () => undefined;
    const failed = new Promise<never>((_, reject) => {
      rejectFailure = reject;
    });
    failed.catch(() => undefined);
    const fail = (reason: string): void => {
      if (failure) return;
      failure = reason;
      scheduler.cancel();
      rejectFailure(new GuidedRunError(reason));
    };
    const guard = <T>(label: string, work: Promise<T>): Promise<T> =>
      work.catch((err: unknown) => {
        fail(`${label}: ${errorText(err)}`);
        throw err;
      });

    const minuteNow = (): number => {
      const elapsed = (this.clock.monoMs() - anchorMono - t.kickoffAtMs) / 1000;
      return Math.max(kickoffMinute, Math.floor((goalMatchSeconds - leadSeconds + Math.max(0, elapsed)) / 60));
    };
    const goalPostAt = t.goalTrueAtMs + t.feedLagMs;
    const after = { home: match.homeGoals, away: match.awayGoals };
    const before = { home: goal.homeGoalsBefore, away: goal.awayGoalsBefore };
    const secondHalf = goal.period >= 2;

    const pending: Array<Promise<unknown>> = [];
    const track = <T>(work: Promise<T>): void => {
      pending.push(work.catch(() => undefined));
    };

    const actions: ScheduledAction[] = [
      {
        atMs: 0,
        run: () =>
          track(
            guard(
              "listMatch",
              publisher.listMatch(
                {
                  matchId,
                  runId,
                  isGuided: true,
                  home: match.home,
                  away: match.away,
                  kickoffMs: startedMs + t.kickoffAtMs,
                  sourceRef: `statsbomb:${match.statsbombId}`,
                  closingOdds: match.closingOdds,
                  statsbombId: match.statsbombId,
                  source: "statsbomb",
                  label: condensedReplayLabel(t.feedLagMs),
                  feedLagMs: t.feedLagMs,
                  mode: "windows",
                },
                startedMs,
              ),
            ).then((outcome) => {
              listed = true;
              publisher.setMinuteSource(matchId, minuteNow);
              this.step(id, "listed", outcome.hash);
              truth.broadcast({
                type: "guided_start",
                guidedId: id,
                matchId,
                scorer,
                winner: winnerOf(match),
                kickoffMs: startedMs + t.kickoffAtMs,
                guidedStake: this.stakes.guided.toString(),
                snipeStake: this.stakes.snipe.toString(),
              });
            }),
          ),
      },
      {
        atMs: t.kickoffAtMs,
        run: () =>
          track(
            guard(
              "KICK_OFF",
              publisher.postPlay(matchId, {
                kind: "KICK_OFF",
                team: 0,
                homeGoals: before.home,
                awayGoals: before.away,
                minute: kickoffMinute,
                open: true,
                sourceRef: `guided:${id}:kickoff`,
                trueMs: null,
                intendedPostMs: startedMs + t.kickoffAtMs,
                secondHalf,
              }),
            ).then((outcome) => this.step(id, "kickoff", outcome.hash)),
          ),
      },
      {
        atMs: t.goalTrueAtMs,
        run: () => {
          const trueMs = startedMs + t.goalTrueAtMs;
          truth.broadcast({ type: "truth", runId, matchId, playKind: goal.kind, team: goal.team, trueMs, guidedId: id });
          this.step(id, "goal_true", null, `${goal.kind} ${scorer} ${goal.minute}'`);
        },
      },
      {
        atMs: goalPostAt,
        run: () =>
          track(
            guard(
              goal.kind,
              publisher.postPlay(matchId, {
                kind: goal.kind,
                team: goal.team,
                homeGoals: after.home,
                awayGoals: after.away,
                minute: goal.minute,
                open: false,
                sourceRef: `statsbomb:${goal.sourceId}`,
                trueMs: startedMs + t.goalTrueAtMs,
                intendedPostMs: startedMs + goalPostAt,
              }),
            ).then((outcome) => this.step(id, "goal_posted", outcome.hash)),
          ),
      },
      {
        atMs: goalPostAt + t.reopenDelayMs,
        run: () =>
          track(
            guard(
              "BET_START",
              publisher.postPlay(matchId, {
                kind: "BET_START",
                team: 0,
                homeGoals: after.home,
                awayGoals: after.away,
                minute: goal.minute,
                open: true,
                sourceRef: `synthetic:bet_start:${goal.sourceId}`,
                trueMs: null,
                intendedPostMs: startedMs + goalPostAt + t.reopenDelayMs,
              }),
            ).then((outcome) => this.step(id, "bet_start", outcome.hash)),
          ),
      },
      {
        atMs: t.fullTimeAtMs,
        run: () => {
          publisher.hold(matchId);
          track(
            guard(
              "FULL_TIME",
              publisher.postPlay(matchId, {
                kind: "FULL_TIME",
                team: 0,
                homeGoals: after.home,
                awayGoals: after.away,
                minute: Math.max(90, goal.minute),
                open: false,
                sourceRef: `guided:${id}:full_time`,
                trueMs: null,
                intendedPostMs: startedMs + t.fullTimeAtMs,
              }),
            ).then((outcome) => {
              final = true;
              this.step(id, "full_time", outcome.hash, `${after.home}-${after.away} (condensed)`);
            }),
          );
        },
      },
    ];

    try {
      await Promise.race([scheduler.run(anchorMono, actions).then(() => Promise.all(pending)), failed]);
      if (failure) throw new GuidedRunError(failure);
      await Promise.race([this.waitForFinalMirror(matchId), failed]);
      truth.broadcast({ type: "guided_full_time", guidedId: id, matchId });
      publisher.release(matchId);
      await Promise.race([this.whenDroppedWithin(matchId), failed]);
      await this.waitForClaims(id);
      this.step(id, "done");
      const endedMs = this.clock.nowMs();
      updateGuidedRun(this.deps.db, id, { status: "done", ended_ms: endedMs });
      endRun(this.deps.db, runId, endedMs);
      log.info("guided run done");
    } catch (err) {
      const reason = failure ?? errorText(err);
      log.error({ reason }, "guided run failed");
      try {
        scheduler.cancel();
        await Promise.all(pending);
        if (listed && !final) await this.abandon(matchId, id);
        publisher.release(matchId);
        if (!listed) publisher.forget(matchId);
      } catch (cleanupErr) {
        log.error({ err: errorText(cleanupErr) }, "guided run cleanup failed");
      } finally {
        this.recordFailure(id, runId, reason);
      }
    }
  }

  /** Terminal bookkeeping for a failed run: the run row gets its status and end time even if the step insert fails. */
  private recordFailure(id: string, runId: string, reason: string): void {
    const endedMs = this.clock.nowMs();
    try {
      updateGuidedRun(this.deps.db, id, { status: "failed", detail: reason, ended_ms: endedMs, step: "failed" });
      endRun(this.deps.db, runId, endedMs);
      insertGuidedStep(this.deps.db, { guided_id: id, at_ms: endedMs, step: "failed", chain_id: null, tx: null, detail: reason });
    } catch (err) {
      this.log.error({ guidedId: id, err: errorText(err) }, "could not record the guided run failure");
    }
  }

  private async whenDroppedWithin(matchId: number): Promise<void> {
    const timeoutMs = this.timings.dropTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new GuidedRunError(`match ${matchId} did not leave the heartbeat set within ${timeoutMs / 1000} s of FULL_TIME`)),
        timeoutMs,
      );
    });
    try {
      await Promise.race([this.deps.publisher.whenDropped(matchId), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async abandon(matchId: number, id: string): Promise<void> {
    const match = this.deps.publisher.getMatch(matchId);
    if (!match || match.status === "FINISHED" || match.status === "ABANDONED") return;
    try {
      await this.deps.publisher.postPlay(matchId, {
        kind: "ABANDONED",
        team: 0,
        homeGoals: match.homeGoals,
        awayGoals: match.awayGoals,
        minute: match.minute,
        open: false,
        sourceRef: `guided:${id}:abandoned`,
        trueMs: null,
        intendedPostMs: this.clock.nowMs(),
      });
    } catch (err) {
      this.log.error({ err: errorText(err), matchId }, "could not abandon guided match");
    }
  }

  /** Waits until every relay mirrors FULL_TIME (re-posting it if a relay lags), so bots can settle. */
  private async waitForFinalMirror(matchId: number): Promise<void> {
    const t = this.timings;
    try {
      await this.deps.publisher.confirmFinalMirrored(matchId, { totalMs: t.mirrorTimeoutMs, repostAfterMs: t.finalRepostAfterMs, pollMs: t.mirrorPollMs });
    } catch (err) {
      if (!(err instanceof FinalPlayNotMirroredError)) throw err;
      throw new GuidedRunError(`relay on chain ${err.chains.join(", ")} did not mirror FULL_TIME within ${t.mirrorTimeoutMs / 1000} s`);
    }
  }

  /**
   * The bots service settles the books and claims for the guided wallet after `guided_full_time`, writing a `claimed`
   * step per chain. `done` follows those steps; bots are a separate process, so their absence only delays it.
   */
  private async waitForClaims(id: string): Promise<void> {
    const deadline = this.clock.monoMs() + this.timings.botsTimeoutMs;
    const claimedChains = (): Set<number> =>
      new Set(getGuidedSteps(this.deps.db, id).flatMap((s) => (s.step === "claimed" && s.chain_id !== null ? [s.chain_id] : [])));
    while (!MIRROR_CHAINS.every((c) => claimedChains().has(c))) {
      if (this.clock.monoMs() >= deadline) {
        this.log.warn({ guidedId: id }, "bots did not claim on every chain in time; marking the guided run done");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, this.timings.mirrorPollMs));
    }
  }
}
