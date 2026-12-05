// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";

import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { OddsMath } from "../../src/libraries/OddsMath.sol";
import { MatchStatus, Outcome, VoidReason } from "../../src/libraries/WhistleTypes.sol";
import { WhistleExchange } from "../../src/markets/WhistleExchange.sol";
import { WhistleMarketBase } from "../../src/markets/WhistleMarketBase.sol";
import { MarketsFixture } from "../harnesses/MarketsFixture.sol";

contract WhistleExchangeTest is MarketsFixture {
    uint32 internal constant ODDS = 24_000;
    uint128 internal constant SIZE = 10e6;
    uint128 internal constant LAY_ESCROW = 14e6;
    uint128 internal constant TAKE = 4e6;

    function setUp() public override {
        super.setUp();
        _kickOff();
    }

    // ---------------------------------------------------------------- F-06 AC1: posting

    function test_F06_AC1_PostLayOfferEscrowsLiability() public {
        vm.expectEmit(address(exchange));
        emit WhistleExchange.OfferPosted(
            1, maker, MATCH, Outcome.HOME, WhistleExchange.Side.LAY, ODDS, SIZE, WhistleExchange.Persistence.LAPSE, 1
        );
        uint256 id = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);

        WhistleExchange.Offer memory o = exchange.getOffer(id);
        assertEq(o.maker, maker);
        assertEq(o.matchId, MATCH);
        assertEq(uint8(o.state), uint8(WhistleExchange.OfferState.LIVE));
        assertEq(o.odds, ODDS);
        assertEq(o.seqPosted, 1);
        assertEq(o.sizeRemaining, SIZE);
        assertEq(o.sizeReserved, 0);
        assertEq(o.escrow, LAY_ESCROW);
        assertEq(usdc.balanceOf(address(exchange)), LAY_ESCROW);
        assertTrue(exchange.isOfferLive(id));
        assertEq(exchange.offersOf(maker).length, 1);
        assertEq(exchange.offerCount(MATCH), 1);
        uint256[] memory live = exchange.liveOfferIds(MATCH);
        assertEq(live.length, 1);
        assertEq(live[0], id);
    }

    function test_F06_AC1_PostBackOfferEscrowsStake() public {
        uint256 id = _post(WhistleExchange.Side.BACK, WhistleExchange.Persistence.KEEP);
        assertEq(exchange.getOffer(id).escrow, SIZE);
        assertEq(usdc.balanceOf(address(exchange)), SIZE);
    }

    function test_RevertWhen_F06_AC1_PostDuringBetStop() public {
        _goal(1, 0);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
    }

    function test_RevertWhen_F06_AC1_PostUnknownMatch() public {
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, uint32(5)));
        vm.prank(maker);
        exchange.postOffer(5, Outcome.HOME, WhistleExchange.Side.LAY, ODDS, SIZE, WhistleExchange.Persistence.KEEP);
    }

    function test_RevertWhen_F06_AC1_PostAfterResolution() public {
        _fullTime(0, 0);
        _reopenMirror();
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
    }

    function test_RevertWhen_F06_AC1_OddsOutOfRange() public {
        vm.startPrank(maker);
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.OddsOutOfRange.selector, uint32(10_000)));
        exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, 10_000, SIZE, WhistleExchange.Persistence.KEEP
        );
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.OddsOutOfRange.selector, uint32(10_000_001)));
        exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, 10_000_001, SIZE, WhistleExchange.Persistence.KEEP
        );
        vm.stopPrank();
    }

    function test_RevertWhen_F06_AC1_SizeOutOfRange() public {
        vm.startPrank(maker);
        vm.expectRevert(WhistleExchange.SizeOutOfRange.selector);
        exchange.postOffer(MATCH, Outcome.HOME, WhistleExchange.Side.LAY, ODDS, 0, WhistleExchange.Persistence.KEEP);
        vm.expectRevert(WhistleExchange.SizeOutOfRange.selector);
        exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, ODDS, 0.5e6 - 1, WhistleExchange.Persistence.KEEP
        );
        vm.stopPrank();
    }

    function test_RevertWhen_F06_AC1_PostPaused() public {
        exchange.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
    }

    function testFuzz_F06_AC1_EscrowMath(uint32 odds_, uint128 size, bool lay) public {
        odds_ = uint32(bound(odds_, 10_001, 10_000_000));
        size = uint128(bound(size, 0.5e6, 100e6));
        WhistleExchange.Side side = lay ? WhistleExchange.Side.LAY : WhistleExchange.Side.BACK;
        usdc.mint(maker, 1_000_000e6);
        vm.prank(maker);
        uint256 id = exchange.postOffer(MATCH, Outcome.HOME, side, odds_, size, WhistleExchange.Persistence.KEEP);
        uint128 expected = lay ? OddsMath.liability(size, odds_) : size;
        assertEq(exchange.getOffer(id).escrow, expected);
        assertEq(usdc.balanceOf(address(exchange)), expected);
    }

    // ---------------------------------------------------------------- F-06 AC2: takes under the safety rule

    function test_F06_AC2_TakeQueuedThenMatched() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        uint64 q = relay.nowMs();
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeQueued(1, offerId, taker, TAKE, 1, q, q + DELAY_PLUS_SKEW);
        uint256 takeId = _take(offerId, TAKE);

        WhistleExchange.Offer memory o = exchange.getOffer(offerId);
        assertEq(o.sizeRemaining, SIZE - TAKE);
        assertEq(o.sizeReserved, TAKE);
        assertEq(usdc.balanceOf(address(exchange)), LAY_ESCROW + TAKE);
        assertEq(exchange.queueLength(MATCH), 1);
        assertEq(exchange.takesOf(taker).length, 1);

        _advanceAndTick(DELAY_PLUS_SKEW - 1);
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.QUEUED));

        _advance(1);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeMatched(takeId, q + DELAY_PLUS_SKEW, q + DELAY_PLUS_SKEW);
        relay.heartbeat(MATCH, odds);

        WhistleExchange.Take memory t = exchange.getTake(takeId);
        assertEq(uint8(t.state), uint8(WhistleExchange.TakeState.MATCHED));
        assertEq(t.pot, 9.6e6);
        o = exchange.getOffer(offerId);
        assertEq(o.sizeReserved, 0);
        assertEq(o.sizeMatched, TAKE);
        assertEq(o.escrow, 8.4e6);
        assertEq(exchange.matchedCount(MATCH), 1);
    }

    function test_F06_AC2_BackOfferTakerPaysLiability() public {
        uint256 offerId = _post(WhistleExchange.Side.BACK, WhistleExchange.Persistence.KEEP);
        uint256 before = usdc.balanceOf(taker);
        uint256 takeId = _take(offerId, TAKE);
        assertEq(before - usdc.balanceOf(taker), 5.6e6);
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(exchange.getTake(takeId).pot, 9.6e6);
        assertEq(exchange.getOffer(offerId).escrow, SIZE - TAKE);
    }

    function test_RevertWhen_F06_AC2_OddsChanged() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.OddsChanged.selector, ODDS, ODDS - 1));
        vm.prank(taker);
        exchange.take(offerId, TAKE, ODDS - 1);
    }

    function test_RevertWhen_F06_AC2_OfferNotLive() public {
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.OfferNotLive.selector, uint256(9)));
        vm.prank(taker);
        exchange.take(9, TAKE, ODDS);

        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        relay.setMaxItemsPerCall(0);
        _goal(1, 0);
        _betStart();
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.OfferNotLive.selector, offerId));
        _take(offerId, TAKE);
    }

    function test_RevertWhen_F06_AC2_MarketClosed() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _goal(1, 0);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _take(offerId, TAKE);
    }

    function test_RevertWhen_F06_AC2_MatchResolved() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _fullTime(1, 0);
        _reopenMirror();
        relay.heartbeat(MATCH, odds);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _take(offerId, TAKE);
    }

    function test_RevertWhen_F06_AC2_PriceStale() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _advance(4001);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.PriceStale.selector, uint64(4001)));
        _take(offerId, TAKE);
    }

    function test_RevertWhen_F06_AC2_NoTickSinceBetStart() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _goal(1, 0);
        relay.play(MATCH, true, MatchStatus.LIVE, 1, 0);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.PriceNotUpdated.selector, MATCH));
        _take(offerId, TAKE);
    }

    function test_RevertWhen_F06_AC2_SizeUnavailable() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.SizeUnavailable.selector, SIZE));
        _take(offerId, 0);
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.SizeUnavailable.selector, SIZE));
        _take(offerId, SIZE + 1);
    }

    function test_RevertWhen_F06_AC2_TakeBelowMinSize() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        vm.expectRevert(WhistleExchange.SizeOutOfRange.selector);
        _take(offerId, 0.5e6 - 1);
    }

    function test_F06_AC2_TakeWholeRemainderBelowMinSize() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _take(offerId, SIZE - 0.1e6);
        _take(offerId, 0.1e6);
        assertEq(exchange.getOffer(offerId).sizeRemaining, 0);
    }

    function test_RevertWhen_F06_AC2_TakePaused() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        exchange.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _take(offerId, TAKE);
    }

    function test_RevertWhen_F06_AC2_QueueFull() public {
        exchange.setParams(0, 0, 3000, 500, 15_000, 4000);
        usdc.mint(maker, 100_000e6);
        vm.prank(maker);
        uint256 offerId = exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, ODDS, 1000e6, WhistleExchange.Persistence.KEEP
        );
        exchange.setMaxQueuedPerAccount(50);
        for (uint256 i; i < exchange.MAX_QUEUE(); ++i) {
            vm.prank(_account(i / 50));
            exchange.take(offerId, 1, ODDS);
        }
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.QueueFull.selector, MATCH));
        _take(offerId, 1);
    }

    function test_F06_AC2_FullyTakenOfferFills() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _take(offerId, SIZE);
        assertTrue(exchange.isOfferLive(offerId));
        assertEq(exchange.liveOfferIds(MATCH).length, 0);
        _advanceAndTick(DELAY_PLUS_SKEW);
        WhistleExchange.Offer memory o = exchange.getOffer(offerId);
        assertEq(uint8(o.state), uint8(WhistleExchange.OfferState.FILLED));
        assertEq(o.escrow, 0);
        assertFalse(exchange.isOfferLive(offerId));
    }

    function test_F06_AC2_TimeoutVoidRestoresSize() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        uint256 takeId = _take(offerId, TAKE);
        uint256 before = usdc.balanceOf(taker);
        _advance(TIMEOUT_AFTER + 1);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeVoided(takeId, VoidReason.TIMEOUT, relay.nowMs());
        exchange.processQueue(MATCH, 10);
        assertEq(usdc.balanceOf(taker), before + TAKE);
        assertEq(exchange.getOffer(offerId).sizeRemaining, SIZE);
        assertEq(exchange.getOffer(offerId).sizeReserved, 0);
    }

    function test_F06_AC2_FifoStopsAtFirstNotDue() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        uint256 first = _take(offerId, TAKE);
        _advance(1000);
        uint256 second = _take(offerId, TAKE);
        _advanceAndTick(DELAY_PLUS_SKEW - 1000);
        assertEq(uint8(exchange.getTake(first).state), uint8(WhistleExchange.TakeState.MATCHED));
        assertEq(uint8(exchange.getTake(second).state), uint8(WhistleExchange.TakeState.QUEUED));
        (uint16 processed, uint16 remaining) = exchange.processQueue(MATCH, 10);
        assertEq(processed, 0);
        assertEq(remaining, 1);
        (processed, remaining) = exchange.processQueue(MATCH, 0);
        assertEq(remaining, 1);
    }

    function test_F06_AC2_GasCappedCallsKeepProgress() public {
        exchange.setMaxQueuedPerAccount(10);
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        for (uint256 i; i < 10; ++i) {
            _take(offerId, 1e6);
        }
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(exchange.matchedCount(MATCH), 10);
        for (uint256 i; i < 10; ++i) {
            _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        }
        relay.setMaxItemsPerCall(0);
        _fullTime(1, 0);
        exchange.settle{ gas: 170_000 }(MATCH, 25);
        uint256 cursor = exchange.settleCursor(MATCH);
        assertGt(cursor, 0);
        assertLt(cursor, 10);
        uint16 swept = exchange.sweepLapsed{ gas: 170_000 }(MATCH, 25);
        assertGt(swept, 0);
        assertLt(swept, 10);
    }

    // ---------------------------------------------------------------- L2: final mirror status closes the exchange

    function testFuzz_L2_RevertWhen_MirrorFinalButExchangeNotYet(bool abandonedMatch) public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        m.status = abandonedMatch ? MatchStatus.ABANDONED : MatchStatus.FINISHED;
        relay.setMirror(MATCH, m);
        assertTrue(m.open);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _post(WhistleExchange.Side.BACK, WhistleExchange.Persistence.KEEP);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.MarketClosed.selector, MATCH));
        _take(offerId, TAKE);
    }

    // ---------------------------------------------------------------- L3: per-account queue limit

    function test_L3_RevertWhen_SixthQueuedTakeFromOneAccount() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        for (uint256 i; i < 5; ++i) {
            _take(offerId, 1e6);
        }
        assertEq(exchange.queuedBy(MATCH, taker), 5);
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.TooManyQueued.selector, MATCH));
        _take(offerId, 1e6);
        vm.prank(alice);
        exchange.take(offerId, 1e6, ODDS);
    }

    function test_L3_MatchedAndVoidedTakesFreeQueueSlots() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        for (uint256 i; i < 5; ++i) {
            _take(offerId, 1e6);
        }
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(exchange.queuedBy(MATCH, taker), 0);
        assertEq(exchange.matchedCount(MATCH), 5);
        uint256 second = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _take(second, 1e6);
        assertEq(exchange.queuedBy(MATCH, taker), 1);
        _goal(1, 0);
        assertEq(exchange.queuedBy(MATCH, taker), 0);
    }

    function testFuzz_L3_SetMaxQueuedPerAccount(uint16 v) public {
        if (v < 1 || v > 50) {
            vm.expectRevert(WhistleMarketBase.ParamOutOfBounds.selector);
            exchange.setMaxQueuedPerAccount(v);
            return;
        }
        exchange.setMaxQueuedPerAccount(v);
        assertEq(exchange.maxQueuedPerAccount(), v);
    }

    // ---------------------------------------------------------------- F-06 AC3: lapse on bet stop

    function test_F06_AC3_LapseOffersSweptOnPlay() public {
        uint256 a = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        uint256 b = _post(WhistleExchange.Side.BACK, WhistleExchange.Persistence.LAPSE);
        uint256 keep = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.OfferLapsed(a, MATCH, 2);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.OfferLapsed(b, MATCH, 2);
        _goal(1, 0);
        assertEq(uint8(exchange.getOffer(a).state), uint8(WhistleExchange.OfferState.LAPSED));
        assertEq(uint8(exchange.getOffer(b).state), uint8(WhistleExchange.OfferState.LAPSED));
        assertEq(exchange.getOffer(a).escrow, 0);
        assertTrue(exchange.isOfferLive(keep));
        assertEq(exchange.reclaimable(maker), LAY_ESCROW + SIZE);

        uint256 before = usdc.balanceOf(maker);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.Reclaimed(maker, LAY_ESCROW + SIZE);
        vm.prank(maker);
        exchange.reclaim();
        assertEq(usdc.balanceOf(maker), before + LAY_ESCROW + SIZE);
        assertEq(usdc.balanceOf(address(exchange)), LAY_ESCROW);
    }

    function test_F06_AC3_SweepBoundedRestLapsesLazily() public {
        relay.setMaxItemsPerCall(1);
        uint256 a = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        uint256 b = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        uint256 c = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        _goal(1, 0);
        assertEq(uint8(exchange.getOffer(a).state), uint8(WhistleExchange.OfferState.LAPSED));
        assertEq(uint8(exchange.getOffer(b).state), uint8(WhistleExchange.OfferState.LIVE));
        assertFalse(exchange.isOfferLive(b));
        assertEq(exchange.liveOfferIds(MATCH).length, 0);

        vm.expectEmit(address(exchange));
        emit WhistleExchange.OfferLapsed(b, MATCH, 2);
        vm.prank(maker);
        exchange.cancelOffer(b);
        assertEq(uint8(exchange.getOffer(b).state), uint8(WhistleExchange.OfferState.LAPSED));
        assertEq(exchange.reclaimable(maker), 0);

        uint16 swept = exchange.sweepLapsed(MATCH, 10);
        assertEq(swept, 2);
        assertEq(uint8(exchange.getOffer(c).state), uint8(WhistleExchange.OfferState.LAPSED));
        assertEq(exchange.sweepLapsed(MATCH, 10), 0);
    }

    function test_F06_AC3_SweepStopsAtOffersFromCurrentSeq() public {
        _goal(1, 0);
        _betStart();
        uint256 fresh = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        assertEq(exchange.sweepLapsed(MATCH, 10), 0);
        assertTrue(exchange.isOfferLive(fresh));
        assertEq(exchange.sweepLapsed(MATCH, 0), 0);
    }

    function test_F06_AC3_SweepSkipsCancelledOffers() public {
        uint256 a = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        vm.prank(maker);
        exchange.cancelOffer(a);
        _goal(1, 0);
        assertEq(uint8(exchange.getOffer(a).state), uint8(WhistleExchange.OfferState.CANCELLED));
    }

    // ---------------------------------------------------------------- F-06 AC4: voided takes

    function test_F06_AC4_VoidRestoresSizeWhenOfferStillValid() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        uint256 takeId = _take(offerId, TAKE);
        uint256 before = usdc.balanceOf(taker);
        _goal(1, 0);
        assertEq(uint8(exchange.getTake(takeId).voidReason), uint8(VoidReason.PLAY_CHANGED));
        assertEq(usdc.balanceOf(taker), before + TAKE);
        WhistleExchange.Offer memory o = exchange.getOffer(offerId);
        assertEq(o.sizeRemaining, SIZE);
        assertEq(o.sizeReserved, 0);
        assertEq(o.escrow, LAY_ESCROW);
        assertTrue(exchange.isOfferLive(offerId));
    }

    function test_F06_AC4_VoidCreditsMakerWhenOfferLapsed() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        uint256 takeId = _take(offerId, TAKE);
        uint256 before = usdc.balanceOf(taker);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeVoided(takeId, VoidReason.OFFER_GONE, relay.nowMs());
        _goal(1, 0);
        assertEq(usdc.balanceOf(taker), before + TAKE);
        WhistleExchange.Offer memory o = exchange.getOffer(offerId);
        assertEq(uint8(o.state), uint8(WhistleExchange.OfferState.LAPSED));
        assertEq(o.escrow, 0);
        assertEq(o.sizeReserved, 0);
        assertEq(exchange.reclaimable(maker), LAY_ESCROW);
        assertEq(usdc.balanceOf(address(exchange)), LAY_ESCROW);
    }

    function test_F06_AC4_VoidCreditsMakerAfterCancel() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        _take(offerId, TAKE);
        uint256 makerBefore = usdc.balanceOf(maker);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.OfferCancelled(offerId);
        vm.prank(maker);
        exchange.cancelOffer(offerId);
        assertEq(usdc.balanceOf(maker), makerBefore + 8.4e6);
        WhistleExchange.Offer memory o = exchange.getOffer(offerId);
        assertEq(o.sizeRemaining, 0);
        assertEq(o.sizeReserved, TAKE);
        assertEq(o.escrow, 5.6e6);

        _advance(TIMEOUT_AFTER + 1);
        exchange.processQueue(MATCH, 10);
        assertEq(exchange.reclaimable(maker), 5.6e6);
        assertEq(exchange.getOffer(offerId).escrow, 0);
        vm.prank(maker);
        exchange.reclaim();
        assertEq(usdc.balanceOf(address(exchange)), 0);
    }

    function test_F06_AC4_CancelledOfferQueuedTakeStillMatches() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        uint256 takeId = _take(offerId, TAKE);
        vm.prank(maker);
        exchange.cancelOffer(offerId);
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.MATCHED));
        assertEq(uint8(exchange.getOffer(offerId).state), uint8(WhistleExchange.OfferState.CANCELLED));
        assertEq(exchange.getOffer(offerId).escrow, 0);
        assertEq(usdc.balanceOf(address(exchange)), 9.6e6);
    }

    function test_F06_AC4_LazilyLapsedOfferVoidCreditsMaker() public {
        relay.setMaxItemsPerCall(0);
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.LAPSE);
        uint256 takeId = _take(offerId, TAKE);
        _goal(1, 0);
        exchange.processQueue(MATCH, 10);
        assertEq(uint8(exchange.getTake(takeId).voidReason), uint8(VoidReason.OFFER_GONE));
        assertEq(exchange.reclaimable(maker), 5.6e6);
        assertEq(exchange.getOffer(offerId).sizeRemaining, SIZE - TAKE);
        exchange.sweepLapsed(MATCH, 10);
        assertEq(exchange.reclaimable(maker), LAY_ESCROW);
    }

    function testFuzz_F06_AC4_EscrowAlwaysAddsUp(uint32 odds_, uint128 size, uint128 take1, uint128 take2) public {
        odds_ = uint32(bound(odds_, 10_001, 1_000_000));
        size = uint128(bound(size, 2e6, 50e6));
        take1 = uint128(bound(take1, 0.5e6, size / 2));
        take2 = uint128(bound(take2, 0.5e6, size - take1));
        usdc.mint(maker, 1_000_000e6);
        usdc.mint(taker, 1_000_000e6);
        vm.prank(maker);
        uint256 offerId = exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, odds_, size, WhistleExchange.Persistence.KEEP
        );
        uint256 escrow = exchange.getOffer(offerId).escrow;
        uint256 t1 = _takeAt(offerId, take1, odds_);
        uint256 t2 = _takeAt(offerId, take2, odds_);
        _advanceAndTick(DELAY_PLUS_SKEW);
        if (exchange.isOfferLive(offerId)) {
            vm.prank(maker);
            exchange.cancelOffer(offerId);
        }
        uint256 makerParts = exchange.getTake(t1).pot - take1 + exchange.getTake(t2).pot - take2;
        uint256 refunded = OddsMath.liability(size - take1 - take2, odds_);
        assertEq(makerParts + refunded, escrow);
        assertEq(exchange.getOffer(offerId).escrow, 0);
        assertEq(usdc.balanceOf(address(exchange)), exchange.getTake(t1).pot + exchange.getTake(t2).pot);
    }

    // ---------------------------------------------------------------- F-06 AC5: settlement

    function test_F06_AC5_BackerTakerWinsPot() public {
        uint256 takeId = _matchedTake(WhistleExchange.Side.LAY);
        uint256 before = usdc.balanceOf(taker);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeSettled(takeId, taker, 9.6e6);
        _fullTime(1, 0);
        assertEq(usdc.balanceOf(taker), before + 9.6e6);
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.SETTLED));
    }

    function test_F06_AC5_LayerMakerWinsPot() public {
        uint256 takeId = _matchedTake(WhistleExchange.Side.LAY);
        uint256 before = usdc.balanceOf(maker);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeSettled(takeId, maker, 9.6e6);
        _fullTime(0, 1);
        assertEq(usdc.balanceOf(maker), before + 9.6e6);
    }

    function test_F06_AC5_BackerMakerWinsPot() public {
        uint256 takeId = _matchedTake(WhistleExchange.Side.BACK);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeSettled(takeId, maker, 9.6e6);
        _fullTime(2, 0);
    }

    function test_F06_AC5_LayerTakerWinsPot() public {
        uint256 takeId = _matchedTake(WhistleExchange.Side.BACK);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeSettled(takeId, taker, 9.6e6);
        _fullTime(1, 1);
    }

    function test_F06_AC5_AbandonRefundsBoth() public {
        uint256 takeId = _matchedTake(WhistleExchange.Side.LAY);
        uint256 takerBefore = usdc.balanceOf(taker);
        uint256 makerBefore = usdc.balanceOf(maker);
        _abandon();
        assertEq(uint8(exchange.getTake(takeId).voidReason), uint8(VoidReason.MATCH_ABANDONED));
        assertEq(usdc.balanceOf(taker), takerBefore + TAKE);
        assertEq(usdc.balanceOf(maker), makerBefore + 5.6e6);
        assertEq(usdc.balanceOf(address(exchange)), 8.4e6);
    }

    function test_F06_AC5_AbandonVoidsQueuedTake() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        uint256 takeId = _take(offerId, TAKE);
        _abandon();
        assertEq(uint8(exchange.getTake(takeId).voidReason), uint8(VoidReason.MATCH_ABANDONED));
        assertEq(exchange.getOffer(offerId).sizeRemaining, SIZE);
    }

    function test_F06_AC5_SettlePermissionless() public {
        uint256 takeId = _matchedTake(WhistleExchange.Side.LAY);
        uint256 offerId = exchange.getTake(takeId).offerId;
        uint256 queued = _take(offerId, 1e6);
        relay.setMaxItemsPerCall(0);
        _fullTime(1, 0);
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.MATCHED));
        vm.prank(bob);
        exchange.settle(MATCH, 1);
        assertEq(uint8(exchange.getTake(queued).voidReason), uint8(VoidReason.PLAY_CHANGED));
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.MATCHED));
        exchange.settle(MATCH, 5);
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.SETTLED));
        assertEq(exchange.settleCursor(MATCH), 2);
        exchange.settle(MATCH, 5);
    }

    function test_RevertWhen_F06_AC5_SettleBeforeResolution() public {
        vm.expectRevert(abi.encodeWithSelector(WhistleMarketBase.NotResolved.selector, MATCH));
        exchange.settle(MATCH, 5);
    }

    // ---------------------------------------------------------------- F-06 AC6: commission

    function test_F06_AC6_CommissionOnNetWinnings() public {
        exchange.setParams(200, 0.5e6, 3000, 500, 15_000, 4000);
        uint256 takeId = _matchedTake(WhistleExchange.Side.LAY);
        uint256 before = usdc.balanceOf(taker);
        uint128 commission = 0.112e6;
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeSettled(takeId, taker, 9.6e6 - commission);
        _fullTime(1, 0);
        assertEq(usdc.balanceOf(taker), before + 9.6e6 - commission);
        assertEq(exchange.commissionAccrued(), commission);

        address treasury = makeAddr("treasury");
        vm.expectEmit(address(exchange));
        emit WhistleExchange.CommissionWithdrawn(treasury, commission);
        exchange.withdrawCommission(treasury);
        assertEq(usdc.balanceOf(treasury), commission);
        assertEq(exchange.commissionAccrued(), 0);
    }

    function test_F06_AC6_CommissionSnapshottedPerTake() public {
        uint256 takeId = _matchedTake(WhistleExchange.Side.LAY);
        exchange.setParams(500, 0.5e6, 3000, 500, 15_000, 4000);
        vm.expectEmit(address(exchange));
        emit WhistleExchange.TakeSettled(takeId, taker, 9.6e6);
        _fullTime(1, 0);
        assertEq(exchange.commissionAccrued(), 0);
    }

    function test_F06_AC6_DefaultCommissionZero() public view {
        assertEq(exchange.commissionBps(), 0);
    }

    function test_RevertWhen_WithdrawCommissionZeroAddress() public {
        vm.expectRevert(WhistleMarketBase.ZeroAddress.selector);
        exchange.withdrawCommission(address(0));
    }

    function test_RevertWhen_WithdrawCommissionNotOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        exchange.withdrawCommission(alice);
    }

    // ---------------------------------------------------------------- admin, access, views

    function test_RevertWhen_CancelNotMaker() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.NotMaker.selector, offerId));
        vm.prank(taker);
        exchange.cancelOffer(offerId);
    }

    function test_RevertWhen_CancelTwice() public {
        uint256 offerId = _post(WhistleExchange.Side.LAY, WhistleExchange.Persistence.KEEP);
        vm.startPrank(maker);
        exchange.cancelOffer(offerId);
        vm.expectRevert(abi.encodeWithSelector(WhistleExchange.OfferNotLive.selector, offerId));
        exchange.cancelOffer(offerId);
        vm.stopPrank();
    }

    function test_RevertWhen_ReclaimNothing() public {
        vm.expectRevert(WhistleExchange.NothingToReclaim.selector);
        vm.prank(maker);
        exchange.reclaim();
    }

    function test_RevertWhen_OnPlayNotRelay() public {
        vm.expectRevert(WhistleMarketBase.NotRelay.selector);
        exchange.onPlay(MATCH, 2, false, MatchStatus.LIVE, 1, 0, 25);
    }

    function test_SettlePayoutToBlockedWinnerIsOwed() public {
        _matchedTake(WhistleExchange.Side.LAY);
        usdc.setBlocked(taker, true);
        _fullTime(1, 0);
        assertEq(relay.marketCallFailures(), 0);
        assertEq(exchange.owed(taker), 9.6e6);
    }

    function test_SetParamsEmitsAndBounds() public {
        vm.expectEmit(address(exchange));
        emit WhistleExchange.ParamsSet(100, 1e6, 2000, 300, 10_000, 3000);
        exchange.setParams(100, 1e6, 2000, 300, 10_000, 3000);
        assertEq(exchange.minSize(), 1e6);
        assertEq(exchange.betDelayMs(), 2000);

        vm.expectRevert(WhistleMarketBase.ParamOutOfBounds.selector);
        exchange.setParams(501, 1e6, 3000, 500, 15_000, 4000);
        vm.expectRevert(WhistleMarketBase.ParamOutOfBounds.selector);
        exchange.setParams(0, 1000e6 + 1, 3000, 500, 15_000, 4000);
        vm.expectRevert(WhistleMarketBase.ParamOutOfBounds.selector);
        exchange.setParams(0, 1e6, 100, 500, 15_000, 4000);
    }

    function test_LiveOfferIdsScansRecentOffers() public {
        usdc.mint(maker, 100_000e6);
        for (uint256 i; i < 260; ++i) {
            _post(WhistleExchange.Side.BACK, WhistleExchange.Persistence.KEEP);
        }
        uint256[] memory ids = exchange.liveOfferIds(MATCH);
        assertEq(ids.length, 256);
        assertEq(ids[0], 5);
        assertEq(ids[255], 260);
    }

    function test_ConstructorWiring() public view {
        assertEq(exchange.relay(), address(relay));
        assertTrue(exchange.DELAY_ENABLED());
        assertEq(exchange.nextOfferId(), 1);
        assertEq(exchange.nextTakeId(), 1);
        assertEq(exchange.minSize(), 0.5e6);
    }

    function _post(WhistleExchange.Side side, WhistleExchange.Persistence persistence) internal returns (uint256) {
        vm.prank(maker);
        return exchange.postOffer(MATCH, Outcome.HOME, side, ODDS, SIZE, persistence);
    }

    function _take(uint256 offerId, uint128 size) internal returns (uint256) {
        return _takeAt(offerId, size, ODDS);
    }

    function _takeAt(uint256 offerId, uint128 size, uint32 expected) internal returns (uint256) {
        vm.prank(taker);
        return exchange.take(offerId, size, expected);
    }

    function _matchedTake(WhistleExchange.Side side) internal returns (uint256 takeId) {
        uint256 offerId = _post(side, WhistleExchange.Persistence.KEEP);
        takeId = _take(offerId, TAKE);
        _advanceAndTick(DELAY_PLUS_SKEW);
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.MATCHED));
    }

    function _reopenMirror() internal {
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        m.open = true;
        relay.setMirror(MATCH, m);
    }
}
