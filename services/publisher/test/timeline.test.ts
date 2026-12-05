import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildTimeline, DEFAULT_TIMELINE_OPTIONS } from "../src/replay/timeline.js";
import { mapEvents } from "../src/statsbomb/mapper.js";
import { parseEvents } from "../src/statsbomb/types.js";

const mapped = mapEvents(
  parseEvents(JSON.parse(readFileSync(new URL("./fixtures/statsbomb/events-3754131.json", import.meta.url), "utf8"))),
  "West Ham United",
  "AFC Bournemouth",
);
const P1 = mapped.periodDurationsMs[0]!;
const P2 = mapped.periodDurationsMs[1]!;

describe("replay timeline", () => {
  const full = buildTimeline(mapped, { ...DEFAULT_TIMELINE_OPTIONS, mode: "full" });

  it("plays the whole match at real speed with half-time compressed to 60 s (full mode)", () => {
    const lead = DEFAULT_TIMELINE_OPTIONS.leadInMs;
    const byKind = (k: string) => full.plays.filter((p) => p.kind === k);
    expect(byKind("KICK_OFF")[0]!.trueAtMs).toBe(lead);
    expect(byKind("HALF_TIME")[0]!.trueAtMs).toBe(lead + P1);
    expect(byKind("SECOND_HALF")[0]!.trueAtMs).toBe(lead + P1 + 60_000);
    expect(byKind("FULL_TIME")[0]!.trueAtMs).toBe(lead + P1 + 60_000 + P2);
    for (const p of full.plays) if (p.trueAtMs !== null) expect(p.postAtMs - p.trueAtMs).toBe(1500);
  });

  it("reopens 4 s after a goal is posted, and not while a penalty is pending", () => {
    const kinds = full.plays.map((p) => p.kind);
    expect(kinds).toEqual([
      "KICK_OFF", "GOAL", "BET_START", "GOAL", "BET_START", "HALF_TIME", "SECOND_HALF",
      "PENALTY_AWARDED", "PENALTY_SCORED", "BET_START", "GOAL", "BET_START", "GOAL", "BET_START",
      "PENALTY_AWARDED", "RED_CARD", "PENALTY_SCORED", "BET_START", "GOAL", "BET_START", "FULL_TIME",
    ]);
    const firstGoal = full.plays[1]!;
    const reopen = full.plays[2]!;
    expect(reopen.postAtMs - firstGoal.postAtMs).toBe(4000);
    expect(reopen).toMatchObject({ open: true, trueAtMs: null, homeGoals: 0, awayGoals: 1, team: 0 });
    const red = full.plays.find((p) => p.kind === "RED_CARD")!;
    expect(red).toMatchObject({ open: false, redCardsHome: 1, redCardsAway: 0 });
  });

  it("posts in time order and tracks the match minute", () => {
    for (let i = 1; i < full.plays.length; i += 1) expect(full.plays[i]!.postAtMs).toBeGreaterThanOrEqual(full.plays[i - 1]!.postAtMs);
    const goal = full.plays.find((p) => p.kind === "GOAL" && p.minute === 65)!;
    expect(full.minuteAt(goal.postAtMs)).toBe(65);
    expect(full.minuteAt(0)).toBe(0);
  });

  it("keeps real-speed windows of +-180 s around each Play and skips the gaps (windows mode)", () => {
    const win = buildTimeline(mapped, { ...DEFAULT_TIMELINE_OPTIONS, mode: "windows" });
    expect(win.endAtMs).toBeLessThan(full.endAtMs);
    expect(win.segments.length).toBeGreaterThan(1);
    for (const s of win.segments) expect(s.matchEndMs).toBeGreaterThan(s.matchStartMs);
    const fullReal = full.plays.filter((p) => p.trueAtMs !== null);
    const winReal = win.plays.filter((p) => p.trueAtMs !== null);
    expect(winReal.map((p) => p.kind)).toEqual(fullReal.map((p) => p.kind));
    for (let i = 1; i < winReal.length; i += 1) {
      const gapFull = fullReal[i]!.trueAtMs! - fullReal[i - 1]!.trueAtMs!;
      const gapWin = winReal[i]!.trueAtMs! - winReal[i - 1]!.trueAtMs!;
      if (gapFull <= 360_000) expect(gapWin).toBe(gapFull);
      else expect(gapWin).toBe(360_000);
    }
  });
});
