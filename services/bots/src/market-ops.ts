import type { Address, Hex, LocalAccount } from "viem";
import type { MarketChainId } from "@whistle/shared";
import type { OfferView, OutcomeIndex, Persistence, Side } from "./strategy.js";

export interface ChainMarkets {
  usdc: Address;
  relay: Address;
  book: Address | null;
  controlBook: Address | null;
  exchange: Address | null;
}

export interface MirrorView {
  seq: number;
  open: boolean;
  /** MatchStatus index (2 LIVE, 4 FINISHED, 5 ABANDONED). */
  status: number;
  fairOdds: [number, number, number];
  lastTickPublisherMs: number;
}

export interface QuoteView {
  bookOdds: number;
  fairOdds: number;
  priceAgeMs: number;
  open: boolean;
}

export interface TxResult {
  hash: Hex;
  ok: boolean;
  /** Bet id, take id or offer id from the receipt's queue event, when there is one. */
  id: bigint | null;
  error: string | null;
}

export interface PendingTx {
  hash: Hex;
  sentMs: number;
  done: Promise<TxResult>;
}

/** Thrown when a transaction is refused before broadcast (simulation revert or RPC error). No tx exists. */
export class TxRejected extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "TxRejected";
  }
}

/**
 * `checked` simulates and estimates gas first, so a bet that would revert is never sent.
 * `fast` sends with a fixed gas limit and no prior reads: the courtside bot uses it so every market sees the same delay.
 */
export type SendMode = "checked" | "fast";

export interface BetArgs {
  matchId: number;
  outcome: OutcomeIndex;
  stake: bigint;
  minOdds: number;
}

export interface TakeArgs {
  offerId: bigint;
  size: bigint;
  expectedOdds: number;
}

export interface OfferArgs {
  matchId: number;
  outcome: OutcomeIndex;
  side: Side;
  odds: number;
  size: bigint;
  persistence: Persistence;
}

/** Everything the bots do on one market chain. Implemented over viem and faked in tests. */
export interface MarketOps {
  readonly chainId: MarketChainId;
  readonly markets: ChainMarkets;
  mirror(matchId: number): Promise<MirrorView>;
  heartbeatAgeMs(matchId: number): Promise<number>;
  quote(book: Address, matchId: number, outcome: OutcomeIndex): Promise<QuoteView>;
  usdcBalance(owner: Address): Promise<bigint>;
  ensureAllowance(account: LocalAccount, spender: Address): Promise<void>;
  placeBet(account: LocalAccount, book: Address, args: BetArgs, mode: SendMode): Promise<PendingTx>;
  take(account: LocalAccount, exchange: Address, args: TakeArgs, mode: SendMode): Promise<PendingTx>;
  postOffer(account: LocalAccount, exchange: Address, args: OfferArgs): Promise<PendingTx>;
  reclaim(account: LocalAccount, exchange: Address): Promise<PendingTx>;
  reclaimable(exchange: Address, owner: Address): Promise<bigint>;
  liveOffers(exchange: Address, matchId: number): Promise<OfferView[]>;
  offer(exchange: Address, offerId: bigint): Promise<OfferView>;
  settleMatched(account: LocalAccount, book: Address, matchId: number, maxItems: number): Promise<PendingTx>;
  settleExchange(account: LocalAccount, exchange: Address, matchId: number, maxItems: number): Promise<PendingTx>;
  /** WhistleBook BetState index (4 WON). */
  betState(book: Address, betId: bigint): Promise<number>;
  claim(account: LocalAccount, book: Address, betIds: readonly bigint[]): Promise<PendingTx>;
  /** Items still queued on a book or exchange for a match. */
  queueLength(market: Address, kind: QueueKind, matchId: number): Promise<number>;
  /**
   * Queue slots `account` has left on a book or exchange for a match: `maxQueuedPerAccount - queuedBy(matchId, account)`.
   * A bet or take beyond it reverts `TooManyQueued`.
   */
  queueRoom(market: Address, kind: QueueKind, matchId: number, account: Address): Promise<number>;
  /** The market's current `maxWaitMs`. */
  maxWaitMs(market: Address, kind: QueueKind): Promise<number>;
  /** Permissionless `processQueue`: matches or voids due items, including `TIMEOUT` refunds. */
  processQueue(account: LocalAccount, market: Address, kind: QueueKind, matchId: number, maxItems: number): Promise<PendingTx>;
}

export type QueueKind = "book" | "exchange";

export const MATCH_STATUS = { LIVE: 2, HALF_TIME: 3, FINISHED: 4, ABANDONED: 5 } as const;
export const BET_STATE = { QUEUED: 1, MATCHED: 2, VOIDED: 3, WON: 4, LOST: 5, CLAIMED: 6 } as const;
