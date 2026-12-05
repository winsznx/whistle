// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { MatchStatus, MatchTick, PlayKind } from "../libraries/WhistleTypes.sol";

/// @notice Mirror of the feed on a destination chain, written only by Reactive callbacks.
interface IWhistleRelay {
    struct Mirror {
        uint32 seq;
        bool open;
        MatchStatus status;
        uint8 homeGoals;
        uint8 awayGoals;
        uint16 minute;
        uint32[3] fairOdds;
        uint64 lastTickPublisherMs;
        uint64 lastTickLocalMs;
        uint64 lastPlayLocalMs;
        uint64 lastPlayPublisherMs;
    }

    function onPlay(
        address rvm,
        uint32 matchId,
        uint32 seq,
        PlayKind kind,
        uint8 team,
        uint8 homeGoals,
        uint8 awayGoals,
        uint16 minute,
        bool open,
        MatchStatus status,
        uint64 publisherTsMs,
        uint256 originTxHash,
        uint256 originBlock
    ) external;

    function onTick(
        address rvm,
        uint64 publisherTsMs,
        MatchTick[] calldata ticks,
        uint256 originTxHash,
        uint256 originBlock
    ) external;

    function mirror(uint32 matchId) external view returns (Mirror memory);

    /// @return True iff mirror.seq == seq and mirror.lastTickPublisherMs >= queuedAtMs + delayPlusSkewMs.
    function isClear(uint32 matchId, uint32 seq, uint64 queuedAtMs, uint64 delayPlusSkewMs)
        external
        view
        returns (bool);

    /// @return Milliseconds since the last heartbeat for this match was mirrored (type(uint64).max if never).
    function heartbeatAgeMs(uint32 matchId) external view returns (uint64);

    function nowMs() external view returns (uint64);
}
