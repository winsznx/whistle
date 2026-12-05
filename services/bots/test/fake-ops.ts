import { pino } from "pino";
import { keccak256, toHex, type Address, type Hex, type LocalAccount } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import type { MarketChainId } from "@whistle/shared";
import { openDb, type Db } from "@whistle/shared/db";
import {
  TxRejected,
  type BetArgs,
  type ChainMarkets,
  type MarketOps,
  type MirrorView,
  type OfferArgs,
  type PendingTx,
  type QueueKind,
  type QuoteView,
  type SendMode,
  type TakeArgs,
} from "../src/market-ops.js";
import type { OfferView, OutcomeIndex } from "../src/strategy.js";

export const silentLog = pino({ level: "silent" });
const MNEMONIC = "test test test test test test test test test test test junk";
export const accounts = {
  honest: mnemonicToAccount(MNEMONIC, { addressIndex: 0 }),
  courtside: mnemonicToAccount(MNEMONIC, { addressIndex: 1 }),
  maker: mnemonicToAccount(MNEMONIC, { addressIndex: 2 }),
  demo: mnemonicToAccount(MNEMONIC, { addressIndex: 3 }),
};

export interface SentCall {
  fn: string;
  from: Address;
  to: Address;
  args: unknown;
  mode?: SendMode;
}

let txCounter = 0;

/** In-memory chain for the bots' decision logic. Records every send. */
export class FakeOps implements MarketOps {
  sent: SentCall[] = [];
  approvals: string[] = [];
  mirrorView: MirrorView = { seq: 3, open: true, status: 2, fairOdds: [20_000, 35_000, 40_000], lastTickPublisherMs: 1 };
  ageMs = 800;
  balance = 40_000_000n;
  bookOdds = 19_400;
  offers: OfferView[] = [];
  reject: string | null = null;
  revert = false;
  reclaimableAmount = 0n;
  betStates = new Map<bigint, number>();
  queued = new Map<string, number>();
  maxWait = 15_000;
  /** Queue slots left per `market:matchId`; unset means the market's full allowance of 5. */
  room = new Map<string, number>();
  private nextId = 1n;

  constructor(
    readonly chainId: MarketChainId,
    readonly markets: ChainMarkets,
  ) {}

  private pending(call: SentCall): PendingTx {
    if (this.reject) throw new TxRejected(this.reject);
    this.sent.push(call);
    const hash: Hex = keccak256(toHex(`tx-${txCounter++}`));
    const id = this.nextId++;
    return {
      hash,
      sentMs: Date.now(),
      done: Promise.resolve(this.revert ? { hash, ok: false, id: null, error: "reverted" } : { hash, ok: true, id, error: null }),
    };
  }

  async mirror(): Promise<MirrorView> {
    return this.mirrorView;
  }

  async heartbeatAgeMs(): Promise<number> {
    return this.ageMs;
  }

  async quote(_book: Address, _matchId: number, outcome: OutcomeIndex): Promise<QuoteView> {
    return { bookOdds: this.bookOdds, fairOdds: this.mirrorView.fairOdds[outcome], priceAgeMs: this.ageMs, open: this.mirrorView.open };
  }

  async usdcBalance(): Promise<bigint> {
    return this.balance;
  }

  async ensureAllowance(account: LocalAccount, spender: Address): Promise<void> {
    this.approvals.push(`${account.address}:${spender}`);
  }

  async placeBet(account: LocalAccount, book: Address, args: BetArgs, mode: SendMode): Promise<PendingTx> {
    return this.pending({ fn: "placeBet", from: account.address, to: book, args, mode });
  }

  async take(account: LocalAccount, exchange: Address, args: TakeArgs, mode: SendMode): Promise<PendingTx> {
    return this.pending({ fn: "take", from: account.address, to: exchange, args, mode });
  }

  async postOffer(account: LocalAccount, exchange: Address, args: OfferArgs): Promise<PendingTx> {
    return this.pending({ fn: "postOffer", from: account.address, to: exchange, args });
  }

  async reclaim(account: LocalAccount, exchange: Address): Promise<PendingTx> {
    return this.pending({ fn: "reclaim", from: account.address, to: exchange, args: null });
  }

  async reclaimable(): Promise<bigint> {
    return this.reclaimableAmount;
  }

  async liveOffers(): Promise<OfferView[]> {
    return this.offers;
  }

  async offer(_exchange: Address, offerId: bigint): Promise<OfferView> {
    return this.offers.find((o) => o.offerId === offerId) ?? { offerId, maker: "", outcome: 0, side: 1, odds: 0, sizeRemaining: 5_000_000n, live: true };
  }

  async settleMatched(account: LocalAccount, book: Address, matchId: number, maxItems: number): Promise<PendingTx> {
    return this.pending({ fn: "settleMatched", from: account.address, to: book, args: { matchId, maxItems } });
  }

  async settleExchange(account: LocalAccount, exchange: Address, matchId: number, maxItems: number): Promise<PendingTx> {
    return this.pending({ fn: "settle", from: account.address, to: exchange, args: { matchId, maxItems } });
  }

  async betState(_book: Address, betId: bigint): Promise<number> {
    return this.betStates.get(betId) ?? 2;
  }

  async claim(account: LocalAccount, book: Address, betIds: readonly bigint[]): Promise<PendingTx> {
    return this.pending({ fn: "claim", from: account.address, to: book, args: betIds });
  }

  async queueLength(market: Address, _kind: QueueKind, matchId: number): Promise<number> {
    return this.queued.get(`${market.toLowerCase()}:${matchId}`) ?? 0;
  }

  async queueRoom(market: Address, _kind: QueueKind, matchId: number): Promise<number> {
    return this.room.get(`${market.toLowerCase()}:${matchId}`) ?? 5;
  }

  async maxWaitMs(): Promise<number> {
    return this.maxWait;
  }

  async processQueue(account: LocalAccount, market: Address, kind: QueueKind, matchId: number, maxItems: number): Promise<PendingTx> {
    return this.pending({ fn: "processQueue", from: account.address, to: market, args: { kind, matchId, maxItems } });
  }
}

function a(n: number): Address {
  return `0x${n.toString(16).padStart(40, "0")}`;
}

export const BASE: ChainMarkets = { usdc: a(0xb0), relay: a(0xb1), book: a(0xb2), controlBook: a(0xb3), exchange: a(0xb4) };
export const UNI: ChainMarkets = { usdc: a(0xa0), relay: a(0xa1), book: a(0xa2), controlBook: a(0xa3), exchange: a(0xa4) };

export function fakeChains(): { base: FakeOps; uni: FakeOps; ops: Map<MarketChainId, FakeOps> } {
  const base = new FakeOps(84532, BASE);
  const uni = new FakeOps(1301, UNI);
  return { base, uni, ops: new Map<MarketChainId, FakeOps>([[84532, base], [1301, uni]]) };
}

/** A database with live match 7 (and guided match 900001) as the publisher would write it. */
export function liveDb(now: number): Db {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO matches (id, home, away, is_guided) VALUES (7, 'A', 'B', 0), (900001, 'C', 'D', 1)").run();
  db.prepare(
    `INSERT INTO plays (run_id, match_id, seq, kind, team, home_goals, away_goals, minute, open, true_ms, feed_block_ms, status)
     VALUES ('run-1', 7, 2, 'KICK_OFF', 0, 0, 0, 1, 1, ?, ?, 'LIVE'), ('run-1', 900001, 2, 'KICK_OFF', 0, 0, 0, 44, 1, ?, ?, 'LIVE')`,
  ).run(now - 60_000, now - 58_500, now - 10_000, now - 8_500);
  return db;
}

export function seqRand(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length] ?? 0;
}
