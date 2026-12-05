// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable, Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";

import { MatchStatus, MatchTick, PlayKind } from "../libraries/WhistleTypes.sol";

/// @title WhistleFeed
/// @notice Source of truth for match state on Unichain Sepolia. The publisher lists matches, posts Plays and posts one
///         heartbeat (`Tick`) per second covering every live match. Reactive Network mirrors both events to relays.
/// @dev Every Play increments the match's play number (`seq`). A heartbeat must carry the current `seq` and `open` of
///      every match it names, so a heartbeat can never vouch for a stale play number.
contract WhistleFeed is Ownable2Step, Pausable {
    struct MatchState {
        MatchStatus status;
        uint32 seq;
        bool open;
        uint8 homeGoals;
        uint8 awayGoals;
        uint16 minute;
        uint64 kickoffMs;
        uint64 lastPublisherTsMs;
    }

    struct FinalPlay {
        PlayKind kind;
        uint8 team;
        bytes32 sourceRef;
    }

    /// @notice Most match entries a single heartbeat may carry.
    uint256 public constant MAX_TICKS = 8;
    uint64 public constant MIN_MAX_DRIFT_MS = 500;
    uint64 public constant MAX_MAX_DRIFT_MS = 10_000;
    /// @notice Odds bounds as decimal odds x 10_000, matching the published model clamp [1.01, 1000].
    uint32 public constant MIN_ODDS = 10_100;
    uint32 public constant MAX_ODDS = 10_000_000;
    uint8 public constant TEAM_NONE = 0;
    uint8 public constant TEAM_AWAY = 2;

    address public publisher;
    uint64 public maxDriftMs;
    /// @notice Publisher timestamp of the last accepted call, across all matches. Strictly increasing.
    uint64 public lastPublisherTsMs;
    mapping(uint32 matchId => MatchState) public matches;
    /// @notice Kind, team and source of the final Play (FULL_TIME or ABANDONED), kept so it can be re-posted.
    mapping(uint32 matchId => FinalPlay) public finalPlay;

    event PublisherSet(address indexed publisher);
    event MaxDriftMsSet(uint64 maxDriftMs);
    event MatchListed(
        uint32 indexed matchId, string home, string away, uint64 kickoffMs, bytes32 sourceRef, uint32[3] preMatchOdds
    );
    event Play(
        uint32 indexed matchId,
        uint32 indexed seq,
        PlayKind kind,
        uint8 team,
        uint8 homeGoals,
        uint8 awayGoals,
        uint16 minute,
        bool open,
        MatchStatus status,
        uint64 publisherTsMs,
        bytes32 sourceRef
    );
    event Tick(uint64 publisherTsMs, MatchTick[] ticks);
    /// @notice The final Play of a finished match was emitted again with its original play number.
    event PlayReposted(uint32 indexed matchId, uint32 indexed seq, uint64 publisherTsMs);

    error NotPublisher();
    error NotFinal(uint32 matchId);
    error ZeroAddress();
    error UnknownMatch(uint32 matchId);
    error MatchExists(uint32 matchId);
    error MatchClosed(uint32 matchId);
    error SeqMismatch(uint32 matchId, uint32 expected, uint32 got);
    error OpenMismatch(uint32 matchId);
    error ClockDrift(uint64 publisherTsMs, uint64 chainMs);
    error ClockNotIncreasing(uint64 last, uint64 got);
    error BadScore();
    error BadTeam(uint8 team);
    error BadKind(PlayKind kind);
    error BadOdds(uint32 matchId);
    error BadTickCount(uint256 count);
    error MaxDriftOutOfRange(uint64 value);

    modifier onlyPublisher() {
        if (msg.sender != publisher) revert NotPublisher();
        _;
    }

    /// @param publisher_ Address allowed to list matches and post Plays and heartbeats.
    constructor(address publisher_) Ownable(msg.sender) {
        _setPublisher(publisher_);
        maxDriftMs = 2_000;
        emit MaxDriftMsSet(2_000);
    }

    /// @notice Lists a new match. Sets play number 1, status SCHEDULED, market open, and emits `Play(LISTED)`.
    /// @param matchId Feed match id, unique for the lifetime of the feed.
    /// @param home Home team name.
    /// @param away Away team name.
    /// @param kickoffMs Scheduled kick-off time in Unix ms.
    /// @param sourceRef keccak256 of the source match id.
    /// @param preMatchOdds Pre-match HOME, DRAW, AWAY decimal odds x 10_000.
    /// @param publisherTsMs Publisher time in Unix ms; strictly increasing and within `maxDriftMs` of chain time.
    function listMatch(
        uint32 matchId,
        string calldata home,
        string calldata away,
        uint64 kickoffMs,
        bytes32 sourceRef,
        uint32[3] calldata preMatchOdds,
        uint64 publisherTsMs
    ) external onlyPublisher whenNotPaused {
        if (matches[matchId].status != MatchStatus.NONE) revert MatchExists(matchId);
        _checkOdds(matchId, preMatchOdds);
        _advanceClock(publisherTsMs);

        matches[matchId] = MatchState({
            status: MatchStatus.SCHEDULED,
            seq: 1,
            open: true,
            homeGoals: 0,
            awayGoals: 0,
            minute: 0,
            kickoffMs: kickoffMs,
            lastPublisherTsMs: publisherTsMs
        });

        emit MatchListed(matchId, home, away, kickoffMs, sourceRef, preMatchOdds);
        emit Play(
            matchId, 1, PlayKind.LISTED, TEAM_NONE, 0, 0, 0, true, MatchStatus.SCHEDULED, publisherTsMs, sourceRef
        );
    }

    /// @notice Posts a Play. Increments the match's play number by exactly one.
    /// @dev Status is derived from `kind`. Goals never decrease, except that `VAR_DECISION` may remove exactly one goal.
    ///      FULL_TIME and ABANDONED are final bet stops: posting either with `open = true` reverts `OpenMismatch`
    ///      instead of being corrected, so a publisher bug is visible rather than hidden. Heartbeats carry `open` but not
    ///      status, so this is what keeps a relay that lost the final Play closed.
    /// @param matchId Listed match.
    /// @param kind Kind of Play. `LISTED` is reserved for `listMatch`.
    /// @param team 0 none, 1 home, 2 away.
    /// @param homeGoals Home goals after this Play.
    /// @param awayGoals Away goals after this Play.
    /// @param minute Match minute.
    /// @param open True for bet start, false for bet stop. Must be false for FULL_TIME and ABANDONED.
    /// @param publisherTsMs Publisher time in Unix ms; strictly increasing and within `maxDriftMs` of chain time.
    /// @param sourceRef keccak256 of the source event id.
    function postPlay(
        uint32 matchId,
        PlayKind kind,
        uint8 team,
        uint8 homeGoals,
        uint8 awayGoals,
        uint16 minute,
        bool open,
        uint64 publisherTsMs,
        bytes32 sourceRef
    ) external onlyPublisher whenNotPaused {
        MatchState storage m = matches[matchId];
        MatchStatus status = m.status;
        if (status == MatchStatus.NONE) revert UnknownMatch(matchId);
        if (status == MatchStatus.FINISHED || status == MatchStatus.ABANDONED) revert MatchClosed(matchId);
        if (kind == PlayKind.LISTED) revert BadKind(kind);
        if (team > TEAM_AWAY) revert BadTeam(team);
        if (open && (kind == PlayKind.FULL_TIME || kind == PlayKind.ABANDONED)) revert OpenMismatch(matchId);
        _checkScore(kind, m.homeGoals, m.awayGoals, homeGoals, awayGoals);
        _advanceClock(publisherTsMs);

        status = _statusAfter(kind, status);
        uint32 seq = m.seq + 1;

        m.status = status;
        m.seq = seq;
        m.open = open;
        m.homeGoals = homeGoals;
        m.awayGoals = awayGoals;
        m.minute = minute;
        m.lastPublisherTsMs = publisherTsMs;

        if (status == MatchStatus.FINISHED || status == MatchStatus.ABANDONED) {
            finalPlay[matchId] = FinalPlay({ kind: kind, team: team, sourceRef: sourceRef });
        }

        emit Play(matchId, seq, kind, team, homeGoals, awayGoals, minute, open, status, publisherTsMs, sourceRef);
    }

    /// @notice Emits the final Play of a finished or abandoned match again, with its original play number.
    /// @dev Status reaches relays only through a Play, and heartbeats carry no status. If the callback carrying
    ///      FULL_TIME or ABANDONED is lost, a relay never learns the result and matched bets cannot settle. A relay
    ///      applies a Play whose play number it only adopted from a heartbeat, so re-posting recovers it; relays that
    ///      already applied it ignore the repost.
    /// @param matchId A match in FINISHED or ABANDONED status.
    /// @param publisherTsMs Publisher time in Unix ms; strictly increasing and within `maxDriftMs` of chain time.
    function repostFinalPlay(uint32 matchId, uint64 publisherTsMs) external onlyPublisher whenNotPaused {
        MatchState storage m = matches[matchId];
        MatchStatus status = m.status;
        if (status != MatchStatus.FINISHED && status != MatchStatus.ABANDONED) revert NotFinal(matchId);
        _advanceClock(publisherTsMs);
        m.lastPublisherTsMs = publisherTsMs;

        FinalPlay memory f = finalPlay[matchId];
        emit Play(
            matchId,
            m.seq,
            f.kind,
            f.team,
            m.homeGoals,
            m.awayGoals,
            m.minute,
            m.open,
            status,
            publisherTsMs,
            f.sourceRef
        );
        emit PlayReposted(matchId, m.seq, publisherTsMs);
    }

    /// @notice Posts one heartbeat for up to `MAX_TICKS` matches.
    /// @dev Every entry must name a listed match and carry its current `seq` and `open`. Finished matches may still be
    ///      ticked so relays see their final state.
    /// @param publisherTsMs Publisher time in Unix ms; strictly increasing and within `maxDriftMs` of chain time.
    /// @param ticks One entry per match with its play number, open flag and fair HOME, DRAW, AWAY odds.
    function tick(uint64 publisherTsMs, MatchTick[] calldata ticks) external onlyPublisher whenNotPaused {
        uint256 count = ticks.length;
        if (count == 0 || count > MAX_TICKS) revert BadTickCount(count);
        _advanceClock(publisherTsMs);

        for (uint256 i; i < count; ++i) {
            MatchTick calldata t = ticks[i];
            MatchState storage m = matches[t.matchId];
            if (m.status == MatchStatus.NONE) revert UnknownMatch(t.matchId);
            if (m.seq != t.seq) revert SeqMismatch(t.matchId, m.seq, t.seq);
            if (m.open != t.open) revert OpenMismatch(t.matchId);
            _checkOdds(t.matchId, t.fairOdds);
            m.lastPublisherTsMs = publisherTsMs;
        }

        emit Tick(publisherTsMs, ticks);
    }

    /// @notice Rotates the publisher key.
    /// @param p New publisher, non-zero.
    function setPublisher(address p) external onlyOwner {
        _setPublisher(p);
    }

    /// @notice Sets the allowed distance between publisher time and chain time.
    /// @param v New bound in ms, within [`MIN_MAX_DRIFT_MS`, `MAX_MAX_DRIFT_MS`].
    function setMaxDriftMs(uint64 v) external onlyOwner {
        if (v < MIN_MAX_DRIFT_MS || v > MAX_MAX_DRIFT_MS) revert MaxDriftOutOfRange(v);
        maxDriftMs = v;
        emit MaxDriftMsSet(v);
    }

    /// @notice Stops all publishing until `unpause`.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Resumes publishing.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Full stored state of a match, for a publisher resuming after a restart.
    /// @param matchId Feed match id.
    /// @return The match state; `status == NONE` if the match was never listed.
    function matchState(uint32 matchId) external view returns (MatchState memory) {
        return matches[matchId];
    }

    function _setPublisher(address p) private {
        if (p == address(0)) revert ZeroAddress();
        publisher = p;
        emit PublisherSet(p);
    }

    function _advanceClock(uint64 publisherTsMs) private {
        uint64 last = lastPublisherTsMs;
        if (publisherTsMs <= last) revert ClockNotIncreasing(last, publisherTsMs);
        uint64 chainMs = uint64(block.timestamp) * 1000;
        uint64 drift = publisherTsMs > chainMs ? publisherTsMs - chainMs : chainMs - publisherTsMs;
        if (drift > maxDriftMs) revert ClockDrift(publisherTsMs, chainMs);
        lastPublisherTsMs = publisherTsMs;
    }

    function _checkScore(PlayKind kind, uint8 oldHome, uint8 oldAway, uint8 newHome, uint8 newAway) private pure {
        if (newHome >= oldHome && newAway >= oldAway) return;
        if (kind == PlayKind.VAR_DECISION) {
            bool homeDisallowed = oldHome > newHome && oldHome - newHome == 1 && newAway == oldAway;
            bool awayDisallowed = oldAway > newAway && oldAway - newAway == 1 && newHome == oldHome;
            if (homeDisallowed || awayDisallowed) return;
        }
        revert BadScore();
    }

    function _checkOdds(uint32 matchId, uint32[3] calldata odds) private pure {
        for (uint256 i; i < 3; ++i) {
            if (odds[i] < MIN_ODDS || odds[i] > MAX_ODDS) revert BadOdds(matchId);
        }
    }

    function _statusAfter(PlayKind kind, MatchStatus current) private pure returns (MatchStatus) {
        if (kind == PlayKind.KICK_OFF || kind == PlayKind.SECOND_HALF) return MatchStatus.LIVE;
        if (kind == PlayKind.HALF_TIME) return MatchStatus.HALF_TIME;
        if (kind == PlayKind.FULL_TIME) return MatchStatus.FINISHED;
        if (kind == PlayKind.ABANDONED) return MatchStatus.ABANDONED;
        return current;
    }
}
