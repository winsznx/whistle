import type { Db } from "@whistle/shared/db";

export const DAY_MS = 24 * 60 * 60 * 1000;
const WEI = 10n ** 18n;

/**
 * Prior cost of one feed transaction on Lasna before any reserves have been measured: one react() per Play or Tick,
 * charged p_base * (g_used + 100,000) (Reactive docs), with g_used about 200,000 for a two-relay fan-out and p_base the
 * 112 gwei measured on Lasna on 5 December 2026. 300,000 * 112 gwei = 0.0336 lREACT.
 */
export const PRIOR_WEI_PER_TX = 33_600_000_000_000_000n;

export interface ReservesSample {
  atMs: number;
  reserves: bigint;
}

export function lreactToWei(amount: number): bigint {
  return BigInt(Math.round(amount * 1e6)) * (WEI / 1_000_000n);
}

/**
 * Daily lREACT spend estimated from the reactive contract's reserves on Lasna: the sum of every decrease between
 * consecutive samples in the last 24 h. Top-ups raise reserves and are ignored. Seeded from the recorder's `health`
 * rows on Lasna so a restart does not forget the day's spend.
 */
export class BudgetTracker {
  private samples: ReservesSample[] = [];

  constructor(
    readonly budgetWei: bigint,
    private readonly windowMs: number = DAY_MS,
  ) {}

  seedFromHealth(db: Db, nowMs: number): void {
    const rows = db
      .prepare("SELECT at_ms, reserves FROM health WHERE chain_id = 5318007 AND reserves IS NOT NULL AND at_ms >= ? ORDER BY at_ms")
      .all(nowMs - this.windowMs) as Array<{ at_ms: number; reserves: string }>;
    for (const row of rows) {
      if (/^\d+$/.test(row.reserves)) this.record(row.at_ms, BigInt(row.reserves));
    }
  }

  record(atMs: number, reserves: bigint): void {
    const last = this.samples.at(-1);
    if (last && atMs < last.atMs) return;
    this.samples.push({ atMs, reserves });
  }

  hasSamples(): boolean {
    return this.samples.length >= 2;
  }

  spentWei(nowMs: number): bigint {
    this.samples = this.samples.filter((s) => s.atMs >= nowMs - this.windowMs);
    let spent = 0n;
    for (let i = 1; i < this.samples.length; i += 1) {
      const drop = this.samples[i - 1]!.reserves - this.samples[i]!.reserves;
      if (drop > 0n) spent += drop;
    }
    return spent;
  }

  /** Measured cost per feed transaction over the window, or the prior when there is too little data. */
  weiPerTx(nowMs: number, txCount: number): bigint {
    const spent = this.spentWei(nowMs);
    if (!this.hasSamples() || txCount < 100 || spent === 0n) return PRIOR_WEI_PER_TX;
    return spent / BigInt(txCount);
  }

  /** Whether a run of `estimatedTxs` transactions fits in today's budget. */
  check(nowMs: number, estimatedTxs: number, txCountInWindow: number): { ok: boolean; spentWei: bigint; estimateWei: bigint } {
    const perTx = this.weiPerTx(nowMs, txCountInWindow);
    const spentWei = this.hasSamples() ? this.spentWei(nowMs) : perTx * BigInt(txCountInWindow);
    const estimateWei = perTx * BigInt(estimatedTxs);
    return { ok: spentWei + estimateWei <= this.budgetWei, spentWei, estimateWei };
  }
}

/** Feed transactions (Plays and Ticks) sent since `sinceMs`, each of which triggers one react() on Lasna. */
export function feedTxCountSince(db: Db, sinceMs: number): number {
  const plays = db.prepare("SELECT COUNT(*) AS n FROM plays WHERE sent_ms >= ?").get(sinceMs) as { n: number };
  const ticks = db.prepare("SELECT COUNT(*) AS n FROM ticks WHERE sent_ms >= ?").get(sinceMs) as { n: number };
  return plays.n + ticks.n;
}
