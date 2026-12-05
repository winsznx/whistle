// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IClock } from "../../src/interfaces/IClock.sol";
import { IWhistleMarket } from "../../src/interfaces/IWhistleMarket.sol";
import { MatchStatus } from "../../src/libraries/WhistleTypes.sol";

contract MockClock is IClock {
    uint64 public now_;

    function set(uint64 v) external {
        now_ = v;
    }

    function nowMs() external view returns (uint64) {
        return now_;
    }
}

/// @notice Market double for relay tests. Records calls and can be switched into hostile behaviours.
contract MockMarket is IWhistleMarket {
    enum Mode {
        OK,
        REVERT,
        BURN_GAS,
        RETURN_BOMB,
        MALFORMED_RETURN
    }

    error Boom(uint32 matchId);

    address public relay;
    Mode public mode;
    uint256 public onPlayCalls;
    uint256 public processCalls;
    uint32 public lastMatchId;
    uint32 public lastSeq;
    uint16 public lastMaxItems;

    constructor(address relay_) {
        relay = relay_;
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function onPlay(uint32 matchId, uint32 seq, bool, MatchStatus, uint8, uint8, uint16 maxItems) external {
        _misbehave(matchId);
        ++onPlayCalls;
        lastMatchId = matchId;
        lastSeq = seq;
        lastMaxItems = maxItems;
    }

    function processQueue(uint32 matchId, uint16 maxItems) external returns (uint16, uint16) {
        _misbehave(matchId);
        ++processCalls;
        lastMatchId = matchId;
        lastMaxItems = maxItems;
        if (mode == Mode.MALFORMED_RETURN) {
            assembly ("memory-safe") {
                mstore(0, 0xff)
                return(31, 1)
            }
        }
        return (0, 0);
    }

    function _misbehave(uint32 matchId) private view {
        Mode m = mode;
        if (m == Mode.REVERT) revert Boom(matchId);
        if (m == Mode.BURN_GAS) {
            while (true) { }
        }
        if (m == Mode.RETURN_BOMB) {
            assembly ("memory-safe") {
                revert(0, 10000)
            }
        }
    }
}
