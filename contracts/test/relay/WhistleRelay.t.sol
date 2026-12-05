// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { AbstractPayer } from "@reactive/src/base/AbstractPayer.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { Test, Vm } from "forge-std/Test.sol";
import { VmSafe } from "forge-std/Vm.sol";

import { IClock } from "../../src/interfaces/IClock.sol";
import { IWhistleMarket } from "../../src/interfaces/IWhistleMarket.sol";
import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { MatchStatus, MatchTick, PlayKind } from "../../src/libraries/WhistleTypes.sol";
import { WhistleRelay } from "../../src/relay/WhistleRelay.sol";
import { MockClock, MockMarket } from "./RelayMocks.sol";

contract WhistleRelayTest is Test {
    uint32 internal constant MATCH = 900_001;
    uint32 internal constant OTHER = 900_002;
    uint256 internal constant TX = 0x7777;
    uint64 internal constant T0 = 1_800_000_000_000;
    uint256 internal constant CALLBACK_GAS = 1_500_000;

    WhistleRelay internal relay;
    MockClock internal clock;
    address internal owner = makeAddr("owner");
    address internal proxy = makeAddr("callbackProxy");
    address internal rc = makeAddr("whistleReactive");
    address internal stranger = makeAddr("stranger");

    event PlayMirrored(
        uint32 indexed matchId,
        uint32 indexed seq,
        PlayKind kind,
        bool open,
        MatchStatus status,
        uint8 homeGoals,
        uint8 awayGoals,
        uint64 publisherTsMs,
        uint64 localMs,
        uint256 originTxHash
    );
    event TickMirrored(uint64 publisherTsMs, uint64 localMs, uint8 count, uint256 originTxHash);
    event StaleIgnored(uint32 indexed matchId, uint32 mirrorSeq, uint32 gotSeq, uint256 originTxHash);
    event SeqAdoptedFromTick(uint32 indexed matchId, uint32 seq, bool open, uint256 originTxHash);
    event TickOutOfOrder(
        uint32 indexed matchId, uint32 seq, uint64 lastTickPublisherMs, uint64 gotPublisherMs, uint256 originTxHash
    );
    event MarketRegistered(address indexed market);
    event MarketRemoved(address indexed market);
    event MarketCallFailed(address indexed market, bytes4 selector, bytes reason);
    event MaxItemsPerCallSet(uint16 maxItemsPerCall);
    event MarketCallGasSet(uint32 marketCallGas);

    function setUp() public {
        clock = new MockClock();
        clock.set(T0);
        vm.prank(owner);
        relay = new WhistleRelay(IPayable(payable(proxy)), rc, IClock(address(clock)));
    }

    function test_Constructor_SetsImmutablesAndDefaults() public view {
        assertEq(address(relay.CLOCK()), address(clock));
        assertEq(address(relay._SERVICE_PROVIDER()), proxy);
        assertEq(relay._CALLBACK_SENDER(), rc);
        assertEq(relay.owner(), owner);
        assertEq(relay.maxItemsPerCall(), 25);
        assertEq(relay.marketCallGas(), 300_000);
        assertEq(relay.lastAnyTickLocalMs(), 0);
    }

    function test_RevertWhen_ConstructedWithZeroAddress() public {
        vm.expectRevert(WhistleRelay.ZeroAddress.selector);
        new WhistleRelay(IPayable(payable(address(0))), rc, IClock(address(clock)));
        vm.expectRevert(WhistleRelay.ZeroAddress.selector);
        new WhistleRelay(IPayable(payable(proxy)), address(0), IClock(address(clock)));
        vm.expectRevert(WhistleRelay.ZeroAddress.selector);
        new WhistleRelay(IPayable(payable(proxy)), rc, IClock(address(0)));
    }

    function testFuzz_RevertWhen_OnPlayNotFromProxy(address caller) public {
        vm.assume(caller != proxy);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, caller, proxy));
        relay.onPlay(rc, MATCH, 2, PlayKind.KICK_OFF, 0, 0, 0, 0, true, MatchStatus.LIVE, T0, TX, 1);
    }

    function testFuzz_RevertWhen_OnPlayFromWrongSender(address rvm) public {
        vm.assume(rvm != rc);
        vm.prank(proxy);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, rvm, rc));
        relay.onPlay(rvm, MATCH, 2, PlayKind.KICK_OFF, 0, 0, 0, 0, true, MatchStatus.LIVE, T0, TX, 1);
    }

    function testFuzz_RevertWhen_OnTickNotFromProxy(address caller) public {
        vm.assume(caller != proxy);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, caller, proxy));
        relay.onTick(rc, T0, _ticks1(MATCH, 1, true), TX, 1);
    }

    function testFuzz_RevertWhen_OnTickFromWrongSender(address rvm) public {
        vm.assume(rvm != rc);
        vm.prank(proxy);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, rvm, rc));
        relay.onTick(rvm, T0, _ticks1(MATCH, 1, true), TX, 1);
    }

    function test_OnPlay_WritesMirrorAndEmits() public {
        clock.set(T0 + 1_234);
        vm.expectEmit(true, true, false, true, address(relay));
        emit PlayMirrored(MATCH, 3, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0, T0 + 1_234, TX);
        _play(MATCH, 3, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);

        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        assertEq(m.seq, 3);
        assertFalse(m.open);
        assertEq(uint8(m.status), uint8(MatchStatus.LIVE));
        assertEq(m.homeGoals, 1);
        assertEq(m.awayGoals, 0);
        assertEq(m.minute, 23);
        assertEq(m.lastPlayLocalMs, T0 + 1_234);
        assertEq(m.lastPlayPublisherMs, T0);
        assertEq(m.lastTickPublisherMs, 0);
        assertEq(m.lastTickLocalMs, 0);
    }

    function testFuzz_OnPlay_IgnoresOlderOrEqualSeq(uint32 seq) public {
        _play(MATCH, 5, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);
        seq = uint32(bound(seq, 0, 5));

        vm.expectEmit(true, false, false, true, address(relay));
        emit StaleIgnored(MATCH, 5, seq, TX);
        _play(MATCH, seq, PlayKind.BET_START, true, MatchStatus.LIVE, 0, 0, T0 + 1);

        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        assertEq(m.seq, 5);
        assertFalse(m.open);
        assertEq(m.homeGoals, 1);
        assertEq(m.lastPlayPublisherMs, T0);
    }

    function test_OnPlay_AcceptsGapInSeq() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        _play(MATCH, 5, PlayKind.BET_START, true, MatchStatus.LIVE, 1, 0, T0 + 10);
        assertEq(relay.mirror(MATCH).seq, 5);
    }

    function test_OnTick_WritesOddsAndTimesAndEmits() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        clock.set(T0 + 2_000);
        MatchTick[] memory ticks = _ticks1(MATCH, 2, true);

        vm.expectEmit(false, false, false, true, address(relay));
        emit TickMirrored(T0 + 1_500, T0 + 2_000, 1, TX);
        _tick(T0 + 1_500, ticks);

        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        assertEq(m.fairOdds[0], ticks[0].fairOdds[0]);
        assertEq(m.fairOdds[1], ticks[0].fairOdds[1]);
        assertEq(m.fairOdds[2], ticks[0].fairOdds[2]);
        assertEq(m.lastTickPublisherMs, T0 + 1_500);
        assertEq(m.lastTickLocalMs, T0 + 2_000);
        assertEq(relay.lastAnyTickLocalMs(), T0 + 2_000);
        assertEq(m.seq, 2);
    }

    function test_OnTick_IgnoresStaleEntryAndKeepsOthers() public {
        _play(MATCH, 4, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);
        MatchTick[] memory ticks = new MatchTick[](2);
        ticks[0] = _entry(MATCH, 3, true);
        ticks[1] = _entry(OTHER, 1, true);

        vm.expectEmit(true, false, false, true, address(relay));
        emit StaleIgnored(MATCH, 4, 3, TX);
        _tick(T0 + 100, ticks);

        IWhistleRelay.Mirror memory stale = relay.mirror(MATCH);
        assertEq(stale.seq, 4);
        assertFalse(stale.open);
        assertEq(stale.lastTickPublisherMs, 0);
        assertEq(stale.fairOdds[0], 0);
        assertEq(relay.mirror(OTHER).lastTickPublisherMs, T0 + 100);
    }

    function test_OnTick_AdoptsHigherSeqWithoutInventingAPlay() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);

        vm.expectEmit(true, false, false, true, address(relay));
        emit SeqAdoptedFromTick(MATCH, 4, false, TX);
        _tick(T0 + 100, _ticks1(MATCH, 4, false));

        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        assertEq(m.seq, 4);
        assertFalse(m.open);
        assertEq(uint8(m.status), uint8(MatchStatus.LIVE));
        assertEq(m.homeGoals, 0);
        assertEq(m.lastPlayPublisherMs, T0);
    }

    function test_OnPlay_AppliesLatePlayForSeqAdoptedFromTick() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        _tick(T0 + 100, _ticks1(MATCH, 3, false));

        vm.expectEmit(true, true, false, false, address(relay));
        emit PlayMirrored(MATCH, 3, PlayKind.FULL_TIME, false, MatchStatus.FINISHED, 2, 1, T0 + 200, 0, TX);
        _play(MATCH, 3, PlayKind.FULL_TIME, false, MatchStatus.FINISHED, 2, 1, T0 + 200);

        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        assertEq(m.seq, 3);
        assertEq(uint8(m.status), uint8(MatchStatus.FINISHED));
        assertEq(m.homeGoals, 2);
        assertEq(relay.playSeqOf(MATCH), 3);
    }

    function test_OnPlay_IgnoresRepeatOfAnAppliedPlay() public {
        _play(MATCH, 3, PlayKind.FULL_TIME, false, MatchStatus.FINISHED, 2, 1, T0);

        vm.expectEmit(true, false, false, true, address(relay));
        emit StaleIgnored(MATCH, 3, 3, TX);
        _play(MATCH, 3, PlayKind.FULL_TIME, false, MatchStatus.FINISHED, 2, 1, T0 + 100);
    }

    function test_OnTick_SetsLastAnyTickEvenWhenAllEntriesAreStale() public {
        _play(MATCH, 4, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);
        clock.set(T0 + 999);
        _tick(T0 + 100, _ticks1(MATCH, 3, true));
        assertEq(relay.lastAnyTickLocalMs(), T0 + 999);
        assertEq(relay.heartbeatAgeMs(MATCH), type(uint64).max);
    }

    function test_OnTick_SameSeqOlderHeartbeatIsSkipped() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        clock.set(T0 + 2_000);
        MatchTick[] memory newer = _ticks1(MATCH, 2, true);
        _tick(T0 + 2_000, newer);

        clock.set(T0 + 3_000);
        MatchTick[] memory older = _ticks1(MATCH, 2, true);
        older[0].fairOdds = [uint32(90_000), uint32(90_000), uint32(90_000)];
        vm.expectEmit(true, false, false, true, address(relay));
        emit TickOutOfOrder(MATCH, 2, T0 + 2_000, T0 + 1_500, TX);
        _tick(T0 + 1_500, older);

        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        assertEq(m.fairOdds[0], newer[0].fairOdds[0]);
        assertEq(m.lastTickPublisherMs, T0 + 2_000);
        assertEq(m.lastTickLocalMs, T0 + 2_000, "a late heartbeat must not refresh the heartbeat age");
        assertEq(relay.heartbeatAgeMs(MATCH), 1_000);
    }

    function test_OnTick_RepeatedHeartbeatIsSkipped() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        clock.set(T0 + 2_000);
        _tick(T0 + 2_000, _ticks1(MATCH, 2, true));
        clock.set(T0 + 5_000);
        vm.expectEmit(true, false, false, true, address(relay));
        emit TickOutOfOrder(MATCH, 2, T0 + 2_000, T0 + 2_000, TX);
        _tick(T0 + 2_000, _ticks1(MATCH, 2, true));
        assertEq(relay.heartbeatAgeMs(MATCH), 3_000);
    }

    function test_OnTick_OutOfOrderEntrySkippedOthersMirrored() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        _tick(T0 + 2_000, _ticks1(MATCH, 2, true));
        MatchTick[] memory ticks = new MatchTick[](2);
        ticks[0] = _entry(MATCH, 2, true);
        ticks[1] = _entry(OTHER, 1, true);
        _tick(T0 + 1_000, ticks);
        assertEq(relay.mirror(MATCH).lastTickPublisherMs, T0 + 2_000);
        assertEq(relay.mirror(OTHER).lastTickPublisherMs, T0 + 1_000);
    }

    function test_OnTick_HigherSeqStillAdoptedWhateverItsTime() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        _tick(T0 + 2_000, _ticks1(MATCH, 2, true));
        _tick(T0 + 1_000, _ticks1(MATCH, 3, false));
        assertEq(relay.mirror(MATCH).seq, 3);
    }

    /// @dev lastTickPublisherMs per seq never decreases, and an out-of-order heartbeat leaves the mirror untouched.
    function testFuzz_OnTick_SameSeqHeartbeatNeverRollsBack(uint64 first, uint64 second) public {
        first = uint64(bound(first, T0 + 1, T0 + 1e9));
        second = uint64(bound(second, T0 + 1, T0 + 1e9));
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        _tick(first, _ticks1(MATCH, 2, true));
        IWhistleRelay.Mirror memory before = relay.mirror(MATCH);
        clock.set(T0 + 1e10);
        _tick(second, _ticks1(MATCH, 2, true));
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        if (second > first) {
            assertEq(m.lastTickPublisherMs, second);
            assertEq(m.lastTickLocalMs, T0 + 1e10);
        } else {
            assertEq(m.lastTickPublisherMs, before.lastTickPublisherMs);
            assertEq(m.lastTickLocalMs, before.lastTickLocalMs);
        }
    }

    /// @dev I2: the mirror seq never decreases under any order of Plays and heartbeats.
    function testFuzz_MirrorSeqNeverDecreases(uint32[16] memory seqs, bool[16] memory isTick) public {
        uint32 highest;
        for (uint64 i; i < 16; ++i) {
            uint32 seq = uint32(bound(seqs[i], 0, 64));
            if (isTick[i]) _tick(T0 + i + 1, _ticks1(MATCH, seq, true));
            else _play(MATCH, seq, PlayKind.BET_START, true, MatchStatus.LIVE, 0, 0, T0 + i + 1);

            if (seq > highest) highest = seq;
            assertEq(relay.mirror(MATCH).seq, highest);
        }
    }

    function test_IsClear_RequiresSameSeqAndLateEnoughHeartbeat() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        uint64 queuedAt = T0 + 1_000;
        uint64 delayPlusSkew = 3_500;

        _tick(queuedAt + delayPlusSkew - 1, _ticks1(MATCH, 2, true));
        assertFalse(relay.isClear(MATCH, 2, queuedAt, delayPlusSkew));

        _tick(queuedAt + delayPlusSkew, _ticks1(MATCH, 2, true));
        assertTrue(relay.isClear(MATCH, 2, queuedAt, delayPlusSkew));
        assertFalse(relay.isClear(MATCH, 1, queuedAt, delayPlusSkew));
        assertFalse(relay.isClear(MATCH, 3, queuedAt, delayPlusSkew));
    }

    function test_IsClear_FalseAfterPlayUntilHeartbeatForNewSeq() public {
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        _tick(T0 + 10_000, _ticks1(MATCH, 2, true));
        _play(MATCH, 3, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0 + 10_500);

        assertFalse(relay.isClear(MATCH, 2, T0, 0));
        assertFalse(relay.isClear(MATCH, 3, T0, 0));

        _tick(T0 + 11_000, _ticks1(MATCH, 3, false));
        assertTrue(relay.isClear(MATCH, 3, T0, 0));
    }

    function test_IsClear_FalseForUnknownMatch() public view {
        assertFalse(relay.isClear(MATCH, 0, 0, 0));
    }

    function testFuzz_IsClear_MatchesSafetyRule(uint64 tickMs, uint64 queuedAt, uint64 delayPlusSkew) public {
        tickMs = uint64(bound(tickMs, T0 + 1, type(uint64).max));
        _play(MATCH, 2, PlayKind.KICK_OFF, true, MatchStatus.LIVE, 0, 0, T0);
        _tick(tickMs, _ticks1(MATCH, 2, true));

        bool expected = uint256(tickMs) >= uint256(queuedAt) + uint256(delayPlusSkew);
        assertEq(relay.isClear(MATCH, 2, queuedAt, delayPlusSkew), expected);
    }

    function test_HeartbeatAgeMs_MaxBeforeFirstTick() public view {
        assertEq(relay.heartbeatAgeMs(MATCH), type(uint64).max);
    }

    function testFuzz_HeartbeatAgeMs_GrowsWithClock(uint64 elapsed) public {
        elapsed = uint64(bound(elapsed, 0, 1e12));
        _tick(T0, _ticks1(MATCH, 1, true));
        clock.set(T0 + elapsed);
        assertEq(relay.heartbeatAgeMs(MATCH), elapsed);
    }

    function test_HeartbeatAgeMs_ZeroIfClockBehindHeartbeat() public {
        _tick(T0, _ticks1(MATCH, 1, true));
        clock.set(T0 - 1);
        assertEq(relay.heartbeatAgeMs(MATCH), 0);
    }

    function testFuzz_NowMs_DelegatesToClock(uint64 v) public {
        clock.set(v);
        assertEq(relay.nowMs(), v);
    }

    function test_OnPlay_CallsEveryMarket() public {
        MockMarket a = _register();
        MockMarket b = _register();
        vm.expectCall(
            address(a), abi.encodeCall(IWhistleMarket.onPlay, (MATCH, 3, false, MatchStatus.LIVE, 1, 0, 25)), 1
        );
        vm.expectCall(
            address(b), abi.encodeCall(IWhistleMarket.onPlay, (MATCH, 3, false, MatchStatus.LIVE, 1, 0, 25)), 1
        );
        _play(MATCH, 3, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);
    }

    function test_OnPlay_StaleDoesNotCallMarkets() public {
        MockMarket a = _register();
        _play(MATCH, 3, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);
        _play(MATCH, 3, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);
        assertEq(a.onPlayCalls(), 1);
    }

    function test_OnTick_ProcessesEveryMarketForEveryMatch() public {
        MockMarket a = _register();
        MockMarket b = _register();
        MatchTick[] memory ticks = new MatchTick[](2);
        ticks[0] = _entry(MATCH, 1, true);
        ticks[1] = _entry(OTHER, 1, true);

        vm.expectCall(address(a), abi.encodeCall(IWhistleMarket.processQueue, (MATCH, 25)), 1);
        vm.expectCall(address(a), abi.encodeCall(IWhistleMarket.processQueue, (OTHER, 25)), 1);
        vm.expectCall(address(b), abi.encodeCall(IWhistleMarket.processQueue, (MATCH, 25)), 1);
        vm.expectCall(address(b), abi.encodeCall(IWhistleMarket.processQueue, (OTHER, 25)), 1);
        _tick(T0, ticks);
    }

    function test_OnTick_PassesConfiguredMaxItems() public {
        MockMarket a = _register();
        vm.prank(owner);
        relay.setMaxItemsPerCall(7);
        _tick(T0, _ticks1(MATCH, 1, true));
        assertEq(a.lastMaxItems(), 7);
    }

    function test_OnPlay_RevertingMarketIsCaughtAndOthersStillCalled() public {
        MockMarket bad = _register();
        MockMarket good = _register();
        bad.setMode(MockMarket.Mode.REVERT);

        vm.expectEmit(true, false, false, true, address(relay));
        emit MarketCallFailed(
            address(bad), IWhistleMarket.onPlay.selector, abi.encodeWithSelector(MockMarket.Boom.selector, MATCH)
        );
        _play(MATCH, 3, PlayKind.GOAL, false, MatchStatus.LIVE, 1, 0, T0);

        assertEq(good.onPlayCalls(), 1);
        assertEq(relay.mirror(MATCH).seq, 3);
    }

    function test_OnTick_RevertingMarketIsCaught() public {
        MockMarket bad = _register();
        bad.setMode(MockMarket.Mode.REVERT);

        vm.expectEmit(true, false, false, true, address(relay));
        emit MarketCallFailed(
            address(bad), IWhistleMarket.processQueue.selector, abi.encodeWithSelector(MockMarket.Boom.selector, MATCH)
        );
        _tick(T0, _ticks1(MATCH, 1, true));
        assertEq(relay.mirror(MATCH).lastTickPublisherMs, T0);
    }

    function test_OnTick_GasBurningMarketIsCappedAndOthersStillRun() public {
        MockMarket burner = _register();
        MockMarket good = _register();
        burner.setMode(MockMarket.Mode.BURN_GAS);

        vm.expectEmit(true, false, false, true, address(relay));
        emit MarketCallFailed(address(burner), IWhistleMarket.processQueue.selector, "");
        vm.prank(proxy);
        relay.onTick{ gas: CALLBACK_GAS }(rc, T0, _ticks1(MATCH, 1, true), TX, 1);

        assertEq(good.processCalls(), 1);
    }

    function test_OnTick_EightBurningMarketsEightMatchesNeverRevertTheCallback() public {
        // Coverage builds are unoptimised, so the realistic 1.5M callback budget no longer fits eight capped calls.
        vm.skip(vm.isContext(VmSafe.ForgeContext.Coverage));
        for (uint256 i; i < 8; ++i) {
            _register().setMode(MockMarket.Mode.BURN_GAS);
        }
        MatchTick[] memory ticks = new MatchTick[](8);
        for (uint32 i; i < 8; ++i) {
            ticks[i] = _entry(MATCH + i, 1, true);
        }

        vm.recordLogs();
        vm.prank(proxy);
        relay.onTick{ gas: CALLBACK_GAS }(rc, T0, ticks, TX, 1);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 skipped;
        bool mirrored;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == MarketCallFailed.selector) {
                (, bytes memory reason) = abi.decode(logs[i].data, (bytes4, bytes));
                if (_selectorOf(reason) == WhistleRelay.InsufficientCallbackGas.selector) ++skipped;
            }
            if (logs[i].topics[0] == TickMirrored.selector) mirrored = true;
        }
        assertGt(skipped, 0);
        assertTrue(mirrored);
        for (uint32 i; i < 8; ++i) {
            assertEq(relay.mirror(MATCH + i).lastTickPublisherMs, T0);
        }
    }

    function test_OnTick_SkipsMarketCallWhenCallbackGasIsShort() public {
        _register();
        uint256 callGas = relay.marketCallGas();
        uint256 required = callGas + callGas / 63 + relay.CALL_RESERVE_GAS();

        vm.recordLogs();
        vm.prank(proxy);
        relay.onTick{ gas: 200_000 }(rc, T0, _ticks1(MATCH, 1, true), TX, 1);

        Vm.Log memory failed = _findLog(vm.getRecordedLogs(), MarketCallFailed.selector);
        (bytes4 selector, bytes memory reason) = abi.decode(failed.data, (bytes4, bytes));
        assertEq(selector, IWhistleMarket.processQueue.selector);
        assertEq(_selectorOf(reason), WhistleRelay.InsufficientCallbackGas.selector);
        (, uint256 reportedRequired) = abi.decode(_stripSelector(reason), (uint256, uint256));
        assertEq(reportedRequired, required);
        assertEq(relay.mirror(MATCH).lastTickPublisherMs, T0);
    }

    function test_OnTick_ReturnBombReasonIsTruncated() public {
        MockMarket bomb = _register();
        bomb.setMode(MockMarket.Mode.RETURN_BOMB);

        vm.recordLogs();
        _tick(T0, _ticks1(MATCH, 1, true));

        Vm.Log memory failed = _findLog(vm.getRecordedLogs(), MarketCallFailed.selector);
        (, bytes memory reason) = abi.decode(failed.data, (bytes4, bytes));
        assertEq(reason.length, relay.MAX_REASON_BYTES());
    }

    function test_OnTick_MalformedReturnDataDoesNotRevert() public {
        MockMarket odd = _register();
        odd.setMode(MockMarket.Mode.MALFORMED_RETURN);
        vm.recordLogs();
        _tick(T0, _ticks1(MATCH, 1, true));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != MarketCallFailed.selector);
        }
        assertEq(odd.processCalls(), 1);
    }

    function test_Gas_CallbacksWithThreeIdleMarkets() public {
        _register();
        _register();
        _register();
        vm.cool(address(relay));

        vm.prank(proxy);
        relay.onPlay(rc, MATCH, 2, PlayKind.KICK_OFF, 0, 0, 0, 0, true, MatchStatus.LIVE, T0, TX, 1);
        uint256 playGas = vm.snapshotGasLastCall("WhistleRelay", "onPlay_3_markets");

        MatchTick[] memory ticks = new MatchTick[](2);
        ticks[0] = _entry(MATCH, 2, true);
        ticks[1] = _entry(OTHER, 1, true);
        vm.cool(address(relay));
        vm.prank(proxy);
        relay.onTick(rc, T0 + 1, ticks, TX, 1);
        uint256 tickGas = vm.snapshotGasLastCall("WhistleRelay", "onTick_2_matches_3_markets");

        assertLt(playGas, CALLBACK_GAS);
        assertLt(tickGas, CALLBACK_GAS);
    }

    function test_RegisterMarket_AddsAndEmits() public {
        MockMarket m = new MockMarket(address(relay));
        vm.expectEmit(true, false, false, false, address(relay));
        emit MarketRegistered(address(m));
        vm.prank(owner);
        relay.registerMarket(address(m));
        assertTrue(relay.isMarket(address(m)));
        assertEq(relay.markets(0), address(m));
        assertEq(relay.marketCount(), 1);
    }

    function test_RevertWhen_RegisterNinthMarket() public {
        for (uint256 i; i < 8; ++i) {
            _register();
        }
        MockMarket ninth = new MockMarket(address(relay));
        vm.prank(owner);
        vm.expectRevert(WhistleRelay.TooManyMarkets.selector);
        relay.registerMarket(address(ninth));
    }

    function test_RevertWhen_RegisterMarketTwice() public {
        MockMarket m = _register();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleRelay.MarketExists.selector, address(m)));
        relay.registerMarket(address(m));
    }

    function test_RevertWhen_RegisterMarketForAnotherRelay() public {
        MockMarket m = new MockMarket(stranger);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleRelay.MarketRelayMismatch.selector, address(m)));
        relay.registerMarket(address(m));
    }

    function test_RevertWhen_RegisterZeroMarket() public {
        vm.prank(owner);
        vm.expectRevert(WhistleRelay.ZeroAddress.selector);
        relay.registerMarket(address(0));
    }

    function test_RevertWhen_RegisterMarketByNonOwner() public {
        MockMarket m = new MockMarket(address(relay));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        relay.registerMarket(address(m));
    }

    function test_RemoveMarket_SwapsAndPopsAndStopsCalls() public {
        MockMarket a = _register();
        MockMarket b = _register();
        MockMarket c = _register();

        vm.expectEmit(true, false, false, false, address(relay));
        emit MarketRemoved(address(a));
        vm.prank(owner);
        relay.removeMarket(address(a));

        assertFalse(relay.isMarket(address(a)));
        assertEq(relay.marketCount(), 2);
        assertEq(relay.markets(0), address(c));
        assertEq(relay.markets(1), address(b));

        _tick(T0, _ticks1(MATCH, 1, true));
        assertEq(a.processCalls(), 0);
        assertEq(b.processCalls(), 1);
    }

    function test_RevertWhen_RemoveUnknownMarket() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleRelay.UnknownMarket.selector, stranger));
        relay.removeMarket(stranger);
    }

    function test_RevertWhen_RemoveMarketByNonOwner() public {
        MockMarket m = _register();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        relay.removeMarket(address(m));
    }

    function testFuzz_SetMaxItemsPerCall_WithinBounds(uint16 v) public {
        v = uint16(bound(v, 1, 100));
        vm.expectEmit(false, false, false, true, address(relay));
        emit MaxItemsPerCallSet(v);
        vm.prank(owner);
        relay.setMaxItemsPerCall(v);
        assertEq(relay.maxItemsPerCall(), v);
    }

    function testFuzz_RevertWhen_SetMaxItemsPerCallOutOfBounds(uint16 v) public {
        v = v == 0 ? 0 : uint16(bound(v, 101, type(uint16).max));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleRelay.MaxItemsOutOfRange.selector, v));
        relay.setMaxItemsPerCall(v);
    }

    function testFuzz_SetMarketCallGas_WithinBounds(uint32 v) public {
        v = uint32(bound(v, 50_000, 3_000_000));
        vm.expectEmit(false, false, false, true, address(relay));
        emit MarketCallGasSet(v);
        vm.prank(owner);
        relay.setMarketCallGas(v);
        assertEq(relay.marketCallGas(), v);
    }

    function testFuzz_RevertWhen_SetMarketCallGasOutOfBounds(uint32 v, bool high) public {
        v = high ? uint32(bound(v, 3_000_001, type(uint32).max)) : uint32(bound(v, 0, 49_999));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleRelay.MarketCallGasOutOfRange.selector, v));
        relay.setMarketCallGas(v);
    }

    function test_RevertWhen_SettersCalledByNonOwner() public {
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        relay.setMaxItemsPerCall(10);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        relay.setMarketCallGas(100_000);
        vm.stopPrank();
    }

    function test_Receive_AcceptsFunding() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(relay).call{ value: 1 ether }("");
        assertTrue(ok);
        assertEq(address(relay).balance, 1 ether);
    }

    function test_Pay_OnlyProxyCanCollect() public {
        vm.deal(address(relay), 1 ether);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, proxy));
        relay.pay(0.1 ether);

        vm.prank(proxy);
        relay.pay(0.1 ether);
        assertEq(proxy.balance, 0.1 ether);
    }

    function _register() internal returns (MockMarket m) {
        m = new MockMarket(address(relay));
        vm.prank(owner);
        relay.registerMarket(address(m));
    }

    function _play(
        uint32 matchId,
        uint32 seq,
        PlayKind kind,
        bool open,
        MatchStatus status,
        uint8 home,
        uint8 away,
        uint64 publisherTsMs
    ) internal {
        vm.prank(proxy);
        relay.onPlay(rc, matchId, seq, kind, 0, home, away, 23, open, status, publisherTsMs, TX, 1);
    }

    function _tick(uint64 publisherTsMs, MatchTick[] memory ticks) internal {
        vm.prank(proxy);
        relay.onTick(rc, publisherTsMs, ticks, TX, 1);
    }

    function _ticks1(uint32 matchId, uint32 seq, bool open) internal pure returns (MatchTick[] memory ticks) {
        ticks = new MatchTick[](1);
        ticks[0] = _entry(matchId, seq, open);
    }

    function _entry(uint32 matchId, uint32 seq, bool open) internal pure returns (MatchTick memory t) {
        t.matchId = matchId;
        t.seq = seq;
        t.open = open;
        t.fairOdds = [uint32(21_000), uint32(34_000), uint32(36_000)];
    }

    function _findLog(Vm.Log[] memory logs, bytes32 topic0) internal pure returns (Vm.Log memory) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == topic0) return logs[i];
        }
        revert("log not found");
    }

    function _selectorOf(bytes memory data) internal pure returns (bytes4 selector) {
        if (data.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            selector := mload(add(data, 0x20))
        }
    }

    function _stripSelector(bytes memory data) internal pure returns (bytes memory out) {
        out = new bytes(data.length - 4);
        for (uint256 i; i < out.length; ++i) {
            out[i] = data[i + 4];
        }
    }
}
