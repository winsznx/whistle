import type { Database } from "better-sqlite3";
import { CHAIN, CHAINS, summarize, txUrl, type ChainId, type Deployments } from "@whistle/shared";
import { runScope, type RunScope } from "./scope.js";
import {
  EMPTY_MESSAGE,
  LEGACY_LABEL,
  type BetStopRow,
  type Conditions,
  type EvidenceJson,
  type FailClosedRow,
  type HonestWaitRow,
  type LatencyRow,
  type LegacyModel,
  type MissEntry,
  type Outage,
  type SnipeMarketId,
  type SnipeRow,
} from "./types.js";

export interface BuildOptions {
  /** `"all"` or explicit run ids. */
  runs: "all" | readonly string[];
  deployments?: Deployments | null;
  commit?: string | null;
  outages?: readonly Outage[];
  now?: number;
}

const CHAIN_NAMES = [CHAINS[CHAIN.lasna].name, CHAINS[CHAIN.baseSepolia].name, CHAINS[CHAIN.unichainSepolia].name];
const LEGACY_REACTIVE_BLOCK_MS = 7_000;
const SETTLED = ["WON", "LOST", "CLAIMED"];
const MATCHED_STATES = ["MATCHED", "WON", "LOST", "CLAIMED"];
const MISS_WINDOW_S = 30;

export function isChainId(chainId: number): chainId is ChainId {
  return chainId === CHAIN.lasna || chainId === CHAIN.baseSepolia || chainId === CHAIN.unichainSepolia;
}

function chainName(chainId: number): string {
  return isChainId(chainId) ? CHAINS[chainId].name : `chain ${chainId}`;
}

function link(chainId: number, hash: string | null): string | null {
  if (!hash || !isChainId(chainId)) return null;
  return txUrl(chainId, hash);
}

function numbers(db: Database, sql: string, params: readonly unknown[]): number[] {
  return db
    .prepare(sql)
    .pluck()
    .all(...params)
    .filter((v): v is number => typeof v === "number");
}

function count(db: Database, sql: string, params: readonly unknown[]): number {
  const v = db.prepare(sql).pluck().get(...params);
  return typeof v === "number" ? v : 0;
}

function distinctInts(db: Database, column: string, scope: RunScope): number[] {
  return numbers(
    db,
    `SELECT DISTINCT ${column} FROM runs WHERE ${column} IS NOT NULL AND ${scope.runs.sql} ORDER BY ${column}`,
    scope.runs.params,
  );
}

function conditionsOf(db: Database, scope: RunScope, opts: BuildOptions): Conditions {
  const runIds = db
    .prepare(`SELECT id FROM runs WHERE ${scope.runs.sql} ORDER BY started_ms`)
    .pluck()
    .all(...scope.runs.params)
    .filter((v): v is string => typeof v === "string");
  const range = db
    .prepare(
      `SELECT MIN(f.block_ms) AS fromMs, MAX(f.block_ms) AS toMs FROM hops f WHERE f.hop = 'feed' AND ${scope.origins("f").sql}`,
    )
    .get(...scope.origins("f").params) as { fromMs: number | null; toMs: number | null };
  const feedLag = numbers(
    db,
    `SELECT DISTINCT feed_lag_ms FROM runs WHERE feed_lag_ms IS NOT NULL AND ${scope.runs.sql}
     UNION SELECT DISTINCT feed_lag_ms FROM matches WHERE feed_lag_ms IS NOT NULL AND ${scope.matches.sql} ORDER BY 1`,
    [...scope.runs.params, ...scope.matches.params],
  );
  const runCommits = db
    .prepare(`SELECT DISTINCT git_commit FROM runs WHERE git_commit IS NOT NULL AND git_commit != '' AND ${scope.runs.sql}`)
    .pluck()
    .all(...scope.runs.params)
    .filter((v): v is string => typeof v === "string");
  const commit = opts.deployments?.commit || opts.commit || runCommits.join(", ") || "not recorded";
  return {
    runIds,
    dateRange: range.fromMs !== null && range.toMs !== null ? { fromMs: range.fromMs, toMs: range.toMs } : null,
    chains: CHAIN_NAMES,
    commit,
    params: {
      betDelayMs: distinctInts(db, "bet_delay_ms", scope),
      skewMs: distinctInts(db, "skew_ms", scope),
      feedLagMs: feedLag,
      tickIntervalMs: distinctInts(db, "tick_interval_ms", scope),
    },
  };
}

interface HopPair {
  id: string;
  label: string;
  from: "feed" | "reactive";
  to: "reactive" | "relay_base" | "relay_unichain";
  missingKinds: string[];
  missingChain: number;
}

/**
 * Block timestamps: Base Sepolia carries ms; Unichain Sepolia and Lasna carry whole seconds, recorded as second x 1000,
 * so a time there is up to 999 ms earlier than the moment it stands for. Nothing here adds ms precision to them.
 */
const MS_RESOLUTION_HOP: Record<HopPair["from"] | HopPair["to"], boolean> = {
  feed: false,
  reactive: false,
  relay_base: true,
  relay_unichain: false,
};

/** Resolution and bias of `end - start` when either end may be a whole-second block time. */
export function deltaPrecision(startMs: boolean, endMs: boolean): string {
  if (startMs && endMs) return "1 ms";
  if (!startMs && endMs) return "1 s: start is a whole-second block time, so values read 0 to 1 s high";
  if (startMs && !endMs) return "1 s: end is a whole-second block time, so values read 0 to 1 s low";
  return "1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias";
}

const HOP_PAIRS: HopPair[] = [
  {
    id: "feed_to_reactive",
    label: "Feed (Unichain Sepolia) to reactive contract (Lasna)",
    from: "feed",
    to: "reactive",
    missingKinds: ["MISSING_REACTIVE"],
    missingChain: CHAIN.lasna,
  },
  {
    id: "reactive_to_relay_base",
    label: "Reactive contract to Base Sepolia relay",
    from: "reactive",
    to: "relay_base",
    missingKinds: ["MISSING_CALLBACK", "CALLBACK_FAILURE"],
    missingChain: CHAIN.baseSepolia,
  },
  {
    id: "reactive_to_relay_unichain",
    label: "Reactive contract to Unichain Sepolia relay",
    from: "reactive",
    to: "relay_unichain",
    missingKinds: ["MISSING_CALLBACK", "CALLBACK_FAILURE"],
    missingChain: CHAIN.unichainSepolia,
  },
  {
    id: "feed_to_relay_base",
    label: "Feed to Base Sepolia relay (full loop)",
    from: "feed",
    to: "relay_base",
    missingKinds: ["MISSING_CALLBACK", "CALLBACK_FAILURE"],
    missingChain: CHAIN.baseSepolia,
  },
  {
    id: "feed_to_relay_unichain",
    label: "Feed to Unichain Sepolia relay (full loop)",
    from: "feed",
    to: "relay_unichain",
    missingKinds: ["MISSING_CALLBACK", "CALLBACK_FAILURE"],
    missingChain: CHAIN.unichainSepolia,
  },
];

/** Raw per-hop deltas in ms, joined on the feed transaction hash. */
export function hopSamples(db: Database, scope: RunScope, pair: Pick<HopPair, "from" | "to">, kind: "play" | "tick"): number[] {
  const origins = scope.origins("a");
  return numbers(
    db,
    `SELECT b.block_ms - a.block_ms FROM hops a JOIN hops b ON b.origin_tx = a.origin_tx AND b.hop = ?
     WHERE a.hop = ? AND a.kind = ? AND a.block_ms IS NOT NULL AND b.block_ms IS NOT NULL AND ${origins.sql}`,
    [pair.to, pair.from, kind, ...origins.params],
  );
}

function missingCount(db: Database, scope: RunScope, pair: HopPair, kind: "play" | "tick"): number {
  const origins = scope.origins("f");
  const placeholders = pair.missingKinds.map(() => "?").join(",");
  return count(
    db,
    `SELECT COUNT(DISTINCT m.origin_tx) FROM misses m JOIN hops f ON f.origin_tx = m.origin_tx AND f.hop = 'feed'
     WHERE m.chain_id = ? AND m.kind IN (${placeholders}) AND f.kind = ? AND ${origins.sql}`,
    [pair.missingChain, ...pair.missingKinds, kind, ...origins.params],
  );
}

/** Feed transactions whose hop to `to` was reported missing or failed. */
export function hopMissing(db: Database, scope: RunScope, to: HopPair["to"], kind: "play" | "tick"): number {
  const pair = HOP_PAIRS.find((p) => p.from === "feed" && p.to === to);
  return pair ? missingCount(db, scope, pair, kind) : 0;
}

function hopLatency(db: Database, scope: RunScope): LatencyRow[] {
  const rows: LatencyRow[] = [];
  for (const kind of ["play", "tick"] as const) {
    for (const pair of HOP_PAIRS) {
      const stats = summarize(hopSamples(db, scope, pair, kind));
      rows.push({
        id: pair.id,
        label: pair.label,
        kind,
        ...stats,
        missing: missingCount(db, scope, pair, kind),
        precision: deltaPrecision(MS_RESOLUTION_HOP[pair.from], MS_RESOLUTION_HOP[pair.to]),
      });
    }
  }
  return rows;
}

const RELAY_HOP_OF: Array<{ chainId: number; hop: "relay_base" | "relay_unichain" }> = [
  { chainId: CHAIN.baseSepolia, hop: "relay_base" },
  { chainId: CHAIN.unichainSepolia, hop: "relay_unichain" },
];

/** True event time to the market closing on each chain (the relay mirroring the closing Play). */
export function betStopSamples(db: Database, scope: RunScope, hop: "relay_base" | "relay_unichain"): number[] {
  return numbers(
    db,
    `SELECT h.block_ms - p.true_ms FROM plays p JOIN hops h ON h.origin_tx = p.feed_tx AND h.hop = ?
     WHERE p.open = 0 AND p.kind != 'LISTED' AND p.true_ms IS NOT NULL AND h.block_ms IS NOT NULL AND ${scope.plays("p").sql}`,
    [hop, ...scope.plays("p").params],
  );
}

function betStop(db: Database, scope: RunScope): BetStopRow[] {
  return RELAY_HOP_OF.map(({ chainId, hop }) => ({
    chainId,
    label: `True event to bet stop on ${chainName(chainId)}`,
    ...summarize(betStopSamples(db, scope, hop)),
    precision: deltaPrecision(true, MS_RESOLUTION_HOP[hop]),
  }));
}

export function honestWaitSamples(db: Database, scope: RunScope, chainId: number | null): number[] {
  const bets = scope.bets("b");
  const chainSql = chainId === null ? "1 = 1" : "b.chain_id = ?";
  return numbers(
    db,
    `SELECT b.matched_ms - b.queued_ms FROM bets b
     WHERE b.bot_tag = 'honest' AND b.is_control = 0 AND b.matched_ms IS NOT NULL AND b.queued_ms IS NOT NULL
       AND b.state IN ('MATCHED','WON','LOST','CLAIMED') AND ${chainSql} AND ${bets.sql}`,
    [...(chainId === null ? [] : [chainId]), ...bets.params],
  );
}

function honestWait(db: Database, scope: RunScope): HonestWaitRow[] {
  const bets = scope.bets("b");
  const targets: Array<number | null> = [CHAIN.baseSepolia, CHAIN.unichainSepolia, null];
  return targets.map((chainId) => {
    const chainSql = chainId === null ? "1 = 1" : "b.chain_id = ?";
    const chainParams = chainId === null ? [] : [chainId];
    const voidedRows = db
      .prepare(
        `SELECT b.void_reason AS reason, COUNT(*) AS n FROM bets b
         WHERE b.bot_tag = 'honest' AND b.is_control = 0 AND b.state = 'VOIDED' AND ${chainSql} AND ${bets.sql}
         GROUP BY b.void_reason`,
      )
      .all(...chainParams, ...bets.params) as Array<{ reason: string | null; n: number }>;
    const voided: Record<string, number> = {};
    for (const v of voidedRows) voided[v.reason ?? "UNKNOWN"] = v.n;
    return {
      chainId,
      label: chainId === null ? "All chains" : chainName(chainId),
      bets: count(
        db,
        `SELECT COUNT(*) FROM bets b WHERE b.bot_tag = 'honest' AND b.is_control = 0 AND ${chainSql} AND ${bets.sql}`,
        [...chainParams, ...bets.params],
      ),
      pending: count(
        db,
        `SELECT COUNT(*) FROM bets b WHERE b.bot_tag = 'honest' AND b.is_control = 0 AND b.state = 'QUEUED' AND ${chainSql} AND ${bets.sql}`,
        [...chainParams, ...bets.params],
      ),
      voided,
      ...summarize(honestWaitSamples(db, scope, chainId)),
    };
  });
}

interface SnipeJoin {
  id: number;
  chain_id: number;
  market: string;
  is_control: number;
  bet_id: number | null;
  result: string | null;
  kind: string | null;
  state: string | null;
  stake: number | null;
  odds: number | null;
  payout: number | null;
  match_id: number;
  true_ms: number;
  sent_ms: number;
  queue_tx: string | null;
  final_tx: string | null;
  seq: number | null;
}

const SNIPE_LABELS: Record<SnipeMarketId, { label: string; chainId: number; isControl: boolean }> = {
  whistle_book_base: { label: "Whistle book (Base Sepolia)", chainId: CHAIN.baseSepolia, isControl: false },
  whistle_book_unichain: { label: "Whistle book (Unichain Sepolia)", chainId: CHAIN.unichainSepolia, isControl: false },
  whistle_exchange_base: { label: "Whistle exchange (Base Sepolia)", chainId: CHAIN.baseSepolia, isControl: false },
  whistle_exchange_unichain: { label: "Whistle exchange (Unichain Sepolia)", chainId: CHAIN.unichainSepolia, isControl: false },
  control_book_base: { label: "Control book, no bet delay (Base Sepolia)", chainId: CHAIN.baseSepolia, isControl: true },
  control_book_unichain: { label: "Control book, no bet delay (Unichain Sepolia)", chainId: CHAIN.unichainSepolia, isControl: true },
};

function exchangeAddresses(deployments: Deployments | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!deployments) return out;
  for (const id of ["1301", "84532"] as const) {
    const a = deployments.chains[id].exchange;
    if (a) out.add(a.toLowerCase());
  }
  return out;
}

export function snipeMarketOf(s: Pick<SnipeJoin, "chain_id" | "market" | "is_control" | "kind">, exchanges: Set<string>): SnipeMarketId {
  const suffix = s.chain_id === CHAIN.baseSepolia ? "base" : "unichain";
  if (s.is_control === 1) return `control_book_${suffix}`;
  if (s.kind === "exchange_take" || exchanges.has(s.market.toLowerCase())) return `whistle_exchange_${suffix}`;
  return `whistle_book_${suffix}`;
}

/** Bot PnL in base units for a settled bet or take; null while unsettled. */
export function snipePnl(s: Pick<SnipeJoin, "kind" | "state" | "stake" | "odds" | "payout">): bigint | null {
  if (s.state === "VOIDED") return 0n;
  if (s.stake === null || !s.state || !SETTLED.includes(s.state)) return null;
  const stake = BigInt(s.stake);
  if (s.state === "LOST") return -stake;
  if (s.kind === "exchange_take") return BigInt(s.payout ?? 0) - stake;
  if (s.odds === null) return null;
  return (stake * BigInt(s.odds - 10_000)) / 10_000n;
}

function snipeRows(db: Database, scope: RunScope): SnipeJoin[] {
  const snipes = scope.snipes("s");
  return db
    .prepare(
      `SELECT s.id, s.chain_id, s.market, s.is_control, s.bet_id, s.result, s.match_id, s.true_ms, s.sent_ms,
         b.kind, b.state, b.stake, b.odds, b.payout, b.queue_tx, b.final_tx, b.seq
       FROM snipes s LEFT JOIN bets b ON b.chain_id = s.chain_id AND b.market = lower(s.market) AND b.bet_id = s.bet_id
       WHERE ${snipes.sql} ORDER BY s.id`,
    )
    .all(...snipes.params) as SnipeJoin[];
}

function snipeTable(rows: readonly SnipeJoin[], exchanges: Set<string>): SnipeRow[] {
  const acc = new Map<SnipeMarketId, SnipeRow & { pnl: bigint }>();
  for (const id of Object.keys(SNIPE_LABELS) as SnipeMarketId[]) {
    const meta = SNIPE_LABELS[id];
    acc.set(id, {
      market: id,
      ...meta,
      attempted: 0,
      rejected: 0,
      voided: 0,
      matched: 0,
      pending: 0,
      botPnl: "0",
      housePnl: "0",
      pnl: 0n,
    });
  }
  for (const s of rows) {
    const row = acc.get(snipeMarketOf(s, exchanges));
    if (!row) continue;
    row.attempted += 1;
    if (s.bet_id === null || s.state === null) {
      row.rejected += 1;
      continue;
    }
    if (s.state === "VOIDED") row.voided += 1;
    else if (MATCHED_STATES.includes(s.state)) row.matched += 1;
    else row.pending += 1;
    const pnl = snipePnl(s);
    if (pnl !== null) row.pnl += pnl;
  }
  const out: SnipeRow[] = [];
  for (const row of acc.values()) {
    const { pnl, ...rest } = row;
    const isExchangeUnichainEmpty = rest.market === "whistle_exchange_unichain" && rest.attempted === 0;
    if (isExchangeUnichainEmpty) continue;
    out.push({ ...rest, botPnl: pnl.toString(), housePnl: (-pnl).toString() });
  }
  return out;
}

function failClosed(db: Database, outages: readonly Outage[], now: number): FailClosedRow[] {
  return outages
    .filter((o) => o.toMs !== null)
    .map((o) => {
      const toMs = o.toMs ?? now;
      const chainSql = o.chainId === null ? "1 = 1" : "chain_id = ?";
      const chainParams = o.chainId === null ? [] : [o.chainId];
      const relayHop =
        o.chainId === CHAIN.baseSepolia ? ["relay_base"] : o.chainId === CHAIN.unichainSepolia ? ["relay_unichain"] : ["relay_base", "relay_unichain"];
      const recovery = db
        .prepare(
          `SELECT MIN(block_ms) FROM hops WHERE kind = 'tick' AND hop IN (${relayHop.map(() => "?").join(",")}) AND block_ms > ?`,
        )
        .pluck()
        .get(...relayHop, toMs);
      return {
        id: o.id,
        kind: o.kind,
        label: o.label,
        chainId: o.chainId,
        fromMs: o.fromMs,
        toMs,
        queuedDuringOutage: count(
          db,
          `SELECT COUNT(*) FROM bets WHERE is_control = 0 AND queued_ms BETWEEN ? AND ? AND ${chainSql}`,
          [o.fromMs, toMs, ...chainParams],
        ),
        matchedDuringOutage: count(
          db,
          `SELECT COUNT(*) FROM bets WHERE is_control = 0 AND matched_ms BETWEEN ? AND ? AND ${chainSql}`,
          [o.fromMs, toMs, ...chainParams],
        ),
        refundsAfterTimeout: count(
          db,
          `SELECT COUNT(*) FROM bets WHERE is_control = 0 AND void_reason = 'TIMEOUT' AND queued_ms <= ? AND settled_ms >= ? AND ${chainSql}`,
          [toMs, o.fromMs, ...chainParams],
        ),
        recoveryMs: typeof recovery === "number" ? recovery - toMs : null,
      };
    });
}

function legacyModel(hops: readonly LatencyRow[], betStops: readonly BetStopRow[], waits: readonly HonestWaitRow[]): LegacyModel | null {
  const loop = hops.find((h) => h.id === "feed_to_relay_base" && h.kind === "tick")?.p50 ?? null;
  const wait = waits.find((w) => w.chainId === CHAIN.baseSepolia)?.p50 ?? null;
  const stop = betStops.find((b) => b.chainId === CHAIN.baseSepolia)?.p50 ?? null;
  if (loop === null && wait === null && stop === null) return null;
  const omni = CHAINS[CHAIN.lasna].blockTimeMs;
  const extra = (LEGACY_REACTIVE_BLOCK_MS - omni) / 2;
  const shift = (v: number | null): number | null => (v === null ? null : v + extra);
  return {
    label: LEGACY_LABEL,
    formula: `legacy = measured p50 + (B_legacy - B_omni) / 2, with B_legacy = ${LEGACY_REACTIVE_BLOCK_MS} ms and B_omni = ${omni} ms`,
    assumptions: [
      "Only the Reactive block time changes; feed inclusion, callback inclusion, W, S and the tick interval stay as measured.",
      "A feed log waits on average half a Reactive block before its react() is included.",
      "Base Sepolia figures are used as the reference chain.",
      "The measured full loop starts at a whole-second Unichain Sepolia block time and ends at a ms Base Sepolia block time, so it reads 0 to 1 s high.",
    ],
    reactiveBlockMsOmni: omni,
    reactiveBlockMsLegacy: LEGACY_REACTIVE_BLOCK_MS,
    honestWaitMeasuredMs: wait,
    honestWaitLegacyMs: shift(wait),
    betStopMeasuredMs: stop,
    betStopLegacyMs: shift(stop),
    loopMeasuredMs: loop,
    loopLegacyMs: shift(loop),
  };
}

const MISS_CAUSE: Record<string, string> = {
  MISSING_CALLBACK: `No mirrored event on the relay within ${MISS_WINDOW_S} s of the feed block.`,
  MISSING_REACTIVE: `No reactive transaction on Lasna within ${MISS_WINDOW_S} s of the feed block.`,
  LATE_CALLBACK: `Callback arrived after the ${MISS_WINDOW_S} s window.`,
  LATE_REACTIVE: `Reactive transaction arrived after the ${MISS_WINDOW_S} s window.`,
  CALLBACK_FAILURE: "The callback reverted inside the relay; the proxy emitted CallbackFailure.",
  MARKET_CALL_FAILED: "A market call inside the relay reverted and was caught (MarketCallFailed).",
  SEQ_ADOPTED_FROM_TICK: "A heartbeat carried a newer play number than the relay held, so its Play was late or lost.",
  TICK_OUT_OF_ORDER: "Informational: a heartbeat entry was not newer than the last one mirrored, so the relay skipped it (TickOutOfOrder).",
};

function missEntries(db: Database, scope: RunScope, snipes: readonly SnipeJoin[], exchanges: Set<string>, conditions: Conditions): MissEntry[] {
  const misses = scope.misses("m");
  const rows = db
    .prepare(`SELECT m.kind, m.chain_id, m.origin_tx, m.detail, m.at_ms FROM misses m WHERE ${misses.sql} ORDER BY m.at_ms, m.id`)
    .all(...misses.params) as Array<{ kind: string; chain_id: number; origin_tx: string | null; detail: string | null; at_ms: number | null }>;
  const out: MissEntry[] = rows.map((m) => ({
    kind: m.kind,
    chainId: m.chain_id,
    atMs: m.at_ms,
    originTx: m.origin_tx,
    originUrl: link(CHAIN.unichainSepolia, m.origin_tx),
    tx: null,
    txUrl: null,
    cause: [MISS_CAUSE[m.kind], m.detail].filter(Boolean).join(" "),
  }));
  const window = conditions.params.betDelayMs.length === 1 && conditions.params.skewMs.length === 1
    ? (conditions.params.betDelayMs[0] ?? 0) + (conditions.params.skewMs[0] ?? 0)
    : null;
  for (const s of snipes) {
    if (s.is_control === 1 || s.state === null || !MATCHED_STATES.includes(s.state)) continue;
    const market = SNIPE_LABELS[snipeMarketOf(s, exchanges)].label;
    const feedLag = db
      .prepare(
        `SELECT p.feed_block_ms - p.true_ms FROM plays p WHERE p.match_id = ? AND p.true_ms = ? AND p.feed_block_ms IS NOT NULL LIMIT 1`,
      )
      .pluck()
      .get(s.match_id, s.true_ms);
    const lagText = typeof feedLag === "number" ? ` The feed posted the Play ${feedLag} ms after the event` : "";
    const boundText = window === null ? "." : `; W + S = ${window} ms.`;
    out.push({
      kind: "MATCHED_SNIPE",
      chainId: s.chain_id,
      atMs: s.sent_ms,
      originTx: null,
      originUrl: null,
      tx: s.final_tx ?? s.queue_tx,
      txUrl: link(s.chain_id, s.final_tx ?? s.queue_tx),
      cause: `Courtside bot bet on ${market} ${s.sent_ms - s.true_ms} ms after the true event and it was matched.${lagText}${lagText ? boundText : ""}`,
    });
  }
  return out;
}

/** Builds every evidence table (PRD 23.4) from the database. Never invents a number: empty data gives empty tables. */
export function buildEvidence(db: Database, opts: BuildOptions): EvidenceJson {
  const now = opts.now ?? Date.now();
  const scope = runScope(opts.runs);
  const conditions = conditionsOf(db, scope, opts);
  const origins = scope.origins("h");
  const forwarded = (kind: "play" | "tick"): number =>
    count(db, `SELECT COUNT(DISTINCT h.origin_tx) FROM hops h WHERE h.hop = 'reactive' AND h.kind = ? AND ${origins.sql}`, [
      kind,
      ...origins.params,
    ]);
  const bets = scope.bets("b");
  const totals = {
    runs: conditions.runIds.length,
    playsForwarded: forwarded("play"),
    heartbeatsForwarded: forwarded("tick"),
    bets: count(db, `SELECT COUNT(*) FROM bets b WHERE ${bets.sql}`, bets.params),
  };
  const feedHops = count(db, `SELECT COUNT(*) FROM hops h WHERE h.hop = 'feed' AND ${origins.sql}`, origins.params);
  const exchanges = exchangeAddresses(opts.deployments);
  const hops = hopLatency(db, scope);
  const stops = betStop(db, scope);
  const waits = honestWait(db, scope);
  const snipeJoin = snipeRows(db, scope);
  const snipes = snipeTable(snipeJoin, exchanges);
  const fails = failClosed(db, opts.outages ?? [], now);
  const legacy = legacyModel(hops, stops, waits);
  const misses = missEntries(db, scope, snipeJoin, exchanges, conditions);
  const empty = totals.runs === 0 && feedHops === 0 && totals.bets === 0 && snipeJoin.length === 0;
  const emptyNote = empty ? EMPTY_MESSAGE : null;

  return {
    generatedMs: now,
    commit: conditions.commit,
    empty,
    emptyMessage: emptyNote,
    conditions,
    totals,
    hopLatency: {
      title: "From the feed to each market",
      n: feedHops,
      rows: hops,
      note: emptyNote,
    },
    betStop: {
      title: "Bet stop latency: true event to market closed",
      n: stops.reduce((a, r) => a + r.n, 0),
      rows: stops,
      note: emptyNote,
    },
    honestWait: {
      title: "Honest bettor wait: queued to matched",
      n: waits.find((w) => w.chainId === null)?.bets ?? 0,
      rows: waits,
      note: emptyNote,
    },
    snipes: {
      title: "Courtside bot vs Whistle and the control market",
      n: snipeJoin.length,
      rows: snipes,
      note: emptyNote ?? (snipeJoin.length === 0 ? "No courtside snipes recorded yet." : null),
    },
    failClosed: {
      title: "Fail-closed tests",
      n: fails.length,
      rows: fails,
      note: fails.length === 0 ? "No fail-closed tests recorded yet." : null,
    },
    legacyModel: {
      title: `Same loop at legacy ~7 s Reactive blocks (${LEGACY_LABEL})`,
      n: legacy ? 1 : 0,
      rows: legacy ? [legacy] : [],
      note: legacy ? null : (emptyNote ?? "Needs measured latency before it can be modelled."),
    },
    misses: {
      title: "What we got wrong",
      n: misses.length,
      rows: misses,
      note: emptyNote ?? (misses.length === 0 ? "No misses recorded in these runs." : null),
    },
  };
}
