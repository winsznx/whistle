// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IERC20Permit } from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import { IHouseBook } from "../interfaces/IHouseBook.sol";
import { IWhistleMarket } from "../interfaces/IWhistleMarket.sol";
import { IWhistleRelay } from "../interfaces/IWhistleRelay.sol";
import { OddsMath } from "../libraries/OddsMath.sol";
import { MatchStatus, Outcome, VoidReason } from "../libraries/WhistleTypes.sol";
import { LiquidityVault } from "./LiquidityVault.sol";
import { WhistleMarketBase } from "./WhistleMarketBase.sol";

/// @title WhistleBook
/// @notice Fixed-odds Match Odds book backed by a `LiquidityVault`. In-play bets wait out the bet delay and are matched
/// only if a source heartbeat proves play did not change. With `DELAY_ENABLED = false` this is the control market:
/// bets match at placement and Plays never void them.
contract WhistleBook is WhistleMarketBase, IHouseBook {
    using SafeERC20 for IERC20;

    enum BetState {
        NONE,
        QUEUED,
        MATCHED,
        VOIDED,
        WON,
        LOST,
        CLAIMED
    }

    struct Bet {
        address bettor;
        uint32 matchId;
        Outcome outcome;
        BetState state;
        VoidReason voidReason;
        uint32 seq;
        uint32 odds;
        uint128 stake;
        uint64 queuedAtMs;
        uint64 delayPlusSkewMs;
        uint64 maxWaitMs;
        uint64 settledAtMs;
    }

    struct MatchedTotals {
        uint128 stake;
        uint128 winnings;
    }

    uint16 internal constant MAX_MARGIN_BPS = 2000;
    uint128 internal constant MIN_STAKE_FLOOR = 10_000;
    uint128 internal constant MAX_STAKE_CAP = 10_000e6;
    uint128 internal constant MAX_EXPOSURE_CAP = 1_000_000e6;

    /// @notice House vault that reserves liability and pays winnings.
    LiquidityVault public immutable VAULT;

    /// @notice House margin applied to fair odds.
    uint16 public marginBps;
    /// @notice Smallest accepted stake (USDC base units).
    uint128 public minStake;
    /// @notice Largest accepted stake (USDC base units).
    uint128 public maxStake;
    /// @notice Largest liability the house holds on one outcome of one match.
    uint128 public maxExposurePerOutcome;

    /// @notice Id the next bet receives. Ids start at 1.
    uint256 public nextBetId;
    /// @notice Number of bets voided because play changed during their bet delay (snipes voided).
    uint256 public voidedPlayChangedCount;
    /// @notice All bets by id.
    mapping(uint256 betId => Bet) public bets;
    /// @notice Liability reserved per match and outcome for open bets.
    mapping(uint32 matchId => mapping(Outcome => uint128)) public exposure;
    /// @notice Bets ever matched on this match.
    mapping(uint32 matchId => uint256) public matchedCount;
    /// @notice Index into the match's bet list up to which bets were settled.
    mapping(uint32 matchId => uint256) public settleCursor;
    /// @notice Losing stakes of resolved matches not yet moved to the vault: LOST-to-be bets still MATCHED.
    uint128 public pendingCollect;
    /// @notice Winnings of resolved matches not yet paid: winning bets still MATCHED or WON.
    uint128 public pendingPayout;

    /// @dev Every bet on a match in placement order. Bets from `_queueHead` on are QUEUED; the control market moves
    /// the head past each bet as it is placed.
    mapping(uint32 matchId => uint256[]) internal _queue;
    mapping(uint32 matchId => uint256) internal _queueHead;
    mapping(address bettor => uint256[]) internal _betsOf;
    /// @dev Stake and winnings of every bet ever matched, per match and outcome. A bet leaves MATCHED only once its
    /// match is final and no bet is matched after that, so at resolution these are exactly the MATCHED bets.
    mapping(uint32 matchId => mapping(Outcome => MatchedTotals)) internal _matchedTotals;

    event BetQueued(
        uint256 indexed betId,
        address indexed bettor,
        uint32 indexed matchId,
        Outcome outcome,
        uint128 stake,
        uint32 odds,
        uint32 seq,
        uint64 queuedAtMs,
        uint64 dueAtMs
    );
    event BetMatched(uint256 indexed betId, uint32 indexed matchId, uint64 matchedAtMs, uint64 clearingTickMs);
    event BetVoided(uint256 indexed betId, uint32 indexed matchId, VoidReason reason, uint64 atMs);
    event BetSettled(uint256 indexed betId, uint32 indexed matchId, bool won, uint64 atMs);
    event Claimed(uint256 indexed betId, address indexed bettor, uint128 amount);
    event ParamsSet(
        uint16 marginBps,
        uint128 minStake,
        uint128 maxStake,
        uint128 maxExposure,
        uint64 betDelayMs,
        uint64 skewMs,
        uint64 maxWaitMs,
        uint64 maxPriceAgeMs
    );

    error StakeOutOfRange();
    error OddsBelowMin(uint32 odds, uint32 minOdds);
    error ExposureLimit();
    error HouseCannotCover();
    error NotClaimable(uint256 betId);
    error NotBettor(uint256 betId);
    error NoPrice(uint32 matchId, Outcome outcome);
    error PermitFailed();
    error AssetMismatch();

    /// @param relay_ Whistle relay on this chain.
    /// @param usdc_ Settlement token, equal to the vault asset.
    /// @param vault_ House vault; its owner must call `setBook` with this book.
    /// @param delayEnabled_ False only for the control market.
    constructor(IWhistleRelay relay_, IERC20 usdc_, LiquidityVault vault_, bool delayEnabled_)
        WhistleMarketBase(relay_, usdc_, delayEnabled_)
    {
        if (vault_.asset() != address(usdc_)) revert AssetMismatch();
        VAULT = vault_;
        marginBps = 300;
        minStake = 0.5e6;
        maxStake = 5e6;
        maxExposurePerOutcome = 50e6;
        nextBetId = 1;
        usdc_.forceApprove(address(vault_), type(uint256).max);
    }

    /// @notice Place a Match Odds bet at the current book odds. Pulls `stake` and reserves the house liability.
    /// @param matchId Feed match id.
    /// @param outcome HOME, DRAW or AWAY.
    /// @param stake Stake in USDC base units.
    /// @param minOdds Lowest acceptable book odds x 10_000.
    /// @return betId Id of the new bet.
    function placeBet(uint32 matchId, Outcome outcome, uint128 stake, uint32 minOdds)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 betId)
    {
        return _placeBet(matchId, outcome, stake, minOdds);
    }

    /// @notice `placeBet` with an EIP-2612 permit for the stake, so no separate approval is needed.
    /// @param matchId Feed match id.
    /// @param outcome HOME, DRAW or AWAY.
    /// @param stake Stake in USDC base units.
    /// @param minOdds Lowest acceptable book odds x 10_000.
    /// @param deadline Permit deadline.
    /// @param v Permit signature v.
    /// @param r Permit signature r.
    /// @param s Permit signature s.
    /// @return betId Id of the new bet.
    function placeBetWithPermit(
        uint32 matchId,
        Outcome outcome,
        uint128 stake,
        uint32 minOdds,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant whenNotPaused returns (uint256 betId) {
        try IERC20Permit(address(USDC)).permit(msg.sender, address(this), stake, deadline, v, r, s) { }
        catch {
            if (USDC.allowance(msg.sender, address(this)) < stake) revert PermitFailed();
        }
        return _placeBet(matchId, outcome, stake, minOdds);
    }

    /// @inheritdoc IWhistleMarket
    function processQueue(uint32 matchId, uint16 maxItems)
        external
        nonReentrant
        returns (uint16 processed, uint16 remaining)
    {
        uint256 toRelease;
        (processed, toRelease) = _processQueue(matchId, maxItems);
        _settleWithVault(toRelease, 0);
        // casting to 'uint16' is safe because at most MAX_QUEUE items wait in a queue
        // forge-lint: disable-next-line(unsafe-typecast)
        remaining = uint16(_queue[matchId].length - _queueHead[matchId]);
    }

    /// @inheritdoc IWhistleMarket
    /// @dev Fixes the result on FULL_TIME, marks ABANDONED, then voids, settles or refunds up to `maxItems` items.
    function onPlay(uint32 matchId, uint32, bool, MatchStatus status, uint8 homeGoals, uint8 awayGoals, uint16 maxItems)
        external
        onlyRelay
        nonReentrant
    {
        _applyStatus(matchId, status, homeGoals, awayGoals);
        _drain(matchId, maxItems, _isFinal(matchId));
    }

    /// @notice Claim winnings of WON bets, or of MATCHED bets that won a resolved match.
    /// @param betIds Bets owned by the caller.
    function claim(uint256[] calldata betIds) external nonReentrant {
        uint256 total = 0;
        uint256 toRelease = 0;
        uint128 toPayout = 0;
        uint64 now_ = 0;
        for (uint256 i; i < betIds.length; ++i) {
            uint256 betId = betIds[i];
            Bet storage b = bets[betId];
            if (b.bettor != msg.sender) revert NotBettor(betId);
            if (b.state == BetState.MATCHED && resolved[b.matchId] && b.outcome == result[b.matchId]) {
                if (now_ == 0) now_ = _nowMs();
                b.settledAtMs = now_;
                emit BetSettled(betId, b.matchId, true, now_);
            } else if (b.state != BetState.WON) {
                revert NotClaimable(betId);
            }
            b.state = BetState.CLAIMED;
            uint128 liab = OddsMath.liability(b.stake, b.odds);
            uint128 win = OddsMath.winnings(b.stake, b.odds);
            uint128 amount = b.stake + win;
            exposure[b.matchId][b.outcome] -= liab;
            total += amount;
            toRelease += liab - win;
            toPayout += win;
            emit Claimed(betId, msg.sender, amount);
        }
        pendingPayout -= toPayout;
        _settleWithVault(toRelease, 0);
        if (toPayout != 0) VAULT.payout(address(this), toPayout);
        _pay(msg.sender, total);
    }

    /// @notice Permissionless. After resolution or abandonment, voids what is still queued, then marks matched bets
    /// WON or LOST (moving losing stakes to the vault), or refunds them if the match was abandoned.
    /// @param matchId Feed match id.
    /// @param maxItems Most bets to touch in this call.
    function settleMatched(uint32 matchId, uint16 maxItems) external nonReentrant {
        _syncStatusFromMirror(matchId);
        if (!_isFinal(matchId)) revert NotResolved(matchId);
        _drain(matchId, maxItems, true);
    }

    /// @notice Set every book parameter at once. Bounded; in-flight bets keep their snapshotted timing.
    /// @param marginBps_ House margin, at most 2,000 bps.
    /// @param minStake_ Smallest stake, at least 0.01 USDC.
    /// @param maxStake_ Largest stake, at least `minStake_` and at most 10,000 USDC.
    /// @param maxExposure_ Largest liability per outcome, in (0, 1,000,000 USDC].
    /// @param betDelayMs_ Bet delay in [500, 15,000] ms.
    /// @param skewMs_ Clock allowance in [0, 5,000] ms.
    /// @param maxWaitMs_ Wait after the delay before timeout, in [5,000, 120,000] ms.
    /// @param maxPriceAgeMs_ Oldest accepted heartbeat for new bets, in [1,000, 30,000] ms.
    function setParams(
        uint16 marginBps_,
        uint128 minStake_,
        uint128 maxStake_,
        uint128 maxExposure_,
        uint64 betDelayMs_,
        uint64 skewMs_,
        uint64 maxWaitMs_,
        uint64 maxPriceAgeMs_
    ) external onlyOwner {
        if (
            marginBps_ > MAX_MARGIN_BPS || minStake_ < MIN_STAKE_FLOOR || maxStake_ < minStake_
                || maxStake_ > MAX_STAKE_CAP || maxExposure_ == 0 || maxExposure_ > MAX_EXPOSURE_CAP
        ) revert ParamOutOfBounds();
        _setTiming(betDelayMs_, skewMs_, maxWaitMs_, maxPriceAgeMs_);
        marginBps = marginBps_;
        minStake = minStake_;
        maxStake = maxStake_;
        maxExposurePerOutcome = maxExposure_;
        emit ParamsSet(marginBps_, minStake_, maxStake_, maxExposure_, betDelayMs_, skewMs_, maxWaitMs_, maxPriceAgeMs_);
    }

    /// @notice Current book price for an outcome.
    /// @param matchId Feed match id.
    /// @param outcome HOME, DRAW or AWAY.
    /// @return bookOdds Odds a bet placed now would get (0 if no price yet).
    /// @return fairOdds Fair odds from the last mirrored heartbeat.
    /// @return priceAgeMs Heartbeat age.
    /// @return open True if the market accepts bets on this match now (ignoring price age and pause).
    function quote(uint32 matchId, Outcome outcome)
        external
        view
        returns (uint32 bookOdds, uint32 fairOdds, uint64 priceAgeMs, bool open)
    {
        IWhistleRelay.Mirror memory m = RELAY.mirror(matchId);
        fairOdds = m.fairOdds[uint8(outcome)];
        bookOdds = fairOdds == 0 ? 0 : OddsMath.bookOdds(fairOdds, marginBps);
        priceAgeMs = RELAY.heartbeatAgeMs(matchId);
        open = m.seq != 0 && m.open && !_isFinal(matchId) && m.status != MatchStatus.FINISHED
            && m.status != MatchStatus.ABANDONED;
    }

    /// @inheritdoc IHouseBook
    function pendingSettlement() external view returns (uint256 toCollect, uint256 toPay) {
        return (pendingCollect, pendingPayout);
    }

    /// @notice Full bet record.
    /// @param betId Bet id.
    function getBet(uint256 betId) external view returns (Bet memory) {
        return bets[betId];
    }

    /// @notice Every bet id placed by `bettor`, oldest first.
    /// @param bettor Bettor address.
    function betsOf(address bettor) external view returns (uint256[] memory) {
        return _betsOf[bettor];
    }

    /// @notice Bets still waiting in this match's queue.
    /// @param matchId Feed match id.
    function queueLength(uint32 matchId) external view returns (uint256) {
        return _queue[matchId].length - _queueHead[matchId];
    }

    function _placeBet(uint32 matchId, Outcome outcome, uint128 stake, uint32 minOdds)
        internal
        returns (uint256 betId)
    {
        IWhistleRelay.Mirror memory m = _requireOpenAndFresh(matchId);
        if (stake < minStake || stake > maxStake) revert StakeOutOfRange();
        uint32 fair = m.fairOdds[uint8(outcome)];
        if (fair == 0) revert NoPrice(matchId, outcome);
        uint32 odds = OddsMath.bookOdds(fair, marginBps);
        if (odds < minOdds) revert OddsBelowMin(odds, minOdds);
        uint128 liab = OddsMath.liability(stake, odds);
        uint128 newExposure = exposure[matchId][outcome] + liab;
        if (newExposure > maxExposurePerOutcome) revert ExposureLimit();
        if (VAULT.freeAssets() < liab) revert HouseCannotCover();
        if (DELAY_ENABLED) _enqueueFor(matchId, msg.sender, _queue[matchId].length - _queueHead[matchId]);

        betId = nextBetId++;
        exposure[matchId][outcome] = newExposure;
        _betsOf[msg.sender].push(betId);
        _recordBet(betId, matchId, outcome, stake, odds, m);

        USDC.safeTransferFrom(msg.sender, address(this), stake);
        VAULT.reserve(liab);
    }

    function _recordBet(
        uint256 betId,
        uint32 matchId,
        Outcome outcome,
        uint128 stake,
        uint32 odds,
        IWhistleRelay.Mirror memory m
    ) internal {
        uint64 now_ = _nowMs();
        Bet storage b = bets[betId];
        b.bettor = msg.sender;
        b.matchId = matchId;
        b.outcome = outcome;
        b.seq = m.seq;
        b.odds = odds;
        b.stake = stake;
        b.queuedAtMs = now_;
        if (DELAY_ENABLED) {
            uint64 delayPlusSkew = betDelayMs + skewMs;
            b.state = BetState.QUEUED;
            b.delayPlusSkewMs = delayPlusSkew;
            b.maxWaitMs = maxWaitMs;
            _queue[matchId].push(betId);
            emit BetQueued(betId, msg.sender, matchId, outcome, stake, odds, m.seq, now_, now_ + delayPlusSkew);
        } else {
            b.state = BetState.MATCHED;
            uint256[] storage all = _queue[matchId];
            all.push(betId);
            _queueHead[matchId] = all.length;
            ++matchedCount[matchId];
            _addMatched(matchId, outcome, stake, odds);
            emit BetQueued(betId, msg.sender, matchId, outcome, stake, odds, m.seq, now_, now_);
            emit BetMatched(betId, matchId, now_, m.lastTickPublisherMs);
        }
    }

    /// @dev Processes the queue, then (once the match is over) settles, within `maxItems` in total, and only then
    /// talks to the vault once for everything released and collected.
    function _drain(uint32 matchId, uint16 maxItems, bool settle) internal {
        (uint16 processed, uint256 released) = _processQueue(matchId, maxItems);
        uint256 collected = 0;
        if (settle && processed < maxItems) {
            (uint256 settledRelease, uint256 settledCollect) = _settle(matchId, maxItems - processed);
            released += settledRelease;
            collected = settledCollect;
        }
        _settleWithVault(released, collected);
    }

    function _settleWithVault(uint256 toRelease, uint256 toCollect) internal {
        if (toRelease != 0) VAULT.release(toRelease);
        if (toCollect != 0) VAULT.collect(toCollect);
    }

    /// @dev Returns the liability to release for every bet it voided; the caller releases it in one vault call.
    function _processQueue(uint32 matchId, uint16 maxItems) internal returns (uint16 processed, uint256 toRelease) {
        uint256[] storage queue = _queue[matchId];
        uint256 head = _queueHead[matchId];
        uint256 len = queue.length;
        if (head < len && maxItems != 0) {
            IWhistleRelay.Mirror memory m = RELAY.mirror(matchId);
            _applyStatus(matchId, m.status, m.homeGoals, m.awayGoals);
            uint64 now_ = _nowMs();
            VoidReason finalReason = abandoned[matchId]
                ? VoidReason.MATCH_ABANDONED
                : resolved[matchId] ? VoidReason.PLAY_CHANGED : VoidReason.NONE;
            while (head < len && processed < maxItems && _hasGasForItem()) {
                uint256 betId = queue[head];
                (bool due, VoidReason reason) = _verdict(matchId, betId, m.seq, now_, finalReason);
                if (!due) break;
                _queueHead[matchId] = ++head;
                ++processed;
                _dequeueFor(matchId, bets[betId].bettor);
                if (reason == VoidReason.NONE) _matchBet(matchId, betId, now_, m.lastTickPublisherMs);
                else toRelease += _voidBet(betId, reason, now_);
            }
        }
    }

    /// @dev Whether the bet at the head of the queue can be resolved now, and the void reason if it is not a match.
    function _verdict(uint32 matchId, uint256 betId, uint32 mirrorSeq, uint64 now_, VoidReason finalReason)
        internal
        view
        returns (bool due, VoidReason reason)
    {
        if (finalReason != VoidReason.NONE) return (true, finalReason);
        Bet storage b = bets[betId];
        if (mirrorSeq > b.seq) return (true, VoidReason.PLAY_CHANGED);
        if (_isTimedOut(now_, b.queuedAtMs, b.delayPlusSkewMs, b.maxWaitMs)) return (true, VoidReason.TIMEOUT);
        return (_isClear(matchId, b.seq, b.queuedAtMs, b.delayPlusSkewMs), VoidReason.NONE);
    }

    function _matchBet(uint32 matchId, uint256 betId, uint64 now_, uint64 tickMs) internal {
        Bet storage b = bets[betId];
        b.state = BetState.MATCHED;
        ++matchedCount[matchId];
        _addMatched(matchId, b.outcome, b.stake, b.odds);
        emit BetMatched(betId, matchId, now_, tickMs);
    }

    function _addMatched(uint32 matchId, Outcome outcome, uint128 stake, uint32 odds) internal {
        MatchedTotals storage t = _matchedTotals[matchId][outcome];
        t.stake += stake;
        t.winnings += OddsMath.winnings(stake, odds);
    }

    /// @dev Moves the match's matched totals into what the vault marks its share price with: losing stakes into
    /// `pendingCollect`, winnings into `pendingPayout`. Runs once, when the result is fixed.
    function _onResolved(uint32 matchId, Outcome winner) internal override {
        uint128 toCollect;
        for (uint8 i; i < 3; ++i) {
            MatchedTotals storage t = _matchedTotals[matchId][Outcome(i)];
            if (Outcome(i) == winner) pendingPayout += t.winnings;
            else toCollect += t.stake;
        }
        pendingCollect += toCollect;
    }

    /// @dev Returns the liability to release and the losing stakes to move to the vault.
    function _settle(uint32 matchId, uint16 maxItems) internal returns (uint256 toRelease, uint256 toCollect) {
        uint256[] storage list = _queue[matchId];
        uint256 cursor = settleCursor[matchId];
        uint256 len = list.length;
        if (cursor == len) return (0, 0);
        bool isAbandoned = abandoned[matchId];
        Outcome winner = result[matchId];
        uint64 now_ = _nowMs();
        for (uint16 n; n < maxItems && cursor < len && _hasGasForItem(); ++n) {
            uint256 betId = list[cursor];
            settleCursor[matchId] = ++cursor;
            (uint128 released, uint128 collected) = _settleBet(matchId, betId, isAbandoned, winner, now_);
            toRelease += released;
            toCollect += collected;
        }
    }

    function _settleBet(uint32 matchId, uint256 betId, bool isAbandoned, Outcome winner, uint64 now_)
        internal
        returns (uint128 toRelease, uint128 toCollect)
    {
        Bet storage b = bets[betId];
        if (b.state != BetState.MATCHED) return (0, 0);
        if (isAbandoned) return (_voidBet(betId, VoidReason.MATCH_ABANDONED, now_), 0);
        b.settledAtMs = now_;
        if (b.outcome == winner) {
            b.state = BetState.WON;
            emit BetSettled(betId, matchId, true, now_);
            return (0, 0);
        }
        b.state = BetState.LOST;
        toRelease = OddsMath.liability(b.stake, b.odds);
        toCollect = b.stake;
        pendingCollect -= toCollect;
        exposure[matchId][b.outcome] -= toRelease;
        emit BetSettled(betId, matchId, false, now_);
    }

    /// @dev Refunds the stake and returns the liability the caller must release.
    function _voidBet(uint256 betId, VoidReason reason, uint64 now_) internal returns (uint128 liab) {
        Bet storage b = bets[betId];
        b.state = BetState.VOIDED;
        b.voidReason = reason;
        b.settledAtMs = now_;
        liab = OddsMath.liability(b.stake, b.odds);
        exposure[b.matchId][b.outcome] -= liab;
        if (reason == VoidReason.PLAY_CHANGED) ++voidedPlayChangedCount;
        emit BetVoided(betId, b.matchId, reason, now_);
        _pay(b.bettor, b.stake);
    }
}
