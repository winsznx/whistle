// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { MatchStatus } from "../libraries/WhistleTypes.sol";

/// @notice A market that takes bet delay and bet stop from a Whistle relay.
interface IWhistleMarket {
    /// @notice Called by the relay on every newer Play. Must not revert for valid input.
    function onPlay(
        uint32 matchId,
        uint32 seq,
        bool open,
        MatchStatus status,
        uint8 homeGoals,
        uint8 awayGoals,
        uint16 maxItems
    ) external;

    /// @notice Permissionless. Matches or voids due items under the safety rule.
    function processQueue(uint32 matchId, uint16 maxItems) external returns (uint16 processed, uint16 remaining);

    function relay() external view returns (address);
}
