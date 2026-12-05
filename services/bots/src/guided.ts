import type { Logger } from "pino";
import type { Address, LocalAccount } from "viem";
import { CHAIN, CHAINS, errorText, OUTCOMES, type GuidedFullTimeMessage, type GuidedStartMessage, type MarketChainId } from "@whistle/shared";
import type { BotsStore } from "./bots-store.js";
import { BET_STATE, MATCH_STATUS, TxRejected, type MarketOps, type PendingTx } from "./market-ops.js";
import { minOddsFor, PERSISTENCE, positiveAmount, SIDE, scaleStake, sizeForBudget, USDC, type OutcomeIndex } from "./strategy.js";

export interface GuidedActorOptions {
  ops: ReadonlyMap<MarketChainId, MarketOps>;
  demo: LocalAccount;
  maker: LocalAccount;
  store: BotsStore;
  log: Logger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Delay after kickoff for the Base guided bet; Unichain follows 2 s later (BUILD_SPEC). */
  betAfterKickoffMs?: number;
  pollMs?: number;
  waitOpenMs?: number;
  waitFinishedMs?: number;
  betStake?: bigint;
  offerSize?: bigint;
}

interface GuidedState {
  matchId: number;
  winner: OutcomeIndex;
  scorer: OutcomeIndex;
  stake: bigint | null;
  bets: Map<MarketChainId, bigint[]>;
  work: Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const OFFER_SPREAD_BPS = 300;
const SETTLE_MAX_ITEMS = 50;
const BET_RETRIES = 5;

function outcomeIndex(name: (typeof OUTCOMES)[number]): OutcomeIndex {
  return name === "HOME" ? 0 : name === "DRAW" ? 1 : 2;
}

/**
 * The bots' part of the guided run (BUILD_SPEC): the maker posts one LAPSE and one KEEP offer on the Base exchange,
 * the demo wallet backs the eventual winner on both books after kickoff, and after full time the books are settled and
 * the demo wallet claims. The courtside snipe on the goal is the normal courtside path. Every action writes a step.
 */
export class GuidedActor {
  private readonly runs = new Map<string, GuidedState>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: GuidedActorOptions) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  isGuidedMatch(matchId: number): boolean {
    for (const s of this.runs.values()) if (s.matchId === matchId) return true;
    return false;
  }

  onStart(msg: GuidedStartMessage): Promise<void> {
    if (this.runs.has(msg.guidedId)) return this.runs.get(msg.guidedId)?.work ?? Promise.resolve();
    const state: GuidedState = {
      matchId: msg.matchId,
      winner: outcomeIndex(msg.winner),
      scorer: msg.scorer === "home" ? 0 : 2,
      stake: positiveAmount(msg.guidedStake),
      bets: new Map(),
      work: Promise.resolve(),
    };
    this.runs.set(msg.guidedId, state);
    state.work = Promise.all([this.postOffers(msg.guidedId, state), this.placeGuidedBets(msg, state)]).then(() => undefined);
    return state.work;
  }

  async onFullTime(msg: GuidedFullTimeMessage): Promise<void> {
    const state = this.runs.get(msg.guidedId);
    if (state) await state.work.catch(() => undefined);
    const matchId = state?.matchId ?? msg.matchId;
    for (const [chainId, ops] of this.opts.ops) {
      const finished = await this.waitFor(ops, matchId, (m) => m.status === MATCH_STATUS.FINISHED || m.status === MATCH_STATUS.ABANDONED, this.opts.waitFinishedMs ?? 90_000);
      if (!finished) {
        this.step(msg.guidedId, "settled", chainId, null, `${CHAINS[chainId].name} relay has not mirrored full time yet`);
        continue;
      }
      const markets: Array<[Address | null, string, "book" | "exchange"]> = [
        [ops.markets.book, "Whistle book", "book"],
        [ops.markets.controlBook, "Control book", "book"],
        [chainId === CHAIN.baseSepolia ? ops.markets.exchange : null, "Whistle exchange", "exchange"],
      ];
      for (const [address, label, kind] of markets) {
        if (!address) continue;
        await this.attempt(msg.guidedId, "settled", chainId, label, () =>
          kind === "book"
            ? ops.settleMatched(this.opts.demo, address, matchId, SETTLE_MAX_ITEMS)
            : ops.settleExchange(this.opts.demo, address, matchId, SETTLE_MAX_ITEMS),
        );
      }
      await this.claim(msg.guidedId, chainId, ops, state?.bets.get(chainId) ?? []);
    }
    this.runs.delete(msg.guidedId);
  }

  private step(guidedId: string, step: "offer_posted" | "honest_bet_queued" | "settled" | "claimed", chainId: number | null, tx: string | null, detail: string): void {
    this.opts.store.guidedStep(guidedId, step, this.now(), chainId, tx, detail);
  }

  /** Sends, waits for the receipt and writes the step with the tx; a refused or reverted tx is written with its reason. */
  private async attempt(
    guidedId: string,
    step: "offer_posted" | "honest_bet_queued" | "settled" | "claimed",
    chainId: MarketChainId,
    label: string,
    send: () => Promise<PendingTx>,
  ): Promise<bigint | null | undefined> {
    try {
      const tx = await send();
      const result = await tx.done;
      this.step(guidedId, step, chainId, tx.hash, result.ok ? label : `${label} (reverted: ${result.error ?? "unknown"})`);
      return result.ok ? result.id : undefined;
    } catch (err) {
      const reason = err instanceof TxRejected ? err.reason : errorText(err);
      this.opts.log.warn({ guidedId, step, chainId, reason }, "guided action failed");
      this.step(guidedId, step, chainId, null, `${label} (not sent: ${reason})`);
      return undefined;
    }
  }

  private async waitFor(ops: MarketOps, matchId: number, ok: (m: Awaited<ReturnType<MarketOps["mirror"]>>) => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = this.now() + timeoutMs;
    for (;;) {
      try {
        if (ok(await ops.mirror(matchId))) return true;
      } catch (err) {
        this.opts.log.debug({ matchId, err: errorText(err) }, "mirror read failed");
      }
      if (this.now() >= deadline) return false;
      await this.sleep(this.opts.pollMs ?? 500);
    }
  }

  private async postOffers(guidedId: string, state: GuidedState): Promise<void> {
    const ops = this.opts.ops.get(CHAIN.baseSepolia);
    const exchange = ops?.markets.exchange;
    if (!ops || !exchange) return;
    const open = await this.waitFor(ops, state.matchId, (m) => m.open && m.status === MATCH_STATUS.LIVE && m.lastTickPublisherMs > 0, this.opts.waitOpenMs ?? 30_000);
    if (!open) {
      this.step(guidedId, "offer_posted", CHAIN.baseSepolia, null, "Market did not open on Base Sepolia in time");
      return;
    }
    const mirror = await ops.mirror(state.matchId);
    const fair = mirror.fairOdds[state.scorer];
    const odds = Math.max(10_100, Math.floor((fair * (10_000 - OFFER_SPREAD_BPS)) / 10_000));
    await ops.ensureAllowance(this.opts.maker, exchange);
    const balance = await ops.usdcBalance(this.opts.maker.address);
    const size = sizeForBudget(SIDE.LAY, odds, this.opts.offerSize ?? 5n * USDC, balance / 2n, USDC / 2n);
    if (size === null) {
      this.step(guidedId, "offer_posted", CHAIN.baseSepolia, null, "Maker balance too low for an offer");
      return;
    }
    const outcome = OUTCOMES[state.scorer];
    for (const [persistence, label] of [
      [PERSISTENCE.LAPSE, "lapse on bet stop"],
      [PERSISTENCE.KEEP, "keep"],
    ] as const) {
      await this.attempt(guidedId, "offer_posted", CHAIN.baseSepolia, `Maker bot offer: back ${outcome} at ${(odds / 10_000).toFixed(2)}, ${label}`, () =>
        ops.postOffer(this.opts.maker, exchange, { matchId: state.matchId, outcome: state.scorer, side: SIDE.LAY, odds, size, persistence }),
      );
    }
  }

  private kickoffMs(msg: GuidedStartMessage): number | null {
    if (msg.kickoffMs !== undefined) return msg.kickoffMs;
    const step = this.opts.store.guidedSteps(msg.guidedId).find((s) => s.step === "kickoff");
    return step?.at_ms ?? null;
  }

  private async placeGuidedBets(msg: GuidedStartMessage, state: GuidedState): Promise<void> {
    let kickoff = this.kickoffMs(msg);
    while (kickoff === null) {
      await this.sleep(this.opts.pollMs ?? 500);
      kickoff = this.kickoffMs(msg);
    }
    const base = this.opts.betAfterKickoffMs ?? 4_000;
    const plan: Array<[MarketChainId, number]> = [
      [CHAIN.baseSepolia, kickoff + base],
      [CHAIN.unichainSepolia, kickoff + base + 2_000],
    ];
    await Promise.all(plan.map(([chainId, at]) => this.guidedBet(msg.guidedId, state, chainId, at)));
  }

  private async guidedBet(guidedId: string, state: GuidedState, chainId: MarketChainId, atMs: number): Promise<void> {
    const ops = this.opts.ops.get(chainId);
    const book = ops?.markets.book;
    if (!ops || !book) return;
    await ops.ensureAllowance(this.opts.demo, book);
    const wait = atMs - this.now();
    if (wait > 0) await this.sleep(wait);
    const stake = scaleStake(state.stake ?? this.opts.betStake ?? USDC, await ops.usdcBalance(this.opts.demo.address), USDC / 2n, 0);
    if (stake === null) {
      this.step(guidedId, "honest_bet_queued", chainId, null, "Guided bet: demo wallet balance too low");
      return;
    }
    if ((await ops.queueRoom(book, "book", state.matchId, this.opts.demo.address)) <= 0) {
      this.step(guidedId, "honest_bet_queued", chainId, null, `Guided bet not placed on ${CHAINS[chainId].name}: demo wallet at the queue limit for this match`);
      return;
    }
    let lastReason = "market not open";
    for (let attempt = 0; attempt < BET_RETRIES; attempt++) {
      try {
        const q = await ops.quote(book, state.matchId, state.winner);
        if (q.open) {
          const tx = await ops.placeBet(this.opts.demo, book, { matchId: state.matchId, outcome: state.winner, stake, minOdds: minOddsFor(q.bookOdds) }, "checked");
          const result = await tx.done;
          if (result.ok && result.id !== null) state.bets.set(chainId, [...(state.bets.get(chainId) ?? []), result.id]);
          this.step(
            guidedId,
            "honest_bet_queued",
            chainId,
            tx.hash,
            result.ok
              ? `Guided bet: ${OUTCOMES[state.winner]} at ${(q.bookOdds / 10_000).toFixed(2)} on ${CHAINS[chainId].name}`
              : `Guided bet reverted: ${result.error ?? "unknown"}`,
          );
          return;
        }
      } catch (err) {
        lastReason = err instanceof TxRejected ? err.reason : errorText(err);
      }
      await this.sleep(1_000);
    }
    this.step(guidedId, "honest_bet_queued", chainId, null, `Guided bet not placed on ${CHAINS[chainId].name}: ${lastReason}`);
  }

  private async claim(guidedId: string, chainId: MarketChainId, ops: MarketOps, betIds: readonly bigint[]): Promise<void> {
    const book = ops.markets.book;
    if (!book) return;
    const won: bigint[] = [];
    for (const id of betIds) if ((await ops.betState(book, id)) === BET_STATE.WON) won.push(id);
    if (won.length === 0) {
      this.step(guidedId, "claimed", chainId, null, `Nothing to claim on ${CHAINS[chainId].name}`);
      return;
    }
    await this.attempt(guidedId, "claimed", chainId, `Demo wallet claimed ${won.length} winning bet${won.length > 1 ? "s" : ""}`, () => ops.claim(this.opts.demo, book, won));
  }
}
