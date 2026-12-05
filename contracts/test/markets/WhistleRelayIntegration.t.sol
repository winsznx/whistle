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
