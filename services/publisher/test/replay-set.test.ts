import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { replaySetSchema, teamAliasesSchema } from "../src/replay/replay-set.js";

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../../data/${name}`, import.meta.url), "utf8"));

describe("committed replay set", () => {
  const set = replaySetSchema.parse(read("replay-set.json"));
  const aliases = teamAliasesSchema.parse(read("team-aliases.json")).aliases;

  it("has 10 matches with at least 3 goals or a red card, each with closing odds and an alias for both teams", () => {
    expect(set.matches).toHaveLength(10);
    for (const m of set.matches) {
      expect(m.homeGoals + m.awayGoals >= 3 || m.counts.redCards > 0).toBe(true);
      expect(m.closingOdds.every((o) => o > 1)).toBe(true);
      expect(aliases[m.home]).toBeDefined();
      expect(aliases[m.away]).toBeDefined();
    }
  });

  it("records a last goal whose score after it is the real final score", () => {
    for (const m of set.matches) {
      const g = m.lastGoal;
      expect(g.homeGoalsBefore + (g.team === 1 ? 1 : 0)).toBe(m.homeGoals);
      expect(g.awayGoalsBefore + (g.team === 2 ? 1 : 0)).toBe(m.awayGoals);
      expect(g.minute).toBeGreaterThan(0);
    }
  });
});
