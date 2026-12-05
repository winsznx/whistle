// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { AbstractPayer } from "@reactive/src/base/AbstractPayer.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { ISubscriptionService } from "@reactive/src/interfaces/ISubscriptionService.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { Test, Vm } from "forge-std/Test.sol";

import { WhistleFeed } from "../../src/feed/WhistleFeed.sol";
import { IClock } from "../../src/interfaces/IClock.sol";
import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { MatchStatus, MatchTick, PlayKind } from "../../src/libraries/WhistleTypes.sol";
import { WhistleReactive } from "../../src/reactive/WhistleReactive.sol";
import { BlockClock } from "../../src/relay/BlockClock.sol";
import { WhistleRelay } from "../../src/relay/WhistleRelay.sol";
import { SystemContractStub } from "./SystemContractStub.sol";

contract WhistleReactiveTest is Test {
    address internal constant SYSTEM = 0x8888888888888888888888888888888888888888;
    uint256 internal constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 internal constant FEED_CHAIN = 1301;
    uint256 internal constant BASE_CHAIN = 84532;
    uint256 internal constant ORIGIN_TX = 0xabcdef;
    uint256 internal constant ORIGIN_BLOCK = 4_242_424;
    uint32 internal constant MATCH = 900_001;
    uint256 internal constant REACT_GAS_CAP = 900_000;

    WhistleReactive internal rc;
    WhistleFeed internal feed;
    address internal owner = makeAddr("owner");
    address internal baseRelay = makeAddr("baseRelay");
    address internal uniRelay = makeAddr("uniRelay");
    address internal stranger = makeAddr("stranger");
    uint32 internal nextMatchId = 1_000;

    event Forwarded(
        uint256 indexed destChainId,
        uint256 indexed originTxHash,
        bytes4 selector,
        uint32 matchId,
        uint32 seq,
        uint256 originBlock
    );
    event Ignored(uint256 chainId, address origin, uint256 topic0);
    event RelaySet(uint256 indexed chainId, address relay);
    event RelayRemoved(uint256 indexed chainId);
    event GasLimitsSet(uint64 playGasLimit, uint64 tickGasLimit);
    event CallbackRequest(
        uint256 indexed chainId,
        address indexed sender,
        address indexed recipient,
        ISystemContract.CallbackVersion version,
        bytes config
    );

    function setUp() public {
        vm.etch(SYSTEM, address(new SystemContractStub()).code);
        vm.warp(1_800_000_000);
        feed = new WhistleFeed(address(this));

        vm.deal(owner, 10 ether);
        vm.prank(owner);
        rc = new WhistleReactive{ value: 1 ether }(FEED_CHAIN, address(feed));
        vm.startPrank(owner);
        rc.setRelay(BASE_CHAIN, baseRelay);
        rc.setRelay(FEED_CHAIN, uniRelay);
        vm.stopPrank();
    }

    function test_Constructor_SetsImmutablesOwnerAndDefaults() public view {
        assertEq(rc.FEED_CHAIN_ID(), FEED_CHAIN);
        assertEq(rc.FEED(), address(feed));
        assertEq(rc.owner(), owner);
        assertEq(rc.playGasLimit(), 1_500_000);
        assertEq(rc.tickGasLimit(), 1_500_000);
        assertEq(address(rc).balance, 1 ether);
        assertEq(address(rc._SERVICE_PROVIDER()), SYSTEM);
    }

    function test_Constructor_TopicsMatchFeedEventSignatures() public view {
        assertEq(
            rc.PLAY_TOPIC0(),
            uint256(keccak256("Play(uint32,uint32,uint8,uint8,uint8,uint8,uint16,bool,uint8,uint64,bytes32)"))
        );
        assertEq(rc.TICK_TOPIC0(), uint256(keccak256("Tick(uint64,(uint32,uint32,bool,uint32[3])[])")));
    }

    function test_Constructor_SubscribesToPlayAndTick() public {
        uint256 play = uint256(WhistleFeed.Play.selector);
        uint256 tick = uint256(WhistleFeed.Tick.selector);
        vm.expectCall(
            SYSTEM,
            abi.encodeCall(
                ISubscriptionService.subscribe,
                (FEED_CHAIN, address(feed), play, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE)
            )
        );
        vm.expectCall(
            SYSTEM,
            abi.encodeCall(
                ISubscriptionService.subscribe,
                (FEED_CHAIN, address(feed), tick, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE)
            )
        );
        new WhistleReactive(FEED_CHAIN, address(feed));
    }

    function test_RevertWhen_ConstructedWithZeroFeed() public {
        vm.expectRevert(WhistleReactive.ZeroAddress.selector);
        new WhistleReactive(FEED_CHAIN, address(0));
    }

    function test_RevertWhen_ConstructedWithZeroChain() public {
        vm.expectRevert(WhistleReactive.ZeroChainId.selector);
        new WhistleReactive(0, address(feed));
    }

    function test_RevertWhen_ReactCalledByNonSystem() public {
        IReactive.LogRecord memory log_ = _playLog();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, SYSTEM));
        rc.react(log_);
    }

    function test_React_ForwardsPlayToEveryRelay() public {
        IReactive.LogRecord memory log_ = _playLog();
        bytes memory payload = _expectedGoalPayload();

        vm.expectCall(SYSTEM, _callbackCall(BASE_CHAIN, baseRelay, 1_500_000, payload), 1);
        vm.expectCall(SYSTEM, _callbackCall(FEED_CHAIN, uniRelay, 1_500_000, payload), 1);
        vm.expectEmit(true, true, false, true, address(rc));
        emit Forwarded(BASE_CHAIN, ORIGIN_TX, IWhistleRelay.onPlay.selector, MATCH, 3, ORIGIN_BLOCK);
        vm.expectEmit(true, true, false, true, address(rc));
        emit Forwarded(FEED_CHAIN, ORIGIN_TX, IWhistleRelay.onPlay.selector, MATCH, 3, ORIGIN_BLOCK);

        vm.prank(SYSTEM);
        rc.react(log_);
    }

    function test_React_ForwardsTickToEveryRelay() public {
        (IReactive.LogRecord memory log_, uint64 publisherTsMs, MatchTick[] memory ticks) = _tickLog(3);
        bytes memory payload =
            abi.encodeCall(IWhistleRelay.onTick, (address(0), publisherTsMs, ticks, ORIGIN_TX, ORIGIN_BLOCK));

        vm.expectCall(SYSTEM, _callbackCall(BASE_CHAIN, baseRelay, 1_500_000, payload), 1);
        vm.expectCall(SYSTEM, _callbackCall(FEED_CHAIN, uniRelay, 1_500_000, payload), 1);
        vm.expectEmit(true, true, false, true, address(rc));
        emit Forwarded(BASE_CHAIN, ORIGIN_TX, IWhistleRelay.onTick.selector, ticks[0].matchId, 1, ORIGIN_BLOCK);
        vm.expectEmit(true, true, false, true, address(rc));
        emit Forwarded(FEED_CHAIN, ORIGIN_TX, IWhistleRelay.onTick.selector, ticks[0].matchId, 1, ORIGIN_BLOCK);

        vm.prank(SYSTEM);
        rc.react(log_);
    }

    function test_React_UsesConfiguredGasLimits() public {
        vm.prank(owner);
        rc.setGasLimits(400_000, 700_000);

        IReactive.LogRecord memory goal = _playLog();
        vm.expectCall(SYSTEM, _callbackCall(BASE_CHAIN, baseRelay, 400_000, _expectedGoalPayload()), 1);
        vm.prank(SYSTEM);
        rc.react(goal);

        (IReactive.LogRecord memory log_, uint64 publisherTsMs, MatchTick[] memory ticks) = _tickLog(1);
        bytes memory payload =
            abi.encodeCall(IWhistleRelay.onTick, (address(0), publisherTsMs, ticks, ORIGIN_TX, ORIGIN_BLOCK));
        vm.expectCall(SYSTEM, _callbackCall(BASE_CHAIN, baseRelay, 700_000, payload), 1);
        vm.prank(SYSTEM);
        rc.react(log_);
    }

    function test_React_ForwardsNothingWithoutRelays() public {
        vm.startPrank(owner);
        rc.removeRelay(BASE_CHAIN);
        rc.removeRelay(FEED_CHAIN);
        vm.stopPrank();

        vm.expectCall(SYSTEM, abi.encodeWithSelector(ISystemContract.requestCallbackV_1_0.selector), 0);
        IReactive.LogRecord memory goal = _playLog();
        vm.prank(SYSTEM);
        rc.react(goal);
    }

    function testFuzz_React_IgnoresForeignChain(uint256 chainId) public {
        chainId = bound(chainId, 0, type(uint256).max - 1);
        if (chainId >= FEED_CHAIN) ++chainId;
        IReactive.LogRecord memory log_ = _playLog();
        log_.chainId = chainId;
        _expectIgnored(log_);
    }

    function testFuzz_React_IgnoresForeignContract(address origin) public {
        vm.assume(origin != address(feed));
        IReactive.LogRecord memory log_ = _playLog();
        log_.contractAddress = origin;
        _expectIgnored(log_);
    }

    function testFuzz_React_IgnoresUnknownTopicAndNeverReverts(uint256 topic0, bytes calldata data) public {
        vm.assume(topic0 != rc.PLAY_TOPIC0() && topic0 != rc.TICK_TOPIC0());
        IReactive.LogRecord memory log_ = _playLog();
        log_.topic0 = topic0;
        log_.data = data;
        _expectIgnored(log_);
    }

    function testFuzz_React_IgnoresMisSizedPlay(bytes calldata data) public {
        vm.assume(data.length != 9 * 32);
        IReactive.LogRecord memory log_ = _playLog();
        log_.data = data;
        _expectIgnored(log_);
    }

    function testFuzz_React_IgnoresMisShapedTick(uint8 count, uint8 extraBytes) public {
        count = uint8(bound(count, 0, 8));
        extraBytes = uint8(bound(extraBytes, 1, 191));
        (IReactive.LogRecord memory log_,,) = _tickLog(1);
        log_.data = bytes.concat(
            abi.encode(uint64(1), uint256(0x40), uint256(count)), new bytes(uint256(count) * 192 + extraBytes)
        );
        _expectIgnored(log_);
    }

    function test_React_IgnoresTickWithWrongOffset() public {
        (IReactive.LogRecord memory log_,,) = _tickLog(1);
        log_.data = bytes.concat(abi.encode(uint64(1), uint256(0x60), uint256(0)));
        _expectIgnored(log_);
    }

    function test_React_IgnoresTickWithLengthMismatch() public {
        (IReactive.LogRecord memory log_,,) = _tickLog(1);
        log_.data = bytes.concat(abi.encode(uint64(1), uint256(0x40), uint256(2)), new bytes(192));
        _expectIgnored(log_);
    }

    function test_React_GasForOneTickStaysUnderCap() public {
        (IReactive.LogRecord memory log_,,) = _tickLog(1);
        _assertReactGas(log_, "react_tick_1_match_2_relays");
    }

    function test_React_GasForEightTicksStaysUnderCap() public {
        (IReactive.LogRecord memory log_,,) = _tickLog(8);
        _assertReactGas(log_, "react_tick_8_matches_2_relays");
    }

    function test_React_GasForPlayStaysUnderCap() public {
        _assertReactGas(_playLog(), "react_play_2_relays");
    }

    function test_React_GasForEightTicksWithFourRelaysStaysUnderCap() public {
        vm.startPrank(owner);
        rc.setRelay(11_155_111, makeAddr("sepoliaRelay"));
        rc.setRelay(5_318_007, makeAddr("lasnaRelay"));
        vm.stopPrank();

        (IReactive.LogRecord memory log_,,) = _tickLog(8);
        _assertReactGas(log_, "react_tick_8_matches_4_relays");
    }

    /// @dev Delivers the forwarded payloads to real relays exactly as the callback proxy would: the first argument is
    ///      overwritten with the reactive contract address. Proves the Play payload copied from the log decodes.
    function test_React_PayloadsAreAcceptedByRealRelay() public {
        address proxy = makeAddr("proxy");
        WhistleRelay relay = new WhistleRelay(IPayable(payable(proxy)), address(rc), IClock(address(new BlockClock())));
        vm.prank(owner);
        rc.setRelay(BASE_CHAIN, address(relay));

        vm.recordLogs();
        IReactive.LogRecord memory goal = _playLog();
        vm.prank(SYSTEM);
        rc.react(goal);
        _deliver(proxy, address(relay));

        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        assertEq(m.seq, 3);
        assertFalse(m.open);
        assertEq(uint8(m.status), uint8(MatchStatus.LIVE));
        assertEq(m.homeGoals, 1);
        assertEq(m.awayGoals, 0);
        assertEq(m.minute, 23);
        assertEq(m.lastPlayPublisherMs, feed.lastPublisherTsMs());

        (IReactive.LogRecord memory tickLog, uint64 publisherTsMs, MatchTick[] memory ticks) = _tickLog(2);
        vm.recordLogs();
        vm.prank(SYSTEM);
        rc.react(tickLog);
        _deliver(proxy, address(relay));

        m = relay.mirror(ticks[1].matchId);
        assertEq(m.lastTickPublisherMs, publisherTsMs);
        assertEq(m.fairOdds[0], ticks[1].fairOdds[0]);
    }

    function test_SetRelay_AddsAndReplaces() public {
        address next = makeAddr("nextBaseRelay");
        vm.expectEmit(true, false, false, true, address(rc));
        emit RelaySet(BASE_CHAIN, next);
        vm.prank(owner);
        rc.setRelay(BASE_CHAIN, next);

        assertEq(rc.relayOf(BASE_CHAIN), next);
        uint256[] memory chains = rc.relayChains();
        assertEq(chains.length, 2);
        assertEq(chains[0], BASE_CHAIN);
        assertEq(chains[1], FEED_CHAIN);
    }

    function test_RevertWhen_SetRelayBeyondFour() public {
        vm.startPrank(owner);
        rc.setRelay(3, makeAddr("r3"));
        rc.setRelay(4, makeAddr("r4"));
        vm.expectRevert(WhistleReactive.TooManyRelays.selector);
        rc.setRelay(5, makeAddr("r5"));
        rc.setRelay(4, makeAddr("r4b"));
        vm.stopPrank();
        assertEq(rc.relayChains().length, 4);
    }

    function test_RevertWhen_SetRelayByNonOwner() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        rc.setRelay(BASE_CHAIN, stranger);
    }

    function test_RevertWhen_SetRelayToZero() public {
        vm.prank(owner);
        vm.expectRevert(WhistleReactive.ZeroAddress.selector);
        rc.setRelay(BASE_CHAIN, address(0));
    }

    function test_RevertWhen_SetRelayForChainZero() public {
        vm.prank(owner);
        vm.expectRevert(WhistleReactive.ZeroChainId.selector);
        rc.setRelay(0, baseRelay);
    }

    function test_RemoveRelay_SwapsAndPops() public {
        vm.startPrank(owner);
        rc.setRelay(3, makeAddr("r3"));
        vm.expectEmit(true, false, false, false, address(rc));
        emit RelayRemoved(BASE_CHAIN);
        rc.removeRelay(BASE_CHAIN);
        vm.stopPrank();

        uint256[] memory chains = rc.relayChains();
        assertEq(chains.length, 2);
        assertEq(chains[0], 3);
        assertEq(chains[1], FEED_CHAIN);
        assertEq(rc.relayOf(BASE_CHAIN), address(0));
    }

    function test_RevertWhen_RemoveUnknownRelay() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleReactive.UnknownRelay.selector, 7));
        rc.removeRelay(7);
    }

    function test_RevertWhen_RemoveRelayByNonOwner() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        rc.removeRelay(BASE_CHAIN);
    }

    function testFuzz_SetGasLimits_WithinBounds(uint64 play, uint64 tick) public {
        play = uint64(bound(play, 100_000, 10_000_000));
        tick = uint64(bound(tick, 100_000, 10_000_000));
        vm.expectEmit(false, false, false, true, address(rc));
        emit GasLimitsSet(play, tick);
        vm.prank(owner);
        rc.setGasLimits(play, tick);
        assertEq(rc.playGasLimit(), play);
        assertEq(rc.tickGasLimit(), tick);
    }

    function testFuzz_RevertWhen_GasLimitBelowMinimum(uint64 low) public {
        low = uint64(bound(low, 0, 99_999));
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleReactive.GasLimitOutOfRange.selector, low));
        rc.setGasLimits(low, 200_000);
        vm.expectRevert(abi.encodeWithSelector(WhistleReactive.GasLimitOutOfRange.selector, low));
        rc.setGasLimits(200_000, low);
        vm.stopPrank();
    }

    function test_RevertWhen_GasLimitAboveMaximum() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleReactive.GasLimitOutOfRange.selector, 10_000_001));
        rc.setGasLimits(10_000_001, 200_000);
    }

    function test_RevertWhen_SetGasLimitsByNonOwner() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        rc.setGasLimits(200_000, 200_000);
    }

    function test_Receive_AcceptsFunding() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(rc).call{ value: 0.5 ether }("");
        assertTrue(ok);
        assertEq(address(rc).balance, 1.5 ether);
    }

    function test_OwnershipTransferIsTwoStep() public {
        vm.prank(owner);
        rc.transferOwnership(stranger);
        assertEq(rc.owner(), owner);
        vm.prank(stranger);
        rc.acceptOwnership();
        assertEq(rc.owner(), stranger);
    }

    /// @dev Measures `react()` from cold storage, as in a fresh reactive transaction, and records a gas snapshot.
    function _assertReactGas(IReactive.LogRecord memory log_, string memory name) internal {
        vm.cool(address(rc));
        vm.cool(SYSTEM);
        vm.prank(SYSTEM);
        rc.react(log_);
        uint256 used = vm.snapshotGasLastCall("WhistleReactive", name);
        assertLt(used, REACT_GAS_CAP);
    }

    function _expectIgnored(IReactive.LogRecord memory log_) internal {
        vm.expectCall(SYSTEM, abi.encodeWithSelector(ISystemContract.requestCallbackV_1_0.selector), 0);
        vm.expectEmit(false, false, false, true, address(rc));
        emit Ignored(log_.chainId, log_.contractAddress, log_.topic0);
        vm.prank(SYSTEM);
        rc.react(log_);
    }

    function _callbackCall(uint256 chainId, address recipient, uint64 gasLimit, bytes memory payload)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(
            ISystemContract.requestCallbackV_1_0,
            (ISystemContract.CallbackConfiguration_V_1_0({
                    chainId: chainId, recipient: recipient, gasLimit: gasLimit, payload: payload
                }))
        );
    }

    /// @dev Expected payload for the goal posted by `_playLog`, built independently through the typed interface.
    function _expectedGoalPayload() internal view returns (bytes memory) {
        return abi.encodeCall(
            IWhistleRelay.onPlay,
            (
                address(0),
                MATCH,
                3,
                PlayKind.GOAL,
                1,
                1,
                0,
                23,
                false,
                MatchStatus.LIVE,
                feed.lastPublisherTsMs(),
                ORIGIN_TX,
                ORIGIN_BLOCK
            )
        );
    }

    /// @dev Lists `MATCH`, kicks off and posts a home goal on the real feed, and returns the goal's log as a record.
    function _playLog() internal returns (IReactive.LogRecord memory) {
        feed.listMatch(MATCH, "Home", "Away", _nextTs(), keccak256("ref"), _odds(), _nextTs());
        feed.postPlay(MATCH, PlayKind.KICK_OFF, 0, 0, 0, 0, true, _nextTs(), keccak256("ko"));
        vm.recordLogs();
        feed.postPlay(MATCH, PlayKind.GOAL, 1, 1, 0, 23, false, _nextTs(), keccak256("goal"));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        return _toRecord(logs[0]);
    }

    /// @dev Lists `count` fresh matches and posts one heartbeat covering all of them on the real feed.
    function _tickLog(uint256 count)
        internal
        returns (IReactive.LogRecord memory log_, uint64 publisherTsMs, MatchTick[] memory ticks)
    {
        ticks = new MatchTick[](count);
        for (uint32 i; i < count; ++i) {
            uint32 id = nextMatchId++;
            feed.listMatch(id, "Home", "Away", _nextTs(), keccak256("ref"), _odds(), _nextTs());
            ticks[i] = MatchTick({
                matchId: id, seq: 1, open: true, fairOdds: [uint32(21_000 + i), uint32(34_000 + i), uint32(36_000 + i)]
            });
        }
        publisherTsMs = _nextTs();
        vm.recordLogs();
        feed.tick(publisherTsMs, ticks);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        log_ = _toRecord(logs[0]);
    }

    /// @dev Delivers every callback recorded for `relay` as its callback proxy would.
    function _deliver(address proxy, address relay) internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != SYSTEM || logs[i].topics[0] != CallbackRequest.selector) continue;
            if (address(uint160(uint256(logs[i].topics[3]))) != relay) continue;
            (, bytes memory encodedConfig) = abi.decode(logs[i].data, (uint8, bytes));
            ISystemContract.CallbackConfiguration_V_1_0 memory config =
                abi.decode(encodedConfig, (ISystemContract.CallbackConfiguration_V_1_0));
            bytes memory payload = config.payload;
            bytes32 injected = bytes32(uint256(uint160(address(rc))));
            assembly ("memory-safe") {
                mstore(add(payload, 0x24), injected)
            }
            vm.prank(proxy);
            (bool ok, bytes memory ret) = relay.call{ gas: config.gasLimit }(payload);
            assertTrue(ok, string(ret));
        }
    }

    function _toRecord(Vm.Log memory l) internal pure returns (IReactive.LogRecord memory r) {
        r.chainId = FEED_CHAIN;
        r.contractAddress = l.emitter;
        r.topic0 = uint256(l.topics[0]);
        if (l.topics.length > 1) r.topic1 = uint256(l.topics[1]);
        if (l.topics.length > 2) r.topic2 = uint256(l.topics[2]);
        r.data = l.data;
        r.blockNumber = ORIGIN_BLOCK;
        r.txHash = ORIGIN_TX;
    }

    function _odds() internal pure returns (uint32[3] memory) {
        return [uint32(20_500), uint32(35_000), uint32(38_000)];
    }

    function _nextTs() internal returns (uint64) {
        vm.warp(block.timestamp + 1);
        return uint64(block.timestamp) * 1000 + 100;
    }
}
