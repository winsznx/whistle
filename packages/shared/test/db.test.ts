import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  getActiveGuidedRun,
  getGuidedSteps,
  insertGuidedRun,
  insertGuidedStep,
  insertMatch,
  nextMatchId,
  openDb,
  updateGuidedRun,
} from "../src/db/index.js";

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "whistle-db-")), "whistle.sqlite");
}

describe("openDb", () => {
  it("uses WAL, applies the schema twice without error, and sets the busy timeout", () => {
    const path = tempPath();
    openDb(path).close();
    const db = openDb(path);
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(["runs", "matches", "plays", "guided_runs", "guided_steps"]));
    db.close();
  });

  it("adds new columns to a database created with the original schema", () => {
    const path = tempPath();
    const legacy = new Database(path);
    legacy.exec(`CREATE TABLE matches (id INTEGER PRIMARY KEY, statsbomb_id INTEGER, home TEXT, away TEXT, kickoff_ms INTEGER,
      pre_home INTEGER, pre_draw INTEGER, pre_away INTEGER, source TEXT, status TEXT)`);
    legacy.close();
    const db = openDb(path);
    const columns = (db.prepare("PRAGMA table_info(matches)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["run_id", "is_guided", "label", "feed_lag_ms", "mode"]));
    db.close();
  });

  it("allocates match ids per range and tracks guided runs", () => {
    const db = openDb(":memory:");
    expect(nextMatchId(db, 900_000, 1_000_000)).toBe(900_000);
    insertMatch(db, {
      id: 900_000, statsbomb_id: 1, home: "A", away: "B", kickoff_ms: 1, pre_home: 20_000, pre_draw: 30_000,
      pre_away: 40_000, source: "test", status: "SCHEDULED", run_id: "r", is_guided: 1, label: "x", feed_lag_ms: 1500,
      mode: "windows",
    });
    expect(nextMatchId(db, 900_000, 1_000_000)).toBe(900_001);
    expect(nextMatchId(db, 100_000, 900_000)).toBe(100_000);

    insertGuidedRun(db, { id: "g1", run_id: "r", match_id: 900_000, requested_ms: 10, started_ms: null, ended_ms: null, status: "queued", step: null, detail: null });
    expect(getActiveGuidedRun(db)?.id).toBe("g1");
    insertGuidedStep(db, { guided_id: "g1", at_ms: 11, step: "listed", chain_id: 1301, tx: null, detail: null });
    updateGuidedRun(db, "g1", { status: "done", ended_ms: 99 });
    expect(getActiveGuidedRun(db)).toBeUndefined();
    expect(getGuidedSteps(db, "g1").map((s) => s.step)).toEqual(["listed"]);
    db.close();
  });
});
