import { keccak256, toHex } from "viem";
import { parseDeployments, type Deployments } from "@whistle/shared";
import { insertRun, openDb, type Db } from "@whistle/shared/db";

export function h(label: string): string {
  return keccak256(toHex(label));
}

export const BOOK_BASE = "0x00000000000000000000000000000000000000b2";
export const CONTROL_BASE = "0x00000000000000000000000000000000000000b3";
export const EXCHANGE_BASE = "0x00000000000000000000000000000000000000b4";
export const BOOK_UNI = "0x00000000000000000000000000000000000000a2";
export const CONTROL_UNI = "0x00000000000000000000000000000000000000a3";

export function emptyDb(): Db {
  return openDb(":memory:");
}

function hop(db: Db, originTx: string, kind: "play" | "tick", hopName: string, chainId: number, blockMs: number): void {
  db.prepare(
    "INSERT INTO hops (origin_tx, kind, hop, chain_id, tx, block, block_ms, seen_ms) VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
  ).run(originTx, kind, hopName, chainId, h(`${originTx}-${hopName}`), blockMs, blockMs + 50);
}

interface BetSeed {
  chainId: number;
  market: string;
  betId: number;
  kind?: "book" | "exchange_take";
  isControl?: boolean;
  botTag: string | null;
  state: string;
  voidReason?: string | null;
  stake: number;
  odds: number;
  queuedMs: number;
  matchedMs?: number | null;
  payout?: number | null;
  matchId?: number;
}

export function bet(db: Db, b: BetSeed): void {
  db.prepare(
    `INSERT INTO bets (chain_id, market, bet_id, kind, is_control, bettor, bot_tag, match_id, outcome, stake, odds, seq, queued_ms,
       due_ms, state, void_reason, matched_ms, settled_ms, payout, queue_tx, final_tx)
     VALUES (?, ?, ?, ?, ?, '0x0000000000000000000000000000000000000a01', ?, ?, 0, ?, ?, 3, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    b.chainId,
    b.market,
    b.betId,
    b.kind ?? "book",
    b.isControl ? 1 : 0,
    b.botTag,
    b.matchId ?? 7,
    b.stake,
    b.odds,
    b.queuedMs,
    b.queuedMs + 3_500,
    b.state,
    b.voidReason ?? null,
    b.matchedMs ?? null,
    b.state === "VOIDED" ? b.queuedMs + 1_000 : null,
    b.payout ?? null,
    h(`q-${b.market}-${b.betId}`),
    b.state === "QUEUED" ? null : h(`f-${b.market}-${b.betId}`),
  );
}

export function snipe(db: Db, s: { chainId: number; market: string; isControl: boolean; betId: number | null; trueMs: number; sentMs: number }): void {
  db.prepare(
    `INSERT INTO snipes (run_id, match_id, play_seq, true_ms, sent_ms, chain_id, market, is_control, bet_id, result, pnl)
     VALUES ('run-1', 7, 4, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
  ).run(s.trueMs, s.sentMs, s.chainId, s.market, s.isControl ? 1 : 0, s.betId);
}

/**
 * One run, 10 heartbeats and 2 Plays with known deltas:
 * heartbeat i: feed at 1_000_000 + i*1000, reactive +1000+i*10, Base relay +2000+i*100, Unichain relay +2500 (missing for i = 9).
 */
export function seededDb(): Db {
  const db = openDb(":memory:");
  insertRun(db, {
    id: "run-1",
    started_ms: 1_000_000,
    mode: "windows",
    feed_lag_ms: 1_500,
    tick_interval_ms: 1_000,
    bet_delay_ms: 3_000,
    skew_ms: 500,
    git_commit: "abc123def456",
    notes: null,
  });
  insertRun(db, {
    id: "run-2",
    started_ms: 5_000_000,
    mode: "full",
    feed_lag_ms: 1_500,
    tick_interval_ms: 1_000,
    bet_delay_ms: 3_000,
    skew_ms: 500,
    git_commit: "abc123def456",
    notes: null,
  });
  db.prepare("INSERT INTO matches (id, home, away, run_id, feed_lag_ms) VALUES (7, 'Home FC', 'Away FC', 'run-1', 1500)").run();
  for (let i = 0; i < 10; i++) {
    const tx = h(`tick-${i}`);
    const feedMs = 1_000_000 + i * 1_000;
    db.prepare("INSERT INTO ticks (feed_tx, run_id, publisher_ms, feed_block_ms, match_count) VALUES (?, 'run-1', ?, ?, 1)").run(tx, feedMs - 200, feedMs);
    hop(db, tx, "tick", "feed", 1301, feedMs);
    hop(db, tx, "tick", "reactive", 5318007, feedMs + 1_000 + i * 10);
    hop(db, tx, "tick", "relay_base", 84532, feedMs + 2_000 + i * 100);
    if (i < 9) hop(db, tx, "tick", "relay_unichain", 1301, feedMs + 2_500);
  }
  db.prepare("INSERT INTO misses (origin_tx, chain_id, kind, detail, at_ms) VALUES (?, 1301, 'MISSING_CALLBACK', 'Heartbeat callback to Unichain Sepolia not seen within 30 s of the feed block', ?)").run(
    h("tick-9"),
    1_040_000,
  );
  for (const [seq, trueMs, kind] of [
    [3, 1_001_000, "GOAL"],
    [4, 1_005_000, "BET_START"],
  ] as const) {
    const tx = h(`play-${seq}`);
    const feedMs = trueMs + 1_500;
    db.prepare(
      `INSERT INTO plays (run_id, match_id, seq, kind, team, home_goals, away_goals, minute, open, true_ms, feed_tx, feed_block_ms)
       VALUES ('run-1', 7, ?, ?, 1, 1, 0, 30, ?, ?, ?, ?)`,
    ).run(seq, kind, kind === "GOAL" ? 0 : 1, trueMs, tx, feedMs);
    hop(db, tx, "play", "feed", 1301, feedMs);
    hop(db, tx, "play", "reactive", 5318007, feedMs + 900);
    hop(db, tx, "play", "relay_base", 84532, feedMs + 1_800);
    hop(db, tx, "play", "relay_unichain", 1301, feedMs + 2_000);
  }
  for (let i = 0; i < 4; i++) {
    bet(db, { chainId: 84532, market: BOOK_BASE, betId: i, botTag: "honest", state: "MATCHED", stake: 1_000_000, odds: 20_000, queuedMs: 1_000_000, matchedMs: 1_000_000 + 4_000 + i * 500 });
  }
  bet(db, { chainId: 84532, market: BOOK_BASE, betId: 10, botTag: "honest", state: "VOIDED", voidReason: "PLAY_CHANGED", stake: 1_000_000, odds: 20_000, queuedMs: 1_000_500 });

  const trueMs = 1_001_000;
  const sentMs = trueMs + 300;
  bet(db, { chainId: 84532, market: BOOK_BASE, betId: 20, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", stake: 2_000_000, odds: 25_000, queuedMs: sentMs });
  snipe(db, { chainId: 84532, market: BOOK_BASE, isControl: false, betId: 20, trueMs, sentMs });
  bet(db, { chainId: 1301, market: BOOK_UNI, betId: 21, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", stake: 2_000_000, odds: 25_000, queuedMs: sentMs });
  snipe(db, { chainId: 1301, market: BOOK_UNI, isControl: false, betId: 21, trueMs, sentMs });
  snipe(db, { chainId: 84532, market: EXCHANGE_BASE, isControl: false, betId: null, trueMs, sentMs });
  bet(db, { chainId: 84532, market: CONTROL_BASE, betId: 22, isControl: true, botTag: "courtside", state: "WON", stake: 2_000_000, odds: 25_000, queuedMs: sentMs, matchedMs: sentMs, payout: 5_000_000 });
  snipe(db, { chainId: 84532, market: CONTROL_BASE, isControl: true, betId: 22, trueMs, sentMs });
  bet(db, { chainId: 1301, market: CONTROL_UNI, betId: 23, isControl: true, botTag: "courtside", state: "LOST", stake: 2_000_000, odds: 25_000, queuedMs: sentMs, matchedMs: sentMs, payout: 0 });
  snipe(db, { chainId: 1301, market: CONTROL_UNI, isControl: true, betId: 23, trueMs, sentMs });
  return db;
}

export function seedDeployments(): Deployments {
  const empty = "" as const;
  const market = {
    name: "",
    usdc: empty,
    callbackProxy: empty,
    clock: empty,
    relay: empty,
    vault: empty,
    controlVault: empty,
    deployBlock: 0,
  };
  return parseDeployments({
    network: "testnet",
    commit: "",
    deployedAt: "",
    chains: {
      "1301": { ...market, feed: empty, book: BOOK_UNI, exchange: empty, controlBook: CONTROL_UNI },
      "84532": { ...market, book: BOOK_BASE, exchange: EXCHANGE_BASE, controlBook: CONTROL_BASE },
      "5318007": { name: "", system: empty, reactive: empty, deployBlock: 0 },
    },
  });
}
