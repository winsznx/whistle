import { matchStatusName, playKindIndex, type MatchStatusName, type PlayKindName, type TeamCode } from "@whistle/shared";
import { liquidityVaultAbi, whistleBookAbi, whistleFeedAbi, whistleRelayAbi } from "@whistle/shared/abi";
import { encodeFunctionData, keccak256, toBytes, type Address, type Hex, type PublicClient } from "viem";

export type OddsTriple = [number, number, number];

export interface ListMatchArgs {
  matchId: number;
  home: string;
  away: string;
  kickoffMs: number;
  sourceRef: Hex;
  preMatchOdds: OddsTriple;
}

export interface PostPlayArgs {
  matchId: number;
  kind: Exclude<PlayKindName, "LISTED">;
  team: TeamCode;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  open: boolean;
  sourceRef: Hex;
}

export interface TickEntry {
  matchId: number;
  seq: number;
  open: boolean;
  fairOdds: OddsTriple;
}

/**
 * Fixed gas limits sized from WhistleFeed: listing writes two slots plus two strings, a Play rewrites one packed slot,
 * a heartbeat reads one slot per entry and emits one log. Generous margins because a fixed limit saves an
 * eth_estimateGas round trip on every post.
 */
export const FEED_GAS = {
  listMatch: 400_000n,
  postPlay: 200_000n,
  repostFinalPlay: 150_000n,
  tickBase: 90_000n,
  tickPerEntry: 30_000n,
} as const;

export function sourceRefHash(text: string): Hex {
  return keccak256(toBytes(text));
}

export function encodeListMatch(args: ListMatchArgs, publisherTsMs: number): Hex {
  return encodeFunctionData({
    abi: whistleFeedAbi,
    functionName: "listMatch",
    args: [
      args.matchId,
      args.home,
      args.away,
      BigInt(args.kickoffMs),
      args.sourceRef,
      args.preMatchOdds,
      BigInt(publisherTsMs),
    ],
  });
}

export function encodePostPlay(args: PostPlayArgs, publisherTsMs: number): Hex {
  return encodeFunctionData({
    abi: whistleFeedAbi,
    functionName: "postPlay",
    args: [
      args.matchId,
      playKindIndex(args.kind),
      args.team,
      args.homeGoals,
      args.awayGoals,
      args.minute,
      args.open,
      BigInt(publisherTsMs),
      args.sourceRef,
    ],
  });
}

export function encodeRepostFinalPlay(matchId: number, publisherTsMs: number): Hex {
  return encodeFunctionData({ abi: whistleFeedAbi, functionName: "repostFinalPlay", args: [matchId, BigInt(publisherTsMs)] });
}

export function encodeTick(entries: readonly TickEntry[], publisherTsMs: number): Hex {
  return encodeFunctionData({
    abi: whistleFeedAbi,
    functionName: "tick",
    args: [BigInt(publisherTsMs), entries.map((e) => ({ matchId: e.matchId, seq: e.seq, open: e.open, fairOdds: e.fairOdds }))],
  });
}

export function tickGas(entries: number): bigint {
  return FEED_GAS.tickBase + FEED_GAS.tickPerEntry * BigInt(entries);
}

export interface OnChainMatchState {
  status: MatchStatusName;
  seq: number;
  open: boolean;
  homeGoals: number;
  awayGoals: number;
  minute: number;
  kickoffMs: number;
  lastPublisherTsMs: number;
}

/** What one house book can take right now: its vault's free assets and the book's own caps. */
export interface HouseBookLimits {
  chainId: number;
  book: Address;
  freeAssets: bigint;
  maxExposurePerOutcome: bigint;
  marginBps: number;
}

/** A house book and its vault on one chain; null addresses are not deployed. */
export interface HouseTarget {
  chainId: number;
  label: string;
  client: PublicClient;
  vault: Address | null;
  book: Address | null;
}

/**
 * Reads the publisher needs from chain: feed state for resume, block times, and relay mirrors and house limits for the
 * guided run.
 */
export interface ChainReader {
  matchState(matchId: number): Promise<OnChainMatchState>;
  lastPublisherTsMs(): Promise<number>;
  blockTimestampMs(blockNumber: bigint): Promise<number>;
  /** Mirror status of a match on a destination relay, or null if that relay is not deployed. */
  mirrorStatus(chainId: number, matchId: number): Promise<MatchStatusName | null>;
  /** Limits of every house book (Whistle and control on each market chain). Rejects if any of them is not deployed. */
  houseLimits(): Promise<HouseBookLimits[]>;
}

export class ViemChainReader implements ChainReader {
  private readonly blockTimes = new Map<bigint, number>();

  constructor(
    private readonly feedClient: PublicClient,
    private readonly feed: Address,
    private readonly relays: ReadonlyMap<number, { client: PublicClient; relay: Address }>,
    private readonly houses: readonly HouseTarget[] = [],
  ) {}

  async matchState(matchId: number): Promise<OnChainMatchState> {
    const s = await this.feedClient.readContract({ address: this.feed, abi: whistleFeedAbi, functionName: "matchState", args: [matchId] });
    return {
      status: matchStatusName(s.status),
      seq: s.seq,
      open: s.open,
      homeGoals: s.homeGoals,
      awayGoals: s.awayGoals,
      minute: s.minute,
      kickoffMs: Number(s.kickoffMs),
      lastPublisherTsMs: Number(s.lastPublisherTsMs),
    };
  }

  async lastPublisherTsMs(): Promise<number> {
    return Number(await this.feedClient.readContract({ address: this.feed, abi: whistleFeedAbi, functionName: "lastPublisherTsMs" }));
  }

  async blockTimestampMs(blockNumber: bigint): Promise<number> {
    const cached = this.blockTimes.get(blockNumber);
    if (cached !== undefined) return cached;
    const block = await this.feedClient.getBlock({ blockNumber });
    const ms = Number(block.timestamp) * 1000;
    this.blockTimes.set(blockNumber, ms);
    if (this.blockTimes.size > 256) this.blockTimes.delete(this.blockTimes.keys().next().value as bigint);
    return ms;
  }

  async mirrorStatus(chainId: number, matchId: number): Promise<MatchStatusName | null> {
    const target = this.relays.get(chainId);
    if (!target) return null;
    const mirror = await target.client.readContract({ address: target.relay, abi: whistleRelayAbi, functionName: "mirror", args: [matchId] });
    return matchStatusName(mirror.status);
  }

  async houseLimits(): Promise<HouseBookLimits[]> {
    if (this.houses.length === 0) throw new Error("no house books configured");
    return Promise.all(
      this.houses.map(async ({ chainId, label, client, vault, book }) => {
        if (!vault || !book) throw new Error(`${label} is not deployed on chain ${chainId}`);
        const [freeAssets, maxExposurePerOutcome, marginBps] = await Promise.all([
          client.readContract({ address: vault, abi: liquidityVaultAbi, functionName: "freeAssets" }),
          client.readContract({ address: book, abi: whistleBookAbi, functionName: "maxExposurePerOutcome" }),
          client.readContract({ address: book, abi: whistleBookAbi, functionName: "marginBps" }),
        ]);
        return { chainId, book, freeAssets, maxExposurePerOutcome, marginBps };
      }),
    );
  }
}
