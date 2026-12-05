import { afterEach, describe, expect, it } from "vitest";
import { apiErrorSchema, sseEventSchema } from "@whistle/shared";
import { openDb, type Db } from "@whistle/shared/db";
import { DbTailer } from "../src/stream/tailer.js";
import { BOOK_BASE, deployments, h, NOW, removeTempDbs, seed, tempDbPath, testApp, type TestApp } from "./fixtures.js";

interface Frame {
  id: string | null;
  event: string | null;
  data: string | null;
  retry: string | null;
}

class SseReader {
  private buffer = "";
  private readonly decoder = new TextDecoder();

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  async next(): Promise<Frame> {
    for (;;) {
      const end = this.buffer.indexOf("\n\n");
      if (end >= 0) {
        const raw = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        if (raw.startsWith(":")) continue;
        const frame: Frame = { id: null, event: null, data: null, retry: null };
        for (const line of raw.split("\n")) {
          const i = line.indexOf(": ");
          const key = line.slice(0, i);
          const value = line.slice(i + 2);
          if (key === "id" || key === "event" || key === "data" || key === "retry") frame[key] = value;
        }
        return frame;
      }
      const { value, done } = await this.reader.read();
      if (done) throw new Error("stream ended");
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }

  async nextOfType(type: string): Promise<Frame> {
    for (;;) {
      const f = await this.next();
      if (f.event === type) return f;
    }
  }
}

let current: (TestApp & { base: string; writer: Db; controllers: AbortController[] }) | null = null;

async function start(): Promise<NonNullable<typeof current>> {
  const path = tempDbPath();
  const db = openDb(path);
  seed(db);
  const tailer = new DbTailer(db, () => deployments(), { pollMs: 20, healthMinIntervalMs: 0, now: () => NOW });
  const fresh = await testApp({ db, tailer }, () => undefined);
  const base = await fresh.app.listen({ port: 0, host: "127.0.0.1" });
  current = { ...fresh, db, path, base, writer: openDb(path), controllers: [] };
  return current;
}

async function connect(c: NonNullable<typeof current>, headers: Record<string, string> = {}): Promise<{ res: Response; sse: SseReader | null }> {
  const controller = new AbortController();
  c.controllers.push(controller);
  const res = await fetch(`${c.base}/v1/stream`, { headers: { origin: "https://whistle.example", ...headers }, signal: controller.signal });
  return { res, sse: res.ok && res.body ? new SseReader(res.body.getReader()) : null };
}

afterEach(async () => {
  if (!current) return;
  for (const c of current.controllers) c.abort();
  await current.app.close();
  current.writer.close();
  current.db.close();
  current = null;
  removeTempDbs();
});

describe("GET /v1/stream", () => {
  it("ends open streams when the server closes, so shutdown does not hang", async () => {
    const c = await start();
    const { sse } = await connect(c);
    await sse!.nextOfType("health");
    const closed = await Promise.race([
      c.app.close().then(() => "closed"),
      new Promise((resolve) => setTimeout(() => resolve("hung"), 2_000)),
    ]);
    const drain = async (): Promise<void> => {
      for (;;) await sse!.next();
    };
    await expect(drain()).rejects.toThrow("stream ended");
    expect(closed).toBe("closed");
  });

  it("opens with retry, a health snapshot and the current run", async () => {
    // #given
    const c = await start();

    // #when
    const { res, sse } = await connect(c);
    const retry = await sse?.next();
    const health = await sse?.next();
    const run = await sse?.next();

    // #then
    expect({
      type: res.headers.get("content-type"),
      cache: res.headers.get("cache-control"),
      cors: res.headers.get("access-control-allow-origin"),
      retry: retry?.retry,
      health: sseEventSchema.safeParse({ type: health?.event, data: JSON.parse(health?.data ?? "null") }).success,
      run: [run?.event, JSON.parse(run?.data ?? "null")],
    }).toEqual({
      type: "text/event-stream; charset=utf-8",
      cache: "no-store",
      cors: "https://whistle.example",
      retry: "2000",
      health: true,
      run: ["run", { runId: "run-1", mode: "windows", startedMs: NOW - 600_000, endedMs: null }],
    });
  });

  it("streams a new Play, its mirrored hop and a bet state change written by other services", async () => {
    // #given
    const c = await start();
    const { sse } = await connect(c);
    await sse?.nextOfType("run");
    const tx = h("play-4");

    // #when
    c.writer
      .prepare(
        `INSERT INTO plays (run_id, match_id, seq, kind, team, home_goals, away_goals, minute, open, true_ms, feed_tx, feed_block_ms)
         VALUES ('run-1', 7, 4, 'BET_START', 0, 1, 0, 31, 1, ?, ?, ?)`,
      )
      .run(NOW - 1_000, tx, NOW - 500);
    const play = await sse?.nextOfType("play");
    c.writer
      .prepare("INSERT INTO hops (origin_tx, kind, hop, chain_id, tx, block, block_ms, seen_ms) VALUES (?, 'play', 'feed', 1301, ?, 1, ?, ?)")
      .run(tx, tx, NOW - 500, NOW);
    c.writer
      .prepare("INSERT INTO hops (origin_tx, kind, hop, chain_id, tx, block, block_ms, seen_ms) VALUES (?, 'play', 'relay_base', 84532, ?, 1, ?, ?)")
      .run(tx, h("cb"), NOW + 1_700, NOW + 1_750);
    const mirrored = await sse?.nextOfType("mirrored");
    c.writer.prepare("UPDATE bets SET state = 'MATCHED', matched_ms = ?, final_tx = ? WHERE market = ? AND bet_id = 0").run(NOW, h("m"), BOOK_BASE);
    const bet = await sse?.nextOfType("bet");

    // #then
    expect({
      play: JSON.parse(play?.data ?? "null"),
      mirrored: JSON.parse(mirrored?.data ?? "null"),
      bet: [JSON.parse(bet?.data ?? "null").betId, JSON.parse(bet?.data ?? "null").state],
      ids: Number(mirrored?.id) > Number(play?.id),
    }).toEqual({
      play: {
        matchId: 7,
        seq: 4,
        kind: "BET_START",
        team: 0,
        homeGoals: 1,
        awayGoals: 0,
        minute: 31,
        open: true,
        status: "LIVE",
        trueMs: NOW - 1_000,
        postedMs: NOW - 500,
        feedTx: tx,
      },
      mirrored: {
        originTx: tx,
        kind: "play",
        hop: "relay_base",
        chainId: 84532,
        tx: h("cb"),
        blockMs: NOW + 1_700,
        deltaMs: 2_200,
        matchId: 7,
        seq: 4,
      },
      bet: [0, "MATCHED"],
      ids: true,
    });
  });

  it("streams heartbeats with per-match fair odds", async () => {
    const c = await start();
    const { sse } = await connect(c);
    await sse?.nextOfType("run");
    c.writer
      .prepare("INSERT INTO ticks (feed_tx, run_id, publisher_ms, match_count, entries) VALUES (?, 'run-1', ?, 1, ?)")
      .run(h("tick-new"), NOW, JSON.stringify([{ matchId: 7, seq: 4, open: true, fairOdds: [14_000, 50_000, 80_000] }]));
    const tick = await sse?.nextOfType("tick");
    expect(JSON.parse(tick?.data ?? "null")).toEqual({
      publisherMs: NOW,
      feedTx: h("tick-new"),
      matches: [{ matchId: 7, seq: 4, open: true, fairOdds: [14_000, 50_000, 80_000] }],
    });
  });

  it("replays buffered events after Last-Event-ID", async () => {
    const c = await start();
    const { sse } = await connect(c);
    await sse?.nextOfType("run");
    c.writer.prepare("UPDATE offers SET state = 'LAPSED', lapsed_seq = 3 WHERE offer_id = 1").run();
    const offer = await sse?.nextOfType("offer");
    const again = await connect(c, { "last-event-id": String(Number(offer?.id) - 1) });
    await again.sse?.next();
    const replayed = await again.sse?.next();
    expect([replayed?.event, JSON.parse(replayed?.data ?? "null").state]).toEqual(["offer", "LAPSED"]);
  });

  it("allows at most 5 concurrent streams per IP", async () => {
    const c = await start();
    for (let i = 0; i < 5; i++) {
      const { sse } = await connect(c);
      await sse?.next();
    }
    const sixth = await connect(c);
    expect([sixth.res.status, apiErrorSchema.parse(await sixth.res.json()).error.code]).toEqual([429, "too_many_streams"]);
  });

  it("is not counted against the request rate limit", async () => {
    const c = await start();
    for (let i = 0; i < 60; i++) await c.app.inject({ method: "GET", url: "/v1/runs", remoteAddress: "127.0.0.1" });
    const { res } = await connect(c);
    expect(res.status).toBe(200);
  });
});
