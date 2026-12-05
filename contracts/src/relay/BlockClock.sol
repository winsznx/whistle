// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IClock } from "../interfaces/IClock.sol";

/// @title BlockClock
/// @notice Millisecond clock for chains whose block time is whole seconds (Unichain Sepolia).
contract BlockClock is IClock {
    /// @notice Current block time in Unix ms: `1000 * block.timestamp`.
    /// @return Block time in ms.
    function nowMs() external view returns (uint64) {
        return uint64(block.timestamp) * 1000;
    }
}
