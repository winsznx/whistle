import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Database } from "better-sqlite3";
import { addressUrl, CHAIN, CHAINS, txUrl, type Deployments } from "@whistle/shared";
import { isChainId } from "./build.js";
import { toCsv, type CsvValue } from "./csv.js";
import { utc } from "./format.js";
import { evidenceMarkdown } from "./markdown.js";
import { runScope, type RunScope } from "./scope.js";
import { EMPTY_MESSAGE, type EvidenceJson } from "./types.js";

export interface ArtifactPaths {
  evidenceMd: string;
  transactionsMd: string;
  csvDir: string;
  evidenceJson: string;
}

export function artifactPaths(root: string): ArtifactPaths {
  return {
    evidenceMd: join(root, "docs/EVIDENCE.md"),
    transactionsMd: join(root, "docs/TRANSACTIONS.md"),
    csvDir: join(root, "docs/evidence"),
    evidenceJson: join(root, "apps/web/public/evidence.json"),
  };
}

function url(chainId: number, hash: string | null): string | null {
  return hash && isChainId(chainId) ? txUrl(chainId, hash) : null;
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

type Rows = ReadonlyArray<Record<string, CsvValue>>;

function all(db: Database, sql: string, params: readonly unknown[]): Rows {
  return db.prepare(sql).all(...params) as Rows;
}

function hopCsv(db: Database, scope: RunScope): string {
  const o = scope.origins("f");
  const rows = all(
    db,
    `SELECT f.origin_tx, f.kind, f.block_ms AS feed_ms,
       r.block_ms AS reactive_ms, r.tx AS reactive_tx,
       b.block_ms AS relay_base_ms, b.tx AS relay_base_tx,
       u.block_ms AS relay_unichain_ms, u.tx AS relay_unichain_tx
     FROM hops f
     LEFT JOIN hops r ON r.origin_tx = f.origin_tx AND r.hop = 'reactive'
     LEFT JOIN hops b ON b.origin_tx = f.origin_tx AND b.hop = 'relay_base'
     LEFT JOIN hops u ON u.origin_tx = f.origin_tx AND u.hop = 'relay_unichain'
     WHERE f.hop = 'feed' AND ${o.sql} ORDER BY f.block_ms`,
    o.params,
  );
  const delta = (a: CsvValue, b: CsvValue): CsvValue => (typeof a === "number" && typeof b === "number" ? a - b : null);
  return toCsv(
    ["origin_tx", "kind", "feed_block_ms", "reactive_block_ms", "relay_base_block_ms", "relay_unichain_block_ms", "feed_to_reactive_ms", "feed_to_relay_base_ms", "feed_to_relay_unichain_ms", "reactive_tx", "relay_base_tx", "relay_unichain_tx"],
    rows.map((r) => [
      r.origin_tx,
      r.kind,
      r.feed_ms,
      r.reactive_ms,
      r.relay_base_ms,
      r.relay_unichain_ms,
      delta(r.reactive_ms, r.feed_ms),
      delta(r.relay_base_ms, r.feed_ms),
      delta(r.relay_unichain_ms, r.feed_ms),
      r.reactive_tx,
      r.relay_base_tx,
      r.relay_unichain_tx,
    ]),
  );
}

function betStopCsv(db: Database, scope: RunScope): string {
  const p = scope.plays("p");
  const rows = all(
    db,
    `SELECT p.run_id, p.match_id, p.seq, p.kind, p.true_ms, p.feed_block_ms, p.feed_tx,
       b.block_ms AS base_ms, u.block_ms AS unichain_ms
     FROM plays p
     LEFT JOIN hops b ON b.origin_tx = p.feed_tx AND b.hop = 'relay_base'
     LEFT JOIN hops u ON u.origin_tx = p.feed_tx AND u.hop = 'relay_unichain'
     WHERE p.open = 0 AND p.kind != 'LISTED' AND p.true_ms IS NOT NULL AND ${p.sql} ORDER BY p.true_ms`,
    p.params,
  );
  const delta = (a: CsvValue, b: CsvValue): CsvValue => (typeof a === "number" && typeof b === "number" ? a - b : null);
  return toCsv(
    ["run_id", "match_id", "seq", "kind", "true_ms", "feed_block_ms", "feed_lag_ms", "base_closed_ms", "unichain_closed_ms", "bet_stop_base_ms", "bet_stop_unichain_ms", "feed_tx"],
    rows.map((r) => [r.run_id, r.match_id, r.seq, r.kind, r.true_ms, r.feed_block_ms, delta(r.feed_block_ms, r.true_ms), r.base_ms, r.unichain_ms, delta(r.base_ms, r.true_ms), delta(r.unichain_ms, r.true_ms), r.feed_tx]),
  );
}

function betsCsv(db: Database, scope: RunScope): string {
  const b = scope.bets("b");
  const rows = all(db, `SELECT * FROM bets b WHERE ${b.sql} ORDER BY b.queued_ms`, b.params);
  const header = ["chain_id", "market", "bet_id", "kind", "is_control", "bettor", "bot_tag", "match_id", "outcome", "stake", "odds", "seq", "queued_ms", "due_ms", "state", "void_reason", "matched_ms", "clearing_tick_ms", "settled_ms", "payout", "wait_ms", "queue_tx", "final_tx"];
  return toCsv(
    header,
    rows.map((r) =>
      header.map((h) =>
        h === "wait_ms" ? (typeof r.matched_ms === "number" && typeof r.queued_ms === "number" ? r.matched_ms - r.queued_ms : null) : r[h],
      ),
    ),
  );
}

function snipesCsv(db: Database, scope: RunScope): string {
  const s = scope.snipes("s");
  const rows = all(
    db,
    `SELECT s.id, s.run_id, s.match_id, s.play_seq, s.true_ms, s.sent_ms, s.chain_id, s.market, s.is_control, s.bet_id,
       b.kind, b.state, b.void_reason, b.stake, b.odds, b.payout, b.queue_tx, b.final_tx
     FROM snipes s LEFT JOIN bets b ON b.chain_id = s.chain_id AND b.market = lower(s.market) AND b.bet_id = s.bet_id
     WHERE ${s.sql} ORDER BY s.id`,
    s.params,
  );
  const header = ["id", "run_id", "match_id", "play_seq", "true_ms", "sent_ms", "chain_id", "market", "is_control", "bet_id", "kind", "state", "void_reason", "stake", "odds", "payout", "queue_tx", "final_tx"];
  return toCsv(header, rows.map((r) => header.map((h) => r[h])));
}

function missesCsv(e: EvidenceJson): string {
  return toCsv(
    ["kind", "chain_id", "at_ms", "origin_tx", "tx", "tx_url", "cause"],
    e.misses.rows.map((m) => [m.kind, m.chainId, m.atMs, m.originTx, m.tx, m.txUrl ?? m.originUrl, m.cause]),
  );
}

function failClosedCsv(e: EvidenceJson): string {
  return toCsv(
    ["id", "kind", "label", "chain_id", "from_ms", "to_ms", "queued_during", "matched_during", "timeout_refunds", "recovery_ms"],
    e.failClosed.rows.map((r) => [r.id, r.kind, r.label, r.chainId, r.fromMs, r.toMs, r.queuedDuringOutage, r.matchedDuringOutage, r.refundsAfterTimeout, r.recoveryMs]),
  );
}

function summaryCsv(e: EvidenceJson): string {
  const rows: CsvValue[][] = [];
  for (const r of e.hopLatency.rows) rows.push(["hop_latency", r.id, r.kind, r.n, r.p50, r.p95, r.p99, r.max, r.missing]);
  for (const r of e.betStop.rows) rows.push(["bet_stop", String(r.chainId), "play", r.n, r.p50, r.p95, r.p99, r.max, null]);
  for (const r of e.honestWait.rows) rows.push(["honest_wait", r.chainId === null ? "all" : String(r.chainId), "bet", r.n, r.p50, r.p95, r.p99, r.max, null]);
  return toCsv(["table", "row", "kind", "n", "p50_ms", "p95_ms", "p99_ms", "max_ms", "missing"], rows);
}

interface TxRow {
  kind: string;
  chain_id: number;
  tx: string;
  block_ms: number | null;
  origin_tx: string | null;
}

/** Every transaction the evidence rests on: feed, reactive, callbacks, bets and offers. */
export function transactionRows(db: Database, scope: RunScope): TxRow[] {
  const o = scope.origins("h");
  const b = scope.bets("b");
  return db
    .prepare(
      `SELECT CASE WHEN h.hop = 'feed' THEN 'feed_' || h.kind ELSE h.hop || '_' || h.kind END AS kind, h.chain_id, h.tx, h.block_ms, h.origin_tx
         FROM hops h WHERE ${o.sql}
       UNION ALL SELECT 'bet_queued', b.chain_id, b.queue_tx, b.queued_ms, NULL FROM bets b WHERE b.queue_tx IS NOT NULL AND ${b.sql}
       UNION ALL SELECT 'bet_' || lower(b.state), b.chain_id, b.final_tx, COALESCE(b.settled_ms, b.matched_ms), NULL FROM bets b
         WHERE b.final_tx IS NOT NULL AND b.final_tx != b.queue_tx AND ${b.sql}
       UNION ALL SELECT 'offer_posted', f.chain_id, f.post_tx, NULL, NULL FROM offers f WHERE f.post_tx IS NOT NULL
       ORDER BY 4`,
    )
    .all(...o.params, ...b.params, ...b.params) as TxRow[];
}

function transactionsCsv(rows: readonly TxRow[]): string {
  return toCsv(
    ["kind", "chain_id", "tx", "block_ms", "origin_tx", "explorer_url"],
    rows.map((r) => [r.kind, r.chain_id, r.tx, r.block_ms, r.origin_tx, url(r.chain_id, r.tx)]),
  );
}

function md(label: string, chainId: number, hash: CsvValue): string {
  if (typeof hash !== "string") return "n/a";
  const u = url(chainId, hash);
  return u ? `[${label}](${u})` : "n/a";
}

function transactionsMarkdown(db: Database, scope: RunScope, e: EvidenceJson, deployments: Deployments | null, txCount: number): string {
  const out = ["# Transactions", "", `Generated ${utc(e.generatedMs)} with the evidence tables. All networks are testnets.`, ""];
  out.push("## Contracts", "");
  if (deployments) {
    const contractRows: string[] = [];
    const add = (chainId: number, name: string, address: string | undefined): void => {
      if (address && isChainId(chainId)) contractRows.push(`| ${CHAINS[chainId].name} | ${name} | [${address}](${addressUrl(chainId, address)}) |`);
    };
    const uni = deployments.chains["1301"];
    const base = deployments.chains["84532"];
    add(CHAIN.unichainSepolia, "WhistleFeed", uni.feed);
    add(CHAIN.lasna, "WhistleReactive", deployments.chains["5318007"].reactive);
    for (const [chainId, d] of [[CHAIN.baseSepolia, base], [CHAIN.unichainSepolia, uni]] as const) {
      add(chainId, "WhistleRelay", d.relay);
      add(chainId, "Clock", d.clock);
      add(chainId, "WhistleBook", d.book);
      add(chainId, "LiquidityVault", d.vault);
      add(chainId, "WhistleExchange", d.exchange);
      add(chainId, "Control book (no bet delay)", d.controlBook);
      add(chainId, "Control vault", d.controlVault);
    }
    if (contractRows.length === 0) out.push("No contracts deployed yet.");
    else out.push("| Chain | Contract | Address |", "|---|---|---|", ...contractRows);
  } else {
    out.push("No deployments manifest found.");
  }
  out.push("");
  if (e.empty) {
    out.push(EMPTY_MESSAGE, "");
    return out.join("\n");
  }
  const p = scope.plays("p");
  const plays = all(
    db,
    `SELECT p.match_id, p.seq, p.kind, p.feed_tx, r.tx AS reactive_tx, b.tx AS base_tx, u.tx AS uni_tx
     FROM plays p
     LEFT JOIN hops r ON r.origin_tx = p.feed_tx AND r.hop = 'reactive'
     LEFT JOIN hops b ON b.origin_tx = p.feed_tx AND b.hop = 'relay_base'
     LEFT JOIN hops u ON u.origin_tx = p.feed_tx AND u.hop = 'relay_unichain'
     WHERE p.feed_tx IS NOT NULL AND ${p.sql} ORDER BY p.match_id, p.seq`,
    p.params,
  );
  out.push(`## Plays (${plays.length})`, "", "| Match | Seq | Play | Feed | Reactive | Base relay | Unichain relay |", "|---|---|---|---|---|---|---|");
  for (const r of plays) {
    out.push(
      `| ${r.match_id} | ${r.seq} | ${r.kind} | ${md("feed", CHAIN.unichainSepolia, r.feed_tx)} | ${md("react", CHAIN.lasna, r.reactive_tx)} | ${md("callback", CHAIN.baseSepolia, r.base_tx)} | ${md("callback", CHAIN.unichainSepolia, r.uni_tx)} |`,
    );
  }
  out.push("");
  const b = scope.bets("b");
  const bets = all(
    db,
    `SELECT b.chain_id, b.kind, b.is_control, b.bet_id, b.bot_tag, b.state, b.void_reason, b.queue_tx, b.final_tx FROM bets b WHERE ${b.sql} ORDER BY b.queued_ms`,
    b.params,
  );
  out.push(`## Bets and takes (${bets.length})`, "", "| Chain | Market | Id | Bettor | State | Queue | Final |", "|---|---|---|---|---|---|---|");
  for (const r of bets) {
    const chainId = Number(r.chain_id);
    const market = r.kind === "exchange_take" ? "Exchange take" : Number(r.is_control) === 1 ? "Control book" : "Whistle book";
    const state = r.void_reason ? `${r.state} (${r.void_reason})` : String(r.state);
    out.push(
      `| ${isChainId(chainId) ? CHAINS[chainId].name : chainId} | ${market} | ${r.bet_id} | ${r.bot_tag ? `bot: ${r.bot_tag}` : "user"} | ${state} | ${md("tx", chainId, r.queue_tx)} | ${md("tx", chainId, r.final_tx)} |`,
    );
  }
  out.push("", `## Heartbeats and every other transaction`, "", `${txCount.toLocaleString("en-US")} transactions in total, each with its explorer link, are in \`docs/evidence/transactions.csv\`.`, "");
  return out.join("\n");
}

export interface WriteOptions {
  runs: "all" | readonly string[];
  deployments: Deployments | null;
}

/** Writes EVIDENCE.md, TRANSACTIONS.md, the CSVs and the web app's evidence.json. Returns the paths written. */
export function writeArtifacts(db: Database, evidence: EvidenceJson, paths: ArtifactPaths, opts: WriteOptions): string[] {
  const scope = runScope(opts.runs);
  const txs = transactionRows(db, scope);
  const files: Array<[string, string]> = [
    [paths.evidenceMd, evidenceMarkdown(evidence)],
    [paths.transactionsMd, transactionsMarkdown(db, scope, evidence, opts.deployments, txs.length)],
    [paths.evidenceJson, `${JSON.stringify(evidence, null, 2)}\n`],
    [join(paths.csvDir, "summary.csv"), summaryCsv(evidence)],
    [join(paths.csvDir, "hop_latency.csv"), hopCsv(db, scope)],
    [join(paths.csvDir, "bet_stop.csv"), betStopCsv(db, scope)],
    [join(paths.csvDir, "bets.csv"), betsCsv(db, scope)],
    [join(paths.csvDir, "snipes.csv"), snipesCsv(db, scope)],
    [join(paths.csvDir, "fail_closed.csv"), failClosedCsv(evidence)],
    [join(paths.csvDir, "misses.csv"), missesCsv(evidence)],
    [join(paths.csvDir, "transactions.csv"), transactionsCsv(txs)],
  ];
  for (const [path, content] of files) write(path, content);
  return files.map(([path]) => path);
}
