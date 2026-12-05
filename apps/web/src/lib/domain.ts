export const OUTCOMES = ["HOME", "DRAW", "AWAY"] as const;
export type OutcomeName = (typeof OUTCOMES)[number];

export const MATCH_STATUSES = ["NONE", "SCHEDULED", "LIVE", "HALF_TIME", "FINISHED", "ABANDONED"] as const;
export type MatchStatusName = (typeof MATCH_STATUSES)[number];

export const PLAY_KINDS = [
  "LISTED",
  "KICK_OFF",
  "GOAL",
  "OWN_GOAL",
  "PENALTY_AWARDED",
  "PENALTY_SCORED",
  "PENALTY_MISSED",
  "RED_CARD",
  "VAR_CHECK",
  "VAR_DECISION",
  "HALF_TIME",
  "SECOND_HALF",
  "FULL_TIME",
  "ABANDONED",
  "BET_START",
] as const;
export type PlayKindName = (typeof PLAY_KINDS)[number];

export const BET_STATES = ["NONE", "QUEUED", "MATCHED", "VOIDED", "WON", "LOST", "CLAIMED"] as const;
export type BetStateName = (typeof BET_STATES)[number];

export const VOID_REASONS = ["NONE", "PLAY_CHANGED", "TIMEOUT", "MATCH_ABANDONED", "OFFER_GONE"] as const;
export type VoidReasonName = (typeof VOID_REASONS)[number];

export const OFFER_SIDES = ["BACK", "LAY"] as const;
export type OfferSide = (typeof OFFER_SIDES)[number];

export const PERSISTENCES = ["LAPSE", "KEEP"] as const;
export type Persistence = (typeof PERSISTENCES)[number];

export const OFFER_STATES = ["NONE", "LIVE", "CANCELLED", "FILLED"] as const;
export type OfferStateName = (typeof OFFER_STATES)[number];

function fromEnum<T extends readonly string[]>(values: T, input: unknown, fallback: T[number]): T[number] {
  if (typeof input === "number" && Number.isInteger(input)) return values[input] ?? fallback;
  if (typeof input === "bigint") return values[Number(input)] ?? fallback;
  if (typeof input === "string") {
    const upper = input.trim().toUpperCase().replace(/[\s-]+/g, "_");
    const match = values.find((v) => v === upper);
    if (match) return match;
    const asNumber = Number(input);
    if (Number.isInteger(asNumber)) return values[asNumber] ?? fallback;
  }
  return fallback;
}

export const toOutcome = (v: unknown): OutcomeName => fromEnum(OUTCOMES, v, "HOME");
export const toMatchStatus = (v: unknown): MatchStatusName => fromEnum(MATCH_STATUSES, v, "NONE");
export const toPlayKind = (v: unknown): PlayKindName => fromEnum(PLAY_KINDS, v, "LISTED");
export const toBetState = (v: unknown): BetStateName => fromEnum(BET_STATES, v, "NONE");
export const toVoidReason = (v: unknown): VoidReasonName => fromEnum(VOID_REASONS, v, "NONE");
export const toOfferSide = (v: unknown): OfferSide => fromEnum(OFFER_SIDES, v, "BACK");
export const toPersistence = (v: unknown): Persistence => fromEnum(PERSISTENCES, v, "LAPSE");
export const toOfferState = (v: unknown): OfferStateName => fromEnum(OFFER_STATES, v, "NONE");

export const outcomeIndex = (o: OutcomeName): 0 | 1 | 2 => (o === "HOME" ? 0 : o === "DRAW" ? 1 : 2);

const PLAY_LABEL: Record<PlayKindName, string> = {
  LISTED: "Listed",
  KICK_OFF: "Kick-off",
  GOAL: "Goal",
  OWN_GOAL: "Own goal",
  PENALTY_AWARDED: "Penalty awarded",
  PENALTY_SCORED: "Penalty scored",
  PENALTY_MISSED: "Penalty missed",
  RED_CARD: "Red card",
  VAR_CHECK: "VAR check",
  VAR_DECISION: "VAR decision",
  HALF_TIME: "Half-time",
  SECOND_HALF: "Second half",
  FULL_TIME: "Full-time",
  ABANDONED: "Abandoned",
  BET_START: "Bet start",
};

export function playLabel(kind: PlayKindName): string {
  return PLAY_LABEL[kind];
}

const STOP_KINDS = new Set<PlayKindName>([
  "GOAL",
  "OWN_GOAL",
  "PENALTY_AWARDED",
  "PENALTY_SCORED",
  "PENALTY_MISSED",
  "RED_CARD",
  "VAR_CHECK",
  "VAR_DECISION",
]);

export function isBetStopKind(kind: PlayKindName): boolean {
  return STOP_KINDS.has(kind);
}

export function outcomeLabel(outcome: OutcomeName, home: string, away: string): string {
  if (outcome === "HOME") return home;
  if (outcome === "AWAY") return away;
  return "Draw";
}

export function teamName(team: number, home: string, away: string): string | null {
  if (team === 1) return home;
  if (team === 2) return away;
  return null;
}

const VOID_LABEL: Record<VoidReasonName, string> = {
  NONE: "Voided",
  PLAY_CHANGED: "Play changed",
  TIMEOUT: "Feed went quiet",
  MATCH_ABANDONED: "Match abandoned",
  OFFER_GONE: "Offer gone",
};

export function voidReasonLabel(reason: VoidReasonName): string {
  return VOID_LABEL[reason];
}
