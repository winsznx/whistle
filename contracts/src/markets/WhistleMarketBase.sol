// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable, Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import { IWhistleMarket } from "../interfaces/IWhistleMarket.sol";
import { IWhistleRelay } from "../interfaces/IWhistleRelay.sol";
import { MatchStatus, Outcome } from "../libraries/WhistleTypes.sol";

/// @title WhistleMarketBase
/// @notice Shared plumbing for a market that takes bet delay and bet stop from a Whistle relay: timing parameters,
/// the safety rule, a per-match queue cap and a pull-payment fallback for token transfers that fail.
/// @dev A queued item may be matched only when `RELAY.isClear(matchId, seq, queuedAtMs, delayPlusSkewMs)` holds,
/// where `delayPlusSkewMs` and `maxWaitMs` are snapshotted on the item when it is queued.
abstract contract WhistleMarketBase is IWhistleMarket, ReentrancyGuard, Ownable2Step, Pausable {
    using SafeERC20 for IERC20;

    /// @notice Most items that may wait in one match's queue at once.
    uint16 public constant MAX_QUEUE = 500;

    /// @dev Gas kept back before touching another queue or settlement item, so a relay call with a gas cap ends
    /// early with its progress saved instead of running out of gas and losing all of it. It must cover the costliest
    /// single item plus the trailing vault calls: measured at 130,000 to 140,000 for the first PLAY_CHANGED void on a
    /// fresh match (four zero-to-nonzero writes: queue head, void counter, `owed` and `totalOwed` for a blacklisted
    /// bettor) followed by a cold `VAULT.release`. The margin above that covers Circle USDC's proxy and blacklist reads.
    uint256 internal constant ITEM_GAS_RESERVE = 160_000;

    uint64 internal constant MIN_BET_DELAY_MS = 500;
    uint64 internal constant MAX_BET_DELAY_MS = 15_000;
    uint64 internal constant MAX_SKEW_MS = 5000;
    uint64 internal constant MIN_MAX_WAIT_MS = 5000;
    uint64 internal constant MAX_MAX_WAIT_MS = 120_000;
    uint64 internal constant MIN_PRICE_AGE_MS = 1000;
    uint64 internal constant MAX_PRICE_AGE_MS = 30_000;
    uint16 internal constant MIN_MAX_QUEUED_PER_ACCOUNT = 1;
    uint16 internal constant MAX_MAX_QUEUED_PER_ACCOUNT = 50;

    /// @notice The relay this market takes Plays, heartbeats and time from.
    IWhistleRelay public immutable RELAY;
    /// @notice Settlement token (Circle testnet USDC, 6 decimals).
    IERC20 public immutable USDC;
    /// @notice False only for the control market, which matches at placement.
    bool public immutable DELAY_ENABLED;

    /// @notice Bet delay W in ms.
    uint64 public betDelayMs;
    /// @notice Clock allowance S in ms.
    uint64 public skewMs;
    /// @notice How long after the bet delay a queued item waits for a clearing heartbeat before it times out.
    uint64 public maxWaitMs;
    /// @notice Oldest heartbeat age at which new bets are still accepted.
    uint64 public maxPriceAgeMs;
    /// @notice Most items one account may have waiting in one match's queue at once. Not snapshotted: lowering it only
    /// stops new items from accounts already at or above the new value.
    uint16 public maxQueuedPerAccount;

    /// @notice Items each account has waiting in each match's queue right now.
    mapping(uint32 matchId => mapping(address account => uint256)) public queuedBy;

    /// @notice Token amounts whose direct transfer failed, claimable with `withdrawOwed`.
    mapping(address account => uint256 amount) public owed;
    /// @notice Sum of `owed`.
    uint256 public totalOwed;
    /// @notice Final result, valid when `resolved`.
    mapping(uint32 matchId => Outcome) public result;
    /// @notice True once a FINISHED Play fixed the result.
    mapping(uint32 matchId => bool) public resolved;
    /// @notice True once the match was abandoned.
    mapping(uint32 matchId => bool) public abandoned;

    /// @notice A transfer to `to` failed and `amount` was credited to `owed[to]`.
    event PaymentDeferred(address indexed to, uint256 amount);
    /// @notice `to` withdrew `amount` from its owed balance.
    event OwedWithdrawn(address indexed to, uint256 amount);
    /// @notice The match finished and its result is fixed from the mirrored score.
    event MatchResolved(uint32 indexed matchId, Outcome result, uint8 homeGoals, uint8 awayGoals);
    /// @notice The match was abandoned; every bet on it is refunded.
    event MatchAbandoned(uint32 indexed matchId);
    /// @notice The per-account queue limit changed.
    event MaxQueuedPerAccountSet(uint16 maxQueuedPerAccount);

    error NotRelay();
    error ZeroAddress();
    error ParamOutOfBounds();
    error QueueFull(uint32 matchId);
    error NothingOwed();
    error MarketClosed(uint32 matchId);
    error PriceStale(uint64 ageMs);
    error NotResolved(uint32 matchId);
    error PriceNotUpdated(uint32 matchId);
    error TooManyQueued(uint32 matchId);

    modifier onlyRelay() {
        if (msg.sender != address(RELAY)) revert NotRelay();
        _;
    }

    /// @param relay_ Whistle relay on this chain.
    /// @param usdc_ Settlement token.
    /// @param delayEnabled_ False only for the control market.
    constructor(IWhistleRelay relay_, IERC20 usdc_, bool delayEnabled_) Ownable(msg.sender) {
        if (address(relay_) == address(0) || address(usdc_) == address(0)) revert ZeroAddress();
        RELAY = relay_;
        USDC = usdc_;
        DELAY_ENABLED = delayEnabled_;
        betDelayMs = 3000;
        skewMs = 500;
        maxWaitMs = 15_000;
        maxPriceAgeMs = 4000;
        maxQueuedPerAccount = 5;
        emit MaxQueuedPerAccountSet(5);
    }

    /// @notice Withdraw everything credited to the caller after a failed transfer.
    function withdrawOwed() external nonReentrant {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender] = 0;
        totalOwed -= amount;
        emit OwedWithdrawn(msg.sender, amount);
        USDC.safeTransfer(msg.sender, amount);
    }

    /// @notice Set how many items one account may have queued on one match at once.
    /// @param v New limit in [1, 50].
    function setMaxQueuedPerAccount(uint16 v) external onlyOwner {
        if (v < MIN_MAX_QUEUED_PER_ACCOUNT || v > MAX_MAX_QUEUED_PER_ACCOUNT) revert ParamOutOfBounds();
        maxQueuedPerAccount = v;
        emit MaxQueuedPerAccountSet(v);
    }

    /// @notice Stop new bets and offers. Queued items keep processing and settling.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Accept new bets and offers again.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @inheritdoc IWhistleMarket
    function relay() external view returns (address) {
        return address(RELAY);
    }

    function _setTiming(uint64 betDelayMs_, uint64 skewMs_, uint64 maxWaitMs_, uint64 maxPriceAgeMs_) internal {
        if (
            betDelayMs_ < MIN_BET_DELAY_MS || betDelayMs_ > MAX_BET_DELAY_MS || skewMs_ > MAX_SKEW_MS
                || maxWaitMs_ < MIN_MAX_WAIT_MS || maxWaitMs_ > MAX_MAX_WAIT_MS || maxPriceAgeMs_ < MIN_PRICE_AGE_MS
                || maxPriceAgeMs_ > MAX_PRICE_AGE_MS
        ) revert ParamOutOfBounds();
        betDelayMs = betDelayMs_;
        skewMs = skewMs_;
        maxWaitMs = maxWaitMs_;
        maxPriceAgeMs = maxPriceAgeMs_;
    }

    /// @dev Counts a new queued item against `account`, reverting at the per-account limit or the per-match cap.
    function _enqueueFor(uint32 matchId, address account, uint256 queueLength) internal {
        if (queueLength >= MAX_QUEUE) revert QueueFull(matchId);
        uint256 n = queuedBy[matchId][account];
        if (n >= maxQueuedPerAccount) revert TooManyQueued(matchId);
        queuedBy[matchId][account] = n + 1;
    }

    /// @dev Releases one queued item of `account` once it is matched or voided.
    function _dequeueFor(uint32 matchId, address account) internal {
        --queuedBy[matchId][account];
    }

    /// @dev Transfers `amount` to `to`, crediting `owed[to]` instead if the token refuses (for example a blacklist).
    function _pay(address to, uint256 amount) internal {
        if (!USDC.trySafeTransfer(to, amount)) {
            owed[to] += amount;
            totalOwed += amount;
            emit PaymentDeferred(to, amount);
        }
    }

    /// @dev Reverts unless the match is open and not finished or abandoned on the mirror, its heartbeat is fresh and
    /// that heartbeat is newer than the last Play (so odds from before a bet start are never used). Returns the mirror.
    function _requireOpenAndFresh(uint32 matchId) internal view returns (IWhistleRelay.Mirror memory m) {
        m = _requireOpen(matchId);
        uint64 age = RELAY.heartbeatAgeMs(matchId);
        if (age > maxPriceAgeMs) revert PriceStale(age);
        if (m.lastTickPublisherMs <= m.lastPlayPublisherMs) revert PriceNotUpdated(matchId);
    }

    /// @dev Reverts unless the match is final neither here nor on the mirror, and the mirror says it is open. A final
    /// mirror status closes the market even if this market has not applied it yet (its `onPlay` call failed).
    function _requireOpen(uint32 matchId) internal view returns (IWhistleRelay.Mirror memory m) {
        if (_isFinal(matchId)) revert MarketClosed(matchId);
        m = RELAY.mirror(matchId);
        if (m.seq == 0 || !m.open || m.status == MatchStatus.FINISHED || m.status == MatchStatus.ABANDONED) {
            revert MarketClosed(matchId);
        }
    }

    function _mirrorSeq(uint32 matchId) internal view returns (uint32) {
        return RELAY.mirror(matchId).seq;
    }

    function _isClear(uint32 matchId, uint32 seq, uint64 queuedAtMs, uint64 delayPlusSkewMs)
        internal
        view
        returns (bool)
    {
        return RELAY.isClear(matchId, seq, queuedAtMs, delayPlusSkewMs);
    }

    function _isTimedOut(uint64 nowMs, uint64 queuedAtMs, uint64 delayPlusSkewMs, uint64 maxWaitMs_)
        internal
        pure
        returns (bool)
    {
        return nowMs > queuedAtMs + delayPlusSkewMs + maxWaitMs_;
    }

    function _hasGasForItem() internal view returns (bool) {
        return gasleft() >= ITEM_GAS_RESERVE;
    }

    function _nowMs() internal view returns (uint64) {
        return RELAY.nowMs();
    }

    function _isFinal(uint32 matchId) internal view returns (bool) {
        return resolved[matchId] || abandoned[matchId];
    }

    function _syncStatusFromMirror(uint32 matchId) internal {
        if (_isFinal(matchId)) return;
        IWhistleRelay.Mirror memory m = RELAY.mirror(matchId);
        _applyStatus(matchId, m.status, m.homeGoals, m.awayGoals);
    }

    /// @dev Fixes the result on FINISHED or marks ABANDONED. Once either happened, nothing changes it.
    function _applyStatus(uint32 matchId, MatchStatus status, uint8 homeGoals, uint8 awayGoals) internal {
        if (_isFinal(matchId)) return;
        if (status == MatchStatus.ABANDONED) {
            abandoned[matchId] = true;
            emit MatchAbandoned(matchId);
        } else if (status == MatchStatus.FINISHED) {
            Outcome r = homeGoals > awayGoals ? Outcome.HOME : homeGoals == awayGoals ? Outcome.DRAW : Outcome.AWAY;
            result[matchId] = r;
            resolved[matchId] = true;
            emit MatchResolved(matchId, r, homeGoals, awayGoals);
            _onResolved(matchId, r);
        }
    }

    /// @dev Called once when a match's result is fixed. Markets that report open settlement override it.
    function _onResolved(uint32, Outcome) internal virtual { }
}
