import { readFileSync } from "node:fs";
import { playKindName } from "@whistle/shared";
import { getGuidedSteps, openDb, type Db } from "@whistle/shared/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Publisher } from "../src/engine/publisher.js";
import {
  bookOddsFor,
  fallbackGuidedMatch,
  GuidedConductor,
  guidedLiability,
  isGuidedEligible,
  pickGuidedMatch,
  preGoalScorerOdds,
} from "../src/guided/conductor.js";
import { replaySetSchema, type ReplaySet } from "../src/replay/replay-set.js";
import { FakeSubmitter } from "./support/fake-submitter.js";
import { FakeReader, FEED, houseLimitsWithBudget, RecordingTruth } from "./support/fakes.js";

const replaySet: ReplaySet = replaySetSchema.parse(JSON.parse(readFileSync(new URL("../../../data/replay-set.json", import.meta.url), "utf8")));
const STAKES = { guided: 500_000n, snipe: 1_000_000n };
const byId = (id: number) => replaySet.matches.find((m) => m.statsbombId === id)!;
const PARAMS = { feedLagMs: 1500, tickIntervalMs: 1000, betDelayMs: 3000, skewMs: 500, reopenDelayMs: 4000, gitCommit: "test" };

function setup(latencyMs = 200) {
  const db: Db = openDb(":memory:");
  const submitter = new FakeSubmitter(latencyMs);
  const reader = new FakeReader();
  const truth = new RecordingTruth();
  const publisher = new Publisher({ submitter, feed: FEED, db, reader, tickIntervalMs: 1000 });
  publisher.startTicking();
  const conductor = new GuidedConductor({ publisher, truth, db, reader, replaySet, params: PARAMS, timings: { mirrorTimeoutMs: 10_000, botsTimeoutMs: 10_000 } });
  return { db, submitter, reader, truth, publisher, conductor };
}

const plays = (s: FakeSubmitter) =>
  s.named("postPlay").map((c) => ({ kind: playKindName(Number(c.args[1])), team: c.args[2], home: c.args[3], away: c.args[4], minute: c.args[5], open: c.args[6], atMs: c.atMs }));

describe("guided run conductor", () => {
  let t0 = 0;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    t0 = Date.now();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("plays list, kick-off, real goal, bet start and full time on the BUILD_SPEC schedule", async () => {
    const { db, submitter, truth, conductor, publisher } = setup();
    const match = replaySet.matches.find((m) => m.statsbombId === 3754056)!;
    const goal = match.lastGoal;
    const run = await conductor.start();
    expect(run.status).toBe("running");
    expect(run.matchId).toBe(900_000);
    expect((await conductor.start()).id).toBe(run.id);

    await vi.advanceTimersByTimeAsync(70_000);
    await conductor.settled();

    const listed = submitter.named("listMatch");
    expect(listed).toHaveLength(1);
    expect(listed[0]!.args[0]).toBe(900_000);
    expect(listed[0]!.atMs - t0).toBeLessThan(50);

    const p = plays(submitter);
    expect(p.map((x) => x.kind)).toEqual(["KICK_OFF", goal.kind, "BET_START", "FULL_TIME"]);
    expect(p[0]).toMatchObject({ minute: goal.minute - 1, home: goal.homeGoalsBefore, away: goal.awayGoalsBefore, open: true });
    expect(p[0]!.atMs - t0).toBeGreaterThanOrEqual(2_000);
    expect(p[0]!.atMs - t0).toBeLessThan(2_300);
    expect(p[1]).toMatchObject({ team: goal.team, home: match.homeGoals, away: match.awayGoals, open: false });
    expect(p[1]!.atMs - t0).toBeGreaterThanOrEqual(31_500);
    expect(p[1]!.atMs - t0).toBeLessThan(31_800);
    expect(p[2]!.atMs - t0).toBeGreaterThanOrEqual(35_500);
    expect(p[3]).toMatchObject({ home: match.homeGoals, away: match.awayGoals, open: false });
    expect(p[3]!.atMs - t0).toBeGreaterThanOrEqual(50_000);

    const ticks = submitter.named("tick");
    expect(ticks.length).toBeGreaterThanOrEqual(40);
    const tickTimes = ticks.map((c) => c.atMs - t0);
    expect(Math.min(...tickTimes)).toBeGreaterThanOrEqual(2_000);
    expect(Math.max(...tickTimes)).toBeGreaterThan(50_000);

    const truthTypes = truth.messages.map((m) => m.type);
    expect(truthTypes).toEqual(["guided_start", "truth", "guided_full_time"]);
    const goalTruth = truth.messages[1]!;
    expect(goalTruth.atMs - t0).toBe(30_000);
    expect(goalTruth).toMatchObject({ playKind: goal.kind, team: goal.team, matchId: 900_000, guidedId: run.id });
    expect(truth.messages[0]).toMatchObject({ scorer: goal.team === 1 ? "home" : "away", guidedStake: "500000", snipeStake: "1000000" });

    const steps = getGuidedSteps(db, run.id).map((s) => s.step);
    expect(steps).toEqual(["listed", "kickoff", "goal_true", "goal_posted", "bet_start", "full_time", "done"]);
    expect(conductor.view(run.id)?.status).toBe("done");
    expect(publisher.getMatch(900_000)).toBeUndefined();
    const row = db.prepare("SELECT is_guided, mode, label, status FROM matches WHERE id = 900000").get() as Record<string, unknown>;
    expect(row).toMatchObject({ is_guided: 1, mode: "windows", status: "FINISHED" });
    expect(row.label).toBe("Condensed replay of a real match · StatsBomb data · real event timing · feed lag modelled at 1.5 s");
    expect(conductor.current).toBeNull();
  });

  it("writes done only after the bots claimed on both chains", async () => {
    const { db, conductor } = setup();
    const run = await conductor.start();
    await vi.advanceTimersByTimeAsync(55_000);
    const fullTime = getGuidedSteps(db, run.id).find((s) => s.step === "full_time");
    expect(fullTime).toBeDefined();
    expect(conductor.view(run.id)?.status).toBe("running");

    for (const chainId of [84532, 1301]) {
      db.prepare("INSERT INTO guided_steps (guided_id, at_ms, step, chain_id, tx, detail) VALUES (?, ?, 'claimed', ?, NULL, 'claimed')").run(run.id, Date.now(), chainId);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    await conductor.settled();

    const steps = getGuidedSteps(db, run.id).map((s) => s.step);
    expect(steps.slice(-3)).toEqual(["claimed", "claimed", "done"]);
    expect(conductor.view(run.id)?.status).toBe("done");
  });

  it("marks the run failed with the reason, abandons the match and frees the lock when a transaction reverts", async () => {
    const { db, submitter, conductor } = setup();
    submitter.failWhen = (fn, args) => fn === "postPlay" && playKindName(Number(args[1])) !== "KICK_OFF" && playKindName(Number(args[1])) !== "ABANDONED";
    const run = await conductor.start();
    await vi.advanceTimersByTimeAsync(40_000);
    await conductor.settled();
    const view = conductor.view(run.id)!;
    expect(view.status).toBe("failed");
    expect(view.detail).toMatch(/reverted/);
    expect(plays(submitter).map((p) => p.kind)).toEqual(["KICK_OFF", "ABANDONED"]);
    expect(getGuidedSteps(db, run.id).map((s) => s.step)).toEqual(["listed", "kickoff", "goal_true", "failed"]);
    expect(conductor.current).toBeNull();
    const next = await conductor.start();
    expect(next.id).not.toBe(run.id);
    expect(next.matchId).toBe(900_001);
  });

  it("ends the run as failed with an end time when the match never leaves the heartbeat set", async () => {
    const { db, conductor, publisher } = setup();
    vi.spyOn(publisher, "whenDropped").mockReturnValue(new Promise<void>(() => undefined));
    const run = await conductor.start();
    await vi.advanceTimersByTimeAsync(120_000);
    await conductor.settled();
    const row = db.prepare("SELECT status, ended_ms, detail FROM guided_runs WHERE id = ?").get(run.id) as { status: string; ended_ms: number | null; detail: string };
    const runRow = db.prepare("SELECT r.ended_ms FROM runs r JOIN guided_runs g ON g.run_id = r.id WHERE g.id = ?").get(run.id) as { ended_ms: number | null };
    expect({ status: row.status, ended: row.ended_ms !== null, runEnded: runRow.ended_ms !== null, active: conductor.current }).toEqual({
      status: "failed",
      ended: true,
      runEnded: true,
      active: null,
    });
    expect(row.detail).toMatch(/did not leave the heartbeat set within 30 s/);
  });

  it("fails cleanly when the listing reverts, without posting anything else", async () => {
    const { submitter, conductor } = setup();
    submitter.failWhen = (fn) => fn === "listMatch";
    const run = await conductor.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await conductor.settled();
    expect(conductor.view(run.id)?.status).toBe("failed");
    expect(submitter.named("postPlay")).toHaveLength(0);
  });

  it("reposts FULL_TIME when a relay lags, inside the 60 s mirror wait", async () => {
    const db: Db = openDb(":memory:");
    const submitter = new FakeSubmitter(200);
    const reader = new FakeReader();
    reader.mirror = (chainId) => (chainId === 1301 && submitter.named("repostFinalPlay").length === 0 ? "LIVE" : "FINISHED");
    const publisher = new Publisher({ submitter, feed: FEED, db, reader, tickIntervalMs: 1000 });
    publisher.startTicking();
    const conductor = new GuidedConductor({ publisher, truth: new RecordingTruth(), db, reader, replaySet, params: PARAMS, timings: { botsTimeoutMs: 0 } });
    const run = await conductor.start();
    await vi.advanceTimersByTimeAsync(90_000);
    await conductor.settled();
    expect(submitter.named("repostFinalPlay")).toHaveLength(1);
    expect(conductor.view(run.id)?.status).toBe("done");
  });

  it("fails when a relay never mirrors FULL_TIME", async () => {
    const { reader, conductor } = setup();
    reader.mirror = () => "LIVE";
    const run = await conductor.start();
    await vi.advanceTimersByTimeAsync(70_000);
    await conductor.settled();
    const view = conductor.view(run.id)!;
    expect(view.status).toBe("failed");
    expect(view.detail).toMatch(/did not mirror FULL_TIME/);
  });

  it("hosts guided runs only on last goals that leave the scorer winning", () => {
    expect(isGuidedEligible(byId(3754131))).toBe(false);
    expect(isGuidedEligible(byId(3754088))).toBe(false);
    expect(isGuidedEligible(byId(3754071))).toBe(true);
    expect(isGuidedEligible(byId(3754056))).toBe(true);
    expect(isGuidedEligible(byId(3754348))).toBe(true);
  });

  it("prices the guided liability like OddsMath at a 300 bps margin", () => {
    expect(preGoalScorerOdds(byId(3754056))).toBeCloseTo(30.5, 1);
    expect(bookOddsFor(30.5, 300)).toBe(296_116);
    expect(bookOddsFor(1.01, 300)).toBe(10_100);
    expect(guidedLiability(STAKES, 296_116)).toBe(42_917_400n);
  });

  it("picks the highest-odds eligible goal whose liability fits 90% of the tightest house budget", () => {
    const house = (budget: bigint) => ({ budget, marginBps: 300 });
    expect(pickGuidedMatch(replaySet.matches, house(50_000_000n), STAKES)?.statsbombId).toBe(3754056);
    expect(pickGuidedMatch(replaySet.matches, house(47_000_000n), STAKES)?.statsbombId).toBe(3754071);
    expect(pickGuidedMatch(replaySet.matches, house(5_000_000n), STAKES)?.statsbombId).toBe(3754071);
    const lowest = replaySet.matches.filter(isGuidedEligible).sort((a, b) => preGoalScorerOdds(a) - preGoalScorerOdds(b))[0]!;
    expect(preGoalScorerOdds(lowest)).toBeLessThan(1.02);
    expect(pickGuidedMatch(replaySet.matches, house(10_000n), STAKES)?.statsbombId).toBe(lowest.statsbombId);
    expect(pickGuidedMatch(replaySet.matches.filter((m) => !isGuidedEligible(m)), house(50_000_000n), STAKES)).toBeNull();
  });

  it("starts on 3754056 when every book can lose 50 USDC on an outcome", async () => {
    const { reader, submitter, conductor } = setup();
    reader.house = async () => houseLimitsWithBudget(50_000_000n);
    await conductor.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(submitter.named("listMatch")[0]!.args[1]).toBe(byId(3754056).home);
  });

  it("starts on the lowest-odds eligible goal when no goal fits the house budget", async () => {
    const { reader, submitter, conductor } = setup();
    reader.house = async () => houseLimitsWithBudget(10_000n);
    await conductor.start();
    await vi.advanceTimersByTimeAsync(500);
    const lowest = replaySet.matches.filter(isGuidedEligible).sort((a, b) => preGoalScorerOdds(a) - preGoalScorerOdds(b))[0]!;
    expect(submitter.named("listMatch")[0]!.args[1]).toBe(lowest.home);
  });

  it("falls back to rotating through goals within the old 20.0 cap when the house reads fail", async () => {
    const { reader, submitter, conductor } = setup();
    reader.house = async () => {
      throw new Error("rpc down");
    };
    const fallback = fallbackGuidedMatch(replaySet.matches, 0);
    expect(isGuidedEligible(fallback)).toBe(true);
    expect(preGoalScorerOdds(fallback)).toBeLessThanOrEqual(20);
    const run = await conductor.start();
    expect(run.status).toBe("running");
    await vi.advanceTimersByTimeAsync(500);
    expect(submitter.named("listMatch")[0]!.args[1]).toBe(fallback.home);
  });

  it("falls back when the house reads hang past the deadline", async () => {
    const { reader, submitter, conductor } = setup();
    reader.house = () => new Promise(() => undefined);
    const started = conductor.start();
    expect(conductor.start()).toBe(started);
    await vi.advanceTimersByTimeAsync(5_000);
    await started;
    await vi.advanceTimersByTimeAsync(500);
    expect(submitter.named("listMatch")[0]!.args[1]).toBe(fallbackGuidedMatch(replaySet.matches, 0).home);
  });

  it("marks runs left running by a previous process as failed", () => {
    const { db, conductor } = setup();
    db.prepare("INSERT INTO guided_runs (id, match_id, requested_ms, status) VALUES ('old', 900000, 1, 'running')").run();
    expect(conductor.failStale("publisher restarted")).toEqual(["old"]);
    expect(conductor.view("old")?.status).toBe("failed");
  });
});
