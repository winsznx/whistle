import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mapEvents, MappingError } from "../src/statsbomb/mapper.js";
import { parseEvents, timestampToMs } from "../src/statsbomb/types.js";

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/statsbomb/${name}`, import.meta.url), "utf8"));

/**
 * Golden files from two real Premier League 2015/16 matches (StatsBomb open data), trimmed to the events and fields the
 * mapper reads by src/data/trim-fixture.ts. The expected Plays were checked by hand against the event list and the real
 * results (West Ham 3-4 Bournemouth, Swansea 2-4 Sunderland).
 */
const GOLDEN = [
  { id: 3754131, home: "West Ham United", away: "AFC Bournemouth", score: { home: 3, away: 4 } },
  { id: 3754071, home: "Swansea City", away: "Sunderland", score: { home: 2, away: 4 } },
];

describe("StatsBomb mapper", () => {
  for (const g of GOLDEN) {
    it(`maps ${g.home} v ${g.away} (${g.id}) to the golden Plays`, () => {
      const mapped = mapEvents(parseEvents(fixture(`events-${g.id}.json`)), g.home, g.away);
      expect(mapped).toEqual(fixture(`plays-${g.id}.golden.json`));
      expect(mapped.finalScore).toEqual(g.score);
    });
  }

  it("credits an own goal to the opponent of the team that scored it", () => {
    const mapped = mapEvents(parseEvents(fixture("events-3754071.json")), "Swansea City", "Sunderland");
    const own = mapped.plays.find((p) => p.kind === "OWN_GOAL");
    expect(own).toMatchObject({ team: 2, homeGoals: 2, awayGoals: 2, minute: 48 });
  });

  it("posts PENALTY_AWARDED for the fouled team before the red card of the same foul", () => {
    const mapped = mapEvents(parseEvents(fixture("events-3754131.json")), "West Ham United", "AFC Bournemouth");
    const at78 = mapped.plays.filter((p) => p.minute === 78 && p.second === 2).map((p) => [p.kind, p.team]);
    expect(at78).toEqual([
      ["PENALTY_AWARDED", 2],
      ["RED_CARD", 1],
    ]);
  });

  it("rejects an event from a team that is not playing", () => {
    const events = parseEvents(fixture("events-3754131.json"));
    expect(() => mapEvents(events, "West Ham United", "Chelsea")).toThrow(MappingError);
  });

  it("parses StatsBomb timestamps", () => {
    expect(timestampToMs("00:47:03.915")).toBe(2_823_915);
  });
});
