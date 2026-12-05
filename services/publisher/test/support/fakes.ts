import type { MatchStatusName, TruthMessage } from "@whistle/shared";
import type { ChainReader, OnChainMatchState } from "../../src/chain/feed.js";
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
}
