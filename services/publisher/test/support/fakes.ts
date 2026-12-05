import type { MatchStatusName, TruthMessage } from "@whistle/shared";
import type { Address } from "viem";
import type { ChainReader, HouseBookLimits, OnChainMatchState } from "../../src/chain/feed.js";
import type { TruthSink } from "../../src/engine/replay-runner.js";

export const FEED = "0x00000000000000000000000000000000000000f1" as const;

export class RecordingTruth implements TruthSink {
  readonly messages: Array<TruthMessage & { atMs: number }> = [];
  broadcast(message: TruthMessage): void {
    this.messages.push({ ...message, atMs: Date.now() });
  }
}

export class FakeReader implements ChainReader {
  mirror: (chainId: number, matchId: number) => MatchStatusName | null = () => "FINISHED";
  state: OnChainMatchState = { status: "NONE", seq: 0, open: false, homeGoals: 0, awayGoals: 0, minute: 0, kickoffMs: 0, lastPublisherTsMs: 0 };
  async matchState(): Promise<OnChainMatchState> {
    return this.state;
  }
  async lastPublisherTsMs(): Promise<number> {
    return 0;
  }
  async blockTimestampMs(blockNumber: bigint): Promise<number> {
    return Number(blockNumber) * 1000;
  }
  async mirrorStatus(chainId: number, matchId: number): Promise<MatchStatusName | null> {
    return this.mirror(chainId, matchId);
  }
  house: () => Promise<HouseBookLimits[]> = async () => houseLimitsWithBudget(50_000_000n);
  houseLimits(): Promise<HouseBookLimits[]> {
    return this.house();
  }
}

const HOUSE_BOOKS: readonly Address[] = ["0x00000000000000000000000000000000000000b1", "0x00000000000000000000000000000000000000c1"];

/** Four house books (Whistle and control on both chains) whose tightest budget is `budget`, at the default 300 bps. */
export function houseLimitsWithBudget(budget: bigint): HouseBookLimits[] {
  return [84532, 1301].flatMap((chainId) =>
    HOUSE_BOOKS.map((book, i) => ({
      chainId,
      book,
      freeAssets: i === 0 ? 1_000_000_000n : budget,
      maxExposurePerOutcome: i === 0 ? budget : budget * 2n,
      marginBps: 300,
    })),
  );
}
