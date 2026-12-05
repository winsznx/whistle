// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Millisecond clock. Base Sepolia uses BaseTime; other chains use the last ms of the block's second,
///         `block.timestamp * 1000 + 999`.
interface IClock {
    function nowMs() external view returns (uint64);
}
