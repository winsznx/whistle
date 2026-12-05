import { openDb } from "@whistle/shared/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TICK_ENTRIES, Publisher } from "../src/engine/publisher.js";
import { FakeSubmitter } from "./support/fake-submitter.js";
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
});
