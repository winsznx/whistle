import { whistleFeedAbi } from "@whistle/shared/abi";
import { openDb } from "@whistle/shared/db";
import { decodeFunctionData, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NonceManager, type ChainIo, type Receipt, type SignedSend } from "../src/chain/nonce-manager.js";
import { FinalPlayNotMirroredError, MAX_TICK_ENTRIES, Publisher } from "../src/engine/publisher.js";
import { FakeSubmitter } from "./support/fake-submitter.js";
import { OPEN_AFTER } from "../src/replay/timeline.js";
import { FakeReader, FEED } from "./support/fakes.js";

function adoptLive(publisher: Publisher, matchId: number): void {
  publisher.adopt({
    matchId, runId: "r", isGuided: false, home: "H", away: "A", rates: { home: 1.5, away: 1.1 }, status: "LIVE", seq: 2,
    open: true, homeGoals: 0, awayGoals: 0, minute: 10, redCardsHome: 0, redCardsAway: 0, secondHalf: false, minuteNow: null,
  });
}

describe("publisher heartbeats", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends one heartbeat per interval for all live matches, at most 8 per tick, rotating the rest", async () => {
    const submitter = new FakeSubmitter(100);
    const publisher = new Publisher({ submitter, feed: FEED, db: openDb(":memory:"), reader: new FakeReader(), tickIntervalMs: 1000 });
    for (let id = 1; id <= 10; id += 1) adoptLive(publisher, id);
    publisher.startTicking();
    await vi.advanceTimersByTimeAsync(2_500);
    const ticks = submitter.named("tick");
    expect(ticks).toHaveLength(2);
    const ids = (i: number) => (ticks[i]!.args[1] as Array<{ matchId: number }>).map((e) => e.matchId);
    expect(ids(0)).toHaveLength(MAX_TICK_ENTRIES);
    expect(ids(1)).toEqual(expect.arrayContaining([9, 10]));
  });

  it("coalesces heartbeats while one is still in flight", async () => {
    const submitter = new FakeSubmitter(2_500);
    const publisher = new Publisher({ submitter, feed: FEED, db: openDb(":memory:"), reader: new FakeReader(), tickIntervalMs: 1000 });
    adoptLive(publisher, 1);
    publisher.startTicking();
    await vi.advanceTimersByTimeAsync(6_100);
    expect(submitter.named("tick").length).toBeLessThanOrEqual(3);
  });

  it("carries the confirmed seq and open flag, and uses strictly increasing publisher timestamps", async () => {
    const submitter = new FakeSubmitter(100);
    const publisher = new Publisher({ submitter, feed: FEED, db: openDb(":memory:"), reader: new FakeReader(), tickIntervalMs: 1000 });
    adoptLive(publisher, 1);
    publisher.startTicking();
    const goal = publisher.postPlay(1, {
      kind: "GOAL", team: 1, homeGoals: 1, awayGoals: 0, minute: 12, open: false, sourceRef: "s:1", trueMs: 0, intendedPostMs: 0,
    });
    await vi.advanceTimersByTimeAsync(1_500);
    await goal;
    const ticks = submitter.named("tick");
    const entry = (ticks.at(-1)!.args[1] as Array<{ seq: number; open: boolean }>)[0]!;
    expect(entry).toMatchObject({ seq: 3, open: false });
    const stamps = submitter.calls.map((c) => Number(c.functionName === "tick" ? c.args[0] : c.args[7]));
    for (let i = 1; i < stamps.length; i += 1) expect(stamps[i]).toBeGreaterThan(stamps[i - 1]!);
  });

  it("never builds a heartbeat with the seq a Play is about to replace", async () => {
    const sent: SignedSend[] = [];
    const sentAt: number[] = [];
    const io: ChainIo = {
      address: "0x00000000000000000000000000000000000000aa",
      getPendingNonce: async () => 0,
      getFees: async () => ({ maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }),
      sendSigned: async (tx) => {
        sent.push(tx);
        sentAt.push(Date.now());
        return `0x${sent.length.toString(16).padStart(64, "0")}` as Hex;
      },
      getReceipt: async (hash): Promise<Receipt | null> =>
        Date.now() - (sentAt[Number(hash) - 1] ?? 0) >= 1_500 ? { status: "success", blockNumber: BigInt(Number(hash)) } : null,
    };
    const publisher = new Publisher({ submitter: new NonceManager(io), feed: FEED, db: openDb(":memory:"), reader: new FakeReader(), tickIntervalMs: 1000 });
    adoptLive(publisher, 1);
    adoptLive(publisher, 2);
    publisher.startTicking();
    const goal = publisher.postPlay(1, {
      kind: "GOAL", team: 1, homeGoals: 1, awayGoals: 0, minute: 12, open: false, sourceRef: "s:1", trueMs: 0, intendedPostMs: 0,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await goal;
    await vi.advanceTimersByTimeAsync(4_000);

    const calls = sent.map((tx) => decodeFunctionData({ abi: whistleFeedAbi, data: tx.data }));
    const goalAt = calls.findIndex((c) => c.functionName === "postPlay");
    const match1Seqs = calls.flatMap((c, i) =>
      c.functionName === "tick" ? (c.args[1] as ReadonlyArray<{ matchId: number; seq: number }>).filter((e) => e.matchId === 1).map((e) => [i > goalAt, e.seq]) : [],
    );
    expect(goalAt).toBeGreaterThanOrEqual(0);
    expect(match1Seqs.filter(([afterGoal]) => afterGoal).every(([, seq]) => seq === 3)).toBe(true);
    expect(match1Seqs.some(([afterGoal]) => afterGoal)).toBe(true);
  });

});

describe("final Play recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reposts the final Play after 30 s when a relay has not mirrored it, and stops once it has", async () => {
    const submitter = new FakeSubmitter(100);
    const reader = new FakeReader();
    reader.mirror = (chainId) => (chainId === 84532 && submitter.named("repostFinalPlay").length === 0 ? "LIVE" : "FINISHED");
    const publisher = new Publisher({ submitter, feed: FEED, db: openDb(":memory:"), reader, tickIntervalMs: 1000 });
    const confirmed = publisher.confirmFinalMirrored(7);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(submitter.named("repostFinalPlay")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    await confirmed;
    const reposts = submitter.named("repostFinalPlay");
    expect(reposts).toHaveLength(1);
    expect(reposts[0]!.args[0]).toBe(7);
  });

  it("reposts at most three times within 60 s, then reports the lagging relay", async () => {
    const submitter = new FakeSubmitter(100);
    const reader = new FakeReader();
    reader.mirror = (chainId) => (chainId === 1301 ? "LIVE" : "FINISHED");
    const publisher = new Publisher({ submitter, feed: FEED, db: openDb(":memory:"), reader, tickIntervalMs: 1000 });
    const confirmed = publisher.confirmFinalMirrored(7).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(61_000);
    const err = await confirmed;
    expect(err).toBeInstanceOf(FinalPlayNotMirroredError);
    expect((err as FinalPlayNotMirroredError).chains).toEqual([1301]);
    expect(submitter.named("repostFinalPlay").map((c) => c.atMs - submitter.calls[0]!.atMs)).toEqual([0, 10_000, 20_000].map((d) => expect.closeTo(d, -3)));
  });
});

describe("final plays and stuck-nonce reconciliation", () => {
  it("never posts FULL_TIME or ABANDONED with betting open", async () => {
    const submitter = new FakeSubmitter(10);
    const publisher = new Publisher({ submitter, feed: FEED, db: openDb(":memory:"), reader: new FakeReader(), tickIntervalMs: 1000 });
    adoptLive(publisher, 1);
    const base = { team: 0 as const, homeGoals: 0, awayGoals: 0, minute: 90, sourceRef: "x", trueMs: null, intendedPostMs: 0 };
    const rejected = await Promise.all(
      (["FULL_TIME", "ABANDONED"] as const).map((kind) => publisher.postPlay(1, { ...base, kind, open: true }).then(() => null, (err: Error) => err.message)),
    );
    expect({ rejected: rejected.map((m) => m?.includes("OpenMismatch")), sent: submitter.named("postPlay").length, openAfter: [OPEN_AFTER.FULL_TIME, OPEN_AFTER.ABANDONED] }).toEqual({
      rejected: [true, true],
      sent: 0,
      openAfter: [false, false],
    });
  });

  it("adopts the on-chain seq and status of live matches after a stuck nonce", async () => {
    const reader = new FakeReader();
    const publisher = new Publisher({ submitter: new FakeSubmitter(10), feed: FEED, db: openDb(":memory:"), reader, tickIntervalMs: 1000 });
    adoptLive(publisher, 1);
    reader.state = { status: "LIVE", seq: 3, open: false, homeGoals: 1, awayGoals: 0, minute: 12, kickoffMs: 0, lastPublisherTsMs: 0 };
    const changed = await publisher.reconcileFromChain();
    const m = publisher.getMatch(1)!;
    expect({ changed, seq: m.seq, open: m.open, home: m.homeGoals }).toEqual({ changed: 1, seq: 3, open: false, home: 1 });
  });
});
