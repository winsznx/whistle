import { describe, expect, it } from "vitest";
import { loadDeployments, parseDeployments } from "../src/deployments.js";
import { guidedRunSchema, healthResponseSchema } from "../src/schemas/api.js";
import { sseEventSchema } from "../src/schemas/sse.js";
import { truthMessageSchema } from "../src/schemas/truth.js";

const TX = `0x${"ab".repeat(32)}`;

describe("schemas", () => {
  it("parses a play SSE event and rejects an unknown kind", () => {
    const play = {
      matchId: 900_001, seq: 4, kind: "GOAL", team: 1, homeGoals: 1, awayGoals: 0, minute: 67, open: false,
      status: "LIVE", trueMs: 1_700_000_000_000, postedMs: 1_700_000_001_500, feedTx: TX,
    };
    expect(sseEventSchema.parse({ type: "play", data: play }).type).toBe("play");
    expect(() => sseEventSchema.parse({ type: "play", data: { ...play, kind: "CORNER" } })).toThrow();
  });

  it("parses truth and guided messages", () => {
    expect(truthMessageSchema.parse({ type: "truth", runId: "r", matchId: 1, playKind: "GOAL", team: 2, trueMs: 5 }).type).toBe("truth");
    expect(truthMessageSchema.parse({ type: "guided_start", guidedId: "g", matchId: 1, scorer: "away", winner: "AWAY" }).type).toBe("guided_start");
    expect(
      truthMessageSchema.parse({ type: "guided_start", guidedId: "g", matchId: 1, scorer: "away", winner: "AWAY", guidedStake: "500000", snipeStake: "1000000" }),
    ).toMatchObject({ guidedStake: "500000", snipeStake: "1000000" });
    expect(() => truthMessageSchema.parse({ type: "guided_start", guidedId: "g", matchId: 1, scorer: "away", winner: "AWAY", snipeStake: "1 USDC" })).toThrow();
  });

  it("parses health and guided run responses", () => {
    healthResponseSchema.parse({
      ok: true,
      feed: { lastPlayMs: null, lastTickMs: 5 },
      reactive: { address: null, status: "unknown", reserves: null, debt: null },
      relays: [{ chainId: 84532, address: null, reserves: "0", debt: "0", lastTickLocalMs: null }],
      updatedMs: 6,
    });
    guidedRunSchema.parse({ id: "g", matchId: 900_000, status: "running", startedMs: 1, steps: [{ atMs: 1, step: "listed", chainId: 1301, tx: TX, detail: null }] });
  });
});

describe("deployments", () => {
  it("loads the committed testnet file from a package directory", () => {
    const d = loadDeployments();
    expect(d.chains["5318007"].system).toBe("0x8888888888888888888888888888888888888888");
  });

  it("rejects a malformed address", () => {
    expect(() => parseDeployments({ chains: { "1301": { feed: "0x12" }, "84532": {}, "5318007": {} } })).toThrow(/feed/);
  });
});
