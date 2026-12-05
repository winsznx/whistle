import { readFileSync } from "node:fs";
import { playKindName } from "@whistle/shared";
import { openDb, type PlayRow } from "@whistle/shared/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Publisher } from "../src/engine/publisher.js";
import { ReplayRunner } from "../src/engine/replay-runner.js";
import { replaySetSchema } from "../src/replay/replay-set.js";
import { mapEvents } from "../src/statsbomb/mapper.js";
import { parseEvents } from "../src/statsbomb/types.js";
import { FakeSubmitter } from "./support/fake-submitter.js";
import { FakeReader, FEED, RecordingTruth } from "./support/fakes.js";

const replaySet = replaySetSchema.parse(JSON.parse(readFileSync(new URL("../../../data/replay-set.json", import.meta.url), "utf8")));
const match = replaySet.matches.find((m) => m.statsbombId === 3754131)!;
const mapped = mapEvents(
  parseEvents(JSON.parse(readFileSync(new URL("./fixtures/statsbomb/events-3754131.json", import.meta.url), "utf8"))),
  match.home,
  match.away,
);
const PARAMS = { feedLagMs: 1500, tickIntervalMs: 1000, betDelayMs: 3000, skewMs: 500, reopenDelayMs: 4000, gitCommit: "test" };

describe("replay runner (windows mode, fake chain)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("posts every Play at true time + feed lag, sends truth first, records times, and ends the run", async () => {
    const db = openDb(":memory:");
    const submitter = new FakeSubmitter(150);
    const truth = new RecordingTruth();
    const publisher = new Publisher({ submitter, feed: FEED, db, reader: new FakeReader(), tickIntervalMs: 1000 });
    publisher.startTicking();
    const runner = new ReplayRunner({ publisher, truth, db }, match, mapped, "windows", PARAMS);
    const t0 = Date.now();
    const done = runner.run();
    await vi.advanceTimersByTimeAsync(runner.timeline.endAtMs + 10_000);
    const result = await done;

    const expected = runner.timeline.plays;
    const posted = submitter.named("postPlay").map((c) => playKindName(Number(c.args[1])));
    expect(posted).toEqual(expected.map((p) => p.kind));
    expect(result.failed).toBe(0);

    const rows = db.prepare("SELECT * FROM plays WHERE match_id = ? ORDER BY seq").all(result.matchId) as PlayRow[];
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
    expect(rows[0]!.kind).toBe("LISTED");
    for (const [i, row] of rows.slice(1).entries()) {
      const plan = expected[i]!;
      expect(row.intended_post_ms).toBe(t0 + plan.postAtMs);
      expect(row.sent_ms! - row.intended_post_ms!).toBeLessThan(400);
      expect(row.feed_tx).toMatch(/^0x[0-9a-f]{64}$/);
      if (plan.trueAtMs === null) expect(row.true_ms).toBeNull();
      else expect(row.intended_post_ms! - row.true_ms!).toBe(1500);
    }

    const goals = truth.messages.filter((m) => m.type === "truth" && m.playKind === "GOAL");
    expect(goals).toHaveLength(mapped.plays.filter((p) => p.kind === "GOAL").length);
    const firstGoalRow = rows.find((r) => r.kind === "GOAL")!;
    expect(firstGoalRow.true_ms).toBe(goals[0]!.atMs);

    const run = db.prepare("SELECT * FROM runs WHERE id = ?").get(result.runId) as { ended_ms: number | null; mode: string; feed_lag_ms: number };
    expect(run).toMatchObject({ mode: "windows", feed_lag_ms: 1500 });
    expect(run.ended_ms).not.toBeNull();
    const m = db.prepare("SELECT status, label FROM matches WHERE id = ?").get(result.matchId) as { status: string; label: string };
    expect(m.status).toBe("FINISHED");
    expect(m.label).toContain("Condensed replay");

    const ticks = db.prepare("SELECT entries FROM ticks").all() as Array<{ entries: string }>;
    expect(ticks.length).toBeGreaterThan(100);
    const lastEntry = JSON.parse(ticks.at(-1)!.entries)[0];
    expect(lastEntry).toMatchObject({ matchId: result.matchId, open: false, fairOdds: [10_000_000, 10_000_000, 10_100] });
  });

  it("resumes after the last confirmed Play without re-posting earlier ones", async () => {
    const db = openDb(":memory:");
    const submitter = new FakeSubmitter(150);
    const publisher = new Publisher({ submitter, feed: FEED, db, reader: new FakeReader(), tickIntervalMs: 1000 });
    publisher.startTicking();
    const runner = new ReplayRunner({ publisher, truth: new RecordingTruth(), db }, match, mapped, "windows", PARAMS);
    const halfTime = runner.timeline.plays.findIndex((p) => p.kind === "HALF_TIME");
    publisher.adopt({
      matchId: 100_005, runId: "run-x", isGuided: false, home: match.home, away: match.away, rates: { home: 1.4, away: 1.3 },
      status: "HALF_TIME", seq: 7, open: false, homeGoals: 0, awayGoals: 2, minute: 49, redCardsHome: 0, redCardsAway: 0,
      secondHalf: true, minuteNow: null,
    });
    db.prepare("INSERT INTO runs (id, started_ms, mode) VALUES ('run-x', 1, 'windows')").run();
    const done = runner.resume({ runId: "run-x", matchId: 100_005, lastSourceRef: runner.timeline.plays[halfTime]!.sourceRef });
    await vi.advanceTimersByTimeAsync(runner.timeline.endAtMs);
    await done;
    const posted = submitter.named("postPlay").map((c) => playKindName(Number(c.args[1])));
    expect(posted).toEqual(runner.timeline.plays.slice(halfTime + 1).map((p) => p.kind));
    expect(posted[0]).toBe("SECOND_HALF");
  });

  it("reposts FULL_TIME when a relay has not mirrored it 30 s later", async () => {
    const db = openDb(":memory:");
    const submitter = new FakeSubmitter(150);
    const reader = new FakeReader();
    reader.mirror = (chainId) => (chainId === 84532 && submitter.named("repostFinalPlay").length === 0 ? "LIVE" : "FINISHED");
    const publisher = new Publisher({ submitter, feed: FEED, db, reader, tickIntervalMs: 1000 });
    publisher.startTicking();
    const runner = new ReplayRunner({ publisher, truth: new RecordingTruth(), db }, match, mapped, "windows", PARAMS);
    const done = runner.run();
    await vi.advanceTimersByTimeAsync(runner.timeline.endAtMs + 40_000);
    const result = await done;
    const reposts = submitter.named("repostFinalPlay");
    expect(reposts).toHaveLength(1);
    expect(reposts[0]!.args[0]).toBe(result.matchId);
  });
});
