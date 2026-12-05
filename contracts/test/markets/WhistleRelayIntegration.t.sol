// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { Test, Vm } from "forge-std/Test.sol";
import { console2 } from "forge-std/console2.sol";

import { IClock } from "../../src/interfaces/IClock.sol";
import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { MatchStatus, MatchTick, Outcome, PlayKind, VoidReason } from "../../src/libraries/WhistleTypes.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../../src/markets/WhistleBook.sol";
import { WhistleExchange } from "../../src/markets/WhistleExchange.sol";
import { BlockClock } from "../../src/relay/BlockClock.sol";
import { WhistleRelay } from "../../src/relay/WhistleRelay.sol";
import { MockUSDC } from "../harnesses/MockUSDC.sol";

/// @notice The real WhistleRelay (callbacks sent by a pranked callback proxy with the reactive contract as `rvm`)
/// driving a real WhistleBook and WhistleExchange, plus gas measurements of market work inside relay calls.
contract WhistleRelayIntegrationTest is Test {
    uint32 internal constant MATCH = 3_754_058;
    uint128 internal constant STAKE = 5e6;
    uint16 internal constant ITEMS = 25;

    address internal proxy = makeAddr("callbackProxy");
    address internal reactive = makeAddr("whistleReactive");
    address internal alice = makeAddr("alice");
    address internal maker = makeAddr("maker");

    MockUSDC internal usdc;
    WhistleRelay internal relay;
    LiquidityVault internal vault;
    WhistleBook internal book;
    WhistleExchange internal exchange;

    uint32[3] internal odds = [uint32(23_500), 34_000, 31_000];
    uint32 internal seq;
    uint256 internal originTx;

    function setUp() public {
        vm.warp(1_764_950_400);
        usdc = new MockUSDC();
        IClock clock = IClock(address(new BlockClock()));
        relay = new WhistleRelay(IPayable(payable(proxy)), reactive, clock);
        IWhistleRelay r = IWhistleRelay(address(relay));

        vault = new LiquidityVault(usdc, "Whistle House USDC (Unichain Sepolia)", "whUSDC-U");
        book = new WhistleBook(r, usdc, vault, true);
        vault.setBook(address(book));
        exchange = new WhistleExchange(r, usdc);
        relay.registerMarket(address(book));
        relay.registerMarket(address(exchange));
        book.setParams(300, 0.5e6, 5e6, 1_000_000e6, 3000, 500, 15_000, 4000);

        usdc.mint(address(this), 100_000e6);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(100_000e6, address(this));
        _fund(alice);
        _fund(maker);

        _play(PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0);
        _advanceSeconds(1);
        _tick();
    }

    function test_RealRelay_BetQueuedThenMatched() public {
        uint256 id = _bet(alice);
        uint64 q = book.getBet(id).queuedAtMs;
        _advanceSeconds(3);
        _tick();
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.QUEUED));

        _advanceSeconds(1);
        vm.expectEmit(address(book));
        emit WhistleBook.BetMatched(id, MATCH, q + 4000, q + 4000);
        _tick();
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
        assertTrue(relay.isClear(MATCH, 1, q, 3500));
    }

    function test_RealRelay_BetQueuedThenVoidedByGoal() public {
        uint256 id = _bet(alice);
        uint256 before = usdc.balanceOf(alice);
        _advanceSeconds(1);
        vm.expectEmit(address(book));
        emit WhistleBook.BetVoided(id, MATCH, VoidReason.PLAY_CHANGED, relay.nowMs());
        _play(PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0);
        assertEq(usdc.balanceOf(alice), before + STAKE);
        assertEq(vault.reserved(), 0);
        assertEq(book.voidedPlayChangedCount(), 1);
    }

    function test_RealRelay_LostPlayVoidsThroughTickSeq() public {
        uint256 id = _bet(alice);
        _advanceSeconds(4);
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = MatchTick({ matchId: MATCH, seq: seq + 1, open: false, fairOdds: odds });
        uint64 publisherMs = relay.nowMs();
        vm.prank(proxy);
        relay.onTick(reactive, publisherMs, ticks, ++originTx, block.number);
        assertEq(uint8(book.getBet(id).voidReason), uint8(VoidReason.PLAY_CHANGED));
    }

    function test_RealRelay_ExchangeTakeMatchedAndLapsedOfferSwept() public {
        vm.startPrank(maker);
        uint256 keep = exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, 24_000, 10e6, WhistleExchange.Persistence.KEEP
        );
        uint256 lapse = exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, 24_000, 10e6, WhistleExchange.Persistence.LAPSE
        );
        vm.stopPrank();
        vm.prank(alice);
        uint256 takeId = exchange.take(keep, 4e6, 24_000);
        _advanceSeconds(4);
        _tick();
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.MATCHED));

        _play(PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0);
        assertEq(uint8(exchange.getOffer(lapse).state), uint8(WhistleExchange.OfferState.LAPSED));
        assertTrue(exchange.isOfferLive(keep));

        _play(PlayKind.FULL_TIME, false, MatchStatus.FINISHED, 1, 0);
        assertEq(uint8(exchange.getTake(takeId).state), uint8(WhistleExchange.TakeState.SETTLED));
    }

    function test_RealRelay_FullTimeSettlesAndClaims() public {
        uint256 id = _bet(alice);
        _advanceSeconds(4);
        _tick();
        _play(PlayKind.FULL_TIME, false, MatchStatus.FINISHED, 2, 0);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.WON));
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(alice);
        book.claim(ids);
        assertEq(vault.reserved(), 0);
    }

    /// @dev 25 queued bets from 25 different bettors matched by one heartbeat, measured on cold storage.
    function test_Gas_ProcessQueueMatches25() public {
        _queueFromDistinctBettors(ITEMS);
        _advanceSeconds(4);
        _tickWithoutDispatch();
        _coolAll();
        uint256 g = gasleft();
        (uint16 processed,) = book.processQueue(MATCH, ITEMS);
        uint256 used = g - gasleft();
        console2.log("book processQueue, 25 matches (gas)", used);
        assertEq(processed, ITEMS);
        assertLt(used / ITEMS, 60_000);
    }

    /// @dev 25 queued bets voided by one Play (refund + release each), measured on cold storage.
    function test_Gas_OnPlayVoids25() public {
        _queueFromDistinctBettors(ITEMS);
        _playWithoutDispatch();
        _coolAll();
        vm.prank(address(relay));
        uint256 g = gasleft();
        book.onPlay(MATCH, seq, false, MatchStatus.LIVE, 1, 0, ITEMS);
        uint256 used = g - gasleft();
        console2.log("book onPlay, 25 voids (gas)", used);
        assertEq(book.queueLength(MATCH), 0);
        assertLt(used / ITEMS, 60_000);
    }

    /// @dev What one relay Play callback gets through with the default marketCallGas (300,000).
    function test_Gas_DefaultMarketCallGasVoidsSomeAndKeepsProgress() public {
        _queueFromDistinctBettors(ITEMS);
        _coolAll();
        vm.recordLogs();
        _play(PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0);
        _assertNoMarketCallFailed();
        uint256 left = book.queueLength(MATCH);
        console2.log("voided in one Play callback at marketCallGas 300000", ITEMS - left);
        assertLt(left, ITEMS);
        while (book.queueLength(MATCH) != 0) {
            _advanceSeconds(1);
            _tick();
        }
        assertEq(vault.reserved(), 0);
    }

    /// @dev 25 queued exchange takes from different takers matched by one heartbeat, measured on cold storage.
    function test_Gas_ExchangeProcessQueueMatches25() public {
        usdc.mint(maker, 1_000_000e6);
        vm.prank(maker);
        uint256 offerId = exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, 24_000, 1000e6, WhistleExchange.Persistence.KEEP
        );
        for (uint256 i; i < ITEMS; ++i) {
            address t = makeAddr(string.concat("taker", vm.toString(i)));
            _fund(t);
            vm.prank(t);
            exchange.take(offerId, 1e6, 24_000);
        }
        _advanceSeconds(4);
        _tickWithoutDispatch();
        _coolAll();
        uint256 g = gasleft();
        exchange.processQueue(MATCH, ITEMS);
        uint256 used = g - gasleft();
        console2.log("exchange processQueue, 25 matches (gas)", used);
        assertEq(exchange.matchedCount(MATCH), ITEMS);
        assertLt(used / ITEMS, 60_000);
    }

    /// @dev 25 queued exchange takes voided by one Play, measured on cold storage.
    function test_Gas_ExchangeOnPlayVoids25() public {
        usdc.mint(maker, 1_000_000e6);
        vm.prank(maker);
        uint256 offerId = exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, 24_000, 1000e6, WhistleExchange.Persistence.KEEP
        );
        for (uint256 i; i < ITEMS; ++i) {
            address t = makeAddr(string.concat("taker", vm.toString(i)));
            _fund(t);
            vm.prank(t);
            exchange.take(offerId, 1e6, 24_000);
        }
        _playWithoutDispatch();
        _coolAll();
        vm.prank(address(relay));
        uint256 g = gasleft();
        exchange.onPlay(MATCH, seq, false, MatchStatus.LIVE, 1, 0, ITEMS);
        uint256 used = g - gasleft();
        console2.log("exchange onPlay, 25 voids (gas)", used);
        assertEq(exchange.queueLength(MATCH), 0);
        assertLt(used / ITEMS, 60_000);
    }

    /// @dev Worst single item: abandoned exchange settlement refunding a taker and a maker who both hold no USDC,
    /// measured as the extra gas of a second such item. The per-item gas reserve in WhistleMarketBase must stay above.
    function test_Gas_WorstItemFitsReserve() public {
        _abandonedTakeWithEmptyAccounts("a");
        _abandonedTakeWithEmptyAccounts("b");
        relay.removeMarket(address(book));
        relay.removeMarket(address(exchange));
        _play(PlayKind.ABANDONED, false, MatchStatus.ABANDONED, 0, 0);
        _coolAll();
        uint256 snap = vm.snapshotState();
        uint256 g = gasleft();
        exchange.settle(MATCH, 1);
        uint256 one = g - gasleft();
        vm.revertToState(snap);
        _coolAll();
        g = gasleft();
        exchange.settle(MATCH, 2);
        uint256 two = g - gasleft();
        console2.log("worst item: abandoned take refunding two empty accounts (gas)", two - one);
        assertLt(two - one, 90_000);
    }

    // ---------------------------------------------------------------- M2: BlockClock stamps the end of the second

    /// @dev Unichain blocks carry whole seconds, so a bet in block T really happened somewhere in [T, T + 1) s. In the
    /// worst case it happened at the last millisecond. A heartbeat published W + S - 500 ms after that true instant
    /// cleared under a start-of-second stamp and must not clear now.
    function test_M2_TickAtDelayMinus500AfterTrueQueueTimeCannotClear() public {
        uint64 secondStartMs = uint64(block.timestamp) * 1000;
        uint64 trueQueueMs = secondStartMs + 999;
        uint256 id = _bet(alice);
        assertEq(book.getBet(id).queuedAtMs, trueQueueMs);

        _advanceSeconds(4);
        _tickAt(trueQueueMs + 3500 - 500);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.QUEUED));
        assertFalse(relay.isClear(MATCH, seq, book.getBet(id).queuedAtMs, 3500));
        assertTrue(relay.isClear(MATCH, seq, secondStartMs, 3500), "a start-of-second stamp would have cleared");

        _tickAt(trueQueueMs + 3500 - 1);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.QUEUED));

        _tickAt(trueQueueMs + 3500);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.MATCHED));
    }

    /// @dev Whatever millisecond of block second T the bet really happened at, no heartbeat published before that
    /// instant plus W + S clears it.
    function testFuzz_M2_NoHeartbeatBeforeTrueQueueTimePlusDelayClears(uint16 trueMillis, uint64 tickMs) public {
        uint64 trueQueueMs = uint64(block.timestamp) * 1000 + uint64(bound(trueMillis, 0, 999));
        uint256 id = _bet(alice);
        uint64 lastTick = relay.mirror(MATCH).lastTickPublisherMs;
        tickMs = uint64(bound(tickMs, lastTick + 1, trueQueueMs + 3500 - 1));
        _advanceSeconds(4);
        _tickAt(tickMs);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.QUEUED));
    }

    /// @dev The +999 cancels in heartbeat age: it still counts whole seconds since the last mirrored heartbeat.
    function test_M2_HeartbeatAgeUnaffectedByUpperBound() public {
        assertEq(relay.heartbeatAgeMs(MATCH), 0);
        _advanceSeconds(3);
        assertEq(relay.heartbeatAgeMs(MATCH), 3000);
    }

    // ---------------------------------------------------------------- ITEM_GAS_RESERVE under the relay's gas cap

    /// @dev Gas of one more void (refund to a blocked bettor, so it is credited to `owed`) inside a book `onPlay`, and
    /// of the trailing `VAULT.release`, on cold storage.
    function test_Gas_BookVoidPlusReleaseMeasured() public {
        _queueWorstCaseBettors("v", 2);
        _playWithoutDispatch();
        _coolAll();
        uint256 snap = vm.snapshotState();
        vm.prank(address(relay));
        uint256 g = gasleft();
        book.onPlay(MATCH, seq, false, MatchStatus.LIVE, 1, 0, 1);
        uint256 one = g - gasleft();
        vm.revertToState(snap);
        _coolAll();
        vm.prank(address(relay));
        g = gasleft();
        book.onPlay(MATCH, seq, false, MatchStatus.LIVE, 1, 0, 2);
        uint256 two = g - gasleft();
        console2.log("book onPlay, one void + release (gas)", one);
        console2.log("book void item, refund deferred to owed (gas)", two - one);
        assertLt(two - one, 90_000);
    }

    /// @dev Gas of one more lost-bet settlement and of the trailing `VAULT.release` + `VAULT.collect`, on cold storage.
    function test_Gas_BookLostSettlePlusReleaseAndCollectMeasured() public {
        _matchAwayBets("s", 2);
        relay.removeMarket(address(book));
        relay.removeMarket(address(exchange));
        _play(PlayKind.FULL_TIME, false, MatchStatus.FINISHED, 1, 0);
        _coolAll();
        uint256 snap = vm.snapshotState();
        uint256 g = gasleft();
        book.settleMatched(MATCH, 1);
        uint256 one = g - gasleft();
        vm.revertToState(snap);
        _coolAll();
        g = gasleft();
        book.settleMatched(MATCH, 2);
        uint256 two = g - gasleft();
        console2.log("book settleMatched, one lost bet + release + collect (gas)", one);
        console2.log("book lost-settle item (gas)", two - one);
        assertLt(two - one, 90_000);
    }

    /// @dev Sweeps the relay's per-market gas cap so the per-item check lands at every offset of an item. Worst case
    /// items: refunds to blacklisted or empty bettors, the first on a fresh match. Raising the
    /// cap goes from "out of gas before the first item check" to "ends cleanly with no item" to "ends cleanly with
    /// progress". Once a cap ends cleanly, no larger cap may fail: a failure there means an item started with less than
    /// it and the trailing vault calls need, and the call lost everything it did.
    function test_Gas_ReserveKeepsVoidCallsAliveAtEveryCap() public {
        _queueWorstCaseBettors("w", 12);
        _sweepCaps(address(book), PlayKind.GOAL, MatchStatus.LIVE);
    }

    /// @dev Same sweep for FULL_TIME settling lost bets, where each call ends with both `release` and `collect`.
    function test_Gas_ReserveKeepsSettleCallsAliveAtEveryCap() public {
        _matchAwayBets("x", 12);
        _sweepCaps(address(book), PlayKind.FULL_TIME, MatchStatus.FINISHED);
    }

    /// @dev Same sweep for ABANDONED refunding matched bets of blocked or empty bettors.
    function test_Gas_ReserveKeepsAbandonCallsAliveAtEveryCap() public {
        _matchWorstCaseBettors("y", 12);
        _sweepCaps(address(book), PlayKind.ABANDONED, MatchStatus.ABANDONED);
    }

    /// @dev Same sweep for the exchange refunding both sides of abandoned takes whose maker and taker hold no USDC.
    function test_Gas_ReserveKeepsExchangeAbandonCallsAliveAtEveryCap() public {
        for (uint256 i; i < 6; ++i) {
            _abandonedTakeWithEmptyAccounts(vm.toString(i));
        }
        _sweepCaps(address(exchange), PlayKind.ABANDONED, MatchStatus.ABANDONED);
    }

    function _sweepCaps(address market, PlayKind kind, MatchStatus status) internal {
        relay.removeMarket(market == address(book) ? address(exchange) : address(book));
        bytes32 failedTopic = keccak256("MarketCallFailed(address,bytes4,bytes)");
        uint256 queuedBefore = book.queueLength(MATCH);
        uint256 snap = vm.snapshotState();
        uint32 firstClean;
        uint32 firstProgress;
        for (uint32 cap = 60_000; cap <= 420_000; cap += 331) {
            relay.setMarketCallGas(cap);
            _coolAll();
            vm.recordLogs();
            _play(kind, false, status, 1, 0);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            bool failed;
            for (uint256 i; i < logs.length; ++i) {
                if (logs[i].topics.length != 0 && logs[i].topics[0] == failedTopic) failed = true;
            }
            bool progressed = _progress(market, queuedBefore) != 0;
            vm.revertToState(snap);
            if (failed) {
                assertEq(firstClean, 0, "call failed at a cap above one that ended cleanly");
                continue;
            }
            if (firstClean == 0) firstClean = cap;
            if (progressed && firstProgress == 0) firstProgress = cap;
            if (firstProgress != 0) assertTrue(progressed, "progress lost at a larger cap");
        }
        console2.log("first cap ending cleanly", firstClean);
        console2.log("first cap making progress", firstProgress);
        assertGt(firstClean, 0);
        assertGt(firstProgress, 0);
        assertLe(firstProgress, 300_000, "default marketCallGas makes no progress");
    }

    function _progress(address market, uint256 queuedBefore) internal view returns (uint256) {
        if (market == address(exchange)) return exchange.settleCursor(MATCH);
        return book.settleCursor(MATCH) + queuedBefore - book.queueLength(MATCH);
    }

    /// @dev Bettors who stake their whole balance; every other one is then blacklisted, so its refund goes to `owed`.
    function _queueWorstCaseBettors(string memory tag, uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            address b = makeAddr(string.concat("worst", tag, vm.toString(i)));
            usdc.mint(b, 1e6);
            vm.startPrank(b);
            usdc.approve(address(book), type(uint256).max);
            book.placeBet(MATCH, Outcome.HOME, 1e6, 0);
            vm.stopPrank();
            if (i % 2 == 0) usdc.setBlocked(b, true);
        }
    }

    function _matchWorstCaseBettors(string memory tag, uint256 n) internal {
        _queueWorstCaseBettors(tag, n);
        _advanceSeconds(4);
        _tick();
        book.processQueue(MATCH, ITEMS);
        assertEq(book.matchedCount(MATCH), n);
    }

    function _matchAwayBets(string memory tag, uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            address b = makeAddr(string.concat("away", tag, vm.toString(i)));
            _fund(b);
            vm.prank(b);
            book.placeBet(MATCH, Outcome.AWAY, 1e6, 0);
        }
        _advanceSeconds(4);
        _tick();
        book.processQueue(MATCH, ITEMS);
        assertEq(book.matchedCount(MATCH), n);
    }

    function _tickAt(uint64 publisherMs) internal {
        MatchTick[] memory ticks = new MatchTick[](1);
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        ticks[0] = MatchTick({ matchId: MATCH, seq: m.seq, open: m.open, fairOdds: odds });
        vm.prank(proxy);
        relay.onTick(reactive, publisherMs, ticks, ++originTx, block.number);
    }

    function _abandonedTakeWithEmptyAccounts(string memory tag) internal {
        address freshMaker = makeAddr(string.concat("freshMaker", tag));
        address freshTaker = makeAddr(string.concat("freshTaker", tag));
        usdc.mint(freshMaker, 5.6e6);
        usdc.mint(freshTaker, 4e6);
        vm.prank(freshMaker);
        usdc.approve(address(exchange), type(uint256).max);
        vm.prank(freshTaker);
        usdc.approve(address(exchange), type(uint256).max);
        vm.prank(freshMaker);
        uint256 offerId = exchange.postOffer(
            MATCH, Outcome.HOME, WhistleExchange.Side.LAY, 24_000, 4e6, WhistleExchange.Persistence.KEEP
        );
        vm.prank(freshTaker);
        exchange.take(offerId, 4e6, 24_000);
        _advanceSeconds(4);
        _tick();
        assertEq(usdc.balanceOf(freshMaker), 0);
        assertEq(usdc.balanceOf(freshTaker), 0);
    }

    function _assertNoMarketCallFailed() internal view {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = keccak256("MarketCallFailed(address,bytes4,bytes)");
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics.length == 0 || logs[i].topics[0] != topic, "market call failed");
        }
    }

    function _queueFromDistinctBettors(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            address b = makeAddr(string.concat("bettor", vm.toString(i)));
            _fund(b);
            vm.prank(b);
            book.placeBet(MATCH, Outcome.HOME, 1e6, 0);
        }
    }

    function _coolAll() internal {
        vm.cool(address(book));
        vm.cool(address(exchange));
        vm.cool(address(vault));
        vm.cool(address(usdc));
        vm.cool(address(relay));
        vm.cool(address(relay.CLOCK()));
    }

    function _fund(address who) internal {
        usdc.mint(who, 1000e6);
        vm.startPrank(who);
        usdc.approve(address(book), type(uint256).max);
        usdc.approve(address(exchange), type(uint256).max);
        vm.stopPrank();
    }

    function _bet(address who) internal returns (uint256) {
        vm.prank(who);
        return book.placeBet(MATCH, Outcome.HOME, STAKE, 0);
    }

    function _play(PlayKind kind, bool open, MatchStatus status, uint8 homeGoals, uint8 awayGoals) internal {
        uint64 publisherMs = relay.nowMs();
        vm.prank(proxy);
        relay.onPlay(
            reactive,
            MATCH,
            ++seq,
            kind,
            0,
            homeGoals,
            awayGoals,
            60,
            open,
            status,
            publisherMs,
            ++originTx,
            block.number
        );
    }

    function _tick() internal {
        MatchTick[] memory ticks = new MatchTick[](1);
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        ticks[0] = MatchTick({ matchId: MATCH, seq: m.seq, open: m.open, fairOdds: odds });
        uint64 publisherMs = relay.nowMs();
        vm.prank(proxy);
        relay.onTick(reactive, publisherMs, ticks, ++originTx, block.number);
    }

    /// @dev Mirrors a heartbeat with no registered market listening, so the queue can be measured on its own.
    function _tickWithoutDispatch() internal {
        relay.removeMarket(address(book));
        relay.removeMarket(address(exchange));
        _tick();
        relay.registerMarket(address(book));
        relay.registerMarket(address(exchange));
    }

    /// @dev Mirrors a goal with no registered market listening, so a market's onPlay can be measured on its own.
    function _playWithoutDispatch() internal {
        relay.removeMarket(address(book));
        relay.removeMarket(address(exchange));
        _play(PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0);
        relay.registerMarket(address(book));
        relay.registerMarket(address(exchange));
    }

    function _advanceSeconds(uint256 s) internal {
        vm.warp(block.timestamp + s);
    }
}
