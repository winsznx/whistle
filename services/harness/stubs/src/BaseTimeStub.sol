// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Local harness stand-in for the Base Denim BaseTime predeploy at 0x4200...0030. Anvil blocks have whole-second
/// timestamps, so the millisecond part is always 0. Test harness only.
contract BaseTimeStub {
    function timestampMillisPart() external pure returns (uint16) {
        return 0;
    }
}
