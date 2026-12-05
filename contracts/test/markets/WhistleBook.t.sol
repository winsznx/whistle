// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";

import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { OddsMath } from "../../src/libraries/OddsMath.sol";
import { MatchStatus, Outcome, VoidReason } from "../../src/libraries/WhistleTypes.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../../src/markets/WhistleBook.sol";
import { WhistleMarketBase } from "../../src/markets/WhistleMarketBase.sol";
import { MarketsFixture } from "../harnesses/MarketsFixture.sol";
import { MockUSDC } from "../harnesses/MockUSDC.sol";

contract WhistleBookTest is MarketsFixture {
    uint128 internal constant STAKE = 5e6;
    uint32 internal constant HOME_ODDS = 22_815;
    uint32 internal constant AWAY_ODDS = 30_097;
    uint128 internal constant LIAB = 6_407_500;

    function setUp() public override {
        super.setUp();
        _kickOff();
    }

    // ---------------------------------------------------------------- F-04 AC1: placement checks

    function test_F04_AC1_PlaceBetQueuesWithSnapshot() public {
        uint64 q = relay.nowMs();
        vm.expectEmit(address(book));
        emit WhistleBook.BetQueued(1, alice, MATCH, Outcome.HOME, STAKE, HOME_ODDS, 1, q, q + DELAY_PLUS_SKEW);
        uint256 id = _bet(alice, STAKE);

        assertEq(id, 1);
        assertEq(book.nextBetId(), 2);
        WhistleBook.Bet memory b = book.getBet(id);
        assertEq(b.bettor, alice);
        assertEq(b.matchId, MATCH);
        assertEq(uint8(b.outcome), uint8(Outcome.HOME));
        assertEq(uint8(b.state), uint8(WhistleBook.BetState.QUEUED));
        assertEq(b.seq, 1);
        assertEq(b.odds, HOME_ODDS);
        assertEq(b.stake, STAKE);
        assertEq(b.queuedAtMs, q);
        assertEq(b.delayPlusSkewMs, DELAY_PLUS_SKEW);
        assertEq(b.maxWaitMs, 15_000);
        assertEq(book.queueLength(MATCH), 1);
        uint256[] memory mine = book.betsOf(alice);
        assertEq(mine.length, 1);
        assertEq(mine[0], 1);
    }

    function test_RevertWhen_F04_AC1_MatchNotMirrored() public {
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, uint32(99)));
        vm.prank(alice);
        book.placeBet(99, Outcome.HOME, STAKE, 0);
    }

    function test_RevertWhen_F04_AC1_BetStop() public {
        _goal(1, 0);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _bet(alice, STAKE);
    }

    function test_RevertWhen_F04_AC1_NoHeartbeatYet() public {
        relay.play(7, true, MatchStatus.LIVE, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.PriceStale.selector, type(uint64).max));
        vm.prank(alice);
        book.placeBet(7, Outcome.HOME, STAKE, 0);
    }

    function test_RevertWhen_F04_AC1_PriceStale() public {
        _advance(4001);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.PriceStale.selector, uint64(4001)));
        _bet(alice, STAKE);
    }

    function test_F04_AC1_PriceAgeAtLimitAccepted() public {
        _advance(4000);
        _bet(alice, STAKE);
        assertEq(book.queueLength(MATCH), 1);
    }

    function test_RevertWhen_F04_AC1_NoTickSinceBetStart() public {
        _goal(1, 0);
        relay.play(MATCH, true, MatchStatus.LIVE, 1, 0);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.PriceNotUpdated.selector, MATCH));
        _bet(alice, STAKE);
        relay.heartbeat(MATCH, odds);
        _bet(alice, STAKE);
    }

    function test_F04_AC4_TickOlderThanLastPlayNeverClears() public {
        uint64 q = relay.nowMs();
        uint256 id = _bet(alice, STAKE);
        _advance(5000);
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        m.lastPlayPublisherMs = q + 6000;
        relay.setMirror(MATCH, m);
        relay.heartbeatAt(MATCH, m.seq, true, odds, q + 5000);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.QUEUED));
    }

    function test_RevertWhen_F04_AC1_StakeBelowMin() public {
        vm.expectRevert(WhistleBook.StakeOutOfRange.selector);
        _bet(alice, 0.5e6 - 1);
    }

    function test_RevertWhen_F04_AC1_StakeAboveMax() public {
        vm.expectRevert(WhistleBook.StakeOutOfRange.selector);
        _bet(alice, 5e6 + 1);
    }

    function testFuzz_F04_AC1_StakeBounds(uint128 stake) public {
        stake = uint128(bound(stake, 0, 20e6));
        bool inRange = stake >= 0.5e6 && stake <= 5e6;
        if (!inRange) vm.expectRevert(WhistleBook.StakeOutOfRange.selector);
        _bet(alice, stake);
        if (inRange) {
            assertEq(usdc.balanceOf(address(book)), stake);
            assertEq(vault.reserved(), OddsMath.liability(stake, HOME_ODDS));
        }
    }

    function test_RevertWhen_F04_AC1_OddsBelowMin() public {
        vm.expectRevert(abi.encodeWithSelector(WhistleBook.OddsBelowMin.selector, HOME_ODDS, HOME_ODDS + 1));
        vm.prank(alice);
        book.placeBet(MATCH, Outcome.HOME, STAKE, HOME_ODDS + 1);
    }

    function test_RevertWhen_F04_AC1_HouseCannotCover() public {
        uint256 shares = vault.balanceOf(lp);
        vm.prank(lp);
        vault.redeem(shares, lp, lp);
        vm.expectRevert(WhistleBook.HouseCannotCover.selector);
        _bet(alice, STAKE);
    }

    function test_RevertWhen_F04_AC1_ExposureLimit() public {
        book.setMaxQueuedPerAccount(10);
        for (uint256 i; i < 7; ++i) {
            _bet(alice, STAKE);
        }
        assertEq(book.exposure(MATCH, Outcome.HOME), 7 * LIAB);
        vm.expectRevert(WhistleBook.ExposureLimit.selector);
        _bet(alice, STAKE);
        vm.prank(alice);
        book.placeBet(MATCH, Outcome.DRAW, STAKE, 0);
    }

    function test_RevertWhen_F04_AC1_Paused() public {
        book.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _bet(alice, STAKE);
        book.unpause();
        _bet(alice, STAKE);
    }

    function test_RevertWhen_F04_AC1_MatchResolved() public {
        _fullTime(1, 0);
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        m.open = true;
        relay.setMirror(MATCH, m);
        relay.heartbeat(MATCH, odds);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _bet(alice, STAKE);
    }

    function test_RevertWhen_F04_AC1_NoPrice() public {
        relay.heartbeat(MATCH, [uint32(0), 34_000, 31_000]);
        vm.expectRevert(abi.encodeWithSelector(WhistleBook.NoPrice.selector, MATCH, Outcome.HOME));
        _bet(alice, STAKE);
    }

    function test_RevertWhen_QueueFull() public {
        book.setParams(300, 0.01e6, 5e6, 1_000_000e6, 3000, 500, 15_000, 4000);
        book.setMaxQueuedPerAccount(50);
        for (uint256 i; i < book.MAX_QUEUE(); ++i) {
            _bet(_account(i / 50), 0.01e6);
        }
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.QueueFull.selector, MATCH));
        _bet(alice, 0.01e6);
    }

    // ---------------------------------------------------------------- L2: final mirror status closes the book

    /// @dev The book's own onPlay for the final Play failed (or has not run), so only the mirror knows the match is
    /// over. Even a mirror that still says open must not take bets.
    function testFuzz_L2_RevertWhen_MirrorFinalButBookNotYet(bool abandonedMatch) public {
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        m.status = abandonedMatch ? MatchStatus.ABANDONED : MatchStatus.FINISHED;
        relay.setMirror(MATCH, m);
        assertTrue(m.open);
        assertFalse(book.resolved(MATCH) || book.abandoned(MATCH));
        (,,, bool open) = book.quote(MATCH, Outcome.HOME);
        assertFalse(open);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _bet(alice, STAKE);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        vm.prank(alice);
        controlBook.placeBet(MATCH, Outcome.HOME, STAKE, 0);
    }

    // ---------------------------------------------------------------- L3: per-account queue limit

    function test_L3_RevertWhen_SixthQueuedBetFromOneAccount() public {
        assertEq(book.maxQueuedPerAccount(), 5);
        for (uint256 i; i < 5; ++i) {
            _bet(alice, 0.5e6);
        }
        assertEq(book.queuedBy(MATCH, alice), 5);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.TooManyQueued.selector, MATCH));
        _bet(alice, 0.5e6);
        _bet(bob, 0.5e6);
        assertEq(book.queuedBy(MATCH, bob), 1);
    }

    function test_L3_MatchedAndVoidedBetsFreeQueueSlots() public {
        for (uint256 i; i < 5; ++i) {
            _bet(alice, 0.5e6);
        }
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(book.queuedBy(MATCH, alice), 0);
        for (uint256 i; i < 5; ++i) {
            _bet(alice, 0.5e6);
        }
        assertEq(book.queuedBy(MATCH, alice), 5);
        _goal(1, 0);
        assertEq(book.queuedBy(MATCH, alice), 0);
        assertEq(book.queueLength(MATCH), 0);
    }

    function test_L3_TimedOutBetsFreeQueueSlots() public {
        _bet(alice, 0.5e6);
        _advance(TIMEOUT_AFTER + 1);
        book.processQueue(MATCH, 10);
        assertEq(book.queuedBy(MATCH, alice), 0);
    }

    function test_L3_LimitIsPerMatch() public {
        for (uint256 i; i < 5; ++i) {
            _bet(alice, 0.5e6);
        }
        uint32 other = MATCH + 1;
        relay.play(other, true, MatchStatus.LIVE, 0, 0);
        relay.heartbeat(other, odds);
        vm.prank(alice);
        book.placeBet(other, Outcome.HOME, 0.5e6, 0);
        assertEq(book.queuedBy(other, alice), 1);
    }

    function test_L3_ControlBookHasNoQueueLimit() public {
        for (uint256 i; i < 7; ++i) {
            vm.prank(alice);
            controlBook.placeBet(MATCH, Outcome.HOME, 0.5e6, 0);
        }
        assertEq(controlBook.queuedBy(MATCH, alice), 0);
    }

    function test_L3_LoweringLimitBlocksNewBetsOnlyAndQueuedStillClear() public {
        for (uint256 i; i < 4; ++i) {
            _bet(alice, 0.5e6);
        }
        book.setMaxQueuedPerAccount(2);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.TooManyQueued.selector, MATCH));
        _bet(alice, 0.5e6);
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(book.matchedCount(MATCH), 4);
        assertEq(book.queuedBy(MATCH, alice), 0);
        _bet(alice, 0.5e6);
    }

    function testFuzz_L3_SetMaxQueuedPerAccount(uint16 v) public {
        if (v < 1 || v > 50) {
            vm.expectRevert(WhistleMarketBase.ParamOutOfBounds.selector);
            book.setMaxQueuedPerAccount(v);
            return;
        }
        vm.expectEmit(address(book));
        emit WhistleMarketBase.MaxQueuedPerAccountSet(v);
        book.setMaxQueuedPerAccount(v);
        assertEq(book.maxQueuedPerAccount(), v);
    }

    function test_RevertWhen_L3_SetMaxQueuedPerAccountNotOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        book.setMaxQueuedPerAccount(10);
    }

    // ---------------------------------------------------------------- F-04 AC2: book odds

    function test_F04_AC2_QuoteUsesFloorFormula() public {
        (uint32 bookOdds, uint32 fair, uint64 age, bool open) = book.quote(MATCH, Outcome.HOME);
        assertEq(bookOdds, HOME_ODDS);
        assertEq(fair, 23_500);
        assertEq(age, 0);
        assertTrue(open);

        book.setParams(0, 0.5e6, 5e6, 50e6, 3000, 500, 15_000, 4000);
        (bookOdds,,,) = book.quote(MATCH, Outcome.HOME);
        assertEq(bookOdds, 23_500);
    }

    function test_F04_AC2_QuoteUnknownMatch() public view {
        (uint32 bookOdds, uint32 fair, uint64 age, bool open) = book.quote(42, Outcome.AWAY);
        assertEq(bookOdds, 0);
        assertEq(fair, 0);
        assertEq(age, type(uint64).max);
        assertFalse(open);
    }

    function test_F04_AC2_BetGetsMarginedOddsFloored() public {
        relay.heartbeat(MATCH, [uint32(10_200), 34_000, 31_000]);
        uint256 id = _bet(alice, STAKE);
        assertEq(book.getBet(id).odds, 10_100);
    }

    // ---------------------------------------------------------------- F-04 AC3: money at queue time

    function test_F04_AC3_StakePulledAndLiabilityReserved() public {
        uint256 before = usdc.balanceOf(alice);
        _bet(alice, STAKE);
        assertEq(usdc.balanceOf(alice), before - STAKE);
        assertEq(usdc.balanceOf(address(book)), STAKE);
        assertEq(vault.reserved(), LIAB);
        assertEq(vault.freeAssets(), SEED - LIAB);
        assertEq(book.exposure(MATCH, Outcome.HOME), LIAB);
    }

    // ---------------------------------------------------------------- F-04 AC4: processQueue safety rule

    function test_F04_AC4_MatchesWhenHeartbeatClears() public {
        uint64 q = relay.nowMs();
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW - 1);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.QUEUED));

        _advance(1);
        vm.expectEmit(address(book));
        emit WhistleBook.BetMatched(id, MATCH, q + DELAY_PLUS_SKEW, q + DELAY_PLUS_SKEW);
        relay.heartbeat(MATCH, odds);

        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
        assertEq(book.matchedCount(MATCH), 1);
        assertEq(book.queueLength(MATCH), 0);
        assertEq(vault.reserved(), LIAB);
        assertEq(usdc.balanceOf(address(book)), STAKE);
    }

    function test_F04_AC4_NotMatchedWhileSourceTimeTooEarly() public {
        uint64 q = relay.nowMs();
        uint256 id = _bet(alice, STAKE);
        _advance(5000);
        relay.heartbeatAt(MATCH, 1, true, odds, q + DELAY_PLUS_SKEW - 1);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.QUEUED));
        relay.heartbeatAt(MATCH, 1, true, odds, q + DELAY_PLUS_SKEW);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
    }

    function test_F04_AC4_VoidsPlayChangedWhenTickCarriesHigherSeq() public {
        uint256 id = _bet(alice, STAKE);
        uint256 before = usdc.balanceOf(alice);
        _advance(1000);
        vm.expectEmit(address(book));
        emit WhistleBook.BetVoided(id, MATCH, VoidReason.PLAY_CHANGED, relay.nowMs());
        relay.heartbeatAt(MATCH, 2, false, odds, relay.nowMs());

        WhistleBook.Bet memory b = book.getBet(id);
        assertEq(uint8(b.state), uint8(WhistleBook.BetState.VOIDED));
        assertEq(uint8(b.voidReason), uint8(VoidReason.PLAY_CHANGED));
        assertEq(usdc.balanceOf(alice), before + STAKE);
        assertEq(vault.reserved(), 0);
        assertEq(book.exposure(MATCH, Outcome.HOME), 0);
        assertEq(book.voidedPlayChangedCount(), 1);
    }

    function test_F04_AC4_VoidsTimeoutWhenFeedQuiet() public {
        uint256 id = _bet(alice, STAKE);
        _advance(TIMEOUT_AFTER);
        (uint16 processed, uint16 remaining) = book.processQueue(MATCH, 25);
        assertEq(processed, 0);
        assertEq(remaining, 1);

        _advance(1);
        vm.expectEmit(address(book));
        emit WhistleBook.BetVoided(id, MATCH, VoidReason.TIMEOUT, relay.nowMs());
        vm.prank(bob);
        (processed, remaining) = book.processQueue(MATCH, 25);
        assertEq(processed, 1);
        assertEq(remaining, 0);
        assertEq(uint8(book.getBet(id).voidReason), uint8(VoidReason.TIMEOUT));
        assertEq(book.voidedPlayChangedCount(), 0);
    }

    function test_F04_AC4_TimeoutWinsOverLateClearingTick() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(TIMEOUT_AFTER + 1);
        assertEq(uint8(book.getBet(id).voidReason), uint8(VoidReason.TIMEOUT));
    }

    function test_F04_AC4_FifoStopsAtFirstNotDue() public {
        uint256 first = _bet(alice, STAKE);
        _advance(1000);
        uint256 second = _bet(bob, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW - 1000);
        assertEq(uint8(book.getBet(first).state), uint8(WhistleBook.BetState.MATCHED));
        assertEq(uint8(book.getBet(second).state), uint8(WhistleBook.BetState.QUEUED));
        (uint16 processed, uint16 remaining) = book.processQueue(MATCH, 25);
        assertEq(processed, 0);
        assertEq(remaining, 1);
    }

    function test_F04_AC4_FifoHoldsLaterItemThatIsAlreadyClear() public {
        uint64 q = relay.nowMs();
        uint256 first = _bet(alice, STAKE);
        book.setParams(300, 0.5e6, 5e6, 50e6, 500, 500, 15_000, 4000);
        uint256 second = _bet(bob, STAKE);
        assertEq(book.getBet(second).delayPlusSkewMs, 1000);

        relay.heartbeatAt(MATCH, 1, true, odds, q + 1000);
        assertEq(uint8(book.getBet(first).state), uint8(WhistleBook.BetState.QUEUED));
        assertEq(uint8(book.getBet(second).state), uint8(WhistleBook.BetState.QUEUED));

        relay.heartbeatAt(MATCH, 1, true, odds, q + DELAY_PLUS_SKEW);
        assertEq(uint8(book.getBet(first).state), uint8(WhistleBook.BetState.MATCHED));
        assertEq(uint8(book.getBet(second).state), uint8(WhistleBook.BetState.MATCHED));
    }

    function test_F04_AC4_InFlightBetKeepsSnapshotAfterParamChange() public {
        uint256 id = _bet(alice, STAKE);
        book.setParams(300, 0.5e6, 5e6, 50e6, 15_000, 5000, 120_000, 4000);
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
    }

    function test_F04_AC4_BoundedByMaxItemsWithCursor() public {
        for (uint256 i; i < 5; ++i) {
            _bet(alice, 1e6);
        }
        _advance(TIMEOUT_AFTER + 1);
        (uint16 processed, uint16 remaining) = book.processQueue(MATCH, 0);
        assertEq(processed, 0);
        assertEq(remaining, 5);
        (processed, remaining) = book.processQueue(MATCH, 2);
        assertEq(processed, 2);
        assertEq(remaining, 3);
        (processed, remaining) = book.processQueue(MATCH, 2);
        assertEq(processed, 2);
        assertEq(remaining, 1);
        (processed, remaining) = book.processQueue(MATCH, 2);
        assertEq(processed, 1);
        assertEq(remaining, 0);
        (processed, remaining) = book.processQueue(MATCH, 2);
        assertEq(processed, 0);
        assertEq(remaining, 0);
        assertEq(vault.reserved(), 0);
    }

    function test_F04_AC4_GasCappedCallStopsEarlyAndKeepsProgress() public {
        book.setMaxQueuedPerAccount(10);
        for (uint256 i; i < 10; ++i) {
            _bet(alice, 1e6);
        }
        _advance(TIMEOUT_AFTER + 1);
        (uint16 processed, uint16 remaining) = book.processQueue{ gas: 200_000 }(MATCH, 25);
        assertGt(processed, 0);
        assertLt(processed, 10);
        assertEq(remaining, 10 - processed);
        assertEq(book.queueLength(MATCH), remaining);
        book.processQueue(MATCH, 25);
        assertEq(book.queueLength(MATCH), 0);
    }

    function test_F04_AC6_GasCappedSettleKeepsProgress() public {
        book.setMaxQueuedPerAccount(10);
        for (uint256 i; i < 10; ++i) {
            vm.prank(alice);
            book.placeBet(MATCH, Outcome.AWAY, 1e6, 0);
        }
        _advanceAndTick(DELAY_PLUS_SKEW);
        relay.setMaxItemsPerCall(0);
        _fullTime(1, 0);
        book.settleMatched{ gas: 190_000 }(MATCH, 25);
        uint256 cursor = book.settleCursor(MATCH);
        assertGt(cursor, 0);
        assertLt(cursor, 10);
        book.settleMatched(MATCH, 25);
        assertEq(book.settleCursor(MATCH), 10);
        assertEq(vault.reserved(), 0);
    }

    // ---------------------------------------------------------------- F-04 AC5: onPlay voids

    function test_F04_AC5_OnPlayVoidsLowerSeq() public {
        uint256 a = _bet(alice, STAKE);
        uint256 b = _bet(bob, STAKE);
        _advance(1200);
        vm.expectEmit(address(book));
        emit WhistleBook.BetVoided(a, MATCH, VoidReason.PLAY_CHANGED, relay.nowMs());
        vm.expectEmit(address(book));
        emit WhistleBook.BetVoided(b, MATCH, VoidReason.PLAY_CHANGED, relay.nowMs());
        _goal(1, 0);
        assertEq(book.queueLength(MATCH), 0);
        assertEq(vault.reserved(), 0);
        assertEq(usdc.balanceOf(address(book)), 0);
        assertEq(book.voidedPlayChangedCount(), 2);
        assertEq(relay.marketCallFailures(), 0);
    }

    function test_F04_AC5_OnPlayBoundedCursorContinues() public {
        relay.setMaxItemsPerCall(2);
        for (uint256 i; i < 5; ++i) {
            _bet(alice, 1e6);
        }
        _goal(1, 0);
        assertEq(book.queueLength(MATCH), 3);
        relay.play(MATCH, true, MatchStatus.LIVE, 1, 0);
        assertEq(book.queueLength(MATCH), 1);
        book.processQueue(MATCH, 2);
        assertEq(book.queueLength(MATCH), 0);
        assertEq(book.voidedPlayChangedCount(), 5);
    }

    function test_F04_AC5_BetAfterBetStartMatchesWithNewSeq() public {
        _goal(1, 0);
        uint32 seq = _betStart();
        uint256 id = _bet(alice, STAKE);
        assertEq(book.getBet(id).seq, seq);
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
    }

    function test_RevertWhen_OnPlayNotRelay() public {
        vm.expectRevert(WhistleMarketBase.NotRelay.selector);
        book.onPlay(MATCH, 2, false, MatchStatus.LIVE, 1, 0, 25);
    }

    // ---------------------------------------------------------------- F-04 AC6: full-time and claims

    function test_F04_AC6_FullTimeSettlesAndWinnerClaims() public {
        uint256 a = _bet(alice, STAKE);
        vm.prank(bob);
        uint256 b = book.placeBet(MATCH, Outcome.AWAY, STAKE, 0);
        _advanceAndTick(DELAY_PLUS_SKEW);
        uint128 bobLiab = OddsMath.liability(STAKE, AWAY_ODDS);
        assertEq(vault.reserved(), LIAB + bobLiab);

        vm.expectEmit(address(book));
        emit WhistleMarketBase.MatchResolved(MATCH, Outcome.HOME, 2, 1);
        _fullTime(2, 1);

        assertTrue(book.resolved(MATCH));
        assertEq(uint8(book.result(MATCH)), uint8(Outcome.HOME));
        assertEq(uint8(book.getBet(a).state), uint8(WhistleBook.BetState.WON));
        assertEq(uint8(book.getBet(b).state), uint8(WhistleBook.BetState.LOST));
        assertEq(usdc.balanceOf(address(vault)), SEED + STAKE);
        assertEq(vault.reserved(), LIAB);
        assertEq(book.settleCursor(MATCH), 2);

        uint256 before = usdc.balanceOf(alice);
        uint256[] memory ids = new uint256[](1);
        ids[0] = a;
        uint128 expected = OddsMath.payout(STAKE, HOME_ODDS);
        vm.expectEmit(address(book));
        emit WhistleBook.Claimed(a, alice, expected);
        vm.prank(alice);
        book.claim(ids);

        assertEq(expected, 11_407_500);
        assertEq(usdc.balanceOf(alice), before + expected);
        assertEq(uint8(book.getBet(a).state), uint8(WhistleBook.BetState.CLAIMED));
        assertEq(vault.reserved(), 0);
        assertEq(usdc.balanceOf(address(book)), 0);
        assertEq(usdc.balanceOf(address(vault)), SEED + STAKE - LIAB);
        assertEq(book.exposure(MATCH, Outcome.HOME), 0);
        assertEq(book.exposure(MATCH, Outcome.AWAY), 0);
    }

    function test_F04_AC6_ClaimRoundsPayoutDownAndReleasesDust() public {
        uint128 stake = 500_001;
        uint256 id = _bet(alice, stake);
        _advanceAndTick(DELAY_PLUS_SKEW);
        _fullTime(1, 0);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        book.claim(ids);
        assertEq(usdc.balanceOf(alice) - before, OddsMath.payout(stake, HOME_ODDS));
        assertEq(vault.reserved(), 0);
        assertEq(usdc.balanceOf(address(book)), 0);
    }

    function testFuzz_F04_AC6_ResultFromScore(uint8 homeGoals, uint8 awayGoals) public {
        homeGoals = uint8(bound(homeGoals, 0, 12));
        awayGoals = uint8(bound(awayGoals, 0, 12));
        _fullTime(homeGoals, awayGoals);
        Outcome expected = homeGoals > awayGoals ? Outcome.HOME : homeGoals == awayGoals ? Outcome.DRAW : Outcome.AWAY;
        assertEq(uint8(book.result(MATCH)), uint8(expected));
        assertEq(uint8(exchange.result(MATCH)), uint8(expected));
    }

    function test_F04_AC6_QueuedBetsVoidAtFullTime() public {
        uint256 id = _bet(alice, STAKE);
        _fullTime(0, 0);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.VOIDED));
        assertEq(uint8(book.getBet(id).voidReason), uint8(VoidReason.PLAY_CHANGED));
    }

    function test_F04_AC6_SettleMatchedPermissionless() public {
        relay.setMaxItemsPerCall(0);
        uint256 id = _bet(alice, STAKE);
        relay.setMaxItemsPerCall(25);
        _advanceAndTick(DELAY_PLUS_SKEW);
        relay.setMaxItemsPerCall(0);
        _fullTime(0, 1);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));

        vm.expectEmit(address(book));
        emit WhistleBook.BetSettled(id, MATCH, false, relay.nowMs());
        vm.prank(bob);
        book.settleMatched(MATCH, 10);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.LOST));
        assertEq(vault.reserved(), 0);
        assertEq(usdc.balanceOf(address(vault)), SEED + STAKE);

        book.settleMatched(MATCH, 10);
        assertEq(book.settleCursor(MATCH), 1);
    }

    function test_F04_AC6_ClaimMatchedWinnerBeforeSettle() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        relay.setMaxItemsPerCall(0);
        _fullTime(3, 0);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(alice);
        book.claim(ids);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.CLAIMED));
        book.settleMatched(MATCH, 10);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.CLAIMED));
        assertEq(vault.reserved(), 0);
    }

    function test_F04_AC6_SettleSyncsResultWhenFullTimePlayWasLost() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        m.seq += 1;
        m.open = false;
        m.status = MatchStatus.FINISHED;
        m.homeGoals = 1;
        relay.setMirror(MATCH, m);
        book.settleMatched(MATCH, 10);
        assertTrue(book.resolved(MATCH));
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.WON));
    }

    function test_F04_AC6_ProcessQueueSyncsResultFromMirror() public {
        uint256 id = _bet(alice, STAKE);
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        m.seq += 1;
        m.status = MatchStatus.FINISHED;
        relay.setMirror(MATCH, m);
        book.processQueue(MATCH, 10);
        assertTrue(book.resolved(MATCH));
        assertEq(uint8(book.getBet(id).voidReason), uint8(VoidReason.PLAY_CHANGED));
    }

    function test_RevertWhen_SettleBeforeResolution() public {
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.NotResolved.selector, MATCH));
        book.settleMatched(MATCH, 10);
    }

    function test_RevertWhen_ClaimLosingBet() public {
        vm.prank(alice);
        uint256 id = book.placeBet(MATCH, Outcome.DRAW, STAKE, 0);
        _advanceAndTick(DELAY_PLUS_SKEW);
        relay.setMaxItemsPerCall(0);
        _fullTime(1, 0);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.expectRevert(abi.encodeWithSelector(WhistleBook.NotClaimable.selector, id));
        vm.prank(alice);
        book.claim(ids);
    }

    function test_RevertWhen_ClaimUnresolvedMatchedBet() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.expectRevert(abi.encodeWithSelector(WhistleBook.NotClaimable.selector, id));
        vm.prank(alice);
        book.claim(ids);
    }

    // ---------------------------------------------------------------- F-04 AC7: abandonment

    function test_F04_AC7_AbandonVoidsQueuedAndMatched() public {
        uint256 matched = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        uint256 queued = _bet(bob, STAKE);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 bobBefore = usdc.balanceOf(bob);

        vm.expectEmit(address(book));
        emit WhistleMarketBase.MatchAbandoned(MATCH);
        _abandon();

        assertTrue(book.abandoned(MATCH));
        assertEq(uint8(book.getBet(matched).voidReason), uint8(VoidReason.MATCH_ABANDONED));
        assertEq(uint8(book.getBet(queued).voidReason), uint8(VoidReason.MATCH_ABANDONED));
        assertEq(usdc.balanceOf(alice), aliceBefore + STAKE);
        assertEq(usdc.balanceOf(bob), bobBefore + STAKE);
        assertEq(vault.reserved(), 0);
        assertEq(usdc.balanceOf(address(book)), 0);
        assertEq(usdc.balanceOf(address(vault)), SEED);
    }

    function test_F04_AC7_AbandonBoundedThenSettleMatched() public {
        for (uint256 i; i < 3; ++i) {
            _bet(alice, 1e6);
        }
        _advanceAndTick(DELAY_PLUS_SKEW);
        _bet(bob, 1e6);
        relay.setMaxItemsPerCall(1);
        _abandon();
        assertEq(book.queueLength(MATCH), 0);
        assertEq(book.settleCursor(MATCH), 0);
        book.settleMatched(MATCH, 2);
        assertEq(book.settleCursor(MATCH), 2);
        book.settleMatched(MATCH, 2);
        assertEq(vault.reserved(), 0);
        assertEq(usdc.balanceOf(address(book)), 0);
    }

    function test_F04_AC7_AbandonAfterResolutionIgnored() public {
        _fullTime(1, 0);
        relay.play(MATCH, false, MatchStatus.ABANDONED, 1, 0);
        assertTrue(book.resolved(MATCH));
        assertFalse(book.abandoned(MATCH));
    }

    // ---------------------------------------------------------------- F-04 AC8: control market

    function test_F04_AC8_ControlMatchesAtPlacement() public {
        assertFalse(controlBook.DELAY_ENABLED());
        uint64 q = relay.nowMs();
        vm.expectEmit(address(controlBook));
        emit WhistleBook.BetQueued(1, alice, MATCH, Outcome.HOME, STAKE, HOME_ODDS, 1, q, q);
        vm.expectEmit(address(controlBook));
        emit WhistleBook.BetMatched(1, MATCH, q, relay.mirror(MATCH).lastTickPublisherMs);
        vm.prank(alice);
        uint256 id = controlBook.placeBet(MATCH, Outcome.HOME, STAKE, 0);
        assertEq(uint8(controlBook.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
        assertEq(controlBook.getBet(id).delayPlusSkewMs, 0);
        assertEq(controlBook.queueLength(MATCH), 0);
        assertEq(controlBook.matchedCount(MATCH), 1);
        assertEq(controlVault.reserved(), LIAB);
    }

    function test_F04_AC8_ControlIgnoresPlayVoidsSnipeWins() public {
        vm.prank(alice);
        uint256 id = controlBook.placeBet(MATCH, Outcome.HOME, STAKE, 0);
        uint256 whistleId = _bet(alice, STAKE);
        _advance(1500);
        _goal(1, 0);
        assertEq(uint8(controlBook.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
        assertEq(uint8(book.getBet(whistleId).state), uint8(WhistleBook.BetState.VOIDED));
        _betStart();
        _fullTime(1, 0);
        assertEq(uint8(controlBook.getBet(id).state), uint8(WhistleBook.BetState.WON));
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(alice);
        controlBook.claim(ids);
        assertEq(usdc.balanceOf(address(controlVault)), SEED - LIAB);
    }

    function test_F04_AC8_ControlAbandonRefunds() public {
        vm.prank(alice);
        uint256 id = controlBook.placeBet(MATCH, Outcome.HOME, STAKE, 0);
        _abandon();
        assertEq(uint8(controlBook.getBet(id).voidReason), uint8(VoidReason.MATCH_ABANDONED));
        assertEq(controlVault.reserved(), 0);
    }

    // ---------------------------------------------------------------- F-04 AC9: once only

    function test_F04_AC9_NoDoubleMatch() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        _advanceAndTick(1000);
        (uint16 processed,) = book.processQueue(MATCH, 25);
        assertEq(processed, 0);
        assertEq(book.matchedCount(MATCH), 1);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
    }

    function test_RevertWhen_F04_AC9_ClaimTwice() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        _fullTime(1, 0);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(alice);
        book.claim(ids);
        vm.expectRevert(abi.encodeWithSelector(WhistleBook.NotClaimable.selector, id));
        vm.prank(alice);
        book.claim(ids);
    }

    function test_RevertWhen_F04_AC9_DuplicateIdInOneClaim() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        _fullTime(1, 0);
        uint256[] memory ids = new uint256[](2);
        ids[0] = id;
        ids[1] = id;
        vm.expectRevert(abi.encodeWithSelector(WhistleBook.NotClaimable.selector, id));
        vm.prank(alice);
        book.claim(ids);
    }

    function test_RevertWhen_ClaimNotBettor() public {
        uint256 id = _bet(alice, STAKE);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.expectRevert(abi.encodeWithSelector(WhistleBook.NotBettor.selector, id));
        vm.prank(bob);
        book.claim(ids);
    }

    // ---------------------------------------------------------------- permit

    function test_PlaceBetWithPermit() public {
        (address carol, uint256 key) = makeAddrAndKey("carol");
        usdc.mint(carol, STAKE);
        (uint8 v, bytes32 r, bytes32 s) = _permitSig(carol, key, STAKE, block.timestamp + 60);
        vm.prank(carol);
        uint256 id = book.placeBetWithPermit(MATCH, Outcome.HOME, STAKE, 0, block.timestamp + 60, v, r, s);
        assertEq(book.getBet(id).bettor, carol);
        assertEq(usdc.balanceOf(address(book)), STAKE);
    }

    function test_PlaceBetWithPermitAfterPermitFrontRun() public {
        (address carol, uint256 key) = makeAddrAndKey("carol");
        usdc.mint(carol, STAKE);
        uint256 deadline = block.timestamp + 60;
        (uint8 v, bytes32 r, bytes32 s) = _permitSig(carol, key, STAKE, deadline);
        usdc.permit(carol, address(book), STAKE, deadline, v, r, s);
        vm.prank(carol);
        book.placeBetWithPermit(MATCH, Outcome.HOME, STAKE, 0, deadline, v, r, s);
        assertEq(usdc.balanceOf(address(book)), STAKE);
    }

    function test_RevertWhen_PermitInvalidAndNoAllowance() public {
        (address carol,) = makeAddrAndKey("carol");
        usdc.mint(carol, STAKE);
        vm.expectRevert(WhistleBook.PermitFailed.selector);
        vm.prank(carol);
        book.placeBetWithPermit(MATCH, Outcome.HOME, STAKE, 0, block.timestamp + 60, 27, bytes32(0), bytes32(0));
    }

    // ---------------------------------------------------------------- pull payments

    function test_VoidRefundToBlockedAddressIsOwed() public {
        _bet(alice, STAKE);
        usdc.setBlocked(alice, true);
        vm.expectEmit(address(book));
        emit WhistleMarketBase.PaymentDeferred(alice, STAKE);
        _goal(1, 0);
        assertEq(relay.marketCallFailures(), 0);
        assertEq(book.owed(alice), STAKE);
        assertEq(book.totalOwed(), STAKE);
        assertEq(usdc.balanceOf(address(book)), STAKE);

        usdc.setBlocked(alice, false);
        uint256 before = usdc.balanceOf(alice);
        vm.expectEmit(address(book));
        emit WhistleMarketBase.OwedWithdrawn(alice, STAKE);
        vm.prank(alice);
        book.withdrawOwed();
        assertEq(usdc.balanceOf(alice), before + STAKE);
        assertEq(book.totalOwed(), 0);
        assertEq(usdc.balanceOf(address(book)), 0);
    }

    function test_ClaimToBlockedAddressIsOwed() public {
        uint256 id = _bet(alice, STAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        _fullTime(1, 0);
        usdc.setBlocked(alice, true);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(alice);
        book.claim(ids);
        assertEq(book.owed(alice), OddsMath.payout(STAKE, HOME_ODDS));
        assertEq(usdc.balanceOf(address(book)), book.totalOwed());
    }

    function test_RevertWhen_WithdrawOwedNothing() public {
        vm.expectRevert(WhistleMarketBase.NothingOwed.selector);
        vm.prank(alice);
        book.withdrawOwed();
    }

    // ---------------------------------------------------------------- admin and views

    function test_PausedStillProcessesQueue() public {
        uint256 id = _bet(alice, STAKE);
        book.pause();
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
    }

    function test_SetParamsEmitsAndStores() public {
        vm.expectEmit(address(book));
        emit WhistleBook.ParamsSet(150, 1e6, 10e6, 100e6, 2500, 250, 20_000, 5000);
        book.setParams(150, 1e6, 10e6, 100e6, 2500, 250, 20_000, 5000);
        assertEq(book.marginBps(), 150);
        assertEq(book.minStake(), 1e6);
        assertEq(book.maxStake(), 10e6);
        assertEq(book.maxExposurePerOutcome(), 100e6);
        assertEq(book.betDelayMs(), 2500);
        assertEq(book.skewMs(), 250);
        assertEq(book.maxWaitMs(), 20_000);
        assertEq(book.maxPriceAgeMs(), 5000);
    }

    function test_RevertWhen_SetParamsOutOfBounds() public {
        _expectBadParams(2001, 0.5e6, 5e6, 50e6, 3000, 500, 15_000, 4000);
        _expectBadParams(300, 9999, 5e6, 50e6, 3000, 500, 15_000, 4000);
        _expectBadParams(300, 2e6, 1e6, 50e6, 3000, 500, 15_000, 4000);
        _expectBadParams(300, 0.5e6, 10_000e6 + 1, 50e6, 3000, 500, 15_000, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 0, 3000, 500, 15_000, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 1_000_000e6 + 1, 3000, 500, 15_000, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 50e6, 499, 500, 15_000, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 50e6, 15_001, 500, 15_000, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 50e6, 3000, 5001, 15_000, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 50e6, 3000, 500, 4999, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 50e6, 3000, 500, 120_001, 4000);
        _expectBadParams(300, 0.5e6, 5e6, 50e6, 3000, 500, 15_000, 999);
        _expectBadParams(300, 0.5e6, 5e6, 50e6, 3000, 500, 15_000, 30_001);
    }

    function test_RevertWhen_SetParamsNotOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        book.setParams(300, 0.5e6, 5e6, 50e6, 3000, 500, 15_000, 4000);
    }

    function test_RevertWhen_PauseNotOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        book.pause();
    }

    function test_ConstructorWiring() public view {
        assertEq(book.relay(), address(relay));
        assertEq(address(book.RELAY()), address(relay));
        assertEq(address(book.USDC()), address(usdc));
        assertEq(address(book.VAULT()), address(vault));
        assertTrue(book.DELAY_ENABLED());
        assertEq(book.owner(), address(this));
        assertEq(usdc.allowance(address(book), address(vault)), type(uint256).max);
    }

    function test_RevertWhen_ConstructorAssetMismatch() public {
        LiquidityVault other = new LiquidityVault(new MockUSDC(), "x", "x");
        vm.expectRevert(WhistleBook.AssetMismatch.selector);
        new WhistleBook(IWhistleRelay(address(relay)), usdc, other, true);
    }

    function test_RevertWhen_ConstructorZeroAddress() public {
        vm.expectRevert(WhistleMarketBase.ZeroAddress.selector);
        new WhistleBook(IWhistleRelay(address(0)), usdc, vault, true);
    }

    function _expectBadParams(
        uint16 margin,
        uint128 minStake,
        uint128 maxStake,
        uint128 maxExposure,
        uint64 delay,
        uint64 skew,
        uint64 maxWait,
        uint64 maxAge
    ) internal {
        vm.expectRevert(WhistleMarketBase.ParamOutOfBounds.selector);
        book.setParams(margin, minStake, maxStake, maxExposure, delay, skew, maxWait, maxAge);
    }

    function _permitSig(address owner_, uint256 key, uint256 value, uint256 deadline)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                owner_,
                address(book),
                value,
                usdc.nonces(owner_),
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (v, r, s) = vm.sign(key, digest);
    }
}
