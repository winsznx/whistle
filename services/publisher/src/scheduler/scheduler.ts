import { errorText } from "@whistle/shared";
import type { Db } from "@whistle/shared/db";
import { systemClock, type Clock } from "../clock.js";
import { silentLogger, type Logger } from "../log.js";
import type { ReplayMatch, ReplaySet } from "../replay/replay-set.js";
import { DAY_MS, feedTxCountSince, type BudgetTracker } from "./budget.js";

export interface SchedulerStatus {
  enabled: boolean;
  nextStartMs: number | null;
  nextStatsbombId: number | null;
  spentTodayWei: string | null;
  budgetWei: string;
  paused: string | null;
}

export interface SchedulerDeps {
  db: Db;
  replaySet: ReplaySet;
  budget: BudgetTracker;
  /** Reads the reactive contract's reserves on Lasna; null when it is not deployed or unreadable. */
  readReserves: () => Promise<bigint | null>;
  /** Plays one match in windows mode and resolves when it has ended. */
  runReplay: (match: ReplayMatch) => Promise<unknown>;
  /** Feed transactions a windows replay of this match will send. */
  estimateTxs: (match: ReplayMatch) => number;
  enabled: boolean;
  gapMs: number;
  clock?: Clock;
  log?: Logger;
}

const BUDGET_RECHECK_MS = 10 * 60 * 1000;
const RESERVES_SAMPLE_MS = 60 * 1000;

/**
 * Loops the replay set in windows mode while `REPLAY_SCHEDULE_ENABLED`, one match at a time with `gapMs` between runs,
 * and only while today's estimated lREACT spend plus the next run's estimate stays under `DAILY_LREACT_BUDGET`.
 */
export class ReplayScheduler {
  private stopped = false;
  private wake: (() => void) | null = null;
  private sampler: ReturnType<typeof setInterval> | null = null;
  private state: { nextStartMs: number | null; next: ReplayMatch | null; paused: string | null } = { nextStartMs: null, next: null, paused: null };
  private readonly clock: Clock;
  private readonly log: Logger;

  constructor(private readonly deps: SchedulerDeps) {
    this.clock = deps.clock ?? systemClock;
    this.log = (deps.log ?? silentLogger).child({ component: "scheduler" });
  }

  status(): SchedulerStatus {
    const now = this.clock.nowMs();
    const txs = feedTxCountSince(this.deps.db, now - DAY_MS);
    const check = this.deps.budget.check(now, 0, txs);
    return {
      enabled: this.deps.enabled,
      nextStartMs: this.state.nextStartMs,
      nextStatsbombId: this.state.next?.statsbombId ?? null,
      spentTodayWei: check.spentWei.toString(),
      budgetWei: this.deps.budget.budgetWei.toString(),
      paused: this.state.paused,
    };
  }

  async start(): Promise<void> {
    if (!this.deps.enabled) {
      this.state.paused = "REPLAY_SCHEDULE_ENABLED is false";
      return;
    }
    this.deps.budget.seedFromHealth(this.deps.db, this.clock.nowMs());
    await this.sample();
    this.sampler = setInterval(() => void this.sample(), RESERVES_SAMPLE_MS);
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    if (this.sampler) clearInterval(this.sampler);
    this.wake?.();
  }

  private async sample(): Promise<void> {
    try {
      const reserves = await this.deps.readReserves();
      if (reserves !== null) this.deps.budget.record(this.clock.nowMs(), reserves);
    } catch (err) {
      this.log.warn({ err: errorText(err) }, "could not read reactive reserves");
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private nextIndex(): number {
    const row = this.deps.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE notes LIKE 'replay statsbomb:%' AND mode = 'windows'").get() as { n: number };
    return row.n;
  }

  private async loop(): Promise<void> {
    const matches = this.deps.replaySet.matches;
    while (!this.stopped) {
      const match = matches[this.nextIndex() % matches.length]!;
      this.state.next = match;
      this.state.nextStartMs = this.clock.nowMs() + this.deps.gapMs;
      await this.wait(this.deps.gapMs);
      if (this.stopped) break;

      const now = this.clock.nowMs();
      const check = this.deps.budget.check(now, this.deps.estimateTxs(match), feedTxCountSince(this.deps.db, now - DAY_MS));
      if (!check.ok) {
        this.state.paused = `daily lREACT budget: spent ${check.spentWei} wei, next run needs about ${check.estimateWei} wei`;
        this.state.nextStartMs = now + BUDGET_RECHECK_MS;
        this.log.warn({ spentWei: String(check.spentWei), estimateWei: String(check.estimateWei) }, "replay deferred by budget");
        await this.wait(BUDGET_RECHECK_MS - this.deps.gapMs > 0 ? BUDGET_RECHECK_MS - this.deps.gapMs : 0);
        continue;
      }
      this.state.paused = null;
      this.state.nextStartMs = null;
      try {
        await this.deps.runReplay(match);
      } catch (err) {
        this.log.error({ err: errorText(err), statsbombId: match.statsbombId }, "scheduled replay failed");
        await this.wait(BUDGET_RECHECK_MS);
      }
    }
  }
}
