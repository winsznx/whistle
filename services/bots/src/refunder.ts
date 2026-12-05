import type { Logger } from "pino";
import { getAddress, type Address, type LocalAccount } from "viem";
import type { MarketChainId } from "@whistle/shared";
import type { BotsStore } from "./bots-store.js";
import { TxRejected, type MarketOps, type QueueKind } from "./market-ops.js";

export interface RefunderOptions {
  ops: ReadonlyMap<MarketChainId, MarketOps>;
  account: LocalAccount;
  store: BotsStore;
  log: Logger;
  intervalMs?: number;
  /** Block times have 1 s resolution; wait this much past the deadline so the chain agrees it has passed. */
  graceMs?: number;
  maxItems?: number;
  now?: () => number;
}

const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_GRACE_MS = 1_000;
const DEFAULT_MAX_ITEMS = 25;

/**
 * Fail-closed refunds without a user (PRD 10.3: "any caller ... or a bot"). With no fresh heartbeat the relay never
 * calls `processQueue`, so queued bets would wait for someone to press "Refund now". Every few seconds this calls
 * `processQueue` on any book or exchange whose oldest queued item is past `queuedAtMs + delayPlusSkewMs + maxWaitMs`;
 * the market voids it with `TIMEOUT` and returns the stake.
 */
export class Refunder {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly maxWait = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly opts: RefunderOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.sweep().catch((err: unknown) => this.opts.log.warn({ bot: "refunder", err: String(err) }, "refund sweep failed"));
    }, this.opts.intervalMs ?? DEFAULT_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass; returns the number of `processQueue` transactions sent. */
  async sweep(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let sent = 0;
      for (const head of this.opts.store.queuedHeads()) {
        const ops = this.opts.ops.get(head.chain_id as MarketChainId);
        if (!ops) continue;
        const market = getAddress(head.market);
        const kind: QueueKind = head.kind === "book" ? "book" : "exchange";
        const deadline = head.due_ms + (await this.maxWaitFor(ops, market, kind)) + (this.opts.graceMs ?? DEFAULT_GRACE_MS);
        if (this.now() < deadline) continue;
        if ((await ops.queueLength(market, kind, head.match_id)) === 0) continue;
        if (await this.process(ops, market, kind, head.match_id)) sent += 1;
      }
      return sent;
    } finally {
      this.running = false;
    }
  }

  private async maxWaitFor(ops: MarketOps, market: Address, kind: QueueKind): Promise<number> {
    const key = `${ops.chainId}:${market}`;
    let value = this.maxWait.get(key);
    if (value === undefined) {
      value = await ops.maxWaitMs(market, kind);
      this.maxWait.set(key, value);
    }
    return value;
  }

  private async process(ops: MarketOps, market: Address, kind: QueueKind, matchId: number): Promise<boolean> {
    const where = { bot: "refunder", chainId: ops.chainId, market, kind, matchId };
    try {
      const tx = await ops.processQueue(this.opts.account, market, kind, matchId, this.opts.maxItems ?? DEFAULT_MAX_ITEMS);
      const result = await tx.done;
      if (result.ok) this.opts.log.info({ ...where, tx: tx.hash }, "processed overdue queue");
      else this.opts.log.warn({ ...where, tx: tx.hash, error: result.error }, "processQueue reverted");
      return true;
    } catch (err) {
      this.opts.log.warn({ ...where, reason: err instanceof TxRejected ? err.reason : String(err) }, "processQueue not sent");
      return false;
    }
  }
}
