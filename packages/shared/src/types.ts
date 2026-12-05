/** Enum names in the order of `contracts/src/libraries/WhistleTypes.sol`. The index is the on-chain value. */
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

export const OUTCOMES = ["HOME", "DRAW", "AWAY"] as const;
export type OutcomeName = (typeof OUTCOMES)[number];

export const VOID_REASONS = ["NONE", "PLAY_CHANGED", "TIMEOUT", "MATCH_ABANDONED", "OFFER_GONE"] as const;
export type VoidReasonName = (typeof VOID_REASONS)[number];

/** Play `team` field: 0 none, 1 home, 2 away. */
export const TEAM = { none: 0, home: 1, away: 2 } as const;
export type TeamCode = (typeof TEAM)[keyof typeof TEAM];

export const BOT_TAGS = ["honest", "courtside", "maker", "guided"] as const;
export type BotTag = (typeof BOT_TAGS)[number];

export const RUN_MODES = ["full", "windows", "live"] as const;
export type RunMode = (typeof RUN_MODES)[number];

export const HOPS = ["feed", "reactive", "relay_base", "relay_unichain"] as const;
export type HopName = (typeof HOPS)[number];

export const GUIDED_STATUSES = ["queued", "running", "done", "failed"] as const;
export type GuidedStatus = (typeof GUIDED_STATUSES)[number];

/** Steps written to `guided_steps`. The publisher writes the first group, the bots service the second. */
export const GUIDED_STEPS = [
  "listed",
  "kickoff",
  "goal_true",
  "goal_posted",
  "bet_start",
  "full_time",
  "done",
  "failed",
  "offer_posted",
  "honest_bet_queued",
  "snipe_sent",
  "settled",
  "claimed",
] as const;
export type GuidedStepName = (typeof GUIDED_STEPS)[number];

export function playKindIndex(kind: PlayKindName): number {
  return PLAY_KINDS.indexOf(kind);
}

export function playKindName(index: number): PlayKindName {
  const name = PLAY_KINDS[index];
  if (name === undefined) throw new RangeError(`unknown PlayKind ${index}`);
  return name;
}

export function matchStatusName(index: number): MatchStatusName {
  const name = MATCH_STATUSES[index];
  if (name === undefined) throw new RangeError(`unknown MatchStatus ${index}`);
  return name;
}
