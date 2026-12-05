import { randomUUID } from "node:crypto";
import { condensedReplayLabel, HALF_TIME_SHORTENED_NOTE, replayLabel, type TruthMessage } from "@whistle/shared";
import { endRun, insertRun, type Db } from "@whistle/shared/db";
import { systemClock, type Clock } from "../clock.js";
import { silentLogger, type Logger } from "../log.js";
import { RealTimeScheduler } from "../replay/real-time.js";
import type { ReplayMatch } from "../replay/replay-set.js";
import { buildTimeline, DEFAULT_TIMELINE_OPTIONS, type ReplayMode, type Timeline, type TimelinePlay } from "../replay/timeline.js";
import type { MappedMatch } from "../statsbomb/mapper.js";
import type { Publisher } from "./publisher.js";

export interface TruthSink {
  broadcast(message: TruthMessage): void;
}

export const REPLAY_MATCH_ID_RANGE = [100_000, 900_000] as const;

export interface RunParams {
  feedLagMs: number;
  tickIntervalMs: number;
  betDelayMs: number;
  skewMs: number;
  reopenDelayMs: number;
  gitCommit: string | null;
}

export interface ReplayResult {
  runId: string;
  matchId: number;
  posted: number;
  failed: number;
  endedMs: number;
}

export interface ResumePoint {
  runId: string;
  matchId: number;
  /** `plays.source_ref` of the last Play confirmed on-chain. */
  lastSourceRef: string;
}

export function replayLabelFor(mode: ReplayMode, feedLagMs: number): string {
  return mode === "windows" ? condensedReplayLabel(feedLagMs) : `${replayLabel(feedLagMs)} · ${HALF_TIME_SHORTENED_NOTE}`;
}

/** Number of feed transactions a replay sends: one per Play plus one heartbeat per tick interval while live. */
export function estimateTxCount(timeline: Timeline, tickIntervalMs: number): number {
  return 1 + timeline.plays.length + Math.ceil((timeline.endAtMs - timeline.kickoffAtMs) / tickIntervalMs);
}

/** Plays one StatsBomb match through the publisher at real speed (PRD 15.1.2). */
export class ReplayRunner {
  private readonly scheduler: RealTimeScheduler;
  private readonly clock: Clock;
  private readonly log: Logger;
  readonly timeline: Timeline;

  constructor(
    private readonly deps: { publisher: Publisher; truth: TruthSink; db: Db; clock?: Clock; log?: Logger },
    private readonly match: ReplayMatch,
    mapped: MappedMatch,
    private readonly mode: ReplayMode,
    private readonly params: RunParams,
  ) {
    this.clock = deps.clock ?? systemClock;
    this.log = (deps.log ?? silentLogger).child({ statsbombId: match.statsbombId, mode });
    this.scheduler = new RealTimeScheduler(this.clock);
    this.timeline = buildTimeline(mapped, {
      ...DEFAULT_TIMELINE_OPTIONS,
      mode,
      feedLagMs: params.feedLagMs,
      reopenDelayMs: params.reopenDelayMs,
    });
  }

  cancel(): void {
    this.scheduler.cancel();
  }

  /** Lists the match and plays every Play at its scheduled time. Resolves after the match leaves the heartbeat set. */
  async run(): Promise<ReplayResult> {
    const { publisher, db } = this.deps;
    const runId = `run-${randomUUID()}`;
    const matchId = publisher.allocateMatchId(...REPLAY_MATCH_ID_RANGE);
    const anchorWall = this.clock.nowMs();
    const anchorMono = this.clock.monoMs();
    insertRun(db, {
      id: runId,
      started_ms: anchorWall,
      mode: this.mode,
      feed_lag_ms: this.params.feedLagMs,
      tick_interval_ms: this.params.tickIntervalMs,
      bet_delay_ms: this.params.betDelayMs,
      skew_ms: this.params.skewMs,
      git_commit: this.params.gitCommit,
      notes: `replay statsbomb:${this.match.statsbombId} ${this.match.home} v ${this.match.away}`,
    });
    this.log.info({ runId, matchId }, "replay starting");
    try {
      await this.list(runId, matchId, anchorWall);
    } catch (err) {
      publisher.forget(matchId);
      endRun(db, runId, this.clock.nowMs(), `listMatch failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    return this.play(runId, matchId, anchorWall, anchorMono, 0);
  }

  private async list(runId: string, matchId: number, anchorWall: number): Promise<void> {
    await this.deps.publisher.listMatch({
      matchId,
      runId,
      isGuided: false,
      home: this.match.home,
      away: this.match.away,
      kickoffMs: anchorWall + this.timeline.kickoffAtMs,
      sourceRef: `statsbomb:${this.match.statsbombId}`,
      closingOdds: this.match.closingOdds,
      statsbombId: this.match.statsbombId,
      source: "statsbomb",
      label: replayLabelFor(this.mode, this.params.feedLagMs),
      feedLagMs: this.params.feedLagMs,
      mode: this.mode,
    });
  }

  /** Continues a replay interrupted by a restart, from the Play after the last one confirmed on-chain. */
  async resume(point: ResumePoint): Promise<ReplayResult> {
    const index = this.timeline.plays.findIndex((p) => p.sourceRef === point.lastSourceRef);
    const after = index >= 0 ? this.timeline.plays[index]!.postAtMs : this.timeline.kickoffAtMs;
    const offset = after + 1000;
    const anchorWall = this.clock.nowMs() - offset;
    const anchorMono = this.clock.monoMs() - offset;
    this.log.info({ runId: point.runId, matchId: point.matchId, from: point.lastSourceRef }, "replay resuming");
    return this.play(point.runId, point.matchId, anchorWall, anchorMono, after + 1);
  }

  private async play(runId: string, matchId: number, anchorWall: number, anchorMono: number, fromOffset: number): Promise<ReplayResult> {
    const { publisher, truth, db } = this.deps;
    publisher.setMinuteSource(matchId, () => this.timeline.minuteAt(this.clock.monoMs() - anchorMono));
    let posted = 0;
    let failed = 0;
    let finalPosted = false;
    const posts: Array<Promise<unknown>> = [];

    const post = (play: TimelinePlay, trueMs: number | null): void => {
      const pending = publisher
        .postPlay(matchId, {
          kind: play.kind,
          team: play.team,
          homeGoals: play.homeGoals,
          awayGoals: play.awayGoals,
          minute: play.minute,
          open: play.open,
          sourceRef: play.sourceRef,
          trueMs,
          intendedPostMs: anchorWall + play.postAtMs,
          redCardsHome: play.redCardsHome,
          redCardsAway: play.redCardsAway,
          secondHalf: play.secondHalf,
        })
        .then(() => {
          posted += 1;
          if (play.kind === "FULL_TIME" || play.kind === "ABANDONED") finalPosted = true;
        })
        .catch((err: unknown) => {
          failed += 1;
          this.log.error({ err: String(err), kind: play.kind, sourceRef: play.sourceRef }, "play not posted");
        });
      posts.push(pending);
    };

    const actions = this.timeline.plays
      .filter((p) => p.postAtMs >= fromOffset)
      .flatMap((play) => {
        const trueMs = play.trueAtMs === null ? null : anchorWall + play.trueAtMs;
        const list = [];
        if (play.trueAtMs !== null && play.trueAtMs >= fromOffset) {
          list.push({
            atMs: play.trueAtMs,
            run: () =>
              truth.broadcast({ type: "truth", runId, matchId, playKind: play.kind, team: play.team, trueMs: anchorWall + (play.trueAtMs ?? 0) }),
          });
        }
        list.push({ atMs: play.postAtMs, run: () => post(play, trueMs) });
        return list;
      });

    await this.scheduler.run(anchorMono, actions);
    await Promise.all(posts);
    const match = publisher.getMatch(matchId);
    if (this.scheduler.isCancelled && match && match.status !== "FINISHED" && match.status !== "ABANDONED") {
      await publisher
        .postPlay(matchId, {
          kind: "ABANDONED",
          team: 0,
          homeGoals: match.homeGoals,
          awayGoals: match.awayGoals,
          minute: match.minute,
          open: false,
          sourceRef: `synthetic:abandoned:${runId}`,
          trueMs: null,
          intendedPostMs: this.clock.nowMs(),
        })
        .then(() => {
          finalPosted = true;
        })
        .catch((err: unknown) => this.log.error({ err: String(err) }, "could not abandon cancelled replay"));
    }
    if (finalPosted) {
      await publisher
        .confirmFinalMirrored(matchId)
        .catch((err: unknown) => this.log.error({ err: String(err), matchId }, "final Play not mirrored on every relay"));
    }
    const remaining = publisher.getMatch(matchId);
    if (remaining && (remaining.status === "FINISHED" || remaining.status === "ABANDONED")) {
      await publisher.whenDropped(matchId);
    } else {
      publisher.forget(matchId);
    }
    const endedMs = this.clock.nowMs();
    endRun(db, runId, endedMs);
    this.log.info({ runId, matchId, posted, failed }, "replay finished");
    return { runId, matchId, posted, failed, endedMs };
  }
}
