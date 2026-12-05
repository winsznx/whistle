// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import { IWhistleMarket } from "../interfaces/IWhistleMarket.sol";
import { IWhistleRelay } from "../interfaces/IWhistleRelay.sol";
import { OddsMath } from "../libraries/OddsMath.sol";
import { MatchStatus, Outcome, VoidReason } from "../libraries/WhistleTypes.sol";
import { WhistleMarketBase } from "./WhistleMarketBase.sol";

/// @title WhistleExchange
/// @notice Back/lay Match Odds exchange. Makers post offers that either lapse on the next Play or are kept. Takes wait
/// out the bet delay under the same safety rule as book bets.
/// @dev Sizes are in backer stake units. For an offer at odds `o`, the layer's side of a size `x` is
/// `OddsMath.liability(x, o)` (rounded up) and the backer's side is `x`. A maker's escrow always equals its side of the
/// offer's unconsumed size `sizeRemaining + sizeReserved`; each matched take moves the difference into the take's pot,
/// so the parts always add up to the whole escrow.
contract WhistleExchange is WhistleMarketBase {
    using SafeERC20 for IERC20;

    enum Side {
        BACK,
        LAY
    }

    enum Persistence {
        LAPSE,
        KEEP
    }

    enum OfferState {
        NONE,
        LIVE,
        CANCELLED,
        FILLED,
        LAPSED
    }

    enum TakeState {
        NONE,
        QUEUED,
        MATCHED,
        VOIDED,
        SETTLED
    }

    struct Offer {
        address maker;
        uint32 matchId;
        Outcome outcome;
        Side side;
        Persistence persistence;
        OfferState state;
        uint32 odds;
        uint32 seqPosted;
        uint128 sizeRemaining;
        uint128 sizeReserved;
        uint128 escrow;
        uint128 sizeMatched;
    }

    struct Take {
        address taker;
        uint256 offerId;
        TakeState state;
        VoidReason voidReason;
        uint32 seq;
        uint16 commissionBps;
        uint128 size;
        uint128 pot;
        uint64 queuedAtMs;
        uint64 delayPlusSkewMs;
        uint64 maxWaitMs;
    }

    uint16 internal constant MAX_COMMISSION_BPS = 500;
    uint128 internal constant MAX_MIN_SIZE = 1000e6;
    uint32 internal constant MAX_ODDS = 10_000_000;
    uint256 internal constant LIVE_SCAN_LIMIT = 256;

    /// @notice Commission on net winnings, applied when above zero. Snapshotted per take.
    uint16 public commissionBps;
    /// @notice Smallest offer size and take size (a take may always take the whole remainder).
    uint128 public minSize;
    /// @notice Commission collected and not yet withdrawn.
    uint128 public commissionAccrued;
    /// @notice Id the next offer receives. Ids start at 1.
    uint256 public nextOfferId;
    /// @notice Id the next take receives. Ids start at 1.
    uint256 public nextTakeId;

    /// @notice All offers by id.
    mapping(uint256 offerId => Offer) public offers;
    /// @notice All takes by id.
    mapping(uint256 takeId => Take) public takes;
    /// @notice Maker funds freed by cancelled, lapsed or voided-after-lapse offers, withdrawn with `reclaim`.
    mapping(address maker => uint128) public reclaimable;
    /// @notice Takes ever matched on this match.
    mapping(uint32 matchId => uint256) public matchedCount;
    /// @notice Index into the match's take list up to which takes were settled.
    mapping(uint32 matchId => uint256) public settleCursor;

    /// @dev Every take on a match in queue order. Takes from `_takeQueueHead` on are QUEUED.
    mapping(uint32 matchId => uint256[]) internal _takeQueue;
    mapping(uint32 matchId => uint256) internal _takeQueueHead;
    mapping(uint32 matchId => uint256[]) internal _lapseOffers;
    mapping(uint32 matchId => uint256) internal _lapseHead;
    mapping(uint32 matchId => uint256[]) internal _offersByMatch;
    mapping(address maker => uint256[]) internal _offersOf;
    mapping(address taker => uint256[]) internal _takesOf;

    event OfferPosted(
        uint256 indexed offerId,
        address indexed maker,
        uint32 indexed matchId,
        Outcome outcome,
        Side side,
        uint32 odds,
        uint128 size,
        Persistence persistence,
        uint32 seqPosted
    );
    event OfferLapsed(uint256 indexed offerId, uint32 indexed matchId, uint32 atSeq);
    event OfferCancelled(uint256 indexed offerId);
    event TakeQueued(
        uint256 indexed takeId,
        uint256 indexed offerId,
        address indexed taker,
        uint128 size,
        uint32 seq,
        uint64 queuedAtMs,
        uint64 dueAtMs
    );
    event TakeMatched(uint256 indexed takeId, uint64 matchedAtMs, uint64 clearingTickMs);
    event TakeVoided(uint256 indexed takeId, VoidReason reason, uint64 atMs);
    event Reclaimed(address indexed who, uint128 amount);
    event TakeSettled(uint256 indexed takeId, address indexed winner, uint128 pot);
    event CommissionWithdrawn(address indexed to, uint128 amount);
    event ParamsSet(
        uint16 commissionBps, uint128 minSize, uint64 betDelayMs, uint64 skewMs, uint64 maxWaitMs, uint64 maxPriceAgeMs
    );

    error OfferNotLive(uint256 offerId);
    error OddsOutOfRange(uint32 odds);
    error OddsChanged(uint32 odds, uint32 expectedOdds);
    error SizeOutOfRange();
    error SizeUnavailable(uint128 available);
    error NotMaker(uint256 offerId);
    error NothingToReclaim();

    /// @param relay_ Whistle relay on this chain.
    /// @param usdc_ Settlement token.
    constructor(IWhistleRelay relay_, IERC20 usdc_) WhistleMarketBase(relay_, usdc_, true) {
        minSize = 0.5e6;
        nextOfferId = 1;
        nextTakeId = 1;
    }

    /// @notice Post an offer and escrow the maker's side of it.
    /// @param matchId Feed match id.
    /// @param outcome Outcome the offer is about.
    /// @param side Maker's side: LAY offers back odds to takers, BACK asks takers to lay.
    /// @param odds Odds x 10_000, in (1.0000, 1000.0000].
    /// @param size Backer stake units offered.
    /// @param persistence LAPSE withdraws the offer on the next Play; KEEP leaves it up.
    /// @return offerId Id of the new offer.
    function postOffer(uint32 matchId, Outcome outcome, Side side, uint32 odds, uint128 size, Persistence persistence)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 offerId)
    {
        if (_isFinal(matchId)) revert MarketClosed(matchId);
        IWhistleRelay.Mirror memory m = RELAY.mirror(matchId);
        if (m.seq == 0 || !m.open) revert MarketClosed(matchId);
        if (odds <= OddsMath.ONE || odds > MAX_ODDS) revert OddsOutOfRange(odds);
        if (size == 0 || size < minSize) revert SizeOutOfRange();

        uint128 escrow = _makerSide(side, odds, size);
        offerId = nextOfferId++;
        Offer storage o = offers[offerId];
        o.maker = msg.sender;
        o.matchId = matchId;
        o.outcome = outcome;
        o.side = side;
        o.persistence = persistence;
        o.state = OfferState.LIVE;
        o.odds = odds;
        o.seqPosted = m.seq;
        o.sizeRemaining = size;
        o.escrow = escrow;
        _offersByMatch[matchId].push(offerId);
        _offersOf[msg.sender].push(offerId);
        if (persistence == Persistence.LAPSE) _lapseOffers[matchId].push(offerId);
        emit OfferPosted(offerId, msg.sender, matchId, outcome, side, odds, size, persistence, m.seq);

        USDC.safeTransferFrom(msg.sender, address(this), escrow);
    }

    /// @notice Cancel the unreserved part of a live offer and send the maker everything reclaimable. Size reserved by
    /// queued takes stays until they resolve. An offer that already lapsed is lapsed instead.
    /// @param offerId Offer id.
    function cancelOffer(uint256 offerId) external nonReentrant {
        Offer storage o = offers[offerId];
        if (o.maker != msg.sender) revert NotMaker(offerId);
        if (o.state != OfferState.LIVE) revert OfferNotLive(offerId);
        uint32 mirrorSeq = _mirrorSeq(o.matchId);
        if (_lapsedBySeq(o, mirrorSeq)) {
            _lapse(offerId, o, mirrorSeq);
        } else {
            o.state = OfferState.CANCELLED;
            _freeUnreserved(o);
            emit OfferCancelled(offerId);
        }
        _reclaim(msg.sender);
    }

    /// @notice Withdraw the caller's reclaimable balance.
    function reclaim() external nonReentrant {
        if (reclaimable[msg.sender] == 0) revert NothingToReclaim();
        _reclaim(msg.sender);
    }

    /// @notice Take part or all of a live offer. The take is queued and matched only under the safety rule.
    /// @param offerId Offer id.
    /// @param size Backer stake units to take.
    /// @param expectedOdds Odds the taker saw; must equal the offer's odds.
    /// @return takeId Id of the new take.
    function take(uint256 offerId, uint128 size, uint32 expectedOdds)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 takeId)
    {
        Offer storage o = offers[offerId];
        uint32 matchId = o.matchId;
        if (o.state != OfferState.LIVE || _lapsedBySeq(o, _mirrorSeq(matchId))) revert OfferNotLive(offerId);
        if (expectedOdds != o.odds) revert OddsChanged(o.odds, expectedOdds);
        if (_isFinal(matchId)) revert MarketClosed(matchId);
        IWhistleRelay.Mirror memory m = _requireOpenAndFresh(matchId);
        if (size == 0 || size > o.sizeRemaining) revert SizeUnavailable(o.sizeRemaining);
        if (size < minSize && size != o.sizeRemaining) revert SizeOutOfRange();
        if (_takeQueue[matchId].length - _takeQueueHead[matchId] >= MAX_QUEUE) revert QueueFull(matchId);

        o.sizeRemaining -= size;
        o.sizeReserved += size;
        takeId = nextTakeId++;
        uint64 now_ = _nowMs();
        uint64 delayPlusSkew = betDelayMs + skewMs;
        Take storage t = takes[takeId];
        t.taker = msg.sender;
        t.offerId = offerId;
        t.state = TakeState.QUEUED;
        t.seq = m.seq;
        t.commissionBps = commissionBps;
        t.size = size;
        t.queuedAtMs = now_;
        t.delayPlusSkewMs = delayPlusSkew;
        t.maxWaitMs = maxWaitMs;
        _takeQueue[matchId].push(takeId);
        _takesOf[msg.sender].push(takeId);
        emit TakeQueued(takeId, offerId, msg.sender, size, m.seq, now_, now_ + delayPlusSkew);

        USDC.safeTransferFrom(msg.sender, address(this), _takerSide(o.side, o.odds, size));
    }

    /// @inheritdoc IWhistleMarket
    function processQueue(uint32 matchId, uint16 maxItems)
        external
        nonReentrant
        returns (uint16 processed, uint16 remaining)
    {
        return _processQueue(matchId, maxItems);
    }

    /// @inheritdoc IWhistleMarket
    /// @dev Voids queued takes, sweeps lapsed offers and, once the match is over, settles, all within `maxItems`.
    function onPlay(uint32 matchId, uint32, bool, MatchStatus status, uint8 homeGoals, uint8 awayGoals, uint16 maxItems)
        external
        onlyRelay
        nonReentrant
    {
        _applyStatus(matchId, status, homeGoals, awayGoals);
        (uint16 processed,) = _processQueue(matchId, maxItems);
        uint16 budget = maxItems - processed;
        budget -= _sweepLapsed(matchId, budget);
        if (_isFinal(matchId) && budget != 0) _settle(matchId, budget);
    }

    /// @notice Permissionless. Lapses LAPSE offers posted before the current play number.
    /// @param matchId Feed match id.
    /// @param maxItems Most offers to touch.
    /// @return swept Offers looked at.
    function sweepLapsed(uint32 matchId, uint16 maxItems) external nonReentrant returns (uint16 swept) {
        return _sweepLapsed(matchId, maxItems);
    }

    /// @notice Permissionless. After resolution or abandonment, voids what is still queued, then pays each matched
    /// take's pot to the winner (minus commission), or refunds both sides if the match was abandoned.
    /// @param matchId Feed match id.
    /// @param maxItems Most takes to touch.
    function settle(uint32 matchId, uint16 maxItems) external nonReentrant {
        _syncStatusFromMirror(matchId);
        if (!_isFinal(matchId)) revert NotResolved(matchId);
        (uint16 processed,) = _processQueue(matchId, maxItems);
        if (processed < maxItems) _settle(matchId, maxItems - processed);
    }

    /// @notice Set exchange parameters. Bounded; in-flight takes keep their snapshotted timing and commission.
    /// @param commissionBps_ Commission on net winnings, at most 500 bps.
    /// @param minSize_ Smallest offer and take size, at most 1,000 USDC.
    /// @param betDelayMs_ Bet delay in [500, 15,000] ms.
    /// @param skewMs_ Clock allowance in [0, 5,000] ms.
    /// @param maxWaitMs_ Wait after the delay before timeout, in [5,000, 120,000] ms.
    /// @param maxPriceAgeMs_ Oldest accepted heartbeat for new takes, in [1,000, 30,000] ms.
    function setParams(
        uint16 commissionBps_,
        uint128 minSize_,
        uint64 betDelayMs_,
        uint64 skewMs_,
        uint64 maxWaitMs_,
        uint64 maxPriceAgeMs_
    ) external onlyOwner {
        if (commissionBps_ > MAX_COMMISSION_BPS || minSize_ > MAX_MIN_SIZE) {
            revert ParamOutOfBounds();
        }
        _setTiming(betDelayMs_, skewMs_, maxWaitMs_, maxPriceAgeMs_);
        commissionBps = commissionBps_;
        minSize = minSize_;
        emit ParamsSet(commissionBps_, minSize_, betDelayMs_, skewMs_, maxWaitMs_, maxPriceAgeMs_);
    }

    /// @notice Send accrued commission to `to`.
    /// @param to Recipient.
    function withdrawCommission(address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint128 amount = commissionAccrued;
        commissionAccrued = 0;
        emit CommissionWithdrawn(to, amount);
        USDC.safeTransfer(to, amount);
    }

    /// @notice True if the offer can be taken now: LIVE and, for LAPSE offers, no Play since it was posted.
    /// @param offerId Offer id.
    function isOfferLive(uint256 offerId) public view returns (bool) {
        Offer storage o = offers[offerId];
        return o.state == OfferState.LIVE && !_lapsedBySeq(o, _mirrorSeq(o.matchId));
    }

    /// @notice Full offer record.
    /// @param offerId Offer id.
    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return offers[offerId];
    }

    /// @notice Full take record.
    /// @param takeId Take id.
    function getTake(uint256 takeId) external view returns (Take memory) {
        return takes[takeId];
    }

    /// @notice Every offer id posted by `maker`, oldest first.
    /// @param maker Maker address.
    function offersOf(address maker) external view returns (uint256[] memory) {
        return _offersOf[maker];
    }

    /// @notice Every take id sent by `taker`, oldest first.
    /// @param taker Taker address.
    function takesOf(address taker) external view returns (uint256[] memory) {
        return _takesOf[taker];
    }

    /// @notice Ids of live offers with size left on a match, among its 256 most recent offers.
    /// @param matchId Feed match id.
    function liveOfferIds(uint32 matchId) external view returns (uint256[] memory ids) {
        uint256[] storage all = _offersByMatch[matchId];
        uint256 len = all.length;
        uint256 start = len > LIVE_SCAN_LIMIT ? len - LIVE_SCAN_LIMIT : 0;
        uint32 mirrorSeq = _mirrorSeq(matchId);
        ids = new uint256[](len - start);
        uint256 n;
        for (uint256 i = start; i < len; ++i) {
            Offer storage o = offers[all[i]];
            if (o.state == OfferState.LIVE && o.sizeRemaining != 0 && !_lapsedBySeq(o, mirrorSeq)) ids[n++] = all[i];
        }
        assembly ("memory-safe") {
            mstore(ids, n)
        }
    }

    /// @notice Takes still waiting in this match's queue.
    /// @param matchId Feed match id.
    function queueLength(uint32 matchId) external view returns (uint256) {
        return _takeQueue[matchId].length - _takeQueueHead[matchId];
    }

    /// @notice Offers ever posted on this match.
    /// @param matchId Feed match id.
    function offerCount(uint32 matchId) external view returns (uint256) {
        return _offersByMatch[matchId].length;
    }

    function _processQueue(uint32 matchId, uint16 maxItems) internal returns (uint16 processed, uint16 remaining) {
        uint256[] storage queue = _takeQueue[matchId];
        uint256 head = _takeQueueHead[matchId];
        uint256 len = queue.length;
        if (head < len && maxItems != 0) {
            IWhistleRelay.Mirror memory m = RELAY.mirror(matchId);
            _applyStatus(matchId, m.status, m.homeGoals, m.awayGoals);
            uint64 now_ = _nowMs();
            VoidReason finalReason = abandoned[matchId]
                ? VoidReason.MATCH_ABANDONED
                : resolved[matchId] ? VoidReason.PLAY_CHANGED : VoidReason.NONE;
            while (head < len && processed < maxItems && _hasGasForItem()) {
                uint256 takeId = queue[head];
                (bool due, VoidReason reason) = _verdict(matchId, takeId, m.seq, now_, finalReason);
                if (!due) break;
                _takeQueueHead[matchId] = ++head;
                ++processed;
                if (reason == VoidReason.NONE) _matchTake(matchId, takeId, now_, m.lastTickPublisherMs);
                else _voidQueuedTake(takeId, reason, m.seq, now_);
            }
        }
        // casting to 'uint16' is safe because at most MAX_QUEUE items wait in a queue
        // forge-lint: disable-next-line(unsafe-typecast)
        remaining = uint16(len - head);
    }

    /// @dev Whether the take at the head of the queue can be resolved now, and the void reason if it is not a match.
    function _verdict(uint32 matchId, uint256 takeId, uint32 mirrorSeq, uint64 now_, VoidReason finalReason)
        internal
        view
        returns (bool due, VoidReason reason)
    {
        Take storage t = takes[takeId];
        Offer storage o = offers[t.offerId];
        if (finalReason != VoidReason.NONE) return (true, finalReason);
        if (_lapsedBySeq(o, mirrorSeq)) return (true, VoidReason.OFFER_GONE);
        if (mirrorSeq > t.seq) return (true, VoidReason.PLAY_CHANGED);
        if (_isTimedOut(now_, t.queuedAtMs, t.delayPlusSkewMs, t.maxWaitMs)) return (true, VoidReason.TIMEOUT);
        return (_isClear(matchId, t.seq, t.queuedAtMs, t.delayPlusSkewMs), VoidReason.NONE);
    }

    function _matchTake(uint32 matchId, uint256 takeId, uint64 now_, uint64 tickMs) internal {
        Take storage t = takes[takeId];
        Offer storage o = offers[t.offerId];
        uint128 size = t.size;
        o.sizeReserved -= size;
        o.sizeMatched += size;
        uint128 makerPart = _releaseEscrow(o, o.sizeRemaining + o.sizeReserved);
        if (o.state == OfferState.LIVE && o.sizeRemaining == 0 && o.sizeReserved == 0) o.state = OfferState.FILLED;
        t.pot = makerPart + _takerSide(o.side, o.odds, size);
        t.state = TakeState.MATCHED;
        ++matchedCount[matchId];
        emit TakeMatched(takeId, now_, tickMs);
    }

    function _voidQueuedTake(uint256 takeId, VoidReason reason, uint32 mirrorSeq, uint64 now_) internal {
        Take storage t = takes[takeId];
        Offer storage o = offers[t.offerId];
        uint128 size = t.size;
        t.state = TakeState.VOIDED;
        t.voidReason = reason;
        o.sizeReserved -= size;
        if (o.state == OfferState.LIVE && !_lapsedBySeq(o, mirrorSeq)) {
            o.sizeRemaining += size;
        } else {
            reclaimable[o.maker] += _releaseEscrow(o, o.sizeRemaining + o.sizeReserved);
        }
        emit TakeVoided(takeId, reason, now_);
        _pay(t.taker, _takerSide(o.side, o.odds, size));
    }

    function _settle(uint32 matchId, uint16 maxItems) internal {
        uint256[] storage list = _takeQueue[matchId];
        uint256 cursor = settleCursor[matchId];
        uint256 len = list.length;
        if (cursor == len) return;
        bool isAbandoned = abandoned[matchId];
        Outcome winningOutcome = result[matchId];
        uint64 now_ = _nowMs();
        for (uint16 n; n < maxItems && cursor < len && _hasGasForItem(); ++n) {
            uint256 takeId = list[cursor];
            settleCursor[matchId] = ++cursor;
            Take storage t = takes[takeId];
            if (t.state != TakeState.MATCHED) continue;
            Offer storage o = offers[t.offerId];
            uint128 takerPart = _takerSide(o.side, o.odds, t.size);
            uint128 makerPart = t.pot - takerPart;
            if (isAbandoned) {
                t.state = TakeState.VOIDED;
                t.voidReason = VoidReason.MATCH_ABANDONED;
                emit TakeVoided(takeId, VoidReason.MATCH_ABANDONED, now_);
                _pay(t.taker, takerPart);
                _pay(o.maker, makerPart);
            } else {
                bool makerWins = (o.side == Side.BACK) == (o.outcome == winningOutcome);
                address winner = makerWins ? o.maker : t.taker;
                uint128 commission = OddsMath.bpsOf(t.pot - (makerWins ? makerPart : takerPart), t.commissionBps);
                uint128 paid = t.pot - commission;
                t.state = TakeState.SETTLED;
                commissionAccrued += commission;
                emit TakeSettled(takeId, winner, paid);
                _pay(winner, paid);
            }
        }
    }

    function _sweepLapsed(uint32 matchId, uint16 maxItems) internal returns (uint16 swept) {
        uint256[] storage list = _lapseOffers[matchId];
        uint256 head = _lapseHead[matchId];
        uint256 len = list.length;
        if (head == len || maxItems == 0) return 0;
        uint32 mirrorSeq = _mirrorSeq(matchId);
        while (head < len && swept < maxItems && _hasGasForItem()) {
            uint256 offerId = list[head];
            Offer storage o = offers[offerId];
            if (o.state == OfferState.LIVE) {
                if (o.seqPosted >= mirrorSeq) break;
                _lapse(offerId, o, mirrorSeq);
            }
            _lapseHead[matchId] = ++head;
            ++swept;
        }
    }

    function _lapse(uint256 offerId, Offer storage o, uint32 atSeq) internal {
        o.state = OfferState.LAPSED;
        _freeUnreserved(o);
        emit OfferLapsed(offerId, o.matchId, atSeq);
    }

    /// @dev Moves the maker's side of `sizeRemaining` from escrow to the maker's reclaimable balance.
    function _freeUnreserved(Offer storage o) internal {
        o.sizeRemaining = 0;
        reclaimable[o.maker] += _releaseEscrow(o, o.sizeReserved);
    }

    /// @dev Shrinks the escrow to the maker's side of `unconsumedAfter` and returns the difference.
    function _releaseEscrow(Offer storage o, uint128 unconsumedAfter) internal returns (uint128 released) {
        uint128 escrowAfter = _makerSide(o.side, o.odds, unconsumedAfter);
        released = o.escrow - escrowAfter;
        o.escrow = escrowAfter;
    }

    function _reclaim(address maker) internal {
        uint128 amount = reclaimable[maker];
        if (amount == 0) return;
        reclaimable[maker] = 0;
        emit Reclaimed(maker, amount);
        _pay(maker, amount);
    }

    function _lapsedBySeq(Offer storage o, uint32 mirrorSeq) internal view returns (bool) {
        return o.persistence == Persistence.LAPSE && mirrorSeq > o.seqPosted;
    }

    function _makerSide(Side side, uint32 odds, uint128 size) internal pure returns (uint128) {
        return side == Side.LAY ? OddsMath.liability(size, odds) : size;
    }

    function _takerSide(Side side, uint32 odds, uint128 size) internal pure returns (uint128) {
        return side == Side.LAY ? size : OddsMath.liability(size, odds);
    }
}
