// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Millisecond clock. Base Sepolia uses BaseTime; other chains use block.timestamp * 1000.
interface IClock {
    function nowMs() external view returns (uint64);
}
