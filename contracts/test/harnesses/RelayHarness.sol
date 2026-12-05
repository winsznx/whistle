// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IWhistleMarket } from "../../src/interfaces/IWhistleMarket.sol";
import { IWhistleRelay } from "../../src/interfaces/IWhistleRelay.sol";
import { MatchStatus, MatchTick } from "../../src/libraries/WhistleTypes.sol";

/// @notice Test stand-in for `WhistleRelay`: same mirror rules, `isClear`, clock and market dispatch (each market call
/// wrapped in try/catch), without Reactive callback authentication. Anyone may post Plays and heartbeats.
/// @dev Exposes every `IWhistleRelay` function a market reads (`mirror`, `isClear`, `heartbeatAgeMs`, `nowMs`) and
/// `onTick` with the same selectors. It does not inherit `IWhistleRelay` because the 13-argument `onPlay` cannot be
/// compiled without via-IR; `playAt` applies the same rule instead.
contract RelayHarness {
    address[] public markets;
    uint16 public maxItemsPerCall = 25;
    uint64 public msOffset;
    uint64 public lastPublisherMs;
    uint256 public marketCallFailures;
    bytes public lastFailure;

    mapping(uint32 matchId => IWhistleRelay.Mirror) internal _mirror;
    mapping(uint32 matchId => mapping(uint32 seq => uint64)) public maxTickMsForSeq;

    event MarketCallFailed(address indexed market, bytes4 selector, bytes reason);

    function registerMarket(address market) external {
        markets.push(market);
    }

    function setMaxItemsPerCall(uint16 v) external {
        maxItemsPerCall = v;
    }

    function setMsOffset(uint64 v) external {
        msOffset = v;
    }

    function setMirror(uint32 matchId, IWhistleRelay.Mirror calldata m) external {
        _mirror[matchId] = m;
    }

    /// @notice Post the next Play (seq + 1) and dispatch it to every market.
    function play(uint32 matchId, bool open, MatchStatus status, uint8 homeGoals, uint8 awayGoals)
        external
        returns (uint32 seq)
    {
        seq = _mirror[matchId].seq + 1;
        _applyPlay(matchId, seq, open, status, homeGoals, awayGoals, _nextPublisherMs());
    }

    /// @notice Post a heartbeat for one match at the current play number, stamped with the local clock (strictly after
    /// the previous auto-stamped Play or heartbeat).
    function heartbeat(uint32 matchId, uint32[3] calldata fairOdds) external {
        _heartbeat(matchId, _mirror[matchId].seq, _mirror[matchId].open, fairOdds, _nextPublisherMs());
    }

    /// @notice Post a heartbeat for one match with an explicit seq, open flag and publisher time.
    function heartbeatAt(uint32 matchId, uint32 seq, bool open, uint32[3] calldata fairOdds, uint64 publisherMs)
        external
    {
        _heartbeat(matchId, seq, open, fairOdds, publisherMs);
    }

    /// @notice Relay `onPlay` rule: a Play with `seq <= mirror.seq` is ignored, a newer one is mirrored and dispatched.
    function playAt(
        uint32 matchId,
        uint32 seq,
        bool open,
        MatchStatus status,
        uint8 homeGoals,
        uint8 awayGoals,
        uint64 publisherTsMs
    ) external {
        if (seq <= _mirror[matchId].seq) return;
        _applyPlay(matchId, seq, open, status, homeGoals, awayGoals, publisherTsMs);
    }

    function onTick(address, uint64 publisherTsMs, MatchTick[] calldata ticks, uint256, uint256) external {
        for (uint256 i; i < ticks.length; ++i) {
            _mirrorTick(ticks[i].matchId, ticks[i].seq, ticks[i].open, ticks[i].fairOdds, publisherTsMs);
        }
        for (uint256 i; i < ticks.length; ++i) {
            _dispatchProcessQueue(ticks[i].matchId);
        }
    }

    function dispatchProcessQueue(uint32 matchId) external {
        _dispatchProcessQueue(matchId);
    }

    function mirror(uint32 matchId) external view returns (IWhistleRelay.Mirror memory) {
        return _mirror[matchId];
    }

    function isClear(uint32 matchId, uint32 seq, uint64 queuedAtMs, uint64 delayPlusSkewMs)
        external
        view
        returns (bool)
    {
        IWhistleRelay.Mirror storage m = _mirror[matchId];
        return m.seq == seq && m.lastTickPublisherMs > m.lastPlayPublisherMs
            && m.lastTickPublisherMs >= queuedAtMs + delayPlusSkewMs;
    }

    function heartbeatAgeMs(uint32 matchId) external view returns (uint64) {
        uint64 last = _mirror[matchId].lastTickLocalMs;
        if (last == 0) return type(uint64).max;
        return nowMs() - last;
    }

    function nowMs() public view returns (uint64) {
        return uint64(block.timestamp) * 1000 + msOffset;
    }

    /// @dev Publisher time for auto-stamped Plays and heartbeats: the local clock, bumped to stay strictly
    /// increasing like the feed's `publisherTsMs`.
    function _nextPublisherMs() internal returns (uint64 t) {
        t = nowMs();
        if (t <= lastPublisherMs) t = lastPublisherMs + 1;
        lastPublisherMs = t;
    }

    function _applyPlay(
        uint32 matchId,
        uint32 seq,
        bool open,
        MatchStatus status,
        uint8 homeGoals,
        uint8 awayGoals,
        uint64 publisherTsMs
    ) internal {
        IWhistleRelay.Mirror storage m = _mirror[matchId];
        m.seq = seq;
        m.open = open;
        m.status = status;
        m.homeGoals = homeGoals;
        m.awayGoals = awayGoals;
        m.lastPlayLocalMs = nowMs();
        m.lastPlayPublisherMs = publisherTsMs;
        for (uint256 i; i < markets.length; ++i) {
            try IWhistleMarket(markets[i]).onPlay(matchId, seq, open, status, homeGoals, awayGoals, maxItemsPerCall) { }
            catch (bytes memory reason) {
                _recordFailure(markets[i], IWhistleMarket.onPlay.selector, reason);
            }
        }
    }

    function _heartbeat(uint32 matchId, uint32 seq, bool open, uint32[3] calldata fairOdds, uint64 publisherMs)
        internal
    {
        _mirrorTick(matchId, seq, open, fairOdds, publisherMs);
        _dispatchProcessQueue(matchId);
    }

    function _mirrorTick(uint32 matchId, uint32 seq, bool open, uint32[3] calldata fairOdds, uint64 publisherMs)
        internal
    {
        IWhistleRelay.Mirror storage m = _mirror[matchId];
        if (seq < m.seq) return;
        if (seq > m.seq) {
            m.seq = seq;
            m.open = open;
        } else if (publisherMs <= m.lastTickPublisherMs) {
            return;
        }
        m.fairOdds = fairOdds;
        m.lastTickPublisherMs = publisherMs;
        m.lastTickLocalMs = nowMs();
        if (publisherMs > maxTickMsForSeq[matchId][seq]) maxTickMsForSeq[matchId][seq] = publisherMs;
    }

    function _dispatchProcessQueue(uint32 matchId) internal {
        for (uint256 i; i < markets.length; ++i) {
            try IWhistleMarket(markets[i]).processQueue(matchId, maxItemsPerCall) { }
            catch (bytes memory reason) {
                _recordFailure(markets[i], IWhistleMarket.processQueue.selector, reason);
            }
        }
    }

    function _recordFailure(address market, bytes4 selector, bytes memory reason) internal {
        ++marketCallFailures;
        lastFailure = reason;
        emit MarketCallFailed(market, selector, reason);
    }
}
