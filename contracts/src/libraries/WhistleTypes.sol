// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Lifecycle of a match as posted by the feed.
enum MatchStatus {
    NONE,
    SCHEDULED,
    LIVE,
    HALF_TIME,
    FINISHED,
    ABANDONED
}

/// @notice A change in play. Every Play increments the match's play number (`seq`).
enum PlayKind {
    LISTED,
    KICK_OFF,
    GOAL,
    OWN_GOAL,
    PENALTY_AWARDED,
    PENALTY_SCORED,
    PENALTY_MISSED,
    RED_CARD,
    VAR_CHECK,
    VAR_DECISION,
    HALF_TIME,
    SECOND_HALF,
    FULL_TIME,
    ABANDONED,
    BET_START
}

/// @notice Match Odds (1X2) outcomes.
enum Outcome {
    HOME,
    DRAW,
    AWAY
}

/// @notice Why a queued bet or take was voided.
enum VoidReason {
    NONE,
    PLAY_CHANGED,
    TIMEOUT,
    MATCH_ABANDONED,
    OFFER_GONE
}

/// @notice One match entry inside a heartbeat. Odds are decimal odds x 10_000 (2.35 -> 23_500).
struct MatchTick {
    uint32 matchId;
    uint32 seq;
    bool open;
    uint32[3] fairOdds;
}
