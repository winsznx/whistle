// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";

import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { OddsMath } from "../../src/libraries/OddsMath.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../../src/markets/WhistleBook.sol";
import { WhistleExchange } from "../../src/markets/WhistleExchange.sol";
import { MockUSDC } from "../harnesses/MockUSDC.sol";
import { RelayHarness } from "../harnesses/RelayHarness.sol";
import { MarketsHandler } from "./MarketsHandler.sol";

/// @notice PRD section 14.9 invariants I1, I3, I4, I5 and I6 over the book, the control book, both vaults and the
/// exchange, plus "markets never revert inside a relay call".
contract MarketsInvariantTest is Test {
    MockUSDC internal usdc;
    RelayHarness internal relay;
    WhistleBook internal book;
    WhistleBook internal controlBook;
    WhistleExchange internal exchange;
    MarketsHandler internal handler;

    function setUp() public {
        vm.warp(1_764_950_400);
        usdc = new MockUSDC();
        relay = new RelayHarness();
        IWhistleRelay r = IWhistleRelay(address(relay));

        LiquidityVault vault = new LiquidityVault(usdc, "Whistle House USDC (Base Sepolia)", "whUSDC-B");
        book = new WhistleBook(r, usdc, vault, true);
        vault.setBook(address(book));
        LiquidityVault controlVault = new LiquidityVault(usdc, "Whistle Control House USDC", "wcUSDC-B");
        controlBook = new WhistleBook(r, usdc, controlVault, false);
        controlVault.setBook(address(controlBook));
        exchange = new WhistleExchange(r, usdc);
        exchange.setParams(150, 0.5e6, 3000, 500, 15_000, 4000);

        relay.registerMarket(address(book));
        relay.registerMarket(address(controlBook));
        relay.registerMarket(address(exchange));

        handler = new MarketsHandler(usdc, relay, book, controlBook, exchange);
        targetContract(address(handler));
    }

    /// I1: a Whistle bet or take is matched only if a mirrored tick with its seq and source time
    /// >= queuedAtMs + delayPlusSkewMs existed at match time.
    function invariant_I1_MatchedOnlyWhenClear() public view {
        assertFalse(handler.i1Violated());
    }

    /// I3: vault solvency and reserved == liabilities of QUEUED + MATCHED + WON-unclaimed bets.
    function invariant_I3_VaultReservedMatchesLiabilities() public view {
        _assertVault(book);
        _assertVault(controlBook);
    }

    /// I3 (mark): the vault's total assets are its cash plus losing stakes of resolved matches still in the book minus
    /// winnings of resolved matches not yet claimed, and both pending amounts equal the sums over the bets.
    function invariant_I3_VaultMarkedToResolvedResults() public view {
        _assertMark(book);
        _assertMark(controlBook);
    }

    /// I4: book balance == stakes of QUEUED + MATCHED + WON-unclaimed bets + owed pull payments.
    function invariant_I4_BookBalanceMatchesStakes() public view {
        _assertBookBalance(book);
        _assertBookBalance(controlBook);
    }

    /// I5: exchange balance == offer escrows + taker funds of QUEUED takes + pots of MATCHED takes + reclaimable
    /// + owed pull payments + accrued commission.
    function invariant_I5_ExchangeBalanceMatchesEscrows() public view {
        uint256 expected;
        uint256 lastOffer = exchange.nextOfferId();
        for (uint256 id = 1; id < lastOffer; ++id) {
            expected += exchange.getOffer(id).escrow;
        }
        uint256 lastTake = exchange.nextTakeId();
        for (uint256 id = 1; id < lastTake; ++id) {
            WhistleExchange.Take memory t = exchange.getTake(id);
            if (t.state == WhistleExchange.TakeState.QUEUED) {
                expected += handler.takerSide(exchange.getOffer(t.offerId), t.size);
            } else if (t.state == WhistleExchange.TakeState.MATCHED) {
                expected += t.pot;
            }
        }
        for (uint256 i; i < handler.actorCount(); ++i) {
            expected += exchange.reclaimable(handler.actorAt(i));
        }
        expected += exchange.totalOwed() + exchange.commissionAccrued();
        assertEq(usdc.balanceOf(address(exchange)), expected);
    }

    /// I6: no bet or take leaves a terminal state.
    function invariant_I6_TerminalStatesFinal() public view {
        assertFalse(handler.i6Violated());
    }

    /// Per-account queue counters equal the QUEUED bets and takes of each account, summed over every match so far.
    function invariant_QueuedByMatchesQueuedItems() public view {
        uint32 lastMatch = handler.matchId();
        for (uint256 i; i < handler.actorCount(); ++i) {
            address a = handler.actorAt(i);
            uint256 counted;
            uint256 takesCounted;
            for (uint32 m = 1; m <= lastMatch; ++m) {
                counted += book.queuedBy(m, a);
                takesCounted += exchange.queuedBy(m, a);
                assertLe(book.queuedBy(m, a), book.maxQueuedPerAccount());
                assertLe(exchange.queuedBy(m, a), exchange.maxQueuedPerAccount());
            }
            uint256 queued;
            uint256 last = book.nextBetId();
            for (uint256 id = 1; id < last; ++id) {
                WhistleBook.Bet memory b = book.getBet(id);
                if (b.bettor == a && b.state == WhistleBook.BetState.QUEUED) ++queued;
            }
            uint256 queuedTakes;
            uint256 lastTake = exchange.nextTakeId();
            for (uint256 id = 1; id < lastTake; ++id) {
                WhistleExchange.Take memory t = exchange.getTake(id);
                if (t.taker == a && t.state == WhistleExchange.TakeState.QUEUED) ++queuedTakes;
            }
            assertEq(counted, queued);
            assertEq(takesCounted, queuedTakes);
        }
    }

    /// Markets never revert when the relay calls onPlay or processQueue.
    function invariant_MarketsNeverRevertInsideRelayCalls() public view {
        assertEq(relay.marketCallFailures(), 0);
    }

    function _assertVault(WhistleBook target) internal view {
        LiquidityVault v = target.VAULT();
        uint256 liabilities;
        uint256 last = target.nextBetId();
        for (uint256 id = 1; id < last; ++id) {
            WhistleBook.Bet memory b = target.getBet(id);
            if (_open(b.state)) liabilities += OddsMath.liability(b.stake, b.odds);
        }
        assertGe(usdc.balanceOf(address(v)), v.reserved());
        assertEq(v.reserved(), liabilities);
    }

    function _assertMark(WhistleBook target) internal view {
        LiquidityVault v = target.VAULT();
        uint256 toCollect;
        uint256 toPay;
        uint256 last = target.nextBetId();
        for (uint256 id = 1; id < last; ++id) {
            WhistleBook.Bet memory b = target.getBet(id);
            bool decided = target.resolved(b.matchId);
            bool won = decided && b.outcome == target.result(b.matchId);
            if (b.state == WhistleBook.BetState.WON || (b.state == WhistleBook.BetState.MATCHED && won)) {
                toPay += OddsMath.winnings(b.stake, b.odds);
            } else if (b.state == WhistleBook.BetState.MATCHED && decided) {
                toCollect += b.stake;
            }
        }
        assertEq(target.pendingCollect(), toCollect);
        assertEq(target.pendingPayout(), toPay);
        assertLe(toPay, v.reserved());
        assertEq(v.totalAssets(), usdc.balanceOf(address(v)) + toCollect - toPay);
    }

    function _assertBookBalance(WhistleBook target) internal view {
        uint256 stakes;
        uint256 last = target.nextBetId();
        for (uint256 id = 1; id < last; ++id) {
            WhistleBook.Bet memory b = target.getBet(id);
            if (_open(b.state)) stakes += b.stake;
        }
        assertEq(usdc.balanceOf(address(target)), stakes + target.totalOwed());
    }

    function _open(WhistleBook.BetState s) internal pure returns (bool) {
        return s == WhistleBook.BetState.QUEUED || s == WhistleBook.BetState.MATCHED || s == WhistleBook.BetState.WON;
    }
}
