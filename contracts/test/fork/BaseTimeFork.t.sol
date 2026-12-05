// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";

import { IBaseTime } from "../../src/interfaces/IBaseTime.sol";
import { BaseClock } from "../../src/relay/BaseClock.sol";

/// @notice Reads the real BaseTime predeploy on a Base Sepolia fork. Skipped when `BASE_SEPOLIA_RPC` is not set.
contract BaseTimeForkTest is Test {
    uint256 internal constant BASE_SEPOLIA = 84_532;
    address internal constant BASE_TIME = 0x4200000000000000000000000000000000000030;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
    }

    function test_Fork_BaseTimeReturnsA200MsStep() public view {
        assertEq(block.chainid, BASE_SEPOLIA);
        assertGt(BASE_TIME.code.length, 0);
        uint16 part = IBaseTime(BASE_TIME).timestampMillisPart();
        assertEq(part % 200, 0);
        assertLe(part, 800);
    }

    function test_Fork_BaseClockReadsRealPredeploy() public {
        BaseClock clock = new BaseClock();
        uint64 nowMs = clock.nowMs();
        uint64 secondMs = uint64(block.timestamp) * 1000;
        assertGe(nowMs, secondMs);
        assertLe(nowMs, secondMs + 800);
        assertEq(nowMs - secondMs, IBaseTime(BASE_TIME).timestampMillisPart());
    }
}
