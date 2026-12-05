// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";

import { OddsMath } from "../../src/libraries/OddsMath.sol";

contract OddsMathTest is Test {
    function test_F04_AC2_BookOddsFloorFormula() public pure {
        assertEq(OddsMath.bookOdds(23_500, 300), 22_815);
        assertEq(OddsMath.bookOdds(34_000, 300), 33_009);
        assertEq(OddsMath.bookOdds(23_500, 0), 23_500);
    }

    function test_F04_AC2_BookOddsFlooredAt1_0100() public pure {
        assertEq(OddsMath.bookOdds(10_300, 300), 10_100);
        assertEq(OddsMath.bookOdds(10_100, 300), 10_100);
        assertEq(OddsMath.bookOdds(0, 300), 10_100);
    }

    function test_LiabilityRoundsUpWinningsRoundDown() public pure {
        assertEq(OddsMath.liability(500_001, 23_500), 675_002);
        assertEq(OddsMath.winnings(500_001, 23_500), 675_001);
        assertEq(OddsMath.payout(500_001, 23_500), 1_175_002);
        assertEq(OddsMath.liability(5e6, 22_815), 6_407_500);
        assertEq(OddsMath.winnings(5e6, 22_815), 6_407_500);
        assertEq(OddsMath.liability(1, 10_001), 1);
        assertEq(OddsMath.winnings(1, 10_001), 0);
        assertEq(OddsMath.liability(7, 10_000), 0);
    }

    function test_BpsOf() public pure {
        assertEq(OddsMath.bpsOf(10_000, 250), 250);
        assertEq(OddsMath.bpsOf(39, 250), 0);
        assertEq(OddsMath.bpsOf(1e6, 0), 0);
    }

    function testFuzz_F04_AC2_BookOdds(uint32 fair, uint16 marginBps) public pure {
        marginBps = uint16(bound(marginBps, 0, 2000));
        uint32 got = OddsMath.bookOdds(fair, marginBps);
        uint256 exact = uint256(fair) * 10_000 / (10_000 + uint256(marginBps));
        assertEq(got, exact < 10_100 ? 10_100 : exact);
        assertGe(got, 10_100);
        if (fair >= 10_100) assertLe(got, fair);
    }

    function testFuzz_LiabilityRoundsUp(uint128 stake, uint32 odds) public pure {
        stake = uint128(bound(stake, 0, 1e15));
        odds = uint32(bound(odds, 10_000, 10_000_000));
        uint256 exactTimesOne = uint256(stake) * (odds - 10_000);
        uint256 liab = OddsMath.liability(stake, odds);
        assertGe(liab * 10_000, exactTimesOne);
        if (liab > 0) assertLt((liab - 1) * 10_000, exactTimesOne);
    }

    function testFuzz_PayoutsRoundDown(uint128 stake, uint32 odds) public pure {
        stake = uint128(bound(stake, 0, 1e15));
        odds = uint32(bound(odds, 10_000, 10_000_000));
        uint128 win = OddsMath.winnings(stake, odds);
        uint128 liab = OddsMath.liability(stake, odds);
        assertLe(uint256(win) * 10_000, uint256(stake) * (odds - 10_000));
        assertLe(win, liab);
        assertLe(liab - win, 1);
        assertEq(OddsMath.payout(stake, odds), stake + win);
        assertLe(uint256(OddsMath.payout(stake, odds)) * 10_000, uint256(stake) * odds);
    }

    function testFuzz_BpsOfNeverExceedsAmount(uint128 amount, uint16 bps) public pure {
        bps = uint16(bound(bps, 0, 10_000));
        assertLe(OddsMath.bpsOf(amount, bps), amount);
    }
}
