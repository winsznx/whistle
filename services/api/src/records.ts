import { z } from "zod";
import { isChainId } from "@whistle/evidence";
import {
  OUTCOMES,
  betItemSchema,
  guidedRunSchema,
  guidedStepSchema,
  runDetailSchema,
  runSchema,
  sseOfferSchema,
  txUrl,
  type BetItem,
  type BetsResponse,
  type GuidedRun,
  type GuidedStep,
  type Run,
  type RunDetail,
  type SseOffer,
  type TransactionItem,
  type TransactionsResponse,
} from "@whistle/shared";
import type { BetRow, Db, GuidedRunRow, GuidedStepRow, OfferRow, RunRow } from "@whistle/shared/db";
import { badRequest } from "./errors.js";

export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function decodeCursor<T>(cursor: string | undefined, schema: z.ZodType<T>): T | null {
  if (!cursor) return null;
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw badRequest("invalid cursor");
  }
}

export function toRun(row: RunRow): Run | null {
  const parsed = runSchema.safeParse({
    id: row.id,
    mode: row.mode,
    startedMs: row.started_ms,
    endedMs: row.ended_ms,
    feedLagMs: row.feed_lag_ms,
    tickIntervalMs: row.tick_interval_ms,
    betDelayMs: row.bet_delay_ms,
    skewMs: row.skew_ms,
    gitCommit: row.git_commit,
    notes: row.notes,
  });
  return parsed.success ? parsed.data : null;
}

export function listRuns(db: Db): Run[] {
  const rows = db.prepare("SELECT * FROM runs ORDER BY started_ms DESC LIMIT 200").all() as RunRow[];
  return rows.map(toRun).filter((r): r is Run => r !== null);
}

export function runDetail(db: Db, id: string): RunDetail | null {
  const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | undefined;
  const run = row ? toRun(row) : null;
  if (!run) return null;
  const n = (sql: string, ...params: unknown[]): number => {
    const v = db.prepare(sql).pluck().get(...params);
    return typeof v === "number" ? v : 0;
  };
  const matchSet = "(SELECT id FROM matches WHERE run_id = ? UNION SELECT match_id FROM plays WHERE run_id = ?)";
  return runDetailSchema.parse({
    ...run,
    summary: {
      matches: n(`SELECT COUNT(*) FROM ${matchSet}`, id, id),
      plays: n("SELECT COUNT(*) FROM plays WHERE run_id = ?", id),
      ticks: n("SELECT COUNT(*) FROM ticks WHERE run_id = ?", id),
      bets: n(`SELECT COUNT(*) FROM bets WHERE match_id IN ${matchSet}`, id, id),
      snipes: n("SELECT COUNT(*) FROM snipes WHERE run_id = ?", id),
    },
  });
}

export function toBetItem(row: BetRow): BetItem | null {
  const parsed = betItemSchema.safeParse({
    chainId: row.chain_id,
    market: row.market,
    betId: row.bet_id,
    kind: row.kind,
    isControl: row.is_control === 1,
    bettor: row.bettor,
    botTag: row.bot_tag,
    matchId: row.match_id,
    outcome: OUTCOMES[row.outcome],
    stake: row.stake === null || row.stake === undefined ? null : String(row.stake),
    odds: row.odds,
    seq: row.seq,
    state: row.state,
    voidReason: row.void_reason,
    queuedMs: row.queued_ms,
    dueMs: row.due_ms,
    matchedMs: row.matched_ms,
    settledMs: row.settled_ms,
    payout: row.payout === null ? null : String(row.payout),
    queueTx: row.queue_tx,
    finalTx: row.final_tx,
  });
  return parsed.success ? parsed.data : null;
}

export function toSseOffer(row: OfferRow): SseOffer | null {
  const parsed = sseOfferSchema.safeParse({
    chainId: row.chain_id,
    offerId: row.offer_id,
    maker: row.maker,
    botTag: row.bot_tag,
    matchId: row.match_id,
    outcome: OUTCOMES[row.outcome],
    side: row.side,
    odds: row.odds,
    size: row.size === null || row.size === undefined ? null : String(row.size),
    persistence: row.persistence,
    state: row.state,
    lapsedSeq: row.lapsed_seq,
    postTx: row.post_tx,
  });
  return parsed.success ? parsed.data : null;
}

export const betsQuerySchema = z.object({
  address: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, "address")
    .optional(),
  chain: z.coerce.number().int().refine((n) => n === 1301 || n === 84532, "chain must be 1301 or 84532").optional(),
  state: z.enum(["QUEUED", "MATCHED", "VOIDED", "WON", "LOST", "CLAIMED"]).optional(),
  match: z.coerce.number().int().optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const betCursorSchema = z.object({ q: z.number(), c: z.number(), m: z.string(), b: z.number() });

/** Bets indexed from on-chain events by the recorder, newest first. */
export function listBets(db: Db, query: z.infer<typeof betsQuerySchema>): BetsResponse {
  const where = ["match_id IS NOT NULL", "outcome IS NOT NULL", "odds IS NOT NULL", "seq IS NOT NULL"];
  const params: unknown[] = [];
  if (query.address) {
    where.push("lower(bettor) = lower(?)");
    params.push(query.address);
  }
  if (query.chain !== undefined) {
    where.push("chain_id = ?");
    params.push(query.chain);
  }
  if (query.state) {
    where.push("state = ?");
    params.push(query.state);
  }
  if (query.match !== undefined) {
    where.push("match_id = ?");
    params.push(query.match);
  }
  const cursor = decodeCursor(query.cursor, betCursorSchema);
  if (cursor) {
    where.push("(COALESCE(queued_ms, 0), chain_id, market, bet_id) < (?, ?, ?, ?)");
    params.push(cursor.q, cursor.c, cursor.m, cursor.b);
  }
  const rows = db
    .prepare(
      `SELECT * FROM bets WHERE ${where.join(" AND ")}
       ORDER BY COALESCE(queued_ms, 0) DESC, chain_id DESC, market DESC, bet_id DESC LIMIT ?`,
    )
    .all(...params, query.limit + 1) as BetRow[];
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(toBetItem).filter((b): b is BetItem => b !== null),
    next:
      rows.length > query.limit && last
        ? encodeCursor({ q: last.queued_ms ?? 0, c: last.chain_id, m: last.market, b: last.bet_id })
        : null,
  };
}

export const transactionsQuerySchema = z.object({
  kind: z
    .string()
    .regex(/^[a-z_]+$/, "kind")
    .max(40)
    .optional(),
  chain: z.coerce.number().int().refine(isChainId, "unknown chain").optional(),
  origin: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "tx hash")
    .optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const txCursorSchema = z.object({ ms: z.number(), tx: z.string() });

/** Every source of transactions, as `kind, chain_id, tx, block_ms, origin_tx` rows. */
const TX_SOURCES: readonly string[] = [
  `SELECT CASE WHEN hop = 'feed' THEN 'feed_' || kind ELSE hop || '_' || kind END AS kind, chain_id, tx, block_ms, origin_tx FROM hops`,
  `SELECT CASE WHEN is_control = 1 THEN 'control_bet_queued' WHEN kind = 'exchange_take' THEN 'take_queued' ELSE 'bet_queued' END AS kind,
    chain_id, queue_tx AS tx, queued_ms AS block_ms, NULL AS origin_tx FROM bets WHERE queue_tx IS NOT NULL`,
  `SELECT CASE WHEN kind = 'exchange_take' THEN 'take_' ELSE 'bet_' END || lower(state) AS kind, chain_id, final_tx AS tx,
    COALESCE(settled_ms, matched_ms, queued_ms) AS block_ms, NULL AS origin_tx FROM bets
    WHERE final_tx IS NOT NULL AND final_tx != COALESCE(queue_tx, '')`,
  `SELECT 'offer_posted' AS kind, chain_id, post_tx AS tx, NULL AS block_ms, NULL AS origin_tx FROM offers WHERE post_tx IS NOT NULL`,
  `SELECT 'guided_' || step AS kind, chain_id, tx, at_ms AS block_ms, NULL AS origin_tx FROM guided_steps
    WHERE tx IS NOT NULL AND chain_id IS NOT NULL`,
];

const TX_ORDER = "ORDER BY COALESCE(block_ms, 0) DESC, tx DESC";

interface TxRow {
  kind: string;
  chain_id: number;
  tx: string;
  block_ms: number | null;
  origin_tx: string | null;
}

/**
 * Every recorded transaction with its explorer link, newest first. `kind` matches as a prefix (`feed`, `relay_base`, `bet`).
 * Filters and the page limit are applied inside each source before the union, so a page reads at most
 * `limit + 1` rows per source; the hops source walks `idx_hops_recent` in order.
 */
export function listTransactions(db: Db, query: z.infer<typeof transactionsQuerySchema>): TransactionsResponse {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.kind) {
    where.push("kind LIKE ?");
    params.push(`${query.kind}%`);
  }
  if (query.chain !== undefined) {
    where.push("chain_id = ?");
    params.push(query.chain);
  }
  if (query.origin) {
    where.push("origin_tx = ?");
    params.push(query.origin);
  }
  const cursor = decodeCursor(query.cursor, txCursorSchema);
  if (cursor) {
    where.push("(COALESCE(block_ms, 0), tx) < (?, ?)");
    params.push(cursor.ms, cursor.tx);
  }
  const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const fetch = query.limit + 1;
  const sources = query.origin ? TX_SOURCES.slice(0, 1) : TX_SOURCES;
  const union = sources.map((source) => `SELECT * FROM (SELECT * FROM (${source}) ${filter} ${TX_ORDER} LIMIT ?)`).join(" UNION ALL ");
  const rows = db
    .prepare(`SELECT * FROM (${union}) ${TX_ORDER} LIMIT ?`)
    .all(...sources.flatMap(() => [...params, fetch]), fetch) as TxRow[];
  const page = rows.slice(0, query.limit);
  const items: TransactionItem[] = [];
  for (const r of page) {
    const chainId = r.chain_id;
    if (!isChainId(chainId) || !/^0x[0-9a-fA-F]{64}$/.test(r.tx)) continue;
    items.push({ kind: r.kind, chainId, tx: r.tx, blockMs: r.block_ms, originTx: r.origin_tx, explorerUrl: txUrl(chainId, r.tx) });
  }
  const last = page.at(-1);
  return { items, next: rows.length > query.limit && last ? encodeCursor({ ms: last.block_ms ?? 0, tx: last.tx }) : null };
}

export function toGuidedStep(row: GuidedStepRow): GuidedStep | null {
  const parsed = guidedStepSchema.safeParse({
    atMs: row.at_ms,
    step: row.step,
    chainId: row.chain_id,
    tx: row.tx,
    detail: row.detail,
  });
  return parsed.success ? parsed.data : null;
}

export function guidedRun(db: Db, row: GuidedRunRow): GuidedRun {
  const steps = db.prepare("SELECT * FROM guided_steps WHERE guided_id = ? ORDER BY id").all(row.id) as GuidedStepRow[];
  return guidedRunSchema.parse({
    id: row.id,
    matchId: row.match_id,
    status: row.status,
    startedMs: row.started_ms,
    endedMs: row.ended_ms,
    detail: row.detail,
    steps: steps.map(toGuidedStep).filter((s): s is GuidedStep => s !== null),
  });
}
