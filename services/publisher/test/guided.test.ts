import { readFileSync } from "node:fs";
import { playKindName } from "@whistle/shared";
import { getGuidedSteps, openDb, type Db } from "@whistle/shared/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Publisher } from "../src/engine/publisher.js";
import { GuidedConductor } from "../src/guided/conductor.js";
import { replaySetSchema, type ReplaySet } from "../src/replay/replay-set.js";
import { FakeSubmitter } from "./support/fake-submitter.js";
import { FakeReader, FEED, RecordingTruth } from "./support/fakes.js";

const replaySet: ReplaySet = replaySetSchema.parse(JSON.parse(readFileSync(new URL("../../../data/replay-set.json", import.meta.url), "utf8")));
const PARAMS = { feedLagMs: 1500, tickIntervalMs: 1000, betDelayMs: 3000, skewMs: 500, reopenDelayMs: 4000, gitCommit: "test" };

function setup(latencyMs = 200) {
  const db: Db = openDb(":memory:");
  const submitter = new FakeSubmitter(latencyMs);
  const reader = new FakeReader();
  const truth = new RecordingTruth();
  const publisher = new Publisher({ submitter, feed: FEED, db, reader, tickIntervalMs: 1000 });
  publisher.startTicking();
  const conductor = new GuidedConductor({ publisher, truth, db, reader, replaySet, params: PARAMS, timings: { mirrorTimeoutMs: 10_000 } });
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
    const match = replaySet.matches[0]!;
    const goal = match.lastGoal;
    const run = conductor.start();
    expect(run.status).toBe("running");
    expect(run.matchId).toBe(900_000);
    expect(conductor.start().id).toBe(run.id);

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
    expect(truth.messages[0]).toMatchObject({ scorer: goal.team === 1 ? "home" : "away" });

    const steps = getGuidedSteps(db, run.id).map((s) => s.step);
    expect(steps).toEqual(["listed", "kickoff", "goal_true", "goal_posted", "bet_start", "full_time", "done"]);
    expect(conductor.view(run.id)?.status).toBe("done");
    expect(publisher.getMatch(900_000)).toBeUndefined();
    const row = db.prepare("SELECT is_guided, mode, label, status FROM matches WHERE id = 900000").get() as Record<string, unknown>;
    expect(row).toMatchObject({ is_guided: 1, mode: "windows", status: "FINISHED" });
    expect(row.label).toBe("Condensed replay of a real match · StatsBomb data · real event timing · feed lag modelled at 1.5 s");
    expect(conductor.current).toBeNull();
  });

  it("marks the run failed with the reason, abandons the match and frees the lock when a transaction reverts", async () => {
    const { db, submitter, conductor } = setup();
    submitter.failWhen = (fn, args) => fn === "postPlay" && playKindName(Number(args[1])) !== "KICK_OFF" && playKindName(Number(args[1])) !== "ABANDONED";
    const run = conductor.start();
    await vi.advanceTimersByTimeAsync(40_000);
    await conductor.settled();
    const view = conductor.view(run.id)!;
    expect(view.status).toBe("failed");
    expect(view.detail).toMatch(/reverted/);
    expect(plays(submitter).map((p) => p.kind)).toEqual(["KICK_OFF", "ABANDONED"]);
    expect(getGuidedSteps(db, run.id).map((s) => s.step)).toEqual(["listed", "kickoff", "goal_true", "failed"]);
    expect(conductor.current).toBeNull();
    const next = conductor.start();
    expect(next.id).not.toBe(run.id);
    expect(next.matchId).toBe(900_001);
  });

  it("fails cleanly when the listing reverts, without posting anything else", async () => {
    const { submitter, conductor } = setup();
    submitter.failWhen = (fn) => fn === "listMatch";
    const run = conductor.start();
    await vi.advanceTimersByTimeAsync(10_000);
    await conductor.settled();
    expect(conductor.view(run.id)?.status).toBe("failed");
    expect(submitter.named("postPlay")).toHaveLength(0);
  });

  it("fails when a relay never mirrors FULL_TIME", async () => {
    const { reader, conductor } = setup();
    reader.mirror = () => "LIVE";
    const run = conductor.start();
    await vi.advanceTimersByTimeAsync(70_000);
    await conductor.settled();
    const view = conductor.view(run.id)!;
    expect(view.status).toBe("failed");
    expect(view.detail).toMatch(/did not mirror FULL_TIME/);
  });

  it("marks runs left running by a previous process as failed", () => {
    const { db, conductor } = setup();
    db.prepare("INSERT INTO guided_runs (id, match_id, requested_ms, status) VALUES ('old', 900000, 1, 'running')").run();
    expect(conductor.failStale("publisher restarted")).toEqual(["old"]);
    expect(conductor.view("old")?.status).toBe("failed");
  });
});
