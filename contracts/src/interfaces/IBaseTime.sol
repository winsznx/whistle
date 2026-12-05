// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Base Denim predeploy at 0x4200000000000000000000000000000000000030.
interface IBaseTime {
    /// @return Milliseconds within the current second: one of 0, 200, 400, 600, 800.
    function timestampMillisPart() external view returns (uint16);
}
