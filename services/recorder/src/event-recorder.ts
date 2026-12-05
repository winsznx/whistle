import type { Logger } from "pino";
import {
  decodeEventLog,
  decodeFunctionData,
  getAddress,
  toFunctionSelector,
  toHex,
  type Abi,
  type DecodeEventLogReturnType,
  type Hex,
} from "viem";
import {
  CHAIN,
  errorText,
  PLAY_KINDS,
  VOID_REASONS,
  matchStatusName,
  offerSideSchema,
  persistenceSchema,
} from "@whistle/shared";
import {
  callbackProxyAbi,
  whistleBookAbi,
  whistleExchangeAbi,
  whistleFeedAbi,
  whistleReactiveAbi,
  whistleRelayAbi,
} from "@whistle/shared/abi";
import type { BlockTimeResolver } from "./block-time.js";
import type { Role, WatchedContract } from "./contracts.js";
import type { DestinationHop, MissTracker } from "./misses.js";
import type { RawLog } from "./raw-log.js";
import type { RecorderStore } from "./store.js";

const SIDES = offerSideSchema.options;
const PERSISTENCES = persistenceSchema.options;

function enumName(names: readonly string[], index: number): string {
  return names[index] ?? `UNKNOWN_${index}`;
}

const ON_PLAY_SELECTOR = toFunctionSelector(
  "onPlay(address,uint32,uint32,uint8,uint8,uint8,uint8,uint16,bool,uint8,uint64,uint256,uint256)",
);

const RELAY_HOP: Record<number, DestinationHop> = {
  [CHAIN.baseSepolia]: "relay_base",
  [CHAIN.unichainSepolia]: "relay_unichain",
};

export type BotTagger = (address: string) => string | null;

interface Located {
  log: RawLog;
  contract: WatchedContract;
  blockMs: number;
  block: number;
  tx: Hex;
}

function decode<const A extends Abi>(abi: A, log: RawLog): DecodeEventLogReturnType<A> | null {
  const [signature, ...rest] = log.topics;
  if (!signature) return null;
  try {
    return decodeEventLog({ abi, data: log.data, topics: [signature, ...rest] });
  } catch {
    return null;
  }
}

function hash32(value: bigint): Hex {
  return toHex(value, { size: 32 });
}

/** Decodes logs from every watched contract and writes hops, plays, ticks, bets, offers and misses. */
export class EventRecorder {
  private readonly byAddress = new Map<string, WatchedContract>();
  private readonly relays = new Map<string, WatchedContract>();

  constructor(
    private readonly store: RecorderStore,
    private readonly clocks: ReadonlyMap<number, BlockTimeResolver>,
    contracts: readonly WatchedContract[],
    private readonly botTag: BotTagger,
    private readonly misses: MissTracker,
    private readonly log: Logger,
  ) {
    for (const c of contracts) {
      this.byAddress.set(`${c.chainId}:${c.address.toLowerCase()}`, c);
      if (c.role === "relay") this.relays.set(`${c.chainId}:${c.address.toLowerCase()}`, c);
    }
  }

  async handleLogs(chainId: number, logs: readonly RawLog[], seenMs: number): Promise<void> {
    const clock = this.clocks.get(chainId);
    if (!clock) throw new Error(`no block clock for chain ${chainId}`);
    const located: Located[] = [];
    for (const log of logs) {
      const contract = this.byAddress.get(`${chainId}:${log.address.toLowerCase()}`);
      if (!contract) continue;
      located.push({
        log,
        contract,
        blockMs: await clock.blockMs(log),
        block: Number.parseInt(log.blockNumber, 16),
        tx: log.transactionHash,
      });
    }
    const originByTx = this.originsOfRelayTxs(located);
    this.store.transaction(() => {
      for (const item of located) {
        try {
          this.handle(item, seenMs, originByTx);
        } catch (err) {
          this.log.error({ err: errorText(err), tx: item.tx, role: item.contract.role }, "failed to record log");
          throw err;
        }
      }
    });
  }

  private originsOfRelayTxs(located: readonly Located[]): Map<string, Hex> {
    const out = new Map<string, Hex>();
    for (const item of located) {
      if (item.contract.role !== "relay") continue;
      const ev = decode(whistleRelayAbi, item.log);
      if (ev?.eventName === "PlayMirrored" || ev?.eventName === "TickMirrored") {
        out.set(item.tx, hash32(ev.args.originTxHash));
      }
    }
    return out;
  }

  private handle(item: Located, seenMs: number, originByTx: ReadonlyMap<string, Hex>): void {
    const handlers: Record<Role, () => void> = {
      feed: () => this.onFeed(item, seenMs),
      reactive: () => this.onReactive(item, seenMs),
      relay: () => this.onRelay(item, seenMs, originByTx),
      book: () => this.onBook(item, false),
      controlBook: () => this.onBook(item, true),
      exchange: () => this.onExchange(item),
      proxy: () => this.onProxy(item),
    };
    handlers[item.contract.role]();
  }

  private onFeed(item: Located, seenMs: number): void {
    const ev = decode(whistleFeedAbi, item.log);
    if (!ev) return;
    const base = { chainId: item.contract.chainId, tx: item.tx, block: item.block, blockMs: item.blockMs, seenMs };
    if (ev.eventName === "Play") {
      const a = ev.args;
      this.store.upsertFeedPlay({
        matchId: a.matchId,
        seq: a.seq,
        kind: enumName(PLAY_KINDS, a.kind),
        team: a.team,
        homeGoals: a.homeGoals,
        awayGoals: a.awayGoals,
        minute: a.minute,
        open: a.open,
        status: matchStatusName(a.status),
        publisherMs: Number(a.publisherTsMs),
        feedTx: item.tx,
        feedBlock: item.block,
        feedBlockMs: item.blockMs,
        sourceRef: a.sourceRef,
      });
      this.store.upsertHop({ ...base, originTx: item.tx, kind: "play", hop: "feed" });
      this.misses.onFeedHop(item.tx, "play", item.blockMs);
    } else if (ev.eventName === "Tick") {
      this.store.upsertFeedTick({
        feedTx: item.tx,
        publisherMs: Number(ev.args.publisherTsMs),
        feedBlock: item.block,
        feedBlockMs: item.blockMs,
        matchCount: ev.args.ticks.length,
        entries: JSON.stringify(
          ev.args.ticks.map((t) => ({
            matchId: t.matchId,
            seq: t.seq,
            open: t.open,
            fairOdds: [t.fairOdds[0], t.fairOdds[1], t.fairOdds[2]],
          })),
        ),
      });
      this.store.upsertHop({ ...base, originTx: item.tx, kind: "tick", hop: "feed" });
      this.misses.onFeedHop(item.tx, "tick", item.blockMs);
    } else if (ev.eventName === "MatchListed") {
      const odds = ev.args.preMatchOdds;
      this.store.upsertMatchListed({
        matchId: ev.args.matchId,
        home: ev.args.home,
        away: ev.args.away,
        kickoffMs: Number(ev.args.kickoffMs),
        preMatchOdds: [odds[0], odds[1], odds[2]],
      });
    }
  }

  private onReactive(item: Located, seenMs: number): void {
    const ev = decode(whistleReactiveAbi, item.log);
    if (ev?.eventName !== "Forwarded") return;
    const originTx = hash32(ev.args.originTxHash);
    const kind = ev.args.selector.toLowerCase() === ON_PLAY_SELECTOR ? "play" : "tick";
    this.store.upsertHop({
      originTx,
      kind,
      hop: "reactive",
      chainId: item.contract.chainId,
      tx: item.tx,
      block: item.block,
      blockMs: item.blockMs,
      seenMs,
    });
    this.misses.onDestinationHop(originTx, "reactive", kind, item.blockMs, item.tx);
  }

  private onRelay(item: Located, seenMs: number, originByTx: ReadonlyMap<string, Hex>): void {
    const ev = decode(whistleRelayAbi, item.log);
    if (!ev) return;
    const chainId = item.contract.chainId;
    const hop = RELAY_HOP[chainId];
    if (!hop) return;
    if (ev.eventName === "PlayMirrored" || ev.eventName === "TickMirrored") {
      const originTx = hash32(ev.args.originTxHash);
      const kind = ev.eventName === "PlayMirrored" ? "play" : "tick";
      this.store.upsertHop({ originTx, kind, hop, chainId, tx: item.tx, block: item.block, blockMs: item.blockMs, seenMs });
      this.misses.onDestinationHop(originTx, hop, kind, item.blockMs, item.tx);
    } else if (ev.eventName === "MarketCallFailed") {
      this.store.insertMiss({
        originTx: originByTx.get(item.tx) ?? null,
        chainId,
        kind: "MARKET_CALL_FAILED",
        detail: `relay call to market ${ev.args.market} (selector ${ev.args.selector}) failed in tx ${item.tx}`,
        atMs: item.blockMs,
      });
    } else if (ev.eventName === "TickOutOfOrder") {
      this.store.insertMiss({
        originTx: hash32(ev.args.originTxHash),
        chainId,
        kind: "TICK_OUT_OF_ORDER",
        detail: `match ${ev.args.matchId} heartbeat for play number ${ev.args.seq} published at ${ev.args.gotPublisherMs} ms arrived after one published at ${ev.args.lastTickPublisherMs} ms; the relay skipped it (tx ${item.tx})`,
        atMs: item.blockMs,
      });
    } else if (ev.eventName === "SeqAdoptedFromTick") {
      this.store.insertMiss({
        originTx: hash32(ev.args.originTxHash),
        chainId,
        kind: "SEQ_ADOPTED_FROM_TICK",
        detail: `match ${ev.args.matchId} play number ${ev.args.seq} reached the relay by heartbeat before its Play (tx ${item.tx})`,
        atMs: item.blockMs,
      });
    }
  }

  private onProxy(item: Located): void {
    const ev = decode(callbackProxyAbi, item.log);
    if (ev?.eventName !== "CallbackFailure") return;
    const relay = this.relays.get(`${item.contract.chainId}:${ev.args.target_.toLowerCase()}`);
    if (!relay) return;
    const hop = RELAY_HOP[relay.chainId];
    let originTx: Hex | null = null;
    let fn = "unknown";
    try {
      const call = decodeFunctionData({ abi: whistleRelayAbi, data: ev.args.payload_ });
      fn = call.functionName;
      if (call.functionName === "onPlay") originTx = hash32(call.args[11]);
      else if (call.functionName === "onTick") originTx = hash32(call.args[3]);
    } catch {
      fn = "undecodable payload";
    }
    this.store.insertMiss({
      originTx,
      chainId: relay.chainId,
      kind: "CALLBACK_FAILURE",
      detail: `callback ${fn} reverted inside the relay, CallbackFailure emitted by the proxy in tx ${item.tx}`,
      atMs: item.blockMs,
    });
    if (originTx && hop) this.misses.onCallbackFailure(originTx, hop);
  }

  private onBook(item: Located, isControl: boolean): void {
    const ev = decode(whistleBookAbi, item.log);
    if (!ev) return;
    const key = { chainId: item.contract.chainId, market: item.contract.address.toLowerCase(), betId: 0 };
    switch (ev.eventName) {
      case "BetQueued": {
        const a = ev.args;
        this.store.upsertBetQueued({
          ...key,
          betId: Number(a.betId),
          kind: "book",
          isControl,
          bettor: getAddress(a.bettor),
          botTag: this.botTag(a.bettor),
          matchId: a.matchId,
          outcome: a.outcome,
          stake: a.stake,
          odds: a.odds,
          seq: a.seq,
          queuedMs: Number(a.queuedAtMs),
          dueMs: Number(a.dueAtMs),
          queueTx: item.tx,
        });
        return;
      }
      case "BetMatched":
        this.store.transitionBet({ ...key, betId: Number(ev.args.betId) }, "book", {
          state: "MATCHED",
          matchedMs: Number(ev.args.matchedAtMs),
          clearingTickMs: Number(ev.args.clearingTickMs),
          finalTx: item.tx,
        });
        return;
      case "BetVoided":
        this.store.transitionBet({ ...key, betId: Number(ev.args.betId) }, "book", {
          state: "VOIDED",
          voidReason: enumName(VOID_REASONS, ev.args.reason),
          settledMs: Number(ev.args.atMs),
          finalTx: item.tx,
        });
        return;
      case "BetSettled": {
        const betKey = { ...key, betId: Number(ev.args.betId) };
        const bet = this.store.betAmounts(betKey);
        this.store.transitionBet(betKey, "book", {
          state: ev.args.won ? "WON" : "LOST",
          settledMs: Number(ev.args.atMs),
          payout: ev.args.won && bet ? (BigInt(bet.stake) * BigInt(bet.odds)) / 10_000n : 0n,
          finalTx: item.tx,
        });
        return;
      }
      case "Claimed":
        this.store.transitionBet({ ...key, betId: Number(ev.args.betId) }, "book", {
          state: "CLAIMED",
          payout: ev.args.amount,
          finalTx: item.tx,
        });
        return;
      default:
        return;
    }
  }

  private onExchange(item: Located): void {
    const ev = decode(whistleExchangeAbi, item.log);
    if (!ev) return;
    const chainId = item.contract.chainId;
    const market = item.contract.address.toLowerCase();
    switch (ev.eventName) {
      case "OfferPosted": {
        const a = ev.args;
        this.store.upsertOffer({
          chainId,
          offerId: Number(a.offerId),
          maker: getAddress(a.maker),
          botTag: this.botTag(a.maker),
          matchId: a.matchId,
          outcome: a.outcome,
          side: enumName(SIDES, a.side),
          odds: a.odds,
          size: a.size,
          persistence: enumName(PERSISTENCES, a.persistence),
          seqPosted: a.seqPosted,
          postTx: item.tx,
        });
        return;
      }
      case "OfferLapsed":
        this.store.setOfferState(chainId, Number(ev.args.offerId), "LAPSED", ev.args.atSeq);
        return;
      case "OfferCancelled":
        this.store.setOfferState(chainId, Number(ev.args.offerId), "CANCELLED", null);
        return;
      case "TakeQueued": {
        const a = ev.args;
        const offer = this.store.offer(chainId, Number(a.offerId));
        const takerPays = offer ? takerStake(offer.side, a.size, offer.odds) : a.size;
        this.store.upsertBetQueued({
          chainId,
          market,
          betId: Number(a.takeId),
          kind: "exchange_take",
          isControl: false,
          bettor: getAddress(a.taker),
          botTag: this.botTag(a.taker),
          matchId: offer?.match_id ?? null,
          outcome: offer?.outcome ?? null,
          stake: takerPays,
          odds: offer?.odds ?? null,
          seq: a.seq,
          queuedMs: Number(a.queuedAtMs),
          dueMs: Number(a.dueAtMs),
          queueTx: item.tx,
        });
        return;
      }
      case "TakeMatched":
        this.store.transitionBet({ chainId, market, betId: Number(ev.args.takeId) }, "exchange_take", {
          state: "MATCHED",
          matchedMs: Number(ev.args.matchedAtMs),
          clearingTickMs: Number(ev.args.clearingTickMs),
          finalTx: item.tx,
        });
        return;
      case "TakeVoided":
        this.store.transitionBet({ chainId, market, betId: Number(ev.args.takeId) }, "exchange_take", {
          state: "VOIDED",
          voidReason: enumName(VOID_REASONS, ev.args.reason),
          settledMs: Number(ev.args.atMs),
          finalTx: item.tx,
        });
        return;
      case "TakeSettled": {
        const key = { chainId, market, betId: Number(ev.args.takeId) };
        const taker = this.store.takeBettor(key);
        const won = taker !== null && taker.toLowerCase() === ev.args.winner.toLowerCase();
        this.store.transitionBet(key, "exchange_take", {
          state: won ? "WON" : "LOST",
          settledMs: item.blockMs,
          payout: won ? ev.args.pot : 0n,
          finalTx: item.tx,
        });
        return;
      }
      default:
        return;
    }
  }
}

/**
 * Amount the taker pays (PRD 14.8): against a maker LAY the taker backs and pays the size;
 * against a maker BACK the taker lays and pays size x (odds - 1), rounded up like `OddsMath.liability`.
 */
export function takerStake(makerSide: string, size: bigint, odds: number): bigint {
  if (makerSide !== "BACK") return size;
  const numerator = size * BigInt(odds - 10_000);
  return (numerator + 9_999n) / 10_000n;
}
