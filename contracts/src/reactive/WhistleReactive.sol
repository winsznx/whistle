// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable, Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

import { WhistleFeed } from "../feed/WhistleFeed.sol";
import { IWhistleRelay } from "../interfaces/IWhistleRelay.sol";
import { MatchTick } from "../libraries/WhistleTypes.sol";

/// @title WhistleReactive
/// @notice Reactive contract on Lasna. Subscribes to the feed's `Play` and `Tick` events and forwards each one to every
///         registered relay as a callback.
/// @dev Holds no per-match state: the feed is authoritative and relays enforce monotonicity. `react()` never reverts to
///      filter logs, because reverted reactive transactions are billed in full.
contract WhistleReactive is AbstractReactive, Ownable2Step {
    uint8 public constant MAX_RELAYS = 4;
    uint64 public constant MIN_GAS_LIMIT = 100_000;
    uint64 public constant MAX_GAS_LIMIT = 10_000_000;
    uint64 public constant DEFAULT_GAS_LIMIT = 1_500_000;
    /// @dev ABI size of the Play's non-indexed fields: kind, team, homeGoals, awayGoals, minute, open, status,
    ///      publisherTsMs, sourceRef.
    uint256 private constant PLAY_DATA_BYTES = 9 * 32;
    /// @dev The same fields without the trailing `sourceRef`.
    uint256 private constant PLAY_FORWARDED_BYTES = 8 * 32;
    /// @dev Smallest ABI encoding of `(uint64, MatchTick[])`: head word, offset word, length word.
    uint256 private constant TICK_DATA_MIN_BYTES = 3 * 32;
    /// @dev ABI size of one `MatchTick`: matchId, seq, open and three odds words.
    uint256 private constant MATCH_TICK_BYTES = 6 * 32;

    uint256 public immutable FEED_CHAIN_ID;
    address public immutable FEED;
    uint256 public immutable PLAY_TOPIC0;
    uint256 public immutable TICK_TOPIC0;

    uint64 public playGasLimit;
    uint64 public tickGasLimit;
    uint256[] public relayChainIds;
    mapping(uint256 chainId => address relay) public relayOf;

    event RelaySet(uint256 indexed chainId, address relay);
    event RelayRemoved(uint256 indexed chainId);
    event GasLimitsSet(uint64 playGasLimit, uint64 tickGasLimit);
    event Forwarded(
        uint256 indexed destChainId,
        uint256 indexed originTxHash,
        bytes4 selector,
        uint32 matchId,
        uint32 seq,
        uint256 originBlock
    );
    event Ignored(uint256 chainId, address origin, uint256 topic0);

    error ZeroAddress();
    error ZeroChainId();
    error TooManyRelays();
    error UnknownRelay(uint256 chainId);
    error GasLimitOutOfRange(uint64 gasLimit);

    /// @param feedChainId_ Chain id of the feed (1301, Unichain Sepolia).
    /// @param feed_ WhistleFeed address on that chain.
    constructor(uint256 feedChainId_, address feed_) payable Ownable(msg.sender) {
        if (feed_ == address(0)) revert ZeroAddress();
        if (feedChainId_ == 0) revert ZeroChainId();

        FEED_CHAIN_ID = feedChainId_;
        FEED = feed_;
        PLAY_TOPIC0 = uint256(WhistleFeed.Play.selector);
        TICK_TOPIC0 = uint256(WhistleFeed.Tick.selector);
        playGasLimit = DEFAULT_GAS_LIMIT;
        tickGasLimit = DEFAULT_GAS_LIMIT;

        SYSTEM.subscribe(feedChainId_, feed_, PLAY_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(feedChainId_, feed_, TICK_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    /// @notice Entry point called by the system contract for every subscribed log.
    /// @dev Foreign or malformed logs emit `Ignored` and return; nothing here reverts to filter.
    /// @param log_ The intercepted log record.
    function react(LogRecord calldata log_) external onlySystem {
        if (log_.chainId != FEED_CHAIN_ID || log_.contractAddress != FEED) {
            emit Ignored(log_.chainId, log_.contractAddress, log_.topic0);
            return;
        }

        if (log_.topic0 == PLAY_TOPIC0 && log_.data.length == PLAY_DATA_BYTES) {
            _forwardPlay(log_);
        } else if (log_.topic0 == TICK_TOPIC0 && _isTickShaped(log_.data)) {
            _forwardTick(log_);
        } else {
            emit Ignored(log_.chainId, log_.contractAddress, log_.topic0);
        }
    }

    /// @notice Registers or replaces the relay for a destination chain.
    /// @param chainId Destination chain id.
    /// @param relay WhistleRelay address on that chain.
    function setRelay(uint256 chainId, address relay) external onlyOwner {
        if (chainId == 0) revert ZeroChainId();
        if (relay == address(0)) revert ZeroAddress();
        if (relayOf[chainId] == address(0)) {
            if (relayChainIds.length >= MAX_RELAYS) revert TooManyRelays();
            relayChainIds.push(chainId);
        }
        relayOf[chainId] = relay;
        emit RelaySet(chainId, relay);
    }

    /// @notice Stops forwarding to a destination chain.
    /// @param chainId Destination chain id with a registered relay.
    function removeRelay(uint256 chainId) external onlyOwner {
        if (relayOf[chainId] == address(0)) revert UnknownRelay(chainId);
        delete relayOf[chainId];

        uint256 last = relayChainIds.length - 1;
        for (uint256 i; i <= last; ++i) {
            if (relayChainIds[i] == chainId) {
                relayChainIds[i] = relayChainIds[last];
                relayChainIds.pop();
                break;
            }
        }
        emit RelayRemoved(chainId);
    }

    /// @notice Sets the destination gas limit requested for each callback.
    /// @param play Gas limit for `onPlay` callbacks, within [`MIN_GAS_LIMIT`, `MAX_GAS_LIMIT`].
    /// @param tick Gas limit for `onTick` callbacks, within [`MIN_GAS_LIMIT`, `MAX_GAS_LIMIT`].
    function setGasLimits(uint64 play, uint64 tick) external onlyOwner {
        if (play < MIN_GAS_LIMIT || play > MAX_GAS_LIMIT) revert GasLimitOutOfRange(play);
        if (tick < MIN_GAS_LIMIT || tick > MAX_GAS_LIMIT) revert GasLimitOutOfRange(tick);
        playGasLimit = play;
        tickGasLimit = tick;
        emit GasLimitsSet(play, tick);
    }

    /// @notice Destination chains with a registered relay, in forwarding order.
    /// @return Chain ids.
    function relayChains() external view returns (uint256[] memory) {
        return relayChainIds;
    }

    /// @dev Structural check of `abi.encode(uint64, MatchTick[])` so a malformed log is ignored instead of reverting.
    function _isTickShaped(bytes calldata data) private pure returns (bool) {
        if (data.length < TICK_DATA_MIN_BYTES) return false;
        uint256 offset = uint256(bytes32(data[32:64]));
        uint256 count = uint256(bytes32(data[64:96]));
        uint256 body = data.length - TICK_DATA_MIN_BYTES;
        return offset == 0x40 && body % MATCH_TICK_BYTES == 0 && count == body / MATCH_TICK_BYTES;
    }

    /// @dev The relay's `onPlay` takes the Play's non-indexed fields in emission order, minus `sourceRef`, so they are
    ///      copied verbatim from the log between the topic fields and the origin fields.
    function _forwardPlay(LogRecord calldata log_) private {
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 matchId = uint32(log_.topic1);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 seq = uint32(log_.topic2);

        bytes memory payload = bytes.concat(
            IWhistleRelay.onPlay.selector,
            abi.encode(address(0), matchId, seq),
            log_.data[:PLAY_FORWARDED_BYTES],
            abi.encode(log_.txHash, log_.blockNumber)
        );
        _fanOut(payload, playGasLimit, IWhistleRelay.onPlay.selector, matchId, seq, log_);
    }

    function _forwardTick(LogRecord calldata log_) private {
        (uint64 publisherTsMs, MatchTick[] memory ticks) = abi.decode(log_.data, (uint64, MatchTick[]));

        bytes memory payload =
            abi.encodeCall(IWhistleRelay.onTick, (address(0), publisherTsMs, ticks, log_.txHash, log_.blockNumber));
        (uint32 firstMatchId, uint32 firstSeq) = ticks.length == 0 ? (0, 0) : (ticks[0].matchId, ticks[0].seq);
        _fanOut(payload, tickGasLimit, IWhistleRelay.onTick.selector, firstMatchId, firstSeq, log_);
    }

    function _fanOut(
        bytes memory payload,
        uint64 gasLimit,
        bytes4 selector,
        uint32 matchId,
        uint32 seq,
        LogRecord calldata log_
    ) private {
        uint256 count = relayChainIds.length;
        for (uint256 i; i < count; ++i) {
            uint256 chainId = relayChainIds[i];
            SYSTEM.requestCallbackV_1_0(
                ISystemContract.CallbackConfiguration_V_1_0({
                    chainId: chainId, recipient: relayOf[chainId], gasLimit: gasLimit, payload: payload
                })
            );
            emit Forwarded(chainId, log_.txHash, selector, matchId, seq, log_.blockNumber);
        }
    }
}
