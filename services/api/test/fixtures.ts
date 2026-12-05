import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256, toHex } from "viem";
import { parseDeployments, type Deployments, type GuidedRun, type PublisherStatus } from "@whistle/shared";
import { insertGuidedRun, insertGuidedStep, insertMatch, insertRun, openDb, type Db } from "@whistle/shared/db";
import { buildApp, type AppDeps } from "../src/app.js";
import type { ChainParams, ParamsReader } from "../src/matches.js";
import type { PublisherClient, PublisherResponse } from "../src/publisher-client.js";

export function h(label: string): string {
  return keccak256(toHex(label));
}

export const BOOK_BASE = "0x00000000000000000000000000000000000000b2";
export const RELAY_BASE = "0x00000000000000000000000000000000000000b1";
export const RELAY_UNI = "0x00000000000000000000000000000000000000a1";
export const RC = "0x00000000000000000000000000000000000000c1";
export const BETTOR = "0x0000000000000000000000000000000000000A01";
export const NOW = 2_000_000_000_000;

export function deployments(): Deployments {
  const market = { name: "", usdc: "", callbackProxy: "", clock: "", vault: "", exchange: "", controlVault: "", controlBook: "", deployBlock: 0 };
  return parseDeployments({
    network: "testnet",
    commit: "deadbeef",
    deployedAt: "",
    chains: {
      "1301": { ...market, feed: "0x00000000000000000000000000000000000000f1", relay: RELAY_UNI, book: "0x00000000000000000000000000000000000000a2" },
      "84532": { ...market, relay: RELAY_BASE, book: BOOK_BASE },
      "5318007": { name: "", system: "0x8888888888888888888888888888888888888888", reactive: RC, deployBlock: 0 },
    },
  });
}

const tempDirs: string[] = [];

export function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "whistle-api-"));
  tempDirs.push(dir);
  return join(dir, "whistle.sqlite");
}

export function removeTempDbs(): void {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

function hop(db: Db, origin: string, kind: "play" | "tick", hopName: string, chainId: number, blockMs: number): void {
  db.prepare("INSERT INTO hops (origin_tx, kind, hop, chain_id, tx, block, block_ms, seen_ms) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run(
    origin,
    kind,
    hopName,
    chainId,
    h(`${origin}-${hopName}`),
    blockMs,
    blockMs + 20,
  );
}

/** A live match 7 in run-1 with two Plays, three heartbeats, health samples, bets and an offer. */
export function seed(db: Db): void {
  insertRun(db, {
    id: "run-1",
    started_ms: NOW - 600_000,
    mode: "windows",
    feed_lag_ms: 1_500,
    tick_interval_ms: 1_000,
    bet_delay_ms: 3_000,
    skew_ms: 500,
    git_commit: "abc",
    notes: null,
  });
  insertMatch(db, {
    id: 7,
    statsbomb_id: 3_754_058,
    home: "Leicester City",
    away: "Manchester City",
    kickoff_ms: NOW - 500_000,
    pre_home: 41_000,
    pre_draw: 36_000,
    pre_away: 19_000,
    source: "statsbomb",
    status: "LIVE",
    run_id: "run-1",
    is_guided: 0,
    label: null,
    feed_lag_ms: 1_500,
    mode: "windows",
  });
  const plays: Array<[number, string, number, number, number]> = [
    [1, "LISTED", 0, 0, 1],
    [2, "KICK_OFF", 0, 0, 1],
    [3, "GOAL", 1, 0, 0],
  ];
  for (const [seq, kind, homeGoals, awayGoals, open] of plays) {
    const tx = h(`play-${seq}`);
    const feedMs = NOW - 100_000 + seq * 1_000;
    db.prepare(
      `INSERT INTO plays (run_id, match_id, seq, kind, team, home_goals, away_goals, minute, open, true_ms, feed_tx, feed_block_ms)
       VALUES ('run-1', 7, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(seq, kind, kind === "GOAL" ? 1 : 0, homeGoals, awayGoals, seq * 10, open, feedMs - 1_500, tx, feedMs);
    hop(db, tx, "play", "feed", 1301, feedMs);
    hop(db, tx, "play", "reactive", 5318007, feedMs + 1_000);
    hop(db, tx, "play", "relay_base", 84532, feedMs + 2_200);
  }
  for (let i = 0; i < 3; i++) {
    const tx = h(`tick-${i}`);
    const feedMs = NOW - 5_000 + i * 1_000;
    db.prepare("INSERT INTO ticks (feed_tx, run_id, publisher_ms, feed_block_ms, match_count, entries) VALUES (?, 'run-1', ?, ?, 1, ?)").run(
      tx,
      feedMs - 300,
      feedMs,
      JSON.stringify([{ matchId: 7, seq: 3, open: false, fairOdds: [15_000, 45_000, 70_000] }]),
    );
    hop(db, tx, "tick", "feed", 1301, feedMs);
    hop(db, tx, "tick", "relay_base", 84532, feedMs + 2_000 + i * 100);
    hop(db, tx, "tick", "relay_unichain", 1301, feedMs + 2_000);
  }
  const health = db.prepare("INSERT INTO health (at_ms, target, chain_id, reserves, debt, balance, heartbeat_age_ms) VALUES (?, ?, ?, ?, ?, ?, ?)");
  health.run(NOW - 1_000, "reactive", 5318007, "5000000000000000000", "0", "1", null);
  health.run(NOW - 1_000, "relay", 84532, "100000000000000000", "0", "1", 900);
  health.run(NOW - 1_000, "relay", 1301, "100000000000000000", "0", "1", 900);
  const bet = db.prepare(
    `INSERT INTO bets (chain_id, market, bet_id, kind, is_control, bettor, bot_tag, match_id, outcome, stake, odds, seq, queued_ms, due_ms, state, queue_tx)
     VALUES (84532, ?, ?, 'book', 0, ?, ?, 7, 0, 1000000, 24000, 2, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 3; i++) bet.run(BOOK_BASE, i, BETTOR, null, NOW - 60_000 + i, NOW - 56_500 + i, "QUEUED", h(`bet-${i}`));
  bet.run(BOOK_BASE, 9, "0x0000000000000000000000000000000000000b0b", "honest", NOW - 50_000, NOW - 46_500, "MATCHED", h("bet-9"));
  db.prepare(
    `INSERT INTO offers (chain_id, offer_id, maker, bot_tag, match_id, outcome, side, odds, size, persistence, seq_posted, state, post_tx)
     VALUES (84532, 1, ?, 'maker', 7, 2, 'LAY', 21000, 5000000, 'LAPSE', 2, 'LIVE', ?)`,
  ).run("0x0000000000000000000000000000000000000c0c", h("offer-1"));
}

export function seedGuided(db: Db, status: "queued" | "running" | "done", endedMs: number | null, id = "g-1"): void {
  insertGuidedRun(db, {
    id,
    run_id: "run-1",
    match_id: 900_001,
    requested_ms: NOW - 120_000,
    started_ms: NOW - 119_000,
    ended_ms: endedMs,
    status,
    step: null,
    detail: null,
  });
  insertGuidedStep(db, { guided_id: id, at_ms: NOW - 119_000, step: "listed", chain_id: 1301, tx: h("listed"), detail: null });
}

export class FakePublisher implements PublisherClient {
  calls = 0;
  response: PublisherResponse | Error = {
    status: 200,
    body: { id: "g-new", matchId: 900_002, status: "queued", startedMs: null, steps: [] } satisfies GuidedRun,
  };
  statusValue: PublisherStatus | null = null;

  async startGuided(): Promise<PublisherResponse> {
    this.calls += 1;
    if (this.response instanceof Error) throw this.response;
    return this.response;
  }

  async status(): Promise<PublisherStatus | null> {
    return this.statusValue;
  }
}

export class FakeParams implements ParamsReader {
  async get(): Promise<ChainParams | null> {
    return { betDelayMs: 3_000, skewMs: 600, maxWaitMs: 15_000 };
  }
}

export function testConfig(overrides: Partial<AppDeps["config"]> = {}): AppDeps["config"] {
  return {
    WEB_ORIGIN: "https://whistle.example",
    NODE_ENV: "production",
    RATE_LIMIT_PER_MIN: 60,
    MAX_STREAMS_PER_IP: 5,
    MAX_STREAMS_TOTAL: 200,
    STREAM_CONNECTS_PER_MIN: 20,
    GUIDED_COOLDOWN_MS: 90_000,
    GUIDED_PER_IP_MS: 180_000,
    GIT_COMMIT: "abc",
    LOG_LEVEL: "silent",
    ...overrides,
  };
}

export interface TestApp {
  app: Awaited<ReturnType<typeof buildApp>>;
  db: Db;
  publisher: FakePublisher;
  path: string;
}

export async function testApp(overrides: Partial<AppDeps> = {}, prepare: (db: Db) => void = seed): Promise<TestApp> {
  const path = tempDbPath();
  const own = openDb(path);
  prepare(own);
  if (overrides.db) own.close();
  const db = overrides.db ?? own;
  const publisher = new FakePublisher();
  const app = await buildApp({
    db,
    config: testConfig(),
    deployments: () => deployments(),
    publisher,
    params: new FakeParams(),
    now: () => NOW,
    logger: false,
    ...overrides,
  });
  return { app, db, publisher, path };
}
