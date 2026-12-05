import {
  MARKET_CHAINS,
  condensedReplayLabel,
  matchStatusSchema,
  playKindSchema,
  replayLabel,
  timelineEntrySchema,
  type Deployments,
  type HopTiming,
  type MarketChainId,
  type MarketContracts,
  type MatchDetail,
  type MatchStatusName,
  type MatchSummary,
  type TimelineEntry,
} from "@whistle/shared";
import type { Db, MatchRow, PlayRow } from "@whistle/shared/db";
import { playStatus } from "./play-status.js";

const LIST_LIMIT = 50;
const RECENT_FINISHED_MS = 6 * 60 * 60_000;

export interface ChainParams {
  betDelayMs: number;
  skewMs: number;
  maxWaitMs: number;
}

/** Reads the market's live parameters (betDelayMs, skewMs, maxWaitMs) from the chain. */
export interface ParamsReader {
  get(chainId: MarketChainId): Promise<ChainParams | null>;
}

/** PRD 14.5 defaults, used only when neither the chain nor the run row has the value. */
const DEFAULT_PARAMS: ChainParams = { betDelayMs: 3_000, skewMs: 500, maxWaitMs: 15_000 };

function statusFrom(db: Db, play: PlayRow | undefined, match: MatchRow): MatchStatusName {
  if (play) return playStatus(db, play);
  const parsed = matchStatusSchema.safeParse(match.status);
  return parsed.success ? parsed.data : "SCHEDULED";
}

function latestPlay(db: Db, matchId: number): PlayRow | undefined {
  return db.prepare("SELECT * FROM plays WHERE match_id = ? ORDER BY seq DESC LIMIT 1").get(matchId) as PlayRow | undefined;
}

function chainsWithBook(deployments: Deployments | null): MarketChainId[] {
  if (!deployments) return [];
  return MARKET_CHAINS.filter((id) => Boolean(deployments.chains[id === 84532 ? "84532" : "1301"].book));
}

function labelFor(match: MatchRow): string | null {
  if (match.mode === "live") return null;
  if (match.label) return match.label;
  const lag = match.feed_lag_ms ?? 1_500;
  return match.mode === "windows" ? condensedReplayLabel(lag) : replayLabel(lag);
}

export function toSummary(db: Db, match: MatchRow, deployments: Deployments | null, nextStartMs: number | null): MatchSummary {
  const play = latestPlay(db, match.id);
  const status = statusFrom(db, play, match);
  return {
    id: match.id,
    home: match.home,
    away: match.away,
    status,
    minute: play?.minute ?? 0,
    homeGoals: play?.home_goals ?? 0,
    awayGoals: play?.away_goals ?? 0,
    open: play ? play.open === 1 : false,
    isReplay: match.mode !== "live",
    isGuided: match.is_guided === 1,
    replayLabel: labelFor(match),
    nextStartMs: status === "SCHEDULED" ? nextStartMs : null,
    chains: chainsWithBook(deployments),
  };
}

const STATUS_ORDER: Record<MatchStatusName, number> = {
  LIVE: 0,
  HALF_TIME: 0,
  SCHEDULED: 1,
  NONE: 1,
  FINISHED: 2,
  ABANDONED: 2,
};

/** Live and half-time matches first, then scheduled, then matches finished in the last 6 hours. */
export function listMatches(db: Db, deployments: Deployments | null, nextStartMs: number | null, now: number): MatchSummary[] {
  const rows = db
    .prepare(
      `SELECT m.* FROM matches m
       WHERE m.home IS NOT NULL AND m.away IS NOT NULL AND (
         COALESCE(m.status, '') NOT IN ('FINISHED', 'ABANDONED')
         OR COALESCE((SELECT MAX(COALESCE(p.feed_block_ms, p.true_ms)) FROM plays p WHERE p.match_id = m.id), m.kickoff_ms, 0) >= ?)
       ORDER BY m.id DESC LIMIT 200`,
    )
    .all(now - RECENT_FINISHED_MS) as MatchRow[];
  return rows
    .map((m) => toSummary(db, m, deployments, nextStartMs))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.id - a.id)
    .slice(0, LIST_LIMIT);
}

function contractsOf(deployments: Deployments | null, key: "84532" | "1301"): MarketContracts {
  const d = deployments?.chains[key];
  const v = (a: string | undefined): string | null => (a ? a : null);
  return {
    relay: v(d?.relay),
    book: v(d?.book),
    exchange: v(d?.exchange),
    vault: v(d?.vault),
    controlBook: v(d?.controlBook),
    controlVault: v(d?.controlVault),
    ...(key === "1301" ? { feed: v(d?.feed) } : {}),
  };
}

export async function matchDetail(
  db: Db,
  matchId: number,
  deployments: Deployments | null,
  params: ParamsReader,
  nextStartMs: number | null,
): Promise<MatchDetail | null> {
  const match = db.prepare("SELECT * FROM matches WHERE id = ?").get(matchId) as MatchRow | undefined;
  if (!match) return null;
  const run = match.run_id
    ? (db.prepare("SELECT bet_delay_ms, skew_ms, feed_lag_ms FROM runs WHERE id = ?").get(match.run_id) as
        | { bet_delay_ms: number | null; skew_ms: number | null; feed_lag_ms: number | null }
        | undefined)
    : undefined;
  const firstChain = chainsWithBook(deployments)[0];
  const onChain = firstChain ? await params.get(firstChain) : null;
  return {
    ...toSummary(db, match, deployments, nextStartMs),
    kickoffMs: match.kickoff_ms,
    preMatchOdds:
      match.pre_home !== null && match.pre_draw !== null && match.pre_away !== null
        ? [match.pre_home, match.pre_draw, match.pre_away]
        : null,
    source: match.source,
    statsbombId: match.statsbomb_id,
    params: {
      betDelayMs: onChain?.betDelayMs ?? run?.bet_delay_ms ?? DEFAULT_PARAMS.betDelayMs,
      skewMs: onChain?.skewMs ?? run?.skew_ms ?? DEFAULT_PARAMS.skewMs,
      maxWaitMs: onChain?.maxWaitMs ?? DEFAULT_PARAMS.maxWaitMs,
      feedLagMs: match.feed_lag_ms ?? run?.feed_lag_ms ?? null,
    },
    contracts: { "84532": contractsOf(deployments, "84532"), "1301": contractsOf(deployments, "1301") },
  };
}

interface HopJoin {
  hop: string;
  tx: string;
  block_ms: number | null;
}

export function timeline(db: Db, matchId: number): TimelineEntry[] | null {
  const exists = db.prepare("SELECT 1 FROM matches WHERE id = ? UNION SELECT 1 FROM plays WHERE match_id = ? LIMIT 1").get(matchId, matchId);
  if (!exists) return null;
  const plays = db.prepare("SELECT * FROM plays WHERE match_id = ? ORDER BY seq").all(matchId) as PlayRow[];
  const hopsStmt = db.prepare("SELECT hop, tx, block_ms FROM hops WHERE origin_tx = ? AND hop != 'feed'");
  const out: TimelineEntry[] = [];
  for (const p of plays) {
    const kind = playKindSchema.safeParse(p.kind);
    if (!kind.success) continue;
    const hops: TimelineEntry["hops"] = { reactive: null, relay_base: null, relay_unichain: null };
    if (p.feed_tx) {
      for (const h of hopsStmt.all(p.feed_tx) as HopJoin[]) {
        if (h.block_ms === null) continue;
        const timing: HopTiming = {
          tx: h.tx,
          blockMs: h.block_ms,
          deltaMs: p.feed_block_ms === null ? null : h.block_ms - p.feed_block_ms,
        };
        if (h.hop === "reactive" || h.hop === "relay_base" || h.hop === "relay_unichain") hops[h.hop] = timing;
      }
    }
    const entry = timelineEntrySchema.safeParse({
      seq: p.seq,
      kind: kind.data,
      team: p.team,
      score: [p.home_goals, p.away_goals],
      minute: p.minute,
      open: p.open === 1,
      trueMs: p.true_ms,
      postedMs: p.feed_block_ms,
      feedTx: p.feed_tx,
      hops,
    });
    if (entry.success) out.push(entry.data);
  }
  return out;
}
