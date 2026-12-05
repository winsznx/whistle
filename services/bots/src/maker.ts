import type { Logger } from "pino";
import type { LocalAccount } from "viem";
import { errorText, type MarketChainId } from "@whistle/shared";
import type { BotsStore } from "./bots-store.js";
import { MATCH_STATUS, TxRejected, type MarketOps } from "./market-ops.js";
import { makerEscrow, makerQuotes, SIDE, sizeForBudget, USDC, type Quote } from "./strategy.js";

export interface MakerOptions {
  ops: ReadonlyMap<MarketChainId, MarketOps>;
  account: LocalAccount;
  store: BotsStore;
  log: Logger;
  size?: bigint;
  spreadBps?: number;
  minSize?: bigint;
  maxOdds?: number;
  maxPriceAgeMs?: number;
  intervalMs?: number;
  now?: () => number;
}

interface Slot {
  offerId: bigint | null;
  pendingUntil: number;
}

export interface MaintainResult {
  posted: number;
  kept: number;
  skipped: string[];
}

const PENDING_MS = 60_000;

function slotKey(chainId: number, matchId: number, q: Pick<Quote, "outcome" | "side">): string {
  return `${chainId}:${matchId}:${q.outcome}:${q.side}`;
}

/**
 * Maker bot (PRD 15.4): keeps a LAY and a BACK offer on every outcome of every live match at fair odds -3% / +3%,
 * half LAPSE and half KEEP, 5 USDC each (scaled to the wallet), and reposts after an offer lapses or fills.
 */
export class Maker {
  private readonly slots = new Map<string, Slot>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly now: () => number;

  constructor(private readonly opts: MakerOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.maintainOnce()
        .catch((err: unknown) => this.opts.log.warn({ bot: "maker", err: errorText(err) }, "maker loop failed"))
        .finally(() => {
          this.running = false;
        });
    }, this.opts.intervalMs ?? 3_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async maintainOnce(): Promise<MaintainResult> {
    const result: MaintainResult = { posted: 0, kept: 0, skipped: [] };
    const matches = this.opts.store.liveMatches(this.now()).filter((m) => !m.isGuided);
    for (const [chainId, ops] of this.opts.ops) {
      const exchange = ops.markets.exchange;
      if (!exchange) continue;
      await this.reclaimIfOwed(ops);
      for (const { matchId } of matches) {
        const mirror = await ops.mirror(matchId);
        if (!mirror.open || mirror.status !== MATCH_STATUS.LIVE) {
          result.skipped.push(`${chainId}:${matchId}:closed`);
          continue;
        }
        if ((await ops.heartbeatAgeMs(matchId)) > (this.opts.maxPriceAgeMs ?? 4_000)) {
          result.skipped.push(`${chainId}:${matchId}:stale`);
          continue;
        }
        const quotes = makerQuotes(mirror.fairOdds, this.opts.spreadBps ?? 300, this.opts.maxOdds ?? 10_000_000);
        const missing: Quote[] = [];
        for (const q of quotes) {
          if (await this.slotLive(ops, slotKey(chainId, matchId, q), matchId, q)) result.kept += 1;
          else missing.push(q);
        }
        if (missing.length === 0) continue;
        await ops.ensureAllowance(this.opts.account, exchange);
        const balance = await ops.usdcBalance(this.opts.account.address);
        const budget = (balance * 8n) / 10n / BigInt(missing.length);
        for (const q of missing) {
          const size = sizeForBudget(q.side, q.odds, this.opts.size ?? 5n * USDC, budget, this.opts.minSize ?? USDC / 2n);
          if (size === null) {
            result.skipped.push(`${chainId}:${matchId}:${q.outcome}:${q.side}:budget`);
            continue;
          }
          if (await this.post(ops, matchId, q, size)) result.posted += 1;
        }
      }
    }
    return result;
  }

  private async slotLive(ops: MarketOps, key: string, matchId: number, q: Quote): Promise<boolean> {
    let slot = this.slots.get(key);
    if (!slot) {
      const side = q.side === SIDE.LAY ? "LAY" : "BACK";
      const known = this.opts.store
        .myLiveOffers(ops.chainId, this.opts.account.address, matchId)
        .find((o) => o.outcome === q.outcome && o.side === side);
      if (!known) return false;
      slot = { offerId: BigInt(known.offer_id), pendingUntil: 0 };
      this.slots.set(key, slot);
    }
    if (slot.offerId === null) return this.now() < slot.pendingUntil;
    const exchange = ops.markets.exchange;
    if (!exchange) return false;
    const offer = await ops.offer(exchange, slot.offerId);
    if (offer.live && offer.sizeRemaining > 0n) return true;
    this.slots.delete(key);
    return false;
  }

  private async post(ops: MarketOps, matchId: number, q: Quote, size: bigint): Promise<boolean> {
    const exchange = ops.markets.exchange;
    if (!exchange) return false;
    const key = slotKey(ops.chainId, matchId, q);
    this.slots.set(key, { offerId: null, pendingUntil: this.now() + PENDING_MS });
    try {
      const tx = await ops.postOffer(this.opts.account, exchange, { matchId, ...q, size });
      tx.done
        .then((r) => {
          if (r.ok && r.id !== null) this.slots.set(key, { offerId: r.id, pendingUntil: 0 });
          else this.slots.delete(key);
        })
        .catch(() => this.slots.delete(key));
      this.opts.log.info(
        { bot: "maker", chainId: ops.chainId, matchId, outcome: q.outcome, side: q.side, odds: q.odds, size: size.toString(), escrow: makerEscrow(q.side, size, q.odds).toString(), tx: tx.hash },
        "offer posted",
      );
      return true;
    } catch (err) {
      this.slots.delete(key);
      if (err instanceof TxRejected) {
        this.opts.log.info({ bot: "maker", chainId: ops.chainId, matchId, reason: err.reason }, "offer rejected");
        return false;
      }
      throw err;
    }
  }

  private async reclaimIfOwed(ops: MarketOps): Promise<void> {
    const exchange = ops.markets.exchange;
    if (!exchange) return;
    const owed = await ops.reclaimable(exchange, this.opts.account.address);
    if (owed === 0n) return;
    try {
      const tx = await ops.reclaim(this.opts.account, exchange);
      this.opts.log.info({ bot: "maker", chainId: ops.chainId, amount: owed.toString(), tx: tx.hash }, "reclaimed lapsed escrow");
    } catch (err) {
      if (!(err instanceof TxRejected)) throw err;
    }
  }
}
