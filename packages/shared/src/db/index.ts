import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import type { GuidedStatus, GuidedStepName, RunMode } from "../types.js";

export type Db = Database.Database;

const SCHEMA_SQL = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

/** Columns added after the first schema; applied with ALTER TABLE on databases created before them. */
const ADDED_COLUMNS: ReadonlyArray<{ table: string; column: string; ddl: string }> = [
  { table: "matches", column: "run_id", ddl: "run_id TEXT" },
  { table: "matches", column: "is_guided", ddl: "is_guided INTEGER DEFAULT 0" },
  { table: "matches", column: "label", ddl: "label TEXT" },
  { table: "matches", column: "feed_lag_ms", ddl: "feed_lag_ms INTEGER" },
  { table: "matches", column: "mode", ddl: "mode TEXT" },
  { table: "plays", column: "status", ddl: "status TEXT" },
  { table: "plays", column: "publisher_ms", ddl: "publisher_ms INTEGER" },
  { table: "ticks", column: "entries", ddl: "entries TEXT" },
];

function migrateColumns(db: Db): void {
  for (const { table, column, ddl } of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (columns.length === 0) continue;
    if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

export interface OpenDbOptions {
  readonly?: boolean;
}

/** Opens the shared SQLite file in WAL mode with a 5 s busy timeout and applies the schema idempotently. */
export function openDb(path: string, options: OpenDbOptions = {}): Db {
  if (path !== ":memory:" && !options.readonly) mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { readonly: options.readonly ?? false });
  db.pragma("busy_timeout = 5000");
  if (options.readonly) return db;
  if (path !== ":memory:") db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  migrateColumns(db);
  db.exec(SCHEMA_SQL);
  return db;
}

export interface RunRow {
  id: string;
  started_ms: number;
  ended_ms: number | null;
  mode: RunMode;
  feed_lag_ms: number | null;
  tick_interval_ms: number | null;
  bet_delay_ms: number | null;
  skew_ms: number | null;
  git_commit: string | null;
  notes: string | null;
}

export interface MatchRow {
  id: number;
  statsbomb_id: number | null;
  home: string;
  away: string;
  kickoff_ms: number | null;
  pre_home: number | null;
  pre_draw: number | null;
  pre_away: number | null;
  source: string | null;
  status: string | null;
  run_id: string | null;
  is_guided: number;
  label: string | null;
  feed_lag_ms: number | null;
  mode: RunMode | null;
}

export interface PlayRow {
  id: number;
  run_id: string | null;
  match_id: number;
  seq: number;
  kind: string;
  team: number;
  home_goals: number;
  away_goals: number;
  minute: number;
  open: number;
  true_ms: number | null;
  intended_post_ms: number | null;
  sent_ms: number | null;
  feed_tx: string | null;
  feed_block: number | null;
  feed_block_ms: number | null;
  source_ref: string | null;
  status: string | null;
  publisher_ms: number | null;
}

export interface TickEntryJson {
  matchId: number;
  seq: number;
  open: boolean;
  fairOdds: [number, number, number];
}

export interface TickRow {
  feed_tx: string;
  run_id: string | null;
  publisher_ms: number;
  sent_ms: number | null;
  feed_block: number | null;
  feed_block_ms: number | null;
  match_count: number;
  /** JSON array of `TickEntryJson`. */
  entries: string | null;
}

export interface HopRow {
  id: number;
  origin_tx: string;
  kind: "play" | "tick";
  hop: "feed" | "reactive" | "relay_base" | "relay_unichain";
  chain_id: number;
  tx: string;
  block: number | null;
  block_ms: number | null;
  seen_ms: number | null;
}

export interface BetRow {
  chain_id: number;
  market: string;
  bet_id: number;
  kind: "book" | "exchange_take";
  is_control: number;
  bettor: string;
  bot_tag: string | null;
  match_id: number;
  outcome: number;
  stake: number;
  odds: number;
  seq: number;
  queued_ms: number | null;
  due_ms: number | null;
  state: string;
  void_reason: string | null;
  matched_ms: number | null;
  clearing_tick_ms: number | null;
  settled_ms: number | null;
  payout: number | null;
  queue_tx: string | null;
  final_tx: string | null;
}

export interface OfferRow {
  chain_id: number;
  offer_id: number;
  maker: string;
  bot_tag: string | null;
  match_id: number;
  outcome: number;
  side: string;
  odds: number;
  size: number;
  persistence: string;
  seq_posted: number;
  state: string;
  lapsed_seq: number | null;
  post_tx: string | null;
}

export interface SnipeRow {
  id: number;
  run_id: string | null;
  match_id: number;
  play_seq: number | null;
  true_ms: number;
  sent_ms: number;
  chain_id: number;
  market: string;
  is_control: number;
  bet_id: number | null;
  result: string | null;
  pnl: number | null;
}

export interface MissRow {
  id: number;
  origin_tx: string;
  chain_id: number;
  kind: string;
  detail: string | null;
  at_ms: number;
}

export interface HealthRow {
  at_ms: number;
  target: string;
  chain_id: number;
  reserves: string | null;
  debt: string | null;
  balance: string | null;
  heartbeat_age_ms: number | null;
}

export interface GuidedRunRow {
  id: string;
  run_id: string | null;
  match_id: number;
  requested_ms: number;
  started_ms: number | null;
  ended_ms: number | null;
  status: GuidedStatus;
  step: string | null;
  detail: string | null;
}

export interface GuidedStepRow {
  id: number;
  guided_id: string;
  at_ms: number;
  step: GuidedStepName;
  chain_id: number | null;
  tx: string | null;
  detail: string | null;
}

export type NewRun = Omit<RunRow, "ended_ms"> & { ended_ms?: number | null };

export function insertRun(db: Db, run: NewRun): void {
  db.prepare(
    `INSERT INTO runs (id, started_ms, ended_ms, mode, feed_lag_ms, tick_interval_ms, bet_delay_ms, skew_ms, git_commit, notes)
     VALUES (@id, @started_ms, @ended_ms, @mode, @feed_lag_ms, @tick_interval_ms, @bet_delay_ms, @skew_ms, @git_commit, @notes)`,
  ).run({ ended_ms: null, ...run });
}

export function endRun(db: Db, runId: string, endedMs: number, notes?: string): void {
  if (notes === undefined) {
    db.prepare("UPDATE runs SET ended_ms = ? WHERE id = ?").run(endedMs, runId);
  } else {
    db.prepare("UPDATE runs SET ended_ms = ?, notes = ? WHERE id = ?").run(endedMs, notes, runId);
  }
}

export function insertMatch(db: Db, match: MatchRow): void {
  db.prepare(
    `INSERT INTO matches (id, statsbomb_id, home, away, kickoff_ms, pre_home, pre_draw, pre_away, source, status, run_id,
       is_guided, label, feed_lag_ms, mode)
     VALUES (@id, @statsbomb_id, @home, @away, @kickoff_ms, @pre_home, @pre_draw, @pre_away, @source, @status, @run_id,
       @is_guided, @label, @feed_lag_ms, @mode)`,
  ).run(match);
}

export function setMatchStatus(db: Db, matchId: number, status: string): void {
  db.prepare("UPDATE matches SET status = ? WHERE id = ?").run(status, matchId);
}

export type NewPlay = Omit<PlayRow, "id">;

export function insertPlay(db: Db, play: NewPlay): void {
  db.prepare(
    `INSERT INTO plays (run_id, match_id, seq, kind, team, home_goals, away_goals, minute, open, true_ms, intended_post_ms,
       sent_ms, feed_tx, feed_block, feed_block_ms, source_ref, status, publisher_ms)
     VALUES (@run_id, @match_id, @seq, @kind, @team, @home_goals, @away_goals, @minute, @open, @true_ms, @intended_post_ms,
       @sent_ms, @feed_tx, @feed_block, @feed_block_ms, @source_ref, @status, @publisher_ms)
     ON CONFLICT(match_id, seq) DO UPDATE SET feed_tx = excluded.feed_tx, sent_ms = excluded.sent_ms,
       feed_block = excluded.feed_block, publisher_ms = excluded.publisher_ms`,
  ).run(play);
}

export function insertTick(db: Db, tick: TickRow): void {
  db.prepare(
    `INSERT OR REPLACE INTO ticks (feed_tx, run_id, publisher_ms, sent_ms, feed_block, feed_block_ms, match_count, entries)
     VALUES (@feed_tx, @run_id, @publisher_ms, @sent_ms, @feed_block, @feed_block_ms, @match_count, @entries)`,
  ).run(tick);
}

/** Fills the feed block time once the block header has been read, off the publishing path. */
export function setFeedBlockMs(db: Db, feedTx: string, blockMs: number): void {
  db.prepare("UPDATE plays SET feed_block_ms = ? WHERE feed_tx = ?").run(blockMs, feedTx);
  db.prepare("UPDATE ticks SET feed_block_ms = ? WHERE feed_tx = ?").run(blockMs, feedTx);
}

export function insertGuidedRun(db: Db, run: GuidedRunRow): void {
  db.prepare(
    `INSERT INTO guided_runs (id, run_id, match_id, requested_ms, started_ms, ended_ms, status, step, detail)
     VALUES (@id, @run_id, @match_id, @requested_ms, @started_ms, @ended_ms, @status, @step, @detail)`,
  ).run(run);
}

export function updateGuidedRun(
  db: Db,
  id: string,
  fields: Partial<Pick<GuidedRunRow, "status" | "step" | "detail" | "started_ms" | "ended_ms">>,
): void {
  const keys = Object.keys(fields) as Array<keyof typeof fields>;
  if (keys.length === 0) return;
  const assignments = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE guided_runs SET ${assignments} WHERE id = @id`).run({ ...fields, id });
}

export type NewGuidedStep = Omit<GuidedStepRow, "id">;

export function insertGuidedStep(db: Db, step: NewGuidedStep): void {
  db.prepare(
    `INSERT INTO guided_steps (guided_id, at_ms, step, chain_id, tx, detail)
     VALUES (@guided_id, @at_ms, @step, @chain_id, @tx, @detail)`,
  ).run(step);
}

export function getGuidedRun(db: Db, id: string): GuidedRunRow | undefined {
  return db.prepare("SELECT * FROM guided_runs WHERE id = ?").get(id) as GuidedRunRow | undefined;
}

export function getGuidedSteps(db: Db, guidedId: string): GuidedStepRow[] {
  return db.prepare("SELECT * FROM guided_steps WHERE guided_id = ? ORDER BY id").all(guidedId) as GuidedStepRow[];
}

/** The queued or running guided run, if any. */
export function getActiveGuidedRun(db: Db): GuidedRunRow | undefined {
  return db
    .prepare("SELECT * FROM guided_runs WHERE status IN ('queued','running') ORDER BY requested_ms DESC LIMIT 1")
    .get() as GuidedRunRow | undefined;
}

export function getLatestGuidedRun(db: Db): GuidedRunRow | undefined {
  return db.prepare("SELECT * FROM guided_runs ORDER BY requested_ms DESC LIMIT 1").get() as GuidedRunRow | undefined;
}

export type NewSnipe = Omit<SnipeRow, "id">;

export function insertSnipe(db: Db, snipe: NewSnipe): number {
  const result = db
    .prepare(
      `INSERT INTO snipes (run_id, match_id, play_seq, true_ms, sent_ms, chain_id, market, is_control, bet_id, result, pnl)
       VALUES (@run_id, @match_id, @play_seq, @true_ms, @sent_ms, @chain_id, @market, @is_control, @bet_id, @result, @pnl)`,
    )
    .run(snipe);
  return Number(result.lastInsertRowid);
}

export function getMatch(db: Db, id: number): MatchRow | undefined {
  return db.prepare("SELECT * FROM matches WHERE id = ?").get(id) as MatchRow | undefined;
}

export function getPlays(db: Db, matchId: number): PlayRow[] {
  return db.prepare("SELECT * FROM plays WHERE match_id = ? ORDER BY seq").all(matchId) as PlayRow[];
}

/** Next free match id in [from, to). Used to allocate replay (100_000+) and guided (900_000+) feed match ids. */
export function nextMatchId(db: Db, from: number, to: number): number {
  const row = db.prepare("SELECT MAX(id) AS id FROM matches WHERE id >= ? AND id < ?").get(from, to) as { id: number | null };
  const next = row.id === null ? from : row.id + 1;
  if (next >= to) throw new RangeError(`match id range [${from}, ${to}) exhausted`);
  return next;
}
