import { z } from "zod";
import {
  addressSchema,
  amountSchema,
  betStateSchema,
  botTagSchema,
  chainIdSchema,
  guidedStatusSchema,
  guidedStepNameSchema,
  marketChainIdSchema,
  matchStatusSchema,
  msSchema,
  outcomeSchema,
  playKindSchema,
  runModeSchema,
  teamCodeSchema,
  txHashSchema,
  voidReasonSchema,
} from "./common.js";

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

/** `GET /v1/health` and SSE `health`. Amounts in wei as decimal strings. */
export const healthResponseSchema = z.object({
  ok: z.boolean(),
  feed: z.object({ lastPlayMs: msSchema.nullable(), lastTickMs: msSchema.nullable() }),
  reactive: z.object({
    address: addressSchema.nullable(),
    status: z.enum(["active", "inactive", "unknown"]),
    reserves: amountSchema.nullable(),
    debt: amountSchema.nullable(),
  }),
  relays: z.array(
    z.object({
      chainId: marketChainIdSchema,
      address: addressSchema.nullable(),
      reserves: amountSchema.nullable(),
      debt: amountSchema.nullable(),
      lastTickLocalMs: msSchema.nullable(),
    }),
  ),
  updatedMs: msSchema,
});

/** One item of `GET /v1/matches`. */
export const matchSummarySchema = z.object({
  id: z.number().int(),
  home: z.string(),
  away: z.string(),
  status: matchStatusSchema,
  minute: z.number().int(),
  homeGoals: z.number().int(),
  awayGoals: z.number().int(),
  open: z.boolean(),
  isReplay: z.boolean(),
  isGuided: z.boolean(),
  replayLabel: z.string().nullable(),
  nextStartMs: msSchema.nullable(),
  chains: z.array(marketChainIdSchema),
});
export const matchesResponseSchema = z.array(matchSummarySchema);

export const marketContractsSchema = z.object({
  relay: addressSchema.nullable(),
  book: addressSchema.nullable(),
  exchange: addressSchema.nullable(),
  vault: addressSchema.nullable(),
  controlBook: addressSchema.nullable(),
  controlVault: addressSchema.nullable(),
  feed: addressSchema.nullable().optional(),
});

/** `GET /v1/matches/:id`. */
export const matchDetailSchema = matchSummarySchema.extend({
  kickoffMs: msSchema.nullable(),
  preMatchOdds: z.tuple([z.number().int(), z.number().int(), z.number().int()]).nullable(),
  source: z.string().nullable(),
  statsbombId: z.number().int().nullable(),
  params: z.object({
    betDelayMs: z.number().int(),
    skewMs: z.number().int(),
    maxWaitMs: z.number().int(),
    feedLagMs: z.number().int().nullable(),
  }),
  contracts: z.object({ "84532": marketContractsSchema, "1301": marketContractsSchema }),
});

export const hopTimingSchema = z.object({
  tx: txHashSchema,
  blockMs: msSchema,
  deltaMs: z.number().int().nullable(),
});

/** One item of `GET /v1/matches/:id/timeline`. */
export const timelineEntrySchema = z.object({
  seq: z.number().int(),
  kind: playKindSchema,
  team: teamCodeSchema,
  score: z.tuple([z.number().int(), z.number().int()]),
  minute: z.number().int(),
  open: z.boolean(),
  trueMs: msSchema.nullable(),
  postedMs: msSchema.nullable(),
  feedTx: txHashSchema.nullable(),
  hops: z.object({
    reactive: hopTimingSchema.nullable(),
    relay_base: hopTimingSchema.nullable(),
    relay_unichain: hopTimingSchema.nullable(),
  }),
});
export const timelineResponseSchema = z.array(timelineEntrySchema);

/** `GET /v1/latency`. Percentiles by nearest rank on raw samples, in ms. */
export const latencyResponseSchema = z.object({
  n: z.number().int(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
  max: z.number().nullable(),
  missing: z.number().int(),
  samples: z.array(z.number()).optional(),
});

export const transactionItemSchema = z.object({
  kind: z.string(),
  chainId: chainIdSchema,
  tx: txHashSchema,
  blockMs: msSchema.nullable(),
  originTx: txHashSchema.nullable(),
  explorerUrl: z.string(),
});
export const transactionsResponseSchema = z.object({
  items: z.array(transactionItemSchema),
  next: z.string().nullable(),
});

export const runSchema = z.object({
  id: z.string(),
  mode: runModeSchema,
  startedMs: msSchema,
  endedMs: msSchema.nullable(),
  feedLagMs: z.number().int().nullable(),
  tickIntervalMs: z.number().int().nullable(),
  betDelayMs: z.number().int().nullable(),
  skewMs: z.number().int().nullable(),
  gitCommit: z.string().nullable(),
  notes: z.string().nullable(),
});
export const runsResponseSchema = z.array(runSchema);
export const runDetailSchema = runSchema.extend({
  summary: z.object({
    matches: z.number().int(),
    plays: z.number().int(),
    ticks: z.number().int(),
    bets: z.number().int(),
    snipes: z.number().int(),
  }),
});

export const betItemSchema = z.object({
  chainId: marketChainIdSchema,
  market: z.string(),
  betId: z.number().int(),
  kind: z.enum(["book", "exchange_take"]),
  isControl: z.boolean(),
  bettor: z.string(),
  botTag: botTagSchema.nullable(),
  matchId: z.number().int(),
  outcome: outcomeSchema,
  stake: amountSchema,
  odds: z.number().int(),
  seq: z.number().int(),
  state: betStateSchema,
  voidReason: voidReasonSchema.nullable(),
  queuedMs: msSchema.nullable(),
  dueMs: msSchema.nullable(),
  matchedMs: msSchema.nullable(),
  settledMs: msSchema.nullable(),
  payout: amountSchema.nullable(),
  queueTx: txHashSchema.nullable(),
  finalTx: txHashSchema.nullable(),
});
export const betsResponseSchema = z.object({
  items: z.array(betItemSchema),
  next: z.string().nullable(),
});

/** Evidence JSON is produced by `services/evidence`; only the envelope is pinned here. */
export const evidenceResponseSchema = z.looseObject({
  generatedMs: msSchema,
  commit: z.string(),
});

export const guidedStepSchema = z.object({
  atMs: msSchema,
  step: guidedStepNameSchema,
  chainId: chainIdSchema.nullable(),
  tx: txHashSchema.nullable(),
  detail: z.string().nullable(),
});

/** `POST /v1/guided-run`, `GET /v1/guided-run/current`, `GET /v1/guided-run/:id`, and the publisher's internal route. */
export const guidedRunSchema = z.object({
  id: z.string(),
  matchId: z.number().int(),
  status: guidedStatusSchema,
  startedMs: msSchema.nullable(),
  endedMs: msSchema.nullable().optional(),
  detail: z.string().nullable().optional(),
  steps: z.array(guidedStepSchema),
});

export const guidedRateLimitedSchema = z.object({
  error: z.object({ code: z.literal("rate_limited"), message: z.string() }),
  retryAfterMs: z.number().int().nonnegative(),
});

/** `GET {PUBLISHER_INTERNAL_URL}/internal/status`. */
export const publisherStatusSchema = z.object({
  ok: z.boolean(),
  publisher: addressSchema.nullable(),
  nowMs: msSchema,
  liveMatches: z.array(
    z.object({
      matchId: z.number().int(),
      runId: z.string(),
      status: matchStatusSchema,
      seq: z.number().int(),
      open: z.boolean(),
      homeGoals: z.number().int(),
      awayGoals: z.number().int(),
      minute: z.number().int(),
      isGuided: z.boolean(),
    }),
  ),
  guided: guidedRunSchema.nullable(),
  scheduler: z.object({
    enabled: z.boolean(),
    nextStartMs: msSchema.nullable(),
    nextStatsbombId: z.number().int().nullable(),
    spentTodayWei: amountSchema.nullable(),
    budgetWei: amountSchema,
    paused: z.string().nullable(),
  }),
  txQueue: z.object({
    pending: z.number().int(),
    inFlight: txHashSchema.nullable(),
    replacements: z.number().int(),
    stuck: z.boolean(),
    lastError: z.string().nullable(),
  }),
  lastTickMs: msSchema.nullable(),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type MatchSummary = z.infer<typeof matchSummarySchema>;
export type MatchDetail = z.infer<typeof matchDetailSchema>;
export type MarketContracts = z.infer<typeof marketContractsSchema>;
export type HopTiming = z.infer<typeof hopTimingSchema>;
export type TimelineEntry = z.infer<typeof timelineEntrySchema>;
export type LatencyResponse = z.infer<typeof latencyResponseSchema>;
export type TransactionItem = z.infer<typeof transactionItemSchema>;
export type TransactionsResponse = z.infer<typeof transactionsResponseSchema>;
export type Run = z.infer<typeof runSchema>;
export type RunDetail = z.infer<typeof runDetailSchema>;
export type BetItem = z.infer<typeof betItemSchema>;
export type BetsResponse = z.infer<typeof betsResponseSchema>;
export type EvidenceResponse = z.infer<typeof evidenceResponseSchema>;
export type GuidedStep = z.infer<typeof guidedStepSchema>;
export type GuidedRun = z.infer<typeof guidedRunSchema>;
export type GuidedRateLimited = z.infer<typeof guidedRateLimitedSchema>;
export type PublisherStatus = z.infer<typeof publisherStatusSchema>;
