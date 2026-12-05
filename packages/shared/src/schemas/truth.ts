import { z } from "zod";
import { amountSchema, msSchema, outcomeSchema, playKindSchema, teamCodeSchema } from "./common.js";

/**
 * Messages on the publisher's truth WebSocket (`/truth`, port 8787, token protected). Consumed only by the bots
 * service: the courtside bot models a spectator who sees a real event before the feed posts it.
 */
export const truthEventSchema = z.object({
  type: z.literal("truth"),
  runId: z.string(),
  matchId: z.number().int(),
  playKind: playKindSchema,
  team: teamCodeSchema,
  trueMs: msSchema,
  guidedId: z.string().optional(),
});

export const guidedStartSchema = z.object({
  type: z.literal("guided_start"),
  guidedId: z.string(),
  matchId: z.number().int(),
  scorer: z.enum(["home", "away"]),
  winner: outcomeSchema,
  /** Planned kick-off wall time; bots time the guided bets from it. */
  kickoffMs: msSchema.optional(),
  /** Guided bet stake per book, base units. */
  guidedStake: amountSchema.optional(),
  /** Courtside snipe stake per market on the guided goal, base units. */
  snipeStake: amountSchema.optional(),
});

export const guidedFullTimeSchema = z.object({
  type: z.literal("guided_full_time"),
  guidedId: z.string(),
  matchId: z.number().int(),
});

export const truthHelloSchema = z.object({
  type: z.literal("hello"),
  serverMs: msSchema,
});

export const truthMessageSchema = z.discriminatedUnion("type", [
  truthEventSchema,
  guidedStartSchema,
  guidedFullTimeSchema,
  truthHelloSchema,
]);

export type TruthEvent = z.infer<typeof truthEventSchema>;
export type GuidedStartMessage = z.infer<typeof guidedStartSchema>;
export type GuidedFullTimeMessage = z.infer<typeof guidedFullTimeSchema>;
export type TruthHello = z.infer<typeof truthHelloSchema>;
export type TruthMessage = z.infer<typeof truthMessageSchema>;
