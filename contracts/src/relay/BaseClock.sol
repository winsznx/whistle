// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IBaseTime } from "../interfaces/IBaseTime.sol";
import { IClock } from "../interfaces/IClock.sol";

/// @title BaseClock
/// @notice Millisecond clock for Base Sepolia, where 200 ms blocks share a whole-second `block.timestamp`.
/// @dev Reads the sub-second part from the BaseTime predeploy. Deployment fails where the predeploy is missing, so a
///      misconfigured chain never silently falls back to whole seconds.
contract BaseClock is IClock {
    IBaseTime public constant BASE_TIME = IBaseTime(0x4200000000000000000000000000000000000030);

    error BaseTimeMissing();
    error BadMillisPart(uint16 millisPart);

    constructor() {
        if (address(BASE_TIME).code.length == 0) revert BaseTimeMissing();
        _millisPart();
    }

    /// @notice Current block time in Unix ms: `1000 * block.timestamp + BaseTime.timestampMillisPart()`.
    /// @return Block time in ms.
    function nowMs() external view returns (uint64) {
        return uint64(block.timestamp) * 1000 + _millisPart();
    }

    function _millisPart() private view returns (uint16 millisPart) {
        millisPart = BASE_TIME.timestampMillisPart();
        if (millisPart >= 1000) revert BadMillisPart(millisPart);
    }
}
