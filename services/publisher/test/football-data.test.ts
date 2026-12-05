import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { diffMatch, fdMatchesResponseSchema, fetchLiveMatches, initialState, providerOdds, type LivePlay } from "../src/live/football-data.js";

const rawPolls = JSON.parse(readFileSync(new URL("./fixtures/football-data/live-sequence.json", import.meta.url), "utf8")) as unknown[];
const polls = rawPolls.map(
  (p) => fdMatchesResponseSchema.parse(p).matches[0]!,
);

function replayPolls(): LivePlay[][] {
  let state = initialState();
  return polls.map((m) => {
    const { plays, state: next } = diffMatch(state, m, Date.parse(m.lastUpdated));
    state = next;
    return plays;
  });
}

describe("football-data.org v4 live adapter (fixtures from the documented schema)", () => {
  it("parses every documented response", () => {
    expect(polls).toHaveLength(10);
    expect(providerOdds(polls[0]!)).toEqual([2.1, 3.5, 3.4]);
  });

  it("maps consecutive polls to Plays in posting order", () => {
    const perPoll = replayPolls().map((plays) => plays.map((p) => `${p.kind}:${p.team}:${p.homeGoals}-${p.awayGoals}`));
    expect(perPoll).toEqual([
      [],
      ["KICK_OFF:0:0-0"],
      ["GOAL:1:1-0"],
      ["RED_CARD:2:1-0"],
      ["HALF_TIME:0:1-0"],
      ["SECOND_HALF:0:1-0"],
      ["PENALTY_SCORED:2:1-1"],
      ["GOAL:1:2-1"],
      ["VAR_DECISION:1:1-1"],
      ["FULL_TIME:0:1-1"],
    ]);
  });

  it("sets bet stop flags, minutes and provider times", () => {
    const all = replayPolls().flat();
    expect(all.filter((p) => p.open).map((p) => p.kind)).toEqual(["KICK_OFF", "SECOND_HALF"]);
    expect(all.find((p) => p.kind === "GOAL")).toMatchObject({ minute: 23, providerMs: Date.parse("2026-12-05T15:23:05Z") });
    expect(new Set(all.map((p) => p.sourceRef)).size).toBe(all.length);
  });

  it("emits nothing when a poll repeats the previous state", () => {
    let state = initialState();
    state = diffMatch(state, polls[2]!, 0).state;
    expect(diffMatch(state, polls[2]!, 0).plays).toEqual([]);
  });

  it("starts tracking a match already in play with a kick-off at the current score", () => {
    const { plays } = diffMatch(initialState(), polls[6]!, 0);
    expect(plays.map((p) => p.kind)).toEqual(["KICK_OFF", "GOAL", "PENALTY_SCORED", "RED_CARD"]);
  });

  it("calls the API with the token and unfold headers, and reads the remaining request count", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(rawPolls[2]), {
        status: 200,
        headers: { "X-Requests-Available-Minute": "17" },
      }),
    );
    const result = await fetchLiveMatches({ apiKey: "k", competitions: ["PL"], fetchImpl: fetchImpl as unknown as typeof fetch }, Date.parse("2026-12-05T15:00:00Z"));
    expect(result.remaining).toBe(17);
    expect(result.matches).toHaveLength(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://api.football-data.org/v4/matches?dateFrom=2026-12-04&dateTo=2026-12-06&competitions=PL");
    expect(init.headers).toMatchObject({ "X-Auth-Token": "k", "X-Unfold-Goals": "true", "X-Unfold-Bookings": "true" });
  });

  it("reports rate limiting", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 429 }));
    await expect(fetchLiveMatches({ apiKey: "k", competitions: [], fetchImpl: fetchImpl as unknown as typeof fetch }, 0)).rejects.toThrow(/429/);
  });
});
