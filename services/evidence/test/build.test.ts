import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { percentile, summarize } from "@whistle/shared";
import { artifactPaths, buildEvidence, evidenceMarkdown, writeArtifacts, type EvidenceJson } from "../src/index.js";
import { endOutage, readOutages, startOutage } from "../src/outages.js";
import { emptyDb, seedDeployments, seededDb } from "./seed.js";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function row<T extends { id?: string; kind?: string }>(rows: readonly T[], id: string, kind: string): T | undefined {
  return rows.find((r) => r.id === id && r.kind === kind);
}

describe("percentile calculator (nearest rank)", () => {
  it("returns the smallest sample covering p percent", () => {
    // #given
    const samples = [15, 20, 35, 40, 50];

    // #when
    const result = [percentile(samples, 5), percentile(samples, 30), percentile(samples, 40), percentile(samples, 50), percentile(samples, 100)];

    // #then
    expect(result).toEqual([15, 20, 20, 35, 50]);
  });

  it("returns nulls and N = 0 for no samples instead of inventing a value", () => {
    expect(summarize([])).toEqual({ n: 0, p50: null, p95: null, p99: null, max: null });
  });

  it("does not depend on input order", () => {
    expect(summarize([9, 1, 5, 3, 7])).toEqual(summarize([1, 3, 5, 7, 9]));
  });
});

describe("evidence builder on an empty database", () => {
  it("says no runs recorded yet and reports no numbers", () => {
    // #given
    const db = emptyDb();

    // #when
    const e = buildEvidence(db, { runs: "all", now: 1_700_000_000_000 });

    // #then
    expect({
      empty: e.empty,
      message: e.emptyMessage,
      totals: e.totals,
      p50s: e.hopLatency.rows.map((r) => r.p50),
      legacy: e.legacyModel.rows.length,
      commit: e.commit,
    }).toEqual({
      empty: true,
      message: "No runs recorded yet.",
      totals: { runs: 0, playsForwarded: 0, heartbeatsForwarded: 0, bets: 0 },
      p50s: Array(10).fill(null),
      legacy: 0,
      commit: "not recorded",
    });
  });

  it("writes honest empty files: markdown says no runs, CSVs carry headers only", () => {
    // #given
    const db = emptyDb();
    const root = tempDir("whistle-evidence-");
    const e = buildEvidence(db, { runs: "all", now: 1_700_000_000_000 });

    // #when
    writeArtifacts(db, e, artifactPaths(root), { runs: "all", deployments: null });

    // #then
    const md = readFileSync(join(root, "docs/EVIDENCE.md"), "utf8");
    const csvLines = readdirSync(join(root, "docs/evidence"))
      .filter((f) => f !== "summary.csv")
      .map((f) => readFileSync(join(root, "docs/evidence", f), "utf8").trim().split("\n").length);
    const summaryRows = readFileSync(join(root, "docs/evidence/summary.csv"), "utf8").trim().split("\n").slice(1);
    const json = JSON.parse(readFileSync(join(root, "apps/web/public/evidence.json"), "utf8")) as EvidenceJson;
    expect({
      noRuns: (md.match(/No runs recorded yet\./g) ?? []).length >= 7,
      noMs: /\d ms/.test(md.replace(/W = .*$/gm, "")),
      csvLines: [...new Set(csvLines)],
      jsonEmpty: json.empty,
      emDash: md.includes("\u2014"),
    }).toEqual({ noRuns: true, noMs: false, csvLines: [1], jsonEmpty: true, emDash: false });
  });
});

describe("evidence builder on a seeded database", () => {
  const e = buildEvidence(seededDb(), { runs: "all", deployments: seedDeployments(), now: 2_000_000 });

  it("computes hop latency per hop with nearest-rank percentiles and missing counts", () => {
    expect([
      row(e.hopLatency.rows, "feed_to_reactive", "tick"),
      row(e.hopLatency.rows, "feed_to_relay_base", "tick"),
      row(e.hopLatency.rows, "reactive_to_relay_base", "tick"),
      row(e.hopLatency.rows, "feed_to_relay_unichain", "tick"),
      row(e.hopLatency.rows, "feed_to_reactive", "play"),
    ]).toMatchObject([
      { n: 10, p50: 1_040, p95: 1_090, p99: 1_090, max: 1_090, missing: 0 },
      { n: 10, p50: 2_400, p95: 2_900, p99: 2_900, max: 2_900, missing: 0 },
      { n: 10, p50: 1_360, max: 1_810 },
      { n: 9, p50: 2_500, missing: 1 },
      { n: 2, p50: 900, missing: 0 },
    ]);
  });

  it("states timestamp precision and bias next to every hop that touches a whole-second chain", () => {
    const precision = (id: string) => row(e.hopLatency.rows, id, "tick")?.precision ?? "";
    const md = evidenceMarkdown(e);
    expect({
      sToMs: precision("feed_to_relay_base"),
      sToS: precision("feed_to_reactive"),
      stopUnichain: e.betStop.rows.find((r) => r.chainId === 1301)?.precision,
      stopBase: e.betStop.rows.find((r) => r.chainId === 84532)?.precision,
      column: md.includes("| missing | Precision |"),
      note: md.includes("never refined to ms"),
    }).toEqual({
      sToMs: "1 s: start is a whole-second block time, so values read 0 to 1 s high",
      sToS: "1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias",
      stopUnichain: "1 s: end is a whole-second block time, so values read 0 to 1 s low",
      stopBase: "1 ms",
      column: true,
      note: true,
    });
  });

  it("measures bet stop from the true event to the closing Play on each relay", () => {
    expect(e.betStop.rows.map((r) => [r.chainId, r.n, r.p50])).toEqual([
      [84532, 1, 3_300],
      [1301, 1, 3_500],
    ]);
  });

  it("measures the honest bettor wait and counts voids by reason", () => {
    expect(e.honestWait.rows[0]).toMatchObject({ chainId: 84532, bets: 5, n: 4, p50: 4_500, p95: 5_500, voided: { PLAY_CHANGED: 1 } });
  });

  it("scores snipes per market with bot and house PnL from settled bets", () => {
    const byMarket = Object.fromEntries(e.snipes.rows.map((r) => [r.market, [r.attempted, r.rejected, r.voided, r.matched, r.botPnl, r.housePnl]]));
    expect(byMarket).toEqual({
      whistle_book_base: [1, 0, 1, 0, "0", "0"],
      whistle_book_unichain: [1, 0, 1, 0, "0", "0"],
      whistle_exchange_base: [1, 1, 0, 0, "0", "0"],
      control_book_base: [1, 0, 0, 1, "3000000", "-3000000"],
      control_book_unichain: [1, 0, 0, 1, "-2000000", "2000000"],
    });
  });

  it("models the legacy loop from measured p50 and labels it modelled, not measured", () => {
    expect(e.legacyModel.rows[0]).toMatchObject({
      label: "modelled, not measured",
      loopMeasuredMs: 2_400,
      loopLegacyMs: 5_400,
      honestWaitMeasuredMs: 4_500,
      honestWaitLegacyMs: 7_500,
      betStopLegacyMs: 6_300,
    });
  });

  it("states run conditions: N, date range, chains, commit and W, S, L, tick interval", () => {
    expect({ c: e.conditions, totals: e.totals }).toEqual({
      c: {
        runIds: ["run-1", "run-2"],
        dateRange: { fromMs: 1_000_000, toMs: 1_009_000 },
        chains: ["Reactive Lasna", "Base Sepolia", "Unichain Sepolia"],
        commit: "abc123def456",
        params: { betDelayMs: [3_000], skewMs: [500], feedLagMs: [1_500], tickIntervalMs: [1_000] },
      },
      totals: { runs: 2, playsForwarded: 2, heartbeatsForwarded: 10, bets: 9 },
    });
  });

  it("lists misses with their cause", () => {
    expect(e.misses.rows.map((m) => [m.kind, m.chainId, m.cause.startsWith("No mirrored event")])).toEqual([["MISSING_CALLBACK", 1301, true]]);
  });

  it("writes every table with its conditions line into EVIDENCE.md", () => {
    const md = evidenceMarkdown(e);
    expect({
      captions: (md.match(/_N = .* · contracts at abc123def456 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_/g) ?? []).length,
      legacy: md.includes("honest bettor waits 7.5 s instead of 4.5 s"),
      emDash: md.includes("\u2014"),
    }).toEqual({ captions: 7, legacy: true, emDash: false });
  });

  it("restricts every table to the selected runs", () => {
    const only2 = buildEvidence(seededDb(), { runs: ["run-2"], now: 2_000_000 });
    expect([only2.totals, only2.hopLatency.n, only2.snipes.n]).toEqual([{ runs: 1, playsForwarded: 0, heartbeatsForwarded: 0, bets: 0 }, 0, 0]);
  });
});

describe("fail-closed tests", () => {
  it("computes matches, refunds and recovery for a logged outage window", () => {
    // #given
    const path = join(tempDir("whistle-outage-"), "outages.json");
    startOutage(path, "publisher_stopped", null, null, 1_000_100);
    endOutage(path, 1_002_500);
    const db = seededDb();

    // #when
    const e = buildEvidence(db, { runs: "all", outages: readOutages(path), now: 2_000_000 });

    // #then
    expect(e.failClosed.rows[0]).toMatchObject({
      kind: "publisher_stopped",
      fromMs: 1_000_100,
      toMs: 1_002_500,
      queuedDuringOutage: 3,
      matchedDuringOutage: 0,
      recoveryMs: 600,
    });
  });

  it("refuses to start a second outage while one is open", () => {
    const path = join(tempDir("whistle-outage-"), "outages.json");
    startOutage(path, "rc_debt", null, null, 1);
    expect(() => startOutage(path, "relay_debt", 84532, null, 2)).toThrow(/still open/);
  });
});
