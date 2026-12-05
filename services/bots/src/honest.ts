import type { Logger } from "pino";
import type { LocalAccount } from "viem";
import { errorText, type MarketChainId } from "@whistle/shared";
import type { BotsStore } from "./bots-store.js";
import { MATCH_STATUS, TxRejected, type MarketOps } from "./market-ops.js";
import { bestBackOffer, minOddsFor, pickOutcome, poissonDelayMs, randomStake, scaleStake, USDC, type Rand } from "./strategy.js";

export type MarketType = "book" | "exchange";

export interface HonestOptions {
  ops: ReadonlyMap<MarketChainId, MarketOps>;
  account: LocalAccount;
  store: BotsStore;
  log: Logger;
  rand?: Rand;
  now?: () => number;
  meanIntervalMs?: number;
  minStake?: bigint;
  maxStake?: bigint;
  maxPriceAgeMs?: number;
}

export type ArrivalResult =
  | { status: "sent"; chainId: MarketChainId; type: MarketType; matchId: number; outcome: number; stake: bigint; tx: string }
  | { status: "skipped"; reason: string };

/**
 * Honest bettor (PRD 15.4): Poisson arrivals with a mean of one bet per 20 s per chain per market type while a market
 * is open, outcome weighted by fair probability, stake uniform 0.5 to 2 USDC, minOdds = quote - 2%.
 */
export class HonestBettor {
  private readonly timers = new Set<NodeJS.Timeout>();
  private stopped = true;
  private readonly rand: Rand;
  private readonly now: () => number;

  constructor(private readonly opts: HonestOptions) {
    this.rand = opts.rand ?? Math.random;
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    this.stopped = false;
    for (const chainId of this.opts.ops.keys()) {
      for (const type of ["book", "exchange"] as const) this.schedule(chainId, type);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private schedule(chainId: MarketChainId, type: MarketType): void {
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.arrival(chainId, type)
        .then((r) => {
          if (r.status === "sent") this.opts.log.info({ bot: "honest", ...r, stake: r.stake.toString() }, "honest bet sent");
          else this.opts.log.debug({ bot: "honest", chainId, type, reason: r.reason }, "honest arrival skipped");
        })
        .catch((err: unknown) => this.opts.log.warn({ bot: "honest", chainId, type, err: errorText(err) }, "honest arrival failed"))
        .finally(() => this.schedule(chainId, type));
    }, poissonDelayMs(this.opts.meanIntervalMs ?? 20_000, this.rand));
    this.timers.add(timer);
  }

  async arrival(chainId: MarketChainId, type: MarketType): Promise<ArrivalResult> {
    const ops = this.opts.ops.get(chainId);
    if (!ops) return { status: "skipped", reason: "no chain" };
    const market = type === "book" ? ops.markets.book : ops.markets.exchange;
    if (!market) return { status: "skipped", reason: `no ${type} deployed` };
    const candidates = this.opts.store.liveMatches(this.now()).filter((m) => !m.isGuided);
    if (candidates.length === 0) return { status: "skipped", reason: "no live match" };
    const pick = candidates[Math.floor(this.rand() * candidates.length)] ?? candidates[0];
    if (!pick) return { status: "skipped", reason: "no live match" };
    const matchId = pick.matchId;
    const mirror = await ops.mirror(matchId);
    if (!mirror.open || mirror.status !== MATCH_STATUS.LIVE) return { status: "skipped", reason: "market closed" };
    if ((await ops.heartbeatAgeMs(matchId)) > (this.opts.maxPriceAgeMs ?? 4_000)) return { status: "skipped", reason: "heartbeat stale" };

    const desired = randomStake(this.opts.minStake ?? USDC / 2n, this.opts.maxStake ?? 2n * USDC, this.rand);
    const stake = scaleStake(desired, await ops.usdcBalance(this.opts.account.address), this.opts.minStake ?? USDC / 2n);
    if (stake === null) return { status: "skipped", reason: "balance too low" };
    if ((await ops.queueRoom(market, type, matchId, this.opts.account.address)) <= 0) {
      return { status: "skipped", reason: "queue limit per account reached" };
    }
    const outcome = pickOutcome(mirror.fairOdds, this.rand);
    await ops.ensureAllowance(this.opts.account, market);
    try {
      if (type === "book") {
        const q = await ops.quote(market, matchId, outcome);
        if (!q.open) return { status: "skipped", reason: "quote closed" };
        const tx = await ops.placeBet(this.opts.account, market, { matchId, outcome, stake, minOdds: minOddsFor(q.bookOdds) }, "checked");
        return { status: "sent", chainId, type, matchId, outcome, stake, tx: tx.hash };
      }
      const offer = bestBackOffer(await ops.liveOffers(market, matchId), outcome, this.opts.account.address);
      if (!offer) return { status: "skipped", reason: "no back offer" };
      const size = stake < offer.sizeRemaining ? stake : offer.sizeRemaining;
      const tx = await ops.take(this.opts.account, market, { offerId: offer.offerId, size, expectedOdds: offer.odds }, "checked");
      return { status: "sent", chainId, type, matchId, outcome, stake: size, tx: tx.hash };
    } catch (err) {
      if (err instanceof TxRejected) return { status: "skipped", reason: `rejected: ${err.reason}` };
      throw err;
    }
  }
}
