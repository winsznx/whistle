import { z } from "zod";
import {
  BOT_TAGS,
  GUIDED_STATUSES,
  GUIDED_STEPS,
  MATCH_STATUSES,
  OUTCOMES,
  PLAY_KINDS,
  RUN_MODES,
  VOID_REASONS,
} from "../types.js";

export const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "address");
export const txHashSchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "tx hash");
/** Unix milliseconds. */
export const msSchema = z.number().int().nonnegative();
/** Integer amount in base units, serialised as a decimal string. */
export const amountSchema = z.string().regex(/^-?\d+$/, "base units");
export const chainIdSchema = z.union([z.literal(1301), z.literal(84532), z.literal(5318007)]);
export const marketChainIdSchema = z.union([z.literal(1301), z.literal(84532)]);

export const matchStatusSchema = z.enum(MATCH_STATUSES);
export const playKindSchema = z.enum(PLAY_KINDS);
export const outcomeSchema = z.enum(OUTCOMES);
export const voidReasonSchema = z.enum(VOID_REASONS);
export const botTagSchema = z.enum(BOT_TAGS);
export const runModeSchema = z.enum(RUN_MODES);
export const guidedStatusSchema = z.enum(GUIDED_STATUSES);
export const guidedStepNameSchema = z.enum(GUIDED_STEPS);
/** 0 none, 1 home, 2 away. */
export const teamCodeSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
/** Decimal odds x 10_000 for HOME, DRAW, AWAY. */
export const oddsTripleSchema = z.tuple([z.number().int(), z.number().int(), z.number().int()]);

export const hopNameSchema = z.enum(["reactive", "relay_base", "relay_unichain"]);
export const betStateSchema = z.enum(["QUEUED", "MATCHED", "VOIDED", "WON", "LOST", "CLAIMED"]);
export const offerStateSchema = z.enum(["LIVE", "LAPSED", "CANCELLED", "FILLED", "SETTLED"]);
export const offerSideSchema = z.enum(["BACK", "LAY"]);
export const persistenceSchema = z.enum(["LAPSE", "KEEP"]);
