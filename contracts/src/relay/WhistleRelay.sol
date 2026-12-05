// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable, Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";

import { IClock } from "../interfaces/IClock.sol";
import { IWhistleMarket } from "../interfaces/IWhistleMarket.sol";
import { IWhistleRelay } from "../interfaces/IWhistleRelay.sol";
import { MatchStatus, MatchTick, PlayKind } from "../libraries/WhistleTypes.sol";

/// @title WhistleRelay
/// @notice Mirror of the feed on a destination chain. Written only by Reactive callbacks sent by WhistleReactive, read
///         by markets to apply bet delay and bet stop.
/// @dev Mirror `seq` per match never decreases. Each market call runs with a fixed gas cap and a bounded copy of its
///      revert data, so a failing or hostile market can never revert or starve the callback.
contract WhistleRelay is IWhistleRelay, AbstractCallback, Ownable2Step {
    uint8 public constant MAX_MARKETS = 8;
    uint16 public constant MIN_ITEMS_PER_CALL = 1;
    uint16 public constant MAX_ITEMS_PER_CALL = 100;
    uint32 public constant MIN_MARKET_CALL_GAS = 50_000;
    uint32 public constant MAX_MARKET_CALL_GAS = 3_000_000;
    /// @dev Gas kept back for loop bookkeeping, the failure event and `TickMirrored` after each market call.
    uint256 public constant CALL_RESERVE_GAS = 30_000;
    /// @dev Longest revert reason copied into `MarketCallFailed`. Caps memory and log cost of a hostile market.
    uint256 public constant MAX_REASON_BYTES = 256;

    IClock public immutable CLOCK;

    uint16 public maxItemsPerCall;
    /// @notice Gas forwarded to each market call (`onPlay` or `processQueue`). Default 300,000.
    uint32 public marketCallGas;
    address[] public markets;
    mapping(address market => bool) public isMarket;
    mapping(uint32 matchId => Mirror) internal _mirror;
    /// @notice Play number of the last Play applied per match. A heartbeat can move the mirror's seq past it when a
    ///         Play is lost; the Play for that seq is still applied when it, or a repost of it, arrives.
    mapping(uint32 matchId => uint32) public playSeqOf;
    uint64 public lastAnyTickLocalMs;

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
    /// @notice A heartbeat entry for the mirror's current play number was not newer than the last one mirrored (late
    ///         or repeated delivery) and was skipped. `StaleIgnored` covers entries with an older play number.
    event TickOutOfOrder(
        uint32 indexed matchId, uint32 seq, uint64 lastTickPublisherMs, uint64 gotPublisherMs, uint256 originTxHash
    );
    event MarketRegistered(address indexed market);
    event MarketRemoved(address indexed market);
    event MarketCallFailed(address indexed market, bytes4 selector, bytes reason);
    event MaxItemsPerCallSet(uint16 maxItemsPerCall);
    event MarketCallGasSet(uint32 marketCallGas);

    error ZeroAddress();
    error TooManyMarkets();
    error MarketExists(address market);
    error UnknownMarket(address market);
    error MarketRelayMismatch(address market);
    error MaxItemsOutOfRange(uint16 value);
    error MarketCallGasOutOfRange(uint32 value);
    /// @notice Encoded as the `reason` of `MarketCallFailed` when a market call is skipped for lack of gas.
    error InsufficientCallbackGas(uint256 gasLeft, uint256 required);

    /// @param callbackProxy_ Reactive callback proxy on this chain.
    /// @param whistleReactive_ WhistleReactive on Lasna, the only accepted callback sender.
    /// @param clock_ Millisecond clock for this chain.
    constructor(IPayable callbackProxy_, address whistleReactive_, IClock clock_)
        payable
        AbstractCallback(callbackProxy_, whistleReactive_)
        Ownable(msg.sender)
    {
        if (address(callbackProxy_) == address(0) || whistleReactive_ == address(0) || address(clock_) == address(0)) revert ZeroAddress();
        CLOCK = clock_;
        maxItemsPerCall = 25;
        marketCallGas = 300_000;
    }

    /// @notice Mirrors a Play and sends it to every market. A Play older than the mirror, or one already applied, is
    ///         ignored. A Play whose number the mirror only adopted from a heartbeat is still applied, so a lost Play
    ///         (or the feed's `repostFinalPlay`) still delivers its status and score.
    /// @param rvm Reactive contract address injected by the callback proxy.
    /// @param matchId Feed match id.
    /// @param seq Play number after this Play.
    /// @param kind Kind of Play.
    /// @param homeGoals Home goals after this Play.
    /// @param awayGoals Away goals after this Play.
    /// @param minute Match minute.
    /// @param open True for bet start, false for bet stop.
    /// @param status Match status after this Play.
    /// @param publisherTsMs Publisher time of the Play in Unix ms.
    /// @param originTxHash Feed transaction hash on the origin chain.
    function onPlay(
        address rvm,
        uint32 matchId,
        uint32 seq,
        PlayKind kind,
        uint8, /* team */
        uint8 homeGoals,
        uint8 awayGoals,
        uint16 minute,
        bool open,
        MatchStatus status,
        uint64 publisherTsMs,
        uint256 originTxHash,
        uint256 /* originBlock */
    ) external onlyServiceProvider onlyCallbackSender(rvm) {
        Mirror storage m = _mirror[matchId];
        if (seq < m.seq || seq <= playSeqOf[matchId]) {
            emit StaleIgnored(matchId, m.seq, seq, originTxHash);
            return;
        }
        playSeqOf[matchId] = seq;

        uint64 localMs = CLOCK.nowMs();
        m.seq = seq;
        m.open = open;
        m.status = status;
        m.homeGoals = homeGoals;
        m.awayGoals = awayGoals;
        m.minute = minute;
        m.lastPlayLocalMs = localMs;
        m.lastPlayPublisherMs = publisherTsMs;

        emit PlayMirrored(matchId, seq, kind, open, status, homeGoals, awayGoals, publisherTsMs, localMs, originTxHash);

        bytes memory data = abi.encodeCall(
            IWhistleMarket.onPlay, (matchId, seq, open, status, homeGoals, awayGoals, maxItemsPerCall)
        );
        uint256 count = markets.length;
        for (uint256 i; i < count; ++i) {
            _callMarket(markets[i], IWhistleMarket.onPlay.selector, data);
        }
    }

    /// @notice Mirrors a heartbeat, then lets every market process its queue for every match in it.
    /// @dev An entry older than the mirror is ignored (`StaleIgnored`). An entry for the mirror's play number whose
    ///      publisher time is not after the last mirrored heartbeat is ignored (`TickOutOfOrder`), so a late or repeated
    ///      delivery can never roll back odds, `lastTickPublisherMs` or the heartbeat age. An entry newer than the mirror
    ///      (its Play was lost or is late) adopts `seq` and `open` without inventing a Play kind.
    /// @param rvm Reactive contract address injected by the callback proxy.
    /// @param publisherTsMs Publisher time of the heartbeat in Unix ms.
    /// @param ticks One entry per match.
    /// @param originTxHash Feed transaction hash on the origin chain.
    function onTick(
        address rvm,
        uint64 publisherTsMs,
        MatchTick[] calldata ticks,
        uint256 originTxHash,
        uint256 /* originBlock */
    )
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        uint64 localMs = CLOCK.nowMs();
        lastAnyTickLocalMs = localMs;

        uint256 count = ticks.length;
        for (uint256 i; i < count; ++i) {
            _mirrorTick(ticks[i], publisherTsMs, localMs, originTxHash);
        }

        uint16 maxItems = maxItemsPerCall;
        uint256 marketsLength = markets.length;
        for (uint256 i; i < count; ++i) {
            bytes memory data = abi.encodeCall(IWhistleMarket.processQueue, (ticks[i].matchId, maxItems));
            for (uint256 j; j < marketsLength; ++j) {
                _callMarket(markets[j], IWhistleMarket.processQueue.selector, data);
            }
        }

        // forge-lint: disable-next-line(unsafe-typecast)
        uint8 reported = count > type(uint8).max ? type(uint8).max : uint8(count);
        emit TickMirrored(publisherTsMs, localMs, reported, originTxHash);
    }

    /// @notice Adds a market that receives Plays and queue processing. The market must point at this relay.
    /// @param m Market address.
    function registerMarket(address m) external onlyOwner {
        if (m == address(0)) revert ZeroAddress();
        if (isMarket[m]) revert MarketExists(m);
        if (markets.length >= MAX_MARKETS) revert TooManyMarkets();
        if (IWhistleMarket(m).relay() != address(this)) revert MarketRelayMismatch(m);
        isMarket[m] = true;
        markets.push(m);
        emit MarketRegistered(m);
    }

    /// @notice Stops calling a market.
    /// @param m Registered market address.
    function removeMarket(address m) external onlyOwner {
        if (!isMarket[m]) revert UnknownMarket(m);
        delete isMarket[m];

        uint256 last = markets.length - 1;
        for (uint256 i; i <= last; ++i) {
            if (markets[i] == m) {
                markets[i] = markets[last];
                markets.pop();
                break;
            }
        }
        emit MarketRemoved(m);
    }

    /// @notice Sets how many queue items a market may process per relay call.
    /// @param v New value within [`MIN_ITEMS_PER_CALL`, `MAX_ITEMS_PER_CALL`].
    function setMaxItemsPerCall(uint16 v) external onlyOwner {
        if (v < MIN_ITEMS_PER_CALL || v > MAX_ITEMS_PER_CALL) revert MaxItemsOutOfRange(v);
        maxItemsPerCall = v;
        emit MaxItemsPerCallSet(v);
    }

    /// @notice Sets the gas forwarded to each market call.
    /// @param v New value within [`MIN_MARKET_CALL_GAS`, `MAX_MARKET_CALL_GAS`].
    function setMarketCallGas(uint32 v) external onlyOwner {
        if (v < MIN_MARKET_CALL_GAS || v > MAX_MARKET_CALL_GAS) revert MarketCallGasOutOfRange(v);
        marketCallGas = v;
        emit MarketCallGasSet(v);
    }

    /// @notice Mirrored state of a match.
    /// @param matchId Feed match id.
    /// @return Mirror; `seq == 0` if nothing was mirrored yet.
    function mirror(uint32 matchId) external view returns (Mirror memory) {
        return _mirror[matchId];
    }

    /// @notice Safety rule check for a queued item.
    /// @dev True iff the mirror holds play number `seq` and a heartbeat for it with publisher time at least
    ///      `queuedAtMs + delayPlusSkewMs`. The heartbeat must also be newer than the last mirrored Play, so a heartbeat
    ///      from an older play number can never clear an item.
    /// @param matchId Feed match id.
    /// @param seq Play number the item was queued under.
    /// @param queuedAtMs Destination time (`nowMs`) when the item was queued.
    /// @param delayPlusSkewMs Bet delay plus clock allowance stored with the item.
    /// @return True if the item may be matched now.
    function isClear(uint32 matchId, uint32 seq, uint64 queuedAtMs, uint64 delayPlusSkewMs)
        external
        view
        returns (bool)
    {
        Mirror storage m = _mirror[matchId];
        uint64 tickMs = m.lastTickPublisherMs;
        return m.seq == seq && tickMs > m.lastPlayPublisherMs
            && uint256(tickMs) >= uint256(queuedAtMs) + uint256(delayPlusSkewMs);
    }

    /// @notice Time since the last heartbeat for a match was mirrored.
    /// @param matchId Feed match id.
    /// @return Age in ms, or `type(uint64).max` if no heartbeat for the match was ever mirrored.
    function heartbeatAgeMs(uint32 matchId) external view returns (uint64) {
        uint64 last = _mirror[matchId].lastTickLocalMs;
        if (last == 0) return type(uint64).max;
        uint64 current = CLOCK.nowMs();
        return current > last ? current - last : 0;
    }

    /// @notice Destination chain time in ms from the immutable clock.
    /// @return Time in Unix ms.
    function nowMs() external view returns (uint64) {
        return CLOCK.nowMs();
    }

    /// @notice Number of registered markets.
    /// @return Count of markets.
    function marketCount() external view returns (uint256) {
        return markets.length;
    }

    function _mirrorTick(MatchTick calldata t, uint64 publisherTsMs, uint64 localMs, uint256 originTxHash) private {
        Mirror storage m = _mirror[t.matchId];
        uint32 mirrorSeq = m.seq;
        if (t.seq < mirrorSeq) {
            emit StaleIgnored(t.matchId, mirrorSeq, t.seq, originTxHash);
            return;
        }
        if (t.seq > mirrorSeq) {
            m.seq = t.seq;
            m.open = t.open;
            emit SeqAdoptedFromTick(t.matchId, t.seq, t.open, originTxHash);
        } else if (publisherTsMs <= m.lastTickPublisherMs) {
            emit TickOutOfOrder(t.matchId, mirrorSeq, m.lastTickPublisherMs, publisherTsMs, originTxHash);
            return;
        }
        m.fairOdds = t.fairOdds;
        m.lastTickPublisherMs = publisherTsMs;
        m.lastTickLocalMs = localMs;
    }

    /// @dev Calls `market` with at most `marketCallGas` and never reverts. Return data is not decoded, so a market
    ///      returning malformed data cannot revert the callback either.
    function _callMarket(address market, bytes4 selector, bytes memory data) private {
        uint256 callGas = marketCallGas;
        uint256 required = callGas + callGas / 63 + CALL_RESERVE_GAS;
        uint256 available = gasleft();
        if (available < required) {
            emit MarketCallFailed(
                market, selector, abi.encodeWithSelector(InsufficientCallbackGas.selector, available, required)
            );
            return;
        }

        bool ok;
        bytes memory reason;
        assembly ("memory-safe") {
            ok := call(callGas, market, 0, add(data, 0x20), mload(data), 0, 0)
            if iszero(ok) {
                let size := returndatasize()
                if gt(size, MAX_REASON_BYTES) { size := MAX_REASON_BYTES }
                reason := mload(0x40)
                mstore(reason, size)
                returndatacopy(add(reason, 0x20), 0, size)
                mstore(0x40, add(add(reason, 0x20), and(add(size, 31), not(31))))
            }
        }
        if (!ok) emit MarketCallFailed(market, selector, reason);
    }
}
