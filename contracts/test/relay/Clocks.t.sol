// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";

import { BaseClock } from "../../src/relay/BaseClock.sol";
import { BlockClock } from "../../src/relay/BlockClock.sol";

/// @notice BaseTime predeploy double. Etched at 0x4200...0030; the millisecond part lives in storage slot 0.
contract BaseTimeStub {
    uint16 internal millisPart;

    function timestampMillisPart() external view returns (uint16) {
        return millisPart;
    }
}

contract ClocksTest is Test {
    address internal constant BASE_TIME = 0x4200000000000000000000000000000000000030;

    function test_BaseClock_RevertWhen_PredeployHasNoCode() public {
        vm.expectRevert(BaseClock.BaseTimeMissing.selector);
        new BaseClock();
    }

    function test_BaseClock_RevertWhen_PredeployReturnsAWholeSecond() public {
        _etchBaseTime(1000);
        vm.expectRevert(abi.encodeWithSelector(BaseClock.BadMillisPart.selector, 1000));
        new BaseClock();
    }

    function test_BaseClock_RevertWhen_PredeployStartsMisbehaving() public {
        _etchBaseTime(400);
        BaseClock clock = new BaseClock();
        _setMillisPart(1_200);
        vm.expectRevert(abi.encodeWithSelector(BaseClock.BadMillisPart.selector, 1_200));
        clock.nowMs();
    }

    function test_BaseClock_ConstantPointsAtPredeploy() public {
        _etchBaseTime(0);
        assertEq(address(new BaseClock().BASE_TIME()), BASE_TIME);
    }

    function testFuzz_BaseClock_AddsMillisPartToBlockTime(uint64 timestamp, uint16 millisPart) public {
        timestamp = uint64(bound(timestamp, 1, type(uint32).max));
        millisPart = uint16(bound(millisPart, 0, 999));
        _etchBaseTime(0);
        BaseClock clock = new BaseClock();

        vm.warp(timestamp);
        _setMillisPart(millisPart);
        assertEq(clock.nowMs(), timestamp * 1000 + millisPart);
    }

    function test_BaseClock_IncreasesWithinOneSecond() public {
        _etchBaseTime(0);
        BaseClock clock = new BaseClock();
        vm.warp(1_800_000_000);
        uint64 previous = clock.nowMs();
        for (uint16 part = 200; part <= 800; part += 200) {
            _setMillisPart(part);
            uint64 current = clock.nowMs();
            assertEq(current - previous, 200);
            previous = current;
        }
    }

    function testFuzz_BlockClock_IsUpperBoundOfBlockSecond(uint64 timestamp) public {
        timestamp = uint64(bound(timestamp, 0, type(uint32).max));
        BlockClock clock = new BlockClock();
        vm.warp(timestamp);
        assertEq(clock.nowMs(), timestamp * 1000 + 999);
    }

    function testFuzz_BlockClock_NeverEarlierThanAnyInstantOfTheSecond(uint64 timestamp, uint16 trueMillis) public {
        timestamp = uint64(bound(timestamp, 0, type(uint32).max));
        trueMillis = uint16(bound(trueMillis, 0, 999));
        BlockClock clock = new BlockClock();
        vm.warp(timestamp);
        assertGe(clock.nowMs(), timestamp * 1000 + trueMillis);
        assertLt(clock.nowMs(), (timestamp + 1) * 1000);
    }

    function _etchBaseTime(uint16 millisPart) internal {
        vm.etch(BASE_TIME, address(new BaseTimeStub()).code);
        _setMillisPart(millisPart);
    }

    function _setMillisPart(uint16 millisPart) internal {
        vm.store(BASE_TIME, bytes32(0), bytes32(uint256(millisPart)));
    }
}
