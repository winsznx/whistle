// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IClock } from "../interfaces/IClock.sol";

/// @title BlockClock
/// @notice Millisecond clock for chains whose block time is whole seconds (Unichain Sepolia).
contract BlockClock is IClock {
    /// @notice Latest Unix ms inside the current block's second: `1000 * block.timestamp + 999`.
    /// @dev `block.timestamp` only says the true time lies in `[T, T + 1)` seconds. Markets stamp `queuedAtMs` with this
    ///      clock and the safety rule requires a heartbeat at `queuedAtMs + W + S`, so stamping the start of the second
    ///      could make a bet up to 999 ms older than it is and shrink its effective delay to `W + S - 999`. The upper
    ///      bound can only make the delay longer. Every other use takes differences of two readings of this same clock
    ///      (heartbeat age, timeouts), where the constant cancels.
    /// @return Upper bound of the current block time in ms.
    function nowMs() external view returns (uint64) {
        return uint64(block.timestamp) * 1000 + 999;
    }
}
