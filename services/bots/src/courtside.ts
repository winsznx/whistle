import type { Logger } from "pino";
import type { Address, LocalAccount } from "viem";
import { CHAIN, CHAINS, errorText, type GuidedStartMessage, type MarketChainId, type TruthEvent } from "@whistle/shared";
import type { BotsStore } from "./bots-store.js";
import { TxRejected, type MarketOps, type PendingTx } from "./market-ops.js";
import { favourableOutcome, MIN_ODDS, positiveAmount, scaleStake, USDC, type OutcomeIndex } from "./strategy.js";

export interface CourtsideOptions {
  ops: ReadonlyMap<MarketChainId, MarketOps>;
  account: LocalAccount;
  store: BotsStore;
  log: Logger;
  delayMs?: number;
  stake?: bigint;
  /** Overrides the truth message's run id (CLI `start --run`). */
  runId?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

type TargetKind = "book" | "control" | "exchange";

interface Target {
  chainId: MarketChainId;
  kind: TargetKind;
  address: Address;
  label: string;
}

export interface SnipeOutcome {
  chainId: MarketChainId;
  kind: TargetKind;
  snipeId: number;
  tx: string | null;
  betId: bigint | null;
  result: string;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Courtside bot (PRD 15.4): models a spectator at the ground. `delayMs` (300 ms) after a real event that favours an
 * outcome, it sends the same bet to the Whistle book on both chains, the best back offer on the Whistle exchange and
 * the control books on both chains. Every attempt is written to `snipes`; outcomes come from the recorded bets.
 */
export class Courtside {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly balances = new Map<MarketChainId, bigint>();
  private readonly guidedStakes = new Map<string, bigint>();

  constructor(private readonly opts: CourtsideOptions) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  targets(): Target[] {
    const out: Target[] = [];
    for (const chainId of [CHAIN.baseSepolia, CHAIN.unichainSepolia] as const) {
      const ops = this.opts.ops.get(chainId);
      if (!ops) continue;
      const name = CHAINS[chainId].name;
      if (ops.markets.book) out.push({ chainId, kind: "book", address: ops.markets.book, label: `Whistle book (${name})` });
      if (ops.markets.exchange && chainId === CHAIN.baseSepolia) {
        out.push({ chainId, kind: "exchange", address: ops.markets.exchange, label: `Whistle exchange (${name})` });
      }
      if (ops.markets.controlBook) out.push({ chainId, kind: "control", address: ops.markets.controlBook, label: `Control book (${name})` });
    }
    return out;
  }

  /** Approves every target market up front so the first snipe is not slowed by an approval. */
  async prepare(): Promise<void> {
    for (const t of this.targets()) await this.opts.ops.get(t.chainId)?.ensureAllowance(this.opts.account, t.address);
  }

  /** Balances are read ahead of time so a snipe never waits on a read and every market sees the same delay. */
  async refreshBalances(): Promise<void> {
    for (const [chainId, ops] of this.opts.ops) this.balances.set(chainId, await ops.usdcBalance(this.opts.account.address));
  }

  /** Remembers the snipe stake the publisher sized to the house for this guided run's goal. */
  onGuidedStart(msg: GuidedStartMessage): void {
    const stake = positiveAmount(msg.snipeStake);
    if (stake !== null) this.guidedStakes.set(msg.guidedId, stake);
  }

  onGuidedEnd(guidedId: string): void {
    this.guidedStakes.delete(guidedId);
  }

  private stakeFor(event: TruthEvent): bigint {
    const guided = event.guidedId === undefined ? undefined : this.guidedStakes.get(event.guidedId);
    return guided ?? this.opts.stake ?? 2n * USDC;
  }

  async onTruth(event: TruthEvent): Promise<SnipeOutcome[]> {
    const outcome = favourableOutcome(event.playKind, event.team);
    if (outcome === null) return [];
    const targets = this.targets();
    const rooms = Promise.all(targets.map((t) => this.queueRoom(t, event.matchId)));
    const wait = event.trueMs + (this.opts.delayMs ?? 300) - this.now();
    if (wait > 0) await this.sleep(wait);
    const room = await rooms;
    const sends = targets.map((t, i) => {
      if ((room[i] ?? 1) > 0) return this.snipe(t, event, outcome);
      this.opts.log.warn({ bot: "courtside", target: t.label, matchId: event.matchId }, "queue limit per account reached, snipe skipped");
      return Promise.resolve(null);
    });
    const results = await Promise.all(sends);
    this.refreshBalances().catch((err: unknown) => this.opts.log.warn({ bot: "courtside", err: errorText(err) }, "balance refresh failed"));
    return results.filter((r): r is SnipeOutcome => r !== null);
  }

  /**
   * Queue slots left for this bot, read during the reaction delay so the snipe itself is not slowed. An unreadable
   * count does not block the snipe; the market still enforces its limit.
   */
  private async queueRoom(t: Target, matchId: number): Promise<number | null> {
    const ops = this.opts.ops.get(t.chainId);
    if (!ops) return null;
    try {
      return await ops.queueRoom(t.address, t.kind === "exchange" ? "exchange" : "book", matchId, this.opts.account.address);
    } catch (err) {
      this.opts.log.warn({ bot: "courtside", target: t.label, err: errorText(err) }, "queue room read failed");
      return null;
    }
  }

  private async snipe(t: Target, event: TruthEvent, outcome: OutcomeIndex): Promise<SnipeOutcome | null> {
    const ops = this.opts.ops.get(t.chainId);
    if (!ops) return null;
    const desired = this.stakeFor(event);
    let pending: PendingTx | null = null;
    let rejected: string | null = null;
    let offerId: bigint | null = null;
    const sentMs = this.now();
    try {
      if (t.kind === "exchange") {
        const offer = this.opts.store
          .backOffers(t.chainId, event.matchId, outcome)
          .find((o) => o.maker.toLowerCase() !== this.opts.account.address.toLowerCase());
        if (!offer) {
          this.opts.log.info({ bot: "courtside", matchId: event.matchId, outcome }, "no back offer on the exchange, nothing to take");
          return null;
        }
        offerId = BigInt(offer.offer_id);
        const available = BigInt(offer.size);
        const size = desired < available ? desired : available;
        pending = await ops.take(this.opts.account, t.address, { offerId, size, expectedOdds: offer.odds }, "fast");
      } else {
        const balance = this.balances.get(t.chainId);
        const stake = balance === undefined ? desired : scaleStake(desired, balance, USDC / 2n, 0);
        if (stake === null) {
          this.opts.log.warn({ bot: "courtside", chainId: t.chainId }, "balance too low to snipe");
          return null;
        }
        pending = await ops.placeBet(this.opts.account, t.address, { matchId: event.matchId, outcome, stake, minOdds: MIN_ODDS }, "fast");
      }
    } catch (err) {
      if (!(err instanceof TxRejected)) throw err;
      rejected = err.reason;
    }
    const snipeId = this.opts.store.insertSnipe({
      run_id: this.opts.runId ?? event.runId,
      match_id: event.matchId,
      play_seq: null,
      true_ms: event.trueMs,
      sent_ms: sentMs,
      chain_id: t.chainId,
      market: t.address.toLowerCase(),
      is_control: t.kind === "control" ? 1 : 0,
      bet_id: null,
      result: pending ? "SENT" : "REJECTED",
      pnl: null,
    });
    if (event.guidedId) {
      this.opts.store.guidedStep(event.guidedId, "snipe_sent", sentMs, t.chainId, pending?.hash ?? null, `Courtside bot: ${t.label}${rejected ? ` (rejected: ${rejected})` : ""}`);
    }
    if (!pending) {
      this.opts.log.info({ bot: "courtside", target: t.label, reason: rejected }, "snipe rejected before broadcast");
      return { chainId: t.chainId, kind: t.kind, snipeId, tx: null, betId: null, result: "REJECTED" };
    }
    const done = await pending.done;
    const result = done.ok && done.id !== null ? "QUEUED" : "REVERTED";
    this.opts.store.finishSnipe(snipeId, done.ok ? done.id : null, result);
    this.opts.log.info(
      { bot: "courtside", target: t.label, tx: pending.hash, betId: done.id?.toString() ?? null, result, delayMs: sentMs - event.trueMs },
      "snipe sent",
    );
    return { chainId: t.chainId, kind: t.kind, snipeId, tx: pending.hash, betId: done.id, result };
  }
}
