import { z } from "zod";
import { API_URL } from "./env";
import {
  toBetState,
  toMatchStatus,
  toOfferSide,
  toOutcome,
  toPersistence,
  toPlayKind,
  toVoidReason,
} from "./domain";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs: number | null;

  constructor(status: number, code: string, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

const num = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)]).transform(Number);
const optNum = num.nullish().transform((v) => (v === undefined || v === null ? null : v));
const amount = z.union([z.string(), z.number(), z.bigint()]).transform((v) => BigInt(typeof v === "number" ? Math.trunc(v) : v));
const optAmount = amount.nullish().transform((v) => v ?? null);
const optStr = z.string().nullish().transform((v) => v ?? null);
const bool = z.union([z.boolean(), z.number()]).transform(Boolean);

export const matchStatusSchema = z.union([z.string(), z.number()]).transform(toMatchStatus);

const scoreSchema = z
  .union([
    z.string().transform((s) => {
      const [h, a] = s.split(/[^0-9]+/).filter(Boolean).map(Number);
      return { home: h ?? 0, away: a ?? 0 };
    }),
    z.tuple([z.number(), z.number()]).transform(([home, away]) => ({ home, away })),
    z.object({ home: z.number(), away: z.number() }),
  ])
  .nullish();

export const matchSummarySchema = z.object({
  id: num,
  home: z.string(),
  away: z.string(),
  status: matchStatusSchema,
  minute: num.nullish().transform((v) => v ?? 0),
  homeGoals: num.nullish().transform((v) => v ?? 0),
  awayGoals: num.nullish().transform((v) => v ?? 0),
  open: bool.nullish().transform((v) => v ?? false),
  isReplay: bool.nullish().transform((v) => v ?? true),
  isGuided: bool.nullish().transform((v) => v ?? false),
  replayLabel: optStr,
  label: optStr,
  nextStartMs: optNum,
  kickoffMs: optNum,
  feedLagMs: optNum,
  chains: z.array(num).nullish().transform((v) => v ?? [84532, 1301]),
});
export type MatchSummary = z.infer<typeof matchSummarySchema>;

const matchesResponseSchema = z.union([
  z.array(matchSummarySchema).transform((matches) => ({ matches, nextStartMs: null as number | null })),
  z.object({ matches: z.array(matchSummarySchema), nextStartMs: optNum }),
  z.object({ items: z.array(matchSummarySchema), nextStartMs: optNum }).transform((r) => ({ matches: r.items, nextStartMs: r.nextStartMs })),
]);
export type MatchesResponse = z.infer<typeof matchesResponseSchema>;

const paramsSchema = z
  .object({
    betDelayMs: optNum,
    skewMs: optNum,
    maxWaitMs: optNum,
    feedLagMs: optNum,
  })
  .nullish()
  .transform((p) => ({
    betDelayMs: p?.betDelayMs ?? null,
    skewMs: p?.skewMs ?? null,
    maxWaitMs: p?.maxWaitMs ?? null,
    feedLagMs: p?.feedLagMs ?? null,
  }));

export const matchDetailSchema = matchSummarySchema.extend({ params: paramsSchema });
export type MatchDetail = z.infer<typeof matchDetailSchema>;

const hopSchema = z
  .object({ tx: optStr, blockMs: optNum, deltaMs: optNum, chainId: optNum })
  .nullish()
  .transform((h) => h ?? null);
export type Hop = NonNullable<z.infer<typeof hopSchema>>;

export const timelineEntrySchema = z
  .object({
    seq: num,
    kind: z.union([z.string(), z.number()]).transform(toPlayKind),
    team: num.nullish().transform((v) => v ?? 0),
    score: scoreSchema,
    homeGoals: optNum,
    awayGoals: optNum,
    minute: num.nullish().transform((v) => v ?? 0),
    open: bool.nullish().transform((v) => v ?? false),
    trueMs: optNum,
    postedMs: optNum,
    feedTx: optStr,
    hops: z
      .object({ reactive: hopSchema, relay_base: hopSchema, relay_unichain: hopSchema })
      .partial()
      .nullish()
      .transform((h) => ({ reactive: h?.reactive ?? null, relay_base: h?.relay_base ?? null, relay_unichain: h?.relay_unichain ?? null })),
  })
  .transform((e) => ({
    seq: e.seq,
    kind: e.kind,
    team: e.team,
    homeGoals: e.homeGoals ?? e.score?.home ?? 0,
    awayGoals: e.awayGoals ?? e.score?.away ?? 0,
    minute: e.minute,
    open: e.open,
    trueMs: e.trueMs,
    postedMs: e.postedMs,
    feedTx: e.feedTx,
    hops: e.hops,
  }));
export type TimelineEntry = z.infer<typeof timelineEntrySchema>;

const timelineResponseSchema = z.union([
  z.array(timelineEntrySchema),
  z.object({ items: z.array(timelineEntrySchema) }).transform((r) => r.items),
]);

const stats = {
  n: num.nullish().transform((v) => v ?? 0),
  p50: optNum,
  p95: optNum,
  p99: optNum,
  max: optNum,
};

function table<T extends z.ZodType>(row: T) {
  return z
    .object({
      title: z.string().nullish().transform((v) => v ?? ""),
      n: num.nullish().transform((v) => v ?? 0),
      rows: z.array(row).nullish().transform((v) => v ?? []),
      note: optStr,
    })
    .nullish()
    .transform((t) => t ?? { title: "", n: 0, rows: [] as z.infer<T>[], note: null });
}

export const latencyRowSchema = z.object({ id: z.string(), label: z.string(), kind: optStr, ...stats, missing: num.nullish().transform((v) => v ?? 0) });
export type LatencyRow = z.infer<typeof latencyRowSchema>;

export const betStopRowSchema = z.object({ chainId: optNum, label: z.string(), ...stats });
export type BetStopRow = z.infer<typeof betStopRowSchema>;

export const honestWaitRowSchema = z.object({
  chainId: optNum,
  label: z.string(),
  bets: num.nullish().transform((v) => v ?? 0),
  ...stats,
  voided: z.record(z.string(), num).nullish().transform((v) => v ?? {}),
  pending: num.nullish().transform((v) => v ?? 0),
});
export type HonestWaitRow = z.infer<typeof honestWaitRowSchema>;

export const snipeRowSchema = z.object({
  market: z.string(),
  label: z.string(),
  chainId: optNum,
  isControl: bool.nullish().transform((v) => v ?? false),
  attempted: num.nullish().transform((v) => v ?? 0),
  rejected: num.nullish().transform((v) => v ?? 0),
  voided: num.nullish().transform((v) => v ?? 0),
  matched: num.nullish().transform((v) => v ?? 0),
  pending: num.nullish().transform((v) => v ?? 0),
  botPnl: optAmount,
  housePnl: optAmount,
});
export type SnipeRow = z.infer<typeof snipeRowSchema>;

export const failClosedRowSchema = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  chainId: optNum,
  fromMs: optNum,
  toMs: optNum,
  queuedDuringOutage: num.nullish().transform((v) => v ?? 0),
  matchedDuringOutage: num.nullish().transform((v) => v ?? 0),
  refundsAfterTimeout: num.nullish().transform((v) => v ?? 0),
  recoveryMs: optNum,
});
export type FailClosedRow = z.infer<typeof failClosedRowSchema>;

export const legacyModelSchema = z.object({
  label: z.string(),
  formula: z.string(),
  assumptions: z.array(z.string()).nullish().transform((v) => v ?? []),
  reactiveBlockMsOmni: optNum,
  reactiveBlockMsLegacy: optNum,
  honestWaitMeasuredMs: optNum,
  honestWaitLegacyMs: optNum,
  betStopMeasuredMs: optNum,
  betStopLegacyMs: optNum,
  loopMeasuredMs: optNum,
  loopLegacyMs: optNum,
});
export type LegacyModel = z.infer<typeof legacyModelSchema>;

export const missSchema = z.object({
  kind: z.string(),
  chainId: optNum,
  atMs: optNum,
  originTx: optStr,
  originUrl: optStr,
  tx: optStr,
  txUrl: optStr,
  cause: optStr,
});
export type Miss = z.infer<typeof missSchema>;

export const evidenceSchema = z.object({
  generatedMs: optNum,
  commit: optStr,
  empty: bool.nullish().transform((v) => v ?? false),
  emptyMessage: optStr,
  conditions: z
    .object({
      runIds: z.array(z.string()).nullish().transform((v) => v ?? []),
      dateRange: z.object({ fromMs: num, toMs: num }).nullish().transform((v) => v ?? null),
      chains: z.array(z.string()).nullish().transform((v) => v ?? []),
      commit: optStr,
      params: z
        .object({
          betDelayMs: z.array(num).nullish().transform((v) => v ?? []),
          skewMs: z.array(num).nullish().transform((v) => v ?? []),
          feedLagMs: z.array(num).nullish().transform((v) => v ?? []),
          tickIntervalMs: z.array(num).nullish().transform((v) => v ?? []),
        })
        .nullish()
        .transform((v) => v ?? { betDelayMs: [], skewMs: [], feedLagMs: [], tickIntervalMs: [] }),
    })
    .nullish()
    .transform((v) => v ?? null),
  totals: z
    .object({ runs: num, playsForwarded: num, heartbeatsForwarded: num, bets: num })
    .partial()
    .nullish()
    .transform((t) => ({ runs: t?.runs ?? 0, playsForwarded: t?.playsForwarded ?? 0, heartbeatsForwarded: t?.heartbeatsForwarded ?? 0, bets: t?.bets ?? 0 })),
  hopLatency: table(latencyRowSchema),
  betStop: table(betStopRowSchema),
  honestWait: table(honestWaitRowSchema),
  snipes: table(snipeRowSchema),
  failClosed: table(failClosedRowSchema),
  legacyModel: table(legacyModelSchema),
  misses: table(missSchema),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const transactionSchema = z.object({
  kind: z.string(),
  chainId: num,
  tx: z.string(),
  blockMs: optNum,
  originTx: optStr,
  explorerUrl: optStr,
});
export type Transaction = z.infer<typeof transactionSchema>;

const transactionsResponseSchema = z.object({
  items: z.array(transactionSchema),
  next: z.union([z.string(), z.number()]).nullish().transform((v) => (v === null || v === undefined ? null : String(v))),
});
export type TransactionsPage = z.infer<typeof transactionsResponseSchema>;

export const apiBetSchema = z.object({
  chainId: num,
  market: z.string(),
  betId: num,
  kind: z.enum(["book", "exchange_take"]).catch("book"),
  isControl: bool.nullish().transform((v) => v ?? false),
  bettor: z.string(),
  botTag: optStr,
  matchId: num,
  outcome: z.union([z.string(), z.number()]).transform(toOutcome),
  stake: amount,
  odds: num,
  seq: optNum,
  state: z.union([z.string(), z.number()]).transform(toBetState),
  voidReason: z.union([z.string(), z.number()]).nullish().transform((v) => toVoidReason(v ?? "NONE")),
  queuedMs: optNum,
  dueMs: optNum,
  matchedMs: optNum,
  queueTx: optStr,
  finalTx: optStr,
  payout: optAmount,
  home: optStr,
  away: optStr,
});
export type ApiBet = z.infer<typeof apiBetSchema>;

const betsResponseSchema = z.union([
  z.array(apiBetSchema).transform((items) => ({ items, next: null as string | null })),
  z.object({
    items: z.array(apiBetSchema),
    next: z.union([z.string(), z.number()]).nullish().transform((v) => (v === null || v === undefined ? null : String(v))),
  }),
]);

export const apiOfferSchema = z.object({
  chainId: num,
  offerId: num,
  maker: z.string(),
  botTag: optStr,
  matchId: num,
  outcome: z.union([z.string(), z.number()]).transform(toOutcome),
  side: z.union([z.string(), z.number()]).transform(toOfferSide),
  odds: num,
  size: amount,
  persistence: z.union([z.string(), z.number()]).transform(toPersistence),
  state: z.string().transform((s) => s.toUpperCase()),
  lapsedSeq: optNum,
  postTx: optStr,
});
export type ApiOffer = z.infer<typeof apiOfferSchema>;

export const healthSchema = z.object({
  ok: bool,
  feed: z.object({ lastPlayMs: optNum, lastTickMs: optNum }).nullish(),
  reactive: z
    .object({
      address: optStr,
      status: z.string().nullish().transform((s) => (s ?? "").toLowerCase()),
      reserves: optAmount,
      debt: optAmount,
    })
    .nullish(),
  relays: z
    .array(
      z.object({
        chainId: num,
        address: optStr,
        reserves: optAmount,
        debt: optAmount,
        lastTickLocalMs: optNum,
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  updatedMs: optNum,
});
export type Health = z.infer<typeof healthSchema>;

export const guidedStepSchema = z.object({
  step: z.string(),
  atMs: num,
  chainId: optNum,
  tx: optStr,
  detail: z.union([z.string(), z.record(z.string(), z.unknown())]).nullish().transform((d) => (d === null || d === undefined ? null : typeof d === "string" ? d : JSON.stringify(d))),
});
export type GuidedStep = z.infer<typeof guidedStepSchema>;

export const guidedRunSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  matchId: num,
  status: z.string().transform((s) => s.toLowerCase()),
  startedMs: optNum,
  endedMs: optNum,
  steps: z.array(guidedStepSchema).nullish().transform((v) => v ?? []),
});
export type GuidedRun = z.infer<typeof guidedRunSchema>;


async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { cache: "no-store", ...init, headers: { accept: "application/json", ...init?.headers } });
  } catch (cause) {
    throw new ApiError(0, "NETWORK", cause instanceof Error ? cause.message : "Network error");
  }
  const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = z
      .object({
        error: z.object({ code: z.string().catch("ERROR"), message: z.string().catch(res.statusText) }).partial().nullish(),
        retryAfterMs: optNum,
      })
      .safeParse(body);
    const retryHeader = Number(res.headers.get("retry-after"));
    const retryAfterMs = err.success && err.data.retryAfterMs !== null ? err.data.retryAfterMs : Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader * 1000 : null;
    throw new ApiError(
      res.status,
      (err.success && err.data.error?.code) || String(res.status),
      (err.success && err.data.error?.message) || res.statusText,
      retryAfterMs,
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(res.status, "BAD_RESPONSE", `Unexpected response from ${path}`);
  }
  return parsed.data;
}

function query(params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") search.set(k, String(v));
  const s = search.toString();
  return s ? `?${s}` : "";
}

export const api = {
  matches: () => request("/matches", matchesResponseSchema),
  match: (id: number) => request(`/matches/${id}`, matchDetailSchema),
  timeline: (id: number) => request(`/matches/${id}/timeline`, timelineResponseSchema),
  evidence: () => request("/evidence", evidenceSchema),
  transactions: (p: { kind?: string; chain?: number | null; cursor?: string | null }) =>
    request(`/transactions${query({ kind: p.kind, chain: p.chain, cursor: p.cursor })}`, transactionsResponseSchema),
  bets: (p: { address?: string; chain?: number | null; state?: string; match?: number; cursor?: string | null }) =>
    request(`/bets${query({ address: p.address, chain: p.chain, state: p.state, match: p.match, cursor: p.cursor })}`, betsResponseSchema),
  health: () => request("/health", healthSchema),
  guidedCurrent: () => request("/guided-run/current", guidedRunSchema.nullable()),
  guidedStart: () => request("/guided-run", guidedRunSchema, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
};

export async function fetchEvidenceWithFallback(): Promise<{ evidence: Evidence; source: "api" | "static" }> {
  try {
    return { evidence: await api.evidence(), source: "api" };
  } catch (apiError) {
    const res = await fetch("/evidence.json", { cache: "no-store" }).catch(() => null);
    if (!res?.ok) throw apiError;
    const parsed = evidenceSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw apiError;
    return { evidence: parsed.data, source: "static" };
  }
}

export const STREAM_URL = `${API_URL}/stream`;
