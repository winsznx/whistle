// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";

import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { MatchStatus, Outcome } from "../../src/libraries/WhistleTypes.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../../src/markets/WhistleBook.sol";
import { WhistleExchange } from "../../src/markets/WhistleExchange.sol";
import { MockUSDC } from "./MockUSDC.sol";
import { RelayHarness } from "./RelayHarness.sol";

/// @notice Deploys a relay harness, USDC, a Whistle book and vault, a control book and vault, and an exchange.
abstract contract MarketsFixture is Test {
    uint32 internal constant MATCH = 3_754_058;
    uint256 internal constant SEED = 1000e6;
    uint64 internal constant DELAY_PLUS_SKEW = 3500;
    uint64 internal constant TIMEOUT_AFTER = 3500 + 15_000;

    MockUSDC internal usdc;
    RelayHarness internal relay;
    LiquidityVault internal vault;
    WhistleBook internal book;
    LiquidityVault internal controlVault;
    WhistleBook internal controlBook;
    WhistleExchange internal exchange;

    address internal lp = makeAddr("lp");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal maker = makeAddr("maker");
    address internal taker = makeAddr("taker");

    uint32[3] internal odds = [uint32(23_500), 34_000, 31_000];

    function setUp() public virtual {
        vm.warp(1_764_950_400);
        usdc = new MockUSDC();
        relay = new RelayHarness();

        vault = new LiquidityVault(usdc, "Whistle House USDC (Base Sepolia)", "whUSDC-B");
        book = new WhistleBook(IWhistleRelay(address(relay)), usdc, vault, true);
        vault.setBook(address(book));

        controlVault = new LiquidityVault(usdc, "Whistle Control House USDC", "wcUSDC-B");
        controlBook = new WhistleBook(IWhistleRelay(address(relay)), usdc, controlVault, false);
        controlVault.setBook(address(controlBook));

        exchange = new WhistleExchange(IWhistleRelay(address(relay)), usdc);

        relay.registerMarket(address(book));
        relay.registerMarket(address(controlBook));
        relay.registerMarket(address(exchange));

        _deposit(vault, lp, SEED);
        _deposit(controlVault, lp, SEED);
        _fund(alice, 1000e6);
        _fund(bob, 1000e6);
        _fund(maker, 1000e6);
        _fund(taker, 1000e6);
    }

    function _fund(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(book), type(uint256).max);
        usdc.approve(address(controlBook), type(uint256).max);
        usdc.approve(address(exchange), type(uint256).max);
        vm.stopPrank();
    }

    function _deposit(LiquidityVault v, address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(v), amount);
        v.deposit(amount, who);
        vm.stopPrank();
    }

    /// @dev Kick-off: the match is LIVE and open with a fresh heartbeat.
    function _kickOff() internal {
        relay.play(MATCH, true, MatchStatus.LIVE, 0, 0);
        relay.heartbeat(MATCH, odds);
    }

    function _goal(uint8 homeGoals, uint8 awayGoals) internal returns (uint32) {
        return relay.play(MATCH, false, MatchStatus.LIVE, homeGoals, awayGoals);
    }

    function _betStart() internal returns (uint32 seq) {
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        seq = relay.play(MATCH, true, MatchStatus.LIVE, m.homeGoals, m.awayGoals);
        relay.heartbeat(MATCH, odds);
    }

    function _fullTime(uint8 homeGoals, uint8 awayGoals) internal {
        relay.play(MATCH, false, MatchStatus.FINISHED, homeGoals, awayGoals);
    }

    function _abandon() internal {
        IWhistleRelay.Mirror memory m = relay.mirror(MATCH);
        relay.play(MATCH, false, MatchStatus.ABANDONED, m.homeGoals, m.awayGoals);
    }

    /// @dev Moves the relay clock forward by `ms` milliseconds.
    function _advance(uint64 ms) internal {
        uint64 target = relay.nowMs() + ms;
        vm.warp(target / 1000);
        relay.setMsOffset(target % 1000);
    }

    /// @dev Advances `ms` and posts a heartbeat at the new time with the current seq.
    function _advanceAndTick(uint64 ms) internal {
        _advance(ms);
        relay.heartbeat(MATCH, odds);
    }

    /// @dev A funded account approved on every market, distinct per index.
    function _account(uint256 i) internal returns (address who) {
        who = makeAddr(string.concat("account", vm.toString(i)));
        if (usdc.allowance(who, address(book)) == 0) _fund(who, 1000e6);
    }

    function _bet(address who, uint128 stake) internal returns (uint256) {
        vm.prank(who);
        return book.placeBet(MATCH, Outcome.HOME, stake, 0);
    }
}
