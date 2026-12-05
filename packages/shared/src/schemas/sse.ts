import { z } from "zod";
import {
  amountSchema,
  betStateSchema,
  botTagSchema,
  chainIdSchema,
  guidedStepNameSchema,
  hopNameSchema,
  marketChainIdSchema,
  matchStatusSchema,
  msSchema,
  oddsTripleSchema,
  offerSideSchema,
  offerStateSchema,
  outcomeSchema,
  persistenceSchema,
  playKindSchema,
  runModeSchema,
  teamCodeSchema,
  txHashSchema,
  voidReasonSchema,
} from "./common.js";
import { healthResponseSchema } from "./api.js";

/** SSE `play`: one Play as posted on the feed. */
export const ssePlaySchema = z.object({
  matchId: z.number().int(),
  seq: z.number().int(),
  kind: playKindSchema,
  team: teamCodeSchema,
  homeGoals: z.number().int(),
  awayGoals: z.number().int(),
  minute: z.number().int(),
  open: z.boolean(),
  status: matchStatusSchema,
  trueMs: msSchema.nullable(),
  postedMs: msSchema.nullable(),
  feedTx: txHashSchema.nullable(),
});

export const sseTickSchema = z.object({
  publisherMs: msSchema,
  feedTx: txHashSchema,
  matches: z.array(
    z.object({
      matchId: z.number().int(),
      seq: z.number().int(),
      open: z.boolean(),
      fairOdds: oddsTripleSchema,
    }),
  ),
});

export const sseMirroredSchema = z.object({
  originTx: txHashSchema,
  kind: z.enum(["play", "tick"]),
  hop: hopNameSchema,
  chainId: chainIdSchema,
  tx: txHashSchema,
  blockMs: msSchema,
  deltaMs: z.number().int().nullable(),
  matchId: z.number().int().optional(),
  seq: z.number().int().optional(),
});

export const sseBetSchema = z.object({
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
  queueTx: txHashSchema.nullable(),
  finalTx: txHashSchema.nullable(),
});

export const sseOfferSchema = z.object({
  chainId: marketChainIdSchema,
  offerId: z.number().int(),
  maker: z.string(),
  botTag: botTagSchema.nullable(),
  matchId: z.number().int(),
  outcome: outcomeSchema,
  side: offerSideSchema,
  odds: z.number().int(),
  size: amountSchema,
  persistence: persistenceSchema,
  state: offerStateSchema,
  lapsedSeq: z.number().int().nullable(),
  postTx: txHashSchema.nullable(),
});

export const sseRunSchema = z.object({
  runId: z.string(),
  mode: runModeSchema,
  startedMs: msSchema,
  endedMs: msSchema.nullable(),
});

export const sseGuidedSchema = z.object({
  guidedId: z.string(),
  matchId: z.number().int(),
  step: guidedStepNameSchema,
  atMs: msSchema,
  chainId: chainIdSchema.optional(),
  tx: txHashSchema.optional(),
  detail: z.string().optional(),
});

export const sseHealthSchema = healthResponseSchema;

/** Every SSE event on `GET /v1/stream`. The SSE event name equals `type`; the data is `data`. */
export const sseEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("play"), data: ssePlaySchema }),
  z.object({ type: z.literal("tick"), data: sseTickSchema }),
  z.object({ type: z.literal("mirrored"), data: sseMirroredSchema }),
  z.object({ type: z.literal("bet"), data: sseBetSchema }),
  z.object({ type: z.literal("offer"), data: sseOfferSchema }),
  z.object({ type: z.literal("health"), data: sseHealthSchema }),
  z.object({ type: z.literal("run"), data: sseRunSchema }),
  z.object({ type: z.literal("guided"), data: sseGuidedSchema }),
]);

export type SsePlay = z.infer<typeof ssePlaySchema>;
export type SseTick = z.infer<typeof sseTickSchema>;
export type SseMirrored = z.infer<typeof sseMirroredSchema>;
export type SseBet = z.infer<typeof sseBetSchema>;
export type SseOffer = z.infer<typeof sseOfferSchema>;
export type SseRun = z.infer<typeof sseRunSchema>;
export type SseGuided = z.infer<typeof sseGuidedSchema>;
export type SseHealth = z.infer<typeof sseHealthSchema>;
export type SseEvent = z.infer<typeof sseEventSchema>;
export type SseEventType = SseEvent["type"];
