import type { Logger } from "pino";
import { CHAIN, CHAINS, type ChainId } from "@whistle/shared";
import type { HopName, OriginKind, RecorderStore } from "./store.js";

export type DestinationHop = Exclude<HopName, "feed">;

export const HOP_CHAIN: Record<DestinationHop, ChainId> = {
  reactive: CHAIN.lasna,
  relay_base: CHAIN.baseSepolia,
  relay_unichain: CHAIN.unichainSepolia,
};

export const MISSING_KIND: Record<DestinationHop, string> = {
  reactive: "MISSING_REACTIVE",
  relay_base: "MISSING_CALLBACK",
  relay_unichain: "MISSING_CALLBACK",
};

export const LATE_KIND: Record<DestinationHop, string> = {
  reactive: "LATE_REACTIVE",
  relay_base: "LATE_CALLBACK",
  relay_unichain: "LATE_CALLBACK",
};

interface Pending {
  kind: OriginKind;
  blockMs: number;
  awaiting: Set<DestinationHop>;
}

export interface MissTrackerOptions {
  store: RecorderStore;
  /** Destination hops that are configured (contract address known), so a missing one is meaningful. */
  expectedHops: readonly DestinationHop[];
  missAfterMs: number;
  /**
   * Block time (Unix ms, chain clock) of the head block the destination chain's poller has scanned up to,
   * or null if it has not scanned yet. Whole-second chains report the header second times 1000.
   */
  scannedHeadMs: (hop: DestinationHop) => number | null;
  log: Logger;
}

function label(kind: OriginKind): string {
  return kind === "play" ? "Play" : "Heartbeat";
}

function hopLabel(hop: DestinationHop): string {
  return hop === "reactive" ? "reactive transaction on Reactive Lasna" : `callback to ${CHAINS[HOP_CHAIN[hop]].name}`;
}

/**
 * Tracks every feed transaction until each configured destination hop is seen.
 * A hop is reported missing only once the destination chain has been scanned up to a block whose timestamp is past
 * feed block time + 30 s. Both sides are chain time, so a slow RPC or a skewed local clock never produces a false miss.
 * A hop that shows up after being reported becomes a late one.
 */
export class MissTracker {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly opts: MissTrackerOptions) {}

  get size(): number {
    return this.pending.size;
  }

  restore(sinceMs: number): void {
    for (const row of this.opts.store.recentFeedHops(sinceMs)) {
      const seen = new Set(row.hops.split(",").filter(Boolean));
      const awaiting = new Set(this.opts.expectedHops.filter((h) => !seen.has(h)));
      const already = [...awaiting].filter((h) =>
        this.opts.store.hasMiss(row.origin_tx, HOP_CHAIN[h], [MISSING_KIND[h], "CALLBACK_FAILURE"]),
      );
      for (const h of already) awaiting.delete(h);
      if (awaiting.size > 0) this.pending.set(row.origin_tx, { kind: row.kind, blockMs: row.block_ms, awaiting });
    }
  }

  onFeedHop(originTx: string, kind: OriginKind, blockMs: number): void {
    if (this.pending.has(originTx) || this.opts.expectedHops.length === 0) return;
    const seen = new Set(this.opts.store.destinationHops(originTx));
    const awaiting = new Set(this.opts.expectedHops.filter((h) => !seen.has(h)));
    if (awaiting.size > 0) this.pending.set(originTx, { kind, blockMs, awaiting });
  }

  onDestinationHop(originTx: string, hop: DestinationHop, kind: OriginKind, blockMs: number, tx: string): void {
    const entry = this.pending.get(originTx);
    if (entry?.awaiting.delete(hop)) {
      if (entry.awaiting.size === 0) this.pending.delete(originTx);
      return;
    }
    const feedMs = this.opts.store.feedBlockMs(originTx);
    const delay = feedMs === null ? "" : ` ${((blockMs - feedMs) / 1000).toFixed(1)} s after the feed block,`;
    this.opts.store.markLate(
      originTx,
      HOP_CHAIN[hop],
      MISSING_KIND[hop],
      LATE_KIND[hop],
      `${label(kind)} ${hopLabel(hop)} arrived${delay} outside the ${this.windowS} s window (tx ${tx})`,
    );
  }

  /** A failed callback is its own miss; it must not also be reported as missing. */
  onCallbackFailure(originTx: string, hop: DestinationHop): void {
    const entry = this.pending.get(originTx);
    if (!entry) return;
    entry.awaiting.delete(hop);
    if (entry.awaiting.size === 0) this.pending.delete(originTx);
  }

  private get windowS(): number {
    return this.opts.missAfterMs / 1000;
  }

  /** `nowMs` only stamps new miss rows; the deadline is judged on chain time alone. */
  check(nowMs: number): number {
    let reported = 0;
    for (const [originTx, entry] of this.pending) {
      const deadline = entry.blockMs + this.opts.missAfterMs;
      for (const hop of [...entry.awaiting]) {
        const scanned = this.opts.scannedHeadMs(hop);
        if (scanned === null || scanned < deadline) continue;
        entry.awaiting.delete(hop);
        const chainId = HOP_CHAIN[hop];
        if (this.opts.store.hasMiss(originTx, chainId, [MISSING_KIND[hop], LATE_KIND[hop], "CALLBACK_FAILURE"])) continue;
        this.opts.store.insertMiss({
          originTx,
          chainId,
          kind: MISSING_KIND[hop],
          detail: `${label(entry.kind)} ${hopLabel(hop)} not seen within ${this.windowS} s of the feed block`,
          atMs: nowMs,
        });
        reported += 1;
        this.opts.log.warn({ originTx, hop }, "missing hop");
      }
      if (entry.awaiting.size === 0) this.pending.delete(originTx);
    }
    return reported;
  }
}
