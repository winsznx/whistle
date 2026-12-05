// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { CommonBase } from "forge-std/Base.sol";
import { StdCheats } from "forge-std/StdCheats.sol";
import { StdUtils } from "forge-std/StdUtils.sol";

import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { OddsMath } from "../../src/libraries/OddsMath.sol";
import { MatchStatus, Outcome } from "../../src/libraries/WhistleTypes.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../../src/markets/WhistleBook.sol";
import { WhistleExchange } from "../../src/markets/WhistleExchange.sol";
import { MockUSDC } from "../harnesses/MockUSDC.sol";
import { RelayHarness } from "../harnesses/RelayHarness.sol";

/// @notice Drives the Whistle book, the control book and the exchange through random but realistic sequences:
/// bets, offers, takes, Plays, heartbeats (with feed lag and lost Plays), time, queue processing, settlement, claims,
/// vault deposits and withdrawals, and blacklisted recipients. Records ghost state for I1 and I6.
contract MarketsHandler is CommonBase, StdCheats, StdUtils {
    MockUSDC public immutable usdc;
    RelayHarness public immutable relay;
    WhistleBook public immutable book;
    WhistleBook public immutable controlBook;
    WhistleExchange public immutable exchange;

    address[] internal actors;
    address[] internal lps;

    uint32 public matchId = 1;
    uint32[3] internal odds = [uint32(23_500), 34_000, 31_000];

    bool public i1Violated;
    bool public i6Violated;
    uint256 public rejected;
    uint256 public matchedChecked;

    mapping(address market => mapping(uint256 id => uint8)) internal _lastState;

    constructor(
        MockUSDC usdc_,
        RelayHarness relay_,
        WhistleBook book_,
        WhistleBook controlBook_,
        WhistleExchange exchange_
    ) {
        usdc = usdc_;
        relay = relay_;
        book = book_;
        controlBook = controlBook_;
        exchange = exchange_;
        for (uint256 i; i < 4; ++i) {
            address a = makeAddr(string.concat("actor", vm.toString(i)));
            actors.push(a);
            usdc.mint(a, 1_000_000e6);
            vm.startPrank(a);
            usdc.approve(address(book), type(uint256).max);
            usdc.approve(address(controlBook), type(uint256).max);
            usdc.approve(address(exchange), type(uint256).max);
            vm.stopPrank();
        }
        for (uint256 i; i < 2; ++i) {
            address l = makeAddr(string.concat("lp", vm.toString(i)));
            lps.push(l);
            usdc.mint(l, 1_000_000e6);
            vm.startPrank(l);
            usdc.approve(address(book.VAULT()), type(uint256).max);
            usdc.approve(address(controlBook.VAULT()), type(uint256).max);
            book.VAULT().deposit(500e6, l);
            controlBook.VAULT().deposit(500e6, l);
            vm.stopPrank();
        }
        _kickOff();
    }

    modifier observe() {
        _;
        _observe();
    }

    // ---------------------------------------------------------------- bettors, makers, takers

    function placeBet(uint256 actorSeed, uint256 outcomeSeed, uint128 stake, bool control) external observe {
        WhistleBook target = control ? controlBook : book;
        stake = uint128(bound(stake, 0.5e6, 2e6));
        _ensureOpenAndFresh();
        vm.prank(_actor(actorSeed));
        try target.placeBet(matchId, Outcome(outcomeSeed % 3), stake, 0) { }
        catch {
            ++rejected;
        }
    }

    function postOffer(uint256 actorSeed, bool lay, uint32 offerOdds, uint128 size, bool keep) external observe {
        offerOdds = uint32(bound(offerOdds, 10_001, 200_000));
        size = uint128(bound(size, 0.5e6, 20e6));
        _ensureOpenAndFresh();
        vm.prank(_actor(actorSeed));
        try exchange.postOffer(
            matchId,
            Outcome.HOME,
            lay ? WhistleExchange.Side.LAY : WhistleExchange.Side.BACK,
            offerOdds,
            size,
            keep ? WhistleExchange.Persistence.KEEP : WhistleExchange.Persistence.LAPSE
        ) { }
        catch {
            ++rejected;
        }
    }

    function take(uint256 actorSeed, uint256 offerSeed, uint128 size) external observe {
        uint256 offerId = _offerId(offerSeed);
        if (offerId == 0) return;
        WhistleExchange.Offer memory o = exchange.getOffer(offerId);
        if (o.sizeRemaining == 0) return;
        size = uint128(bound(size, 1, o.sizeRemaining));
        if (size < exchange.minSize()) size = o.sizeRemaining;
        _ensureOpenAndFresh();
        vm.prank(_actor(actorSeed));
        try exchange.take(offerId, size, o.odds) { }
        catch {
            ++rejected;
        }
    }

    function cancelOffer(uint256 offerSeed) external observe {
        uint256 offerId = _offerId(offerSeed);
        if (offerId == 0) return;
        vm.prank(exchange.getOffer(offerId).maker);
        try exchange.cancelOffer(offerId) { }
        catch {
            ++rejected;
        }
    }

    function reclaim(uint256 actorSeed) external observe {
        address a = _actor(actorSeed);
        if (exchange.reclaimable(a) == 0 || usdc.blocked(a)) return;
        vm.prank(a);
        exchange.reclaim();
    }

    function claim(uint256 actorSeed, bool control) external observe {
        WhistleBook target = control ? controlBook : book;
        address a = _actor(actorSeed);
        uint256[] memory mine = target.betsOf(a);
        uint256[] memory ids = new uint256[](mine.length);
        uint256 n;
        for (uint256 i; i < mine.length; ++i) {
            WhistleBook.Bet memory b = target.getBet(mine[i]);
            bool won = b.state == WhistleBook.BetState.WON
                || (b.state == WhistleBook.BetState.MATCHED
                    && target.resolved(b.matchId)
                    && b.outcome == target.result(b.matchId));
            if (won) ids[n++] = mine[i];
        }
        if (n == 0) return;
        assembly ("memory-safe") {
            mstore(ids, n)
        }
        vm.prank(a);
        target.claim(ids);
    }

    function withdrawOwed(uint256 actorSeed, bool control, bool fromExchange) external observe {
        address a = _actor(actorSeed);
        if (usdc.blocked(a)) return;
        if (fromExchange) {
            if (exchange.owed(a) == 0) return;
            vm.prank(a);
            exchange.withdrawOwed();
        } else {
            WhistleBook target = control ? controlBook : book;
            if (target.owed(a) == 0) return;
            vm.prank(a);
            target.withdrawOwed();
        }
    }

    function toggleBlocked(uint256 actorSeed) external observe {
        address a = _actor(actorSeed);
        usdc.setBlocked(a, !usdc.blocked(a));
    }

    // ---------------------------------------------------------------- house

    function deposit(uint256 lpSeed, uint256 amount, bool control) external observe {
        LiquidityVault v = control ? controlBook.VAULT() : book.VAULT();
        amount = bound(amount, 1, 200e6);
        address l = lps[lpSeed % lps.length];
        vm.prank(l);
        v.deposit(amount, l);
    }

    function withdraw(uint256 lpSeed, uint256 amount, bool control) external observe {
        LiquidityVault v = control ? controlBook.VAULT() : book.VAULT();
        address l = lps[lpSeed % lps.length];
        uint256 max = v.maxWithdraw(l) / 4;
        if (max == 0) return;
        amount = bound(amount, 1, max);
        vm.prank(l);
        v.withdraw(amount, l, l);
    }

    // ---------------------------------------------------------------- feed, relay and time

    /// @dev One call in three posts a Play; the rest post a heartbeat, roughly the real ratio within a window.
    function play(uint256 kindSeed) external observe {
        IWhistleRelay.Mirror memory m = relay.mirror(matchId);
        if (book.resolved(matchId) || book.abandoned(matchId)) {
            ++matchId;
            _kickOff();
            return;
        }
        uint256 kind = kindSeed % 30;
        if (kind >= 10) {
            _tick(uint64(bound(kindSeed, 0, 2000)));
        } else if (kind < 3) {
            relay.play(matchId, false, MatchStatus.LIVE, m.homeGoals + 1, m.awayGoals);
        } else if (kind < 6) {
            relay.play(matchId, true, MatchStatus.LIVE, m.homeGoals, m.awayGoals);
        } else if (kind == 6) {
            relay.play(matchId, false, MatchStatus.LIVE, m.homeGoals, m.awayGoals + 1);
        } else if (kind == 7) {
            relay.heartbeatAt(matchId, m.seq + 1, true, odds, relay.nowMs());
        } else if (kind == 8) {
            relay.play(matchId, false, MatchStatus.FINISHED, m.homeGoals, m.awayGoals);
        } else {
            relay.play(matchId, false, MatchStatus.ABANDONED, m.homeGoals, m.awayGoals);
        }
    }

    function tick(uint64 lagMs) external observe {
        _tick(lagMs);
    }

    function advance(uint64 ms, uint64 lagMs, bool quiet) external observe {
        ms = uint64(bound(ms, 1, quiet ? 25_000 : 5000));
        uint64 target = relay.nowMs() + ms;
        vm.warp(target / 1000);
        relay.setMsOffset(target % 1000);
        if (!quiet) _tick(lagMs);
    }

    function processQueue(uint256 which, uint16 maxItems) external observe {
        maxItems = uint16(bound(maxItems, 0, 30));
        uint256 w = which % 3;
        if (w == 0) book.processQueue(matchId, maxItems);
        else if (w == 1) controlBook.processQueue(matchId, maxItems);
        else exchange.processQueue(matchId, maxItems);
    }

    function settle(uint256 which, uint16 maxItems) external observe {
        maxItems = uint16(bound(maxItems, 1, 30));
        uint256 w = which % 3;
        if (!book.resolved(matchId) && !book.abandoned(matchId)) return;
        if (w == 0) book.settleMatched(matchId, maxItems);
        else if (w == 1) controlBook.settleMatched(matchId, maxItems);
        else exchange.settle(matchId, maxItems);
    }

    function sweepLapsed(uint16 maxItems) external observe {
        exchange.sweepLapsed(matchId, uint16(bound(maxItems, 0, 30)));
    }

    // ---------------------------------------------------------------- ghost bookkeeping

    function _observe() internal {
        _observeBook(book, true);
        _observeBook(controlBook, false);
        uint256 lastTake = exchange.nextTakeId();
        for (uint256 id = 1; id < lastTake; ++id) {
            WhistleExchange.Take memory t = exchange.getTake(id);
            uint8 prev = _lastState[address(exchange)][id];
            uint8 cur = uint8(t.state);
            if (prev != cur) {
                if (_takeTerminal(prev)) i6Violated = true;
                if (cur == uint8(WhistleExchange.TakeState.MATCHED)) {
                    uint32 m = exchange.getOffer(t.offerId).matchId;
                    if (relay.maxTickMsForSeq(m, t.seq) < t.queuedAtMs + t.delayPlusSkewMs) i1Violated = true;
                    ++matchedChecked;
                }
                _lastState[address(exchange)][id] = cur;
            }
        }
    }

    function _observeBook(WhistleBook target, bool checkI1) internal {
        uint256 last = target.nextBetId();
        for (uint256 id = 1; id < last; ++id) {
            WhistleBook.Bet memory b = target.getBet(id);
            uint8 prev = _lastState[address(target)][id];
            uint8 cur = uint8(b.state);
            if (prev == cur) continue;
            if (_betTerminal(prev)) i6Violated = true;
            if (checkI1 && cur == uint8(WhistleBook.BetState.MATCHED)) {
                if (relay.maxTickMsForSeq(b.matchId, b.seq) < b.queuedAtMs + b.delayPlusSkewMs) i1Violated = true;
                ++matchedChecked;
            }
            _lastState[address(target)][id] = cur;
        }
    }

    function _betTerminal(uint8 s) internal pure returns (bool) {
        return s == uint8(WhistleBook.BetState.VOIDED) || s == uint8(WhistleBook.BetState.LOST)
            || s == uint8(WhistleBook.BetState.CLAIMED);
    }

    function _takeTerminal(uint8 s) internal pure returns (bool) {
        return s == uint8(WhistleExchange.TakeState.VOIDED) || s == uint8(WhistleExchange.TakeState.SETTLED);
    }

    function _tick(uint64 lagMs) internal {
        lagMs = uint64(bound(lagMs, 0, 2000));
        IWhistleRelay.Mirror memory m = relay.mirror(matchId);
        uint64 publisherMs = relay.nowMs() - lagMs;
        if (publisherMs <= m.lastTickPublisherMs) publisherMs = m.lastTickPublisherMs + 1;
        relay.heartbeatAt(matchId, m.seq, m.open, odds, publisherMs);
    }

    /// @dev Bet start and a fresh heartbeat if the current match is closed or quiet, so most entries are accepted.
    function _ensureOpenAndFresh() internal {
        if (book.resolved(matchId) || book.abandoned(matchId)) return;
        IWhistleRelay.Mirror memory m = relay.mirror(matchId);
        if (!m.open) relay.play(matchId, true, MatchStatus.LIVE, m.homeGoals, m.awayGoals);
        if (relay.heartbeatAgeMs(matchId) > 4000) relay.heartbeat(matchId, odds);
    }

    function _kickOff() internal {
        relay.play(matchId, true, MatchStatus.LIVE, 0, 0);
        relay.heartbeat(matchId, odds);
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function _offerId(uint256 seed) internal view returns (uint256) {
        uint256 count = exchange.nextOfferId() - 1;
        if (count == 0) return 0;
        return 1 + seed % count;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function actorAt(uint256 i) external view returns (address) {
        return actors[i];
    }

    function takerSide(WhistleExchange.Offer memory o, uint128 size) public pure returns (uint128) {
        return o.side == WhistleExchange.Side.LAY ? size : OddsMath.liability(size, o.odds);
    }
}
