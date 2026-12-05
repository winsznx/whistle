import { afterEach, describe, expect, it } from "vitest";
import {
  betsResponseSchema,
  healthResponseSchema,
  latencyResponseSchema,
  matchDetailSchema,
  matchesResponseSchema,
  runDetailSchema,
  runsResponseSchema,
  timelineResponseSchema,
  transactionsResponseSchema,
  evidenceResponseSchema,
  guidedRunSchema,
  guidedRateLimitedSchema,
  apiErrorSchema,
} from "@whistle/shared";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outagesReader } from "../src/app.js";
import { BETTOR, h, NOW, removeTempDbs, seed, seedGuided, testApp, type TestApp } from "./fixtures.js";

let current: TestApp | null = null;

async function app(...args: Parameters<typeof testApp>): Promise<TestApp> {
  current = await testApp(...args);
  return current;
}

afterEach(async () => {
  await current?.app.close();
  current?.db.close();
  current = null;
  removeTempDbs();
});

describe("read endpoints", () => {
  it("GET /v1/healthz answers for the container health check", async () => {
    const { app: a } = await app();
    const res = await a.inject({ method: "GET", url: "/v1/healthz" });
    expect([res.statusCode, res.json().ok]).toEqual([200, true]);
  });

  it("GET /v1/health reports feed times, reactive status and relay funding", async () => {
    // #given
    const { app: a } = await app();

    // #when
    const body = healthResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/health" })).json());

    // #then
    expect({
      ok: body.ok,
      reactive: body.reactive,
      relays: body.relays.map((r) => [r.chainId, r.debt, r.lastTickLocalMs]),
      lastTickMs: body.feed.lastTickMs,
    }).toEqual({
      ok: true,
      reactive: { address: "0x00000000000000000000000000000000000000c1", status: "active", reserves: "5000000000000000000", debt: "0" },
      relays: [
        [84532, "0", NOW - 800],
        [1301, "0", NOW - 1_000],
      ],
      lastTickMs: NOW - 3_000,
    });
  });

  it("GET /v1/health marks the reactive contract inactive when it has debt", async () => {
    const { app: a, db } = await app();
    db.prepare("INSERT INTO health (at_ms, target, chain_id, reserves, debt) VALUES (?, 'reactive', 5318007, '0', '12')").run(NOW);
    const body = healthResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/health" })).json());
    expect([body.ok, body.reactive.status, body.reactive.debt]).toEqual([false, "inactive", "12"]);
  });

  it("GET /v1/matches lists the live match with its score and replay label", async () => {
    const { app: a } = await app();
    const body = matchesResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/matches" })).json());
    expect(body).toEqual([
      {
        id: 7,
        home: "Leicester City",
        away: "Manchester City",
        status: "LIVE",
        minute: 30,
        homeGoals: 1,
        awayGoals: 0,
        open: false,
        isReplay: true,
        isGuided: false,
        replayLabel: "Condensed replay of a real match · StatsBomb data · real event timing · feed lag modelled at 1.5 s",
        nextStartMs: null,
        chains: [84532, 1301],
      },
    ]);
  });

  it("GET /v1/matches/:id returns params and contracts per chain", async () => {
    const { app: a } = await app();
    const body = matchDetailSchema.parse((await a.inject({ method: "GET", url: "/v1/matches/7" })).json());
    expect({ params: body.params, book: body.contracts["84532"].book, feed: body.contracts["1301"].feed, odds: body.preMatchOdds }).toEqual({
      params: { betDelayMs: 3_000, skewMs: 600, maxWaitMs: 15_000, feedLagMs: 1_500 },
      book: "0x00000000000000000000000000000000000000b2",
      feed: "0x00000000000000000000000000000000000000f1",
      odds: [41_000, 36_000, 19_000],
    });
  });

  it("GET /v1/matches/:id answers 404 and 400 in the error envelope", async () => {
    const { app: a } = await app();
    const missing = await a.inject({ method: "GET", url: "/v1/matches/999" });
    const bad = await a.inject({ method: "GET", url: "/v1/matches/abc" });
    expect([missing.statusCode, apiErrorSchema.parse(missing.json()).error.code, bad.statusCode, apiErrorSchema.parse(bad.json()).error.code]).toEqual([
      404,
      "not_found",
      400,
      "bad_request",
    ]);
  });

  it("GET /v1/matches/:id/timeline joins each Play with its hop times", async () => {
    const { app: a } = await app();
    const body = timelineResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/matches/7/timeline" })).json());
    const goal = body[2];
    expect({ n: body.length, kind: goal?.kind, score: goal?.score, base: goal?.hops.relay_base?.deltaMs, uni: goal?.hops.relay_unichain }).toEqual({
      n: 3,
      kind: "GOAL",
      score: [1, 0],
      base: 2_200,
      uni: null,
    });
  });

  it("GET /v1/latency returns nearest-rank percentiles, missing count and optional samples", async () => {
    const { app: a } = await app();
    const body = latencyResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/latency?kind=tick&hop=relay_base&samples=true" })).json());
    expect(body).toEqual({ n: 3, p50: 2_100, p95: 2_200, p99: 2_200, max: 2_200, missing: 0, samples: [2_000, 2_100, 2_200] });
  });

  it("GET /v1/latency and /v1/transactions serve a cached answer for 30 s per query", async () => {
    // #given
    let clock = NOW;
    const { app: a, db } = await app({ now: () => clock });
    const latency = async () => latencyResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/latency?kind=tick&hop=relay_base" })).json()).n;
    const txs = async () => transactionsResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/transactions?kind=relay_base_tick&limit=50" })).json()).items.length;
    const before = [await latency(), await txs()];
    db.prepare("INSERT INTO hops (origin_tx, kind, hop, chain_id, tx, block, block_ms, seen_ms) VALUES (?, 'tick', 'feed', 1301, ?, 1, ?, ?)").run(h("t-new"), h("t-new"), NOW - 500, NOW - 480);
    db.prepare("INSERT INTO hops (origin_tx, kind, hop, chain_id, tx, block, block_ms, seen_ms) VALUES (?, 'tick', 'relay_base', 84532, ?, 1, ?, ?)").run(h("t-new"), h("t-new-relay"), NOW - 100, NOW - 80);

    // #when
    clock = NOW + 29_000;
    const cached = [await latency(), await txs()];
    clock = NOW + 31_000;
    const fresh = [await latency(), await txs()];

    // #then
    expect({ before, cached, fresh }).toEqual({ before: [3, 3], cached: [3, 3], fresh: [4, 4] });
  });

  it("GET /v1/latency rejects an unknown hop", async () => {
    const { app: a } = await app();
    const res = await a.inject({ method: "GET", url: "/v1/latency?hop=moon" });
    expect([res.statusCode, res.json().error.code]).toEqual([400, "bad_request"]);
  });

  it("GET /v1/evidence returns the evidence builder JSON", async () => {
    const { app: a } = await app();
    const body = evidenceResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/evidence" })).json());
    expect({ commit: body.commit, totals: body.totals, empty: body.empty }).toEqual({
      commit: "deadbeef",
      totals: { runs: 1, playsForwarded: 3, heartbeatsForwarded: 0, bets: 4 },
      empty: false,
    });
  });

  it("GET /v1/evidence on an empty database says no runs recorded yet", async () => {
    const { app: a } = await app({}, () => undefined);
    const body = (await a.inject({ method: "GET", url: "/v1/evidence" })).json();
    expect([body.empty, body.emptyMessage]).toEqual([true, "No runs recorded yet."]);
  });

  it("GET /v1/transactions pages newest first with explorer links and a kind prefix filter", async () => {
    // #given
    const { app: a } = await app();

    // #when
    const first = transactionsResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/transactions?kind=relay_base&limit=2" })).json());
    const second = transactionsResponseSchema.parse(
      (await a.inject({ method: "GET", url: `/v1/transactions?kind=relay_base&limit=2&cursor=${first.next}` })).json(),
    );

    // #then
    expect({
      firstKinds: first.items.map((i) => i.kind),
      url: first.items[0]?.explorerUrl.startsWith("https://sepolia.basescan.org/tx/0x"),
      secondCount: second.items.length,
      total: first.items.length + second.items.length,
    }).toEqual({ firstKinds: ["relay_base_tick", "relay_base_tick"], url: true, secondCount: 2, total: 4 });
  });

  it("GET /v1/transactions merges every source newest first across pages", async () => {
    // #given
    const { app: a } = await app();
    const all = transactionsResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/transactions?limit=500" })).json()).items;

    // #when
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/v1/transactions?limit=3${cursor ? `&cursor=${cursor}` : ""}`;
      const page = transactionsResponseSchema.parse((await a.inject({ method: "GET", url })).json());
      paged.push(...page.items.map((i) => `${i.kind}:${i.tx}`));
      cursor = page.next;
    } while (cursor);

    // #then
    expect({ paged, kinds: new Set(all.map((i) => i.kind.split("_")[0])).size > 2 }).toEqual({
      paged: all.map((i) => `${i.kind}:${i.tx}`),
      kinds: true,
    });
  });

  it("GET /v1/transactions rejects a forged cursor", async () => {
    const { app: a } = await app();
    const res = await a.inject({ method: "GET", url: "/v1/transactions?cursor=not-a-cursor" });
    expect([res.statusCode, res.json().error.message]).toEqual([400, "invalid cursor"]);
  });

  it("GET /v1/runs and /v1/runs/:id return run metadata and a summary", async () => {
    const { app: a } = await app();
    const runs = runsResponseSchema.parse((await a.inject({ method: "GET", url: "/v1/runs" })).json());
    const detail = runDetailSchema.parse((await a.inject({ method: "GET", url: "/v1/runs/run-1" })).json());
    const missing = await a.inject({ method: "GET", url: "/v1/runs/nope" });
    expect([runs.map((r) => r.id), detail.summary, missing.statusCode]).toEqual([
      ["run-1"],
      { matches: 1, plays: 3, ticks: 3, bets: 4, snipes: 0 },
      404,
    ]);
  });

  it("GET /v1/bets filters by address case-insensitively and pages with a cursor", async () => {
    const { app: a } = await app();
    const first = betsResponseSchema.parse((await a.inject({ method: "GET", url: `/v1/bets?address=${BETTOR.toLowerCase()}&limit=2` })).json());
    const second = betsResponseSchema.parse((await a.inject({ method: "GET", url: `/v1/bets?address=${BETTOR}&limit=2&cursor=${first.next}` })).json());
    expect([first.items.map((b) => b.betId), second.items.map((b) => b.betId), second.next, first.items[0]?.outcome]).toEqual([[2, 1], [0], null, "HOME"]);
  });

  it("GET /v1/bets rejects a malformed address", async () => {
    const { app: a } = await app();
    const res = await a.inject({ method: "GET", url: "/v1/bets?address=0x123" });
    expect([res.statusCode, apiErrorSchema.safeParse(res.json()).success]).toEqual([400, true]);
  });

  it("GET /v1/schedule reports the publisher scheduler's next start", async () => {
    // #given
    const { app: a, publisher } = await app();
    publisher.statusValue = {
      ok: true,
      publisher: null,
      nowMs: NOW,
      liveMatches: [],
      guided: null,
      scheduler: { enabled: true, nextStartMs: NOW + 60_000, nextStatsbombId: 1, spentTodayWei: null, budgetWei: "0", paused: null },
      txQueue: { pending: 0, inFlight: null, replacements: 0, stuck: false, lastError: null },
      lastTickMs: null,
    };

    // #when
    await a.inject({ method: "GET", url: "/v1/schedule" });
    await new Promise((r) => setTimeout(r, 10));
    const res = await a.inject({ method: "GET", url: "/v1/schedule" });

    // #then
    expect(res.json()).toEqual({ nextStartMs: NOW + 60_000, enabled: true });
  });

  it("unknown routes answer 404 in the error envelope", async () => {
    const { app: a } = await app();
    const res = await a.inject({ method: "GET", url: "/v1/nope" });
    expect([res.statusCode, res.json().error.code]).toEqual([404, "not_found"]);
  });
});

describe("headers and limits", () => {
  it("sets Cache-Control: no-store on live endpoints", async () => {
    const { app: a } = await app();
    const res = await a.inject({ method: "GET", url: "/v1/matches" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("allows CORS only for the configured web origin", async () => {
    const { app: a } = await app();
    const ok = await a.inject({ method: "GET", url: "/v1/health", headers: { origin: "https://whistle.example" } });
    const other = await a.inject({ method: "GET", url: "/v1/health", headers: { origin: "https://evil.example" } });
    expect([ok.headers["access-control-allow-origin"], other.headers["access-control-allow-origin"]]).toEqual(["https://whistle.example", undefined]);
  });

  it("keys limits on the address Caddy appends, not on X-Forwarded-For entries the client sent", async () => {
    // #given
    const { app: a } = await app();

    // #when
    for (let i = 0; i < 60; i++) {
      await a.inject({ method: "GET", url: "/v1/runs", remoteAddress: "172.18.0.2", headers: { "x-forwarded-for": `9.9.9.${i}, 203.0.113.7` } });
    }
    const spoofed = await a.inject({ method: "GET", url: "/v1/runs", remoteAddress: "172.18.0.2", headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.7" } });
    const otherClient = await a.inject({ method: "GET", url: "/v1/runs", remoteAddress: "172.18.0.2", headers: { "x-forwarded-for": "203.0.113.8" } });

    // #then
    expect([spoofed.statusCode, otherClient.statusCode]).toEqual([429, 200]);
  });

  it("answers 500 without schema details when a response fails its own schema", async () => {
    // #given
    const { app: a } = await app({}, (db) => {
      seed(db);
      db.prepare("INSERT INTO guided_runs (id, run_id, match_id, requested_ms, started_ms, status) VALUES ('g-bad', 'run-1', NULL, 1, 1, 'done')").run();
    });

    // #when
    const res = await a.inject({ method: "GET", url: "/v1/guided-run/g-bad" });

    // #then
    expect([res.statusCode, res.json()]).toEqual([500, { error: { code: "internal", message: "Something went wrong on our side." } }]);
  });

  it("limits each IP to 60 requests a minute", async () => {
    // #given
    const { app: a } = await app();

    // #when
    for (let i = 0; i < 60; i++) await a.inject({ method: "GET", url: "/v1/runs" });
    const limited = await a.inject({ method: "GET", url: "/v1/runs" });
    const otherIp = await a.inject({ method: "GET", url: "/v1/runs", remoteAddress: "10.0.0.9" });

    // #then
    expect([limited.statusCode, limited.json().error.code, otherIp.statusCode]).toEqual([429, "rate_limited", 200]);
  });
});

describe("guided run", () => {
  it("forwards a new guided run to the publisher with 201", async () => {
    const { app: a, publisher } = await app();
    const res = await a.inject({ method: "POST", url: "/v1/guided-run" });
    expect([res.statusCode, guidedRunSchema.parse(res.json()).id, publisher.calls]).toEqual([201, "g-new", 1]);
  });

  it("returns the run in progress instead of starting another", async () => {
    const { app: a, publisher } = await app({}, (db) => {
      seed(db);
      seedGuided(db, "running", null);
    });
    const res = await a.inject({ method: "POST", url: "/v1/guided-run" });
    const body = guidedRunSchema.parse(res.json());
    expect([res.statusCode, body.id, body.steps.map((s) => s.step), publisher.calls]).toEqual([200, "g-1", ["listed"], 0]);
  });

  it("answers 429 with retryAfterMs during the global cooldown", async () => {
    const { app: a, publisher } = await app({}, (db) => {
      seed(db);
      seedGuided(db, "done", NOW - 30_000);
    });
    const res = await a.inject({ method: "POST", url: "/v1/guided-run" });
    const body = guidedRateLimitedSchema.parse(res.json());
    expect([res.statusCode, body.retryAfterMs, res.headers["retry-after"], publisher.calls]).toEqual([429, 60_000, "60", 0]);
  });

  it("limits each IP to one new guided run per 3 minutes", async () => {
    const { app: a, publisher } = await app();
    await a.inject({ method: "POST", url: "/v1/guided-run" });
    const again = await a.inject({ method: "POST", url: "/v1/guided-run" });
    const other = await a.inject({ method: "POST", url: "/v1/guided-run", remoteAddress: "10.1.1.1" });
    expect([again.statusCode, guidedRateLimitedSchema.parse(again.json()).retryAfterMs, other.statusCode, publisher.calls]).toEqual([429, 180_000, 201, 2]);
  });

  it("shares one forward between concurrent requests", async () => {
    const { app: a, publisher } = await app();
    const [x, y] = await Promise.all([
      a.inject({ method: "POST", url: "/v1/guided-run" }),
      a.inject({ method: "POST", url: "/v1/guided-run" }),
    ]);
    expect([x.statusCode, y.statusCode, publisher.calls]).toEqual([201, 201, 1]);
  });

  it("answers 503 when the publisher is unreachable and lets the IP retry", async () => {
    const { app: a, publisher } = await app();
    publisher.response = new Error("ECONNREFUSED");
    const down = await a.inject({ method: "POST", url: "/v1/guided-run" });
    publisher.response = { status: 200, body: { id: "g-2", matchId: 900_003, status: "queued", startedMs: null, steps: [] } };
    const retry = await a.inject({ method: "POST", url: "/v1/guided-run" });
    expect([down.statusCode, down.json().error.code, retry.statusCode]).toEqual([503, "publisher_unavailable", 201]);
  });

  it("passes the publisher's own 429 through with its retryAfterMs", async () => {
    const { app: a, publisher } = await app();
    publisher.response = { status: 429, body: { error: { code: "rate_limited", message: "budget" }, retryAfterMs: 5_000 } };
    const res = await a.inject({ method: "POST", url: "/v1/guided-run" });
    expect([res.statusCode, res.json().retryAfterMs]).toEqual([429, 5_000]);
  });

  it("GET /v1/guided-run/current returns the running run, else the last finished one, else 204", async () => {
    const empty = await app();
    const none = await empty.app.inject({ method: "GET", url: "/v1/guided-run/current" });
    await empty.app.close();
    const { app: a } = await app({}, (db) => {
      seed(db);
      seedGuided(db, "done", NOW - 500_000, "g-old");
    });
    const last = await a.inject({ method: "GET", url: "/v1/guided-run/current" });
    const byId = await a.inject({ method: "GET", url: "/v1/guided-run/g-old" });
    const missing = await a.inject({ method: "GET", url: "/v1/guided-run/g-x" });
    expect([none.statusCode, last.json().id, byId.json().status, missing.statusCode]).toEqual([204, "g-old", "done", 404]);
  });
});

describe("outages file", () => {
  it("warns once while the file is missing and reads it once it appears", () => {
    // #given
    const dir = mkdtempSync(join(tmpdir(), "whistle-outages-"));
    const path = join(dir, "outages.json");
    const warnings: string[] = [];
    const read = outagesReader(path, (_detail, message) => warnings.push(message));

    // #when
    const missing = [read(), read()];
    writeFileSync(path, "[]\n");
    const present = read();
    rmSync(dir, { recursive: true, force: true });

    // #then
    expect({ missing, present, warnings: warnings.length, gone: existsSync(path) }).toEqual({ missing: [[], []], present: [], warnings: 1, gone: false });
  });
});
