# Add bet delay and bet stop to your market

A Whistle relay already runs on Base Sepolia and on Unichain Sepolia. It mirrors the score feed through Reactive Network and calls every market registered with it: on every Play, and on every heartbeat for every live match. Your market implements one interface, registers with the relay on its chain, and from then on it learns about goals and gets a safe moment to match each queued bet, with no keeper and no server of your own.

There are two ways in:

1. Deploy your own `WhistleBook` and house vault against the relay with one script. Nothing to write.
2. Write your own market on top of `WhistleMarketBase`, or implement `IWhistleMarket` from scratch.

Either way the relay owner (the Whistle team on testnet) sends one `registerMarket` transaction.

## The interface

[`contracts/src/interfaces/IWhistleMarket.sol`](../contracts/src/interfaces/IWhistleMarket.sol):

```solidity
interface IWhistleMarket {
    /// @notice Called by the relay on every newer Play. Must not revert for valid input.
    function onPlay(
        uint32 matchId,
        uint32 seq,
        bool open,
        MatchStatus status,
        uint8 homeGoals,
        uint8 awayGoals,
        uint16 maxItems
    ) external;

    /// @notice Permissionless. Matches or voids due items under the safety rule.
    function processQueue(uint32 matchId, uint16 maxItems) external returns (uint16 processed, uint16 remaining);

    function relay() external view returns (address);
}
```

What the relay does with it ([`WhistleRelay.sol`](../contracts/src/relay/WhistleRelay.sol)):

- On a Play with a higher play number than its mirror, it writes the mirror and calls `onPlay` on every market.
- On a heartbeat, it updates the mirror for each match in it, then calls `processQueue(matchId, maxItemsPerCall)` on every market for every match. `maxItemsPerCall` is 25 by default.
- Each call gets at most `marketCallGas` (300,000 by default). A revert, an out-of-gas or malformed return data is caught: the relay emits `MarketCallFailed(market, selector, reason)` and moves on to the next market. If less than about 335,000 gas is left for a call, the relay skips it and emits the same event with `InsufficientCallbackGas`. Skipped work is not lost: the next heartbeat calls you again, and anyone can call `processQueue` directly.

So your `processQueue` should be cheap when the queue is empty or the match is not yours, and should stop early with its progress saved when gas runs low.

## The relay reads you need

[`contracts/src/interfaces/IWhistleRelay.sol`](../contracts/src/interfaces/IWhistleRelay.sol):

| Call | Use it for |
|---|---|
| `mirror(matchId)` | `seq` (play number), `open`, `status`, goals, `fairOdds[3]` (decimal odds x 10,000), and the last heartbeat and Play times |
| `isClear(matchId, seq, queuedAtMs, delayPlusSkewMs)` | The safety rule. True only if the mirror still holds `seq`, its last heartbeat is newer than its last Play, and that heartbeat's publisher time is at least `queuedAtMs + delayPlusSkewMs` |
| `heartbeatAgeMs(matchId)` | How stale the price is. `type(uint64).max` if no heartbeat was ever mirrored for the match |
| `nowMs()` | Destination chain time in ms from the relay's clock. On Base Sepolia it includes the 200 ms sub-second part from BaseTime. Use it, never block numbers |

## Using `relay.isClear`

At queue time, store the play number and your own timing on the item. At processing time, match only on `isClear`:

```solidity
// queue
IWhistleRelay.Mirror memory m = relay.mirror(matchId);
require(m.seq != 0 && m.open, "market closed");
require(relay.heartbeatAgeMs(matchId) <= maxPriceAgeMs, "price stale");
item.seq = m.seq;
item.queuedAtMs = relay.nowMs();
item.delayPlusSkewMs = betDelayMs + skewMs;   // snapshot, so later parameter changes don't touch it
item.maxWaitMs = maxWaitMs;

// processQueue, for the item at the head of the queue
uint32 mirrorSeq = relay.mirror(matchId).seq;
if (mirrorSeq > item.seq) {
    _void(item, VoidReason.PLAY_CHANGED);
} else if (relay.nowMs() > item.queuedAtMs + item.delayPlusSkewMs + item.maxWaitMs) {
    _void(item, VoidReason.TIMEOUT);
} else if (relay.isClear(matchId, item.seq, item.queuedAtMs, item.delayPlusSkewMs)) {
    _match(item);
} else {
    // not due yet: stop here, the next heartbeat calls processQueue again
}
```

Whistle's own defaults are `betDelayMs = 3000`, `skewMs = 500`, `maxWaitMs = 15000`, `maxPriceAgeMs = 4000`. Your delay protects you against feed lag, not against Reactive: a snipe can only match if the feed posts the event more than `betDelayMs + skewMs` after it happened. Reactive latency only changes how long honest bettors wait.

## Building on `WhistleMarketBase`

[`contracts/src/markets/WhistleMarketBase.sol`](../contracts/src/markets/WhistleMarketBase.sol) is the abstract base under `WhistleBook` and `WhistleExchange`. It inherits `IWhistleMarket`, `ReentrancyGuard`, `Ownable2Step` and `Pausable`, and gives you:

| Member | What it does |
|---|---|
| `constructor(IWhistleRelay relay_, IERC20 usdc_, bool delayEnabled_)` | Immutable `RELAY`, `USDC`, `DELAY_ENABLED`. Sets the default timing above |
| `onlyRelay` | Modifier for your `onPlay` |
| `betDelayMs`, `skewMs`, `maxWaitMs`, `maxPriceAgeMs`, `_setTiming(...)` | Timing parameters with bounds: delay 500 to 15,000 ms, allowance up to 5,000 ms, wait 5,000 to 120,000 ms, price age 1,000 to 30,000 ms |
| `_requireOpenAndFresh(matchId)` | Reverts `MarketClosed`, `PriceStale` or `PriceNotUpdated` unless the match is open and its heartbeat is fresh and newer than the last Play. Returns the mirror |
| `_isClear(...)`, `_isTimedOut(...)`, `_mirrorSeq(matchId)`, `_nowMs()` | The rule and the clock, through the relay |
| `_hasGasForItem()` | False once less than 160,000 gas is left, so a capped relay call ends with its progress saved |
| `_applyStatus(...)`, `_syncStatusFromMirror(matchId)`, `resolved`, `result`, `abandoned` | Fixes the result once on FINISHED (from the mirrored score) or marks ABANDONED |
| `_pay(to, amount)`, `owed`, `withdrawOwed()` | Transfers that fall back to a pull balance if the token refuses, so one blacklisted address can't block a queue |
| `pause()`, `unpause()` | Stop new bets; queued items keep processing and settling |
| `MAX_QUEUE` | 500 items per match queue |

You write `onPlay` (apply the status, void what the Play makes stale), `processQueue` (the loop above), your placement function and settlement. [`WhistleBook.sol`](../contracts/src/markets/WhistleBook.sol) is a complete example in under 500 lines.

## Option 1: deploy your own book and vault

[`contracts/script/DeployVenueMarket.s.sol`](../contracts/script/DeployVenueMarket.s.sol) deploys a `LiquidityVault` and a `WhistleBook` (bet delay on) against the relay recorded in `deployments/testnet.json` for the chain you point it at, binds the vault to the book, checks the wiring, and prints the registration command. Your broadcaster owns both contracts.

```bash
cd contracts
VENUE_NAME="Acme House USDC" VENUE_SYMBOL=acUSDC \
  forge script script/DeployVenueMarket.s.sol \
  --rpc-url base_sepolia --broadcast --private-key $VENUE_PRIVATE_KEY
```

| Env var | Required | Meaning |
|---|---|---|
| `VENUE_NAME` | yes | Share token name of your house vault |
| `VENUE_SYMBOL` | yes | Share token symbol |
| `VENUE_RELAY` | no | Relay address. Defaults to the relay recorded for this chain |
| `VENUE_USDC` | no | Settlement token. Defaults to the Circle testnet USDC recorded for this chain |

Use `--rpc-url unichain_sepolia` for Unichain Sepolia. Then seed your vault (ERC-4626 `deposit`) so the book can cover liability, and tune it with `setParams(marginBps, minStake, maxStake, maxExposure, betDelayMs, skewMs, maxWaitMs, maxPriceAgeMs)`.

## Register with the relay

The relay calls only registered markets. Registration is owner-only and checks that your market's `relay()` returns that relay (`MarketRelayMismatch` otherwise). A relay holds at most 8 markets; Whistle uses 3 on each chain. The script prints the exact command for the relay owner:

```bash
cast send <relay> "registerMarket(address)" <your market> --rpc-url <rpc> --private-key <relay owner key>
```

Check it took effect:

```bash
cast call <relay> "isMarket(address)(bool)" <your market> --rpc-url <rpc>
```

From the next Play or heartbeat on, your market is called. Each registered market adds one call per match to every heartbeat callback.

## Try it locally first

`pnpm local:up` deploys everything on three Anvil chains into `deployments/local.json` and runs a harness that delivers callbacks the way the proxy does. Point the script at that file:

```bash
cd contracts
DEPLOYMENTS_FILE=../deployments/local.json VENUE_NAME="Acme House USDC" VENUE_SYMBOL=acUSDC \
  forge script script/DeployVenueMarket.s.sol --rpc-url http://127.0.0.1:8547 --broadcast --private-key <anvil key>
```

The local deployer key is in the env file `local:up` prints, and it owns the local relays, so it can send `registerMarket` too.

## Addresses

<!-- evidence:contracts -->
| Chain | Contract | Address |
|---|---|---|
| Unichain Sepolia | WhistleFeed | [`0x19502Bc1499375bFaEBDE4eb585b02173E71882B`](https://sepolia.uniscan.xyz/address/0x19502Bc1499375bFaEBDE4eb585b02173E71882B) |
| Reactive Lasna | WhistleReactive | [`0x19502Bc1499375bFaEBDE4eb585b02173E71882B`](https://lasna.reactscan.net/address/0x19502Bc1499375bFaEBDE4eb585b02173E71882B) |
| Base Sepolia | WhistleRelay | [`0xa3d43AF4fECC6ef95fE2871a8C7a0e4e873108CC`](https://sepolia.basescan.org/address/0xa3d43AF4fECC6ef95fE2871a8C7a0e4e873108CC) |
| Base Sepolia | BaseClock | [`0x19502Bc1499375bFaEBDE4eb585b02173E71882B`](https://sepolia.basescan.org/address/0x19502Bc1499375bFaEBDE4eb585b02173E71882B) |
| Base Sepolia | WhistleBook | [`0x222cd4F43a07A9D2B233172516827a9c5A084554`](https://sepolia.basescan.org/address/0x222cd4F43a07A9D2B233172516827a9c5A084554) |
| Base Sepolia | LiquidityVault (house) | [`0x3A3B32e612e29A5dca2252166b6344C51229cCb3`](https://sepolia.basescan.org/address/0x3A3B32e612e29A5dca2252166b6344C51229cCb3) |
| Base Sepolia | WhistleExchange | [`0xDFa20aeE3fb6724b8D8E122a8ad69083220322e5`](https://sepolia.basescan.org/address/0xDFa20aeE3fb6724b8D8E122a8ad69083220322e5) |
| Base Sepolia | Control book, no bet delay | [`0xf3c80A94a252b9CEeD2553004F87e029492F3fd9`](https://sepolia.basescan.org/address/0xf3c80A94a252b9CEeD2553004F87e029492F3fd9) |
| Base Sepolia | Control vault | [`0xA147e18b3f2c5cC294924e128acF6b137e73E1B3`](https://sepolia.basescan.org/address/0xA147e18b3f2c5cC294924e128acF6b137e73E1B3) |
| Unichain Sepolia | WhistleRelay | [`0x3A3B32e612e29A5dca2252166b6344C51229cCb3`](https://sepolia.uniscan.xyz/address/0x3A3B32e612e29A5dca2252166b6344C51229cCb3) |
| Unichain Sepolia | BlockClock | [`0xa3d43AF4fECC6ef95fE2871a8C7a0e4e873108CC`](https://sepolia.uniscan.xyz/address/0xa3d43AF4fECC6ef95fE2871a8C7a0e4e873108CC) |
| Unichain Sepolia | WhistleBook | [`0x6ceCe1f7cf2Cc920a87F5b99fe02F85EC2733f05`](https://sepolia.uniscan.xyz/address/0x6ceCe1f7cf2Cc920a87F5b99fe02F85EC2733f05) |
| Unichain Sepolia | LiquidityVault (house) | [`0x222cd4F43a07A9D2B233172516827a9c5A084554`](https://sepolia.uniscan.xyz/address/0x222cd4F43a07A9D2B233172516827a9c5A084554) |
| Unichain Sepolia | WhistleExchange | [`0xe79235e20ACa6b5045d01655Db903Cb8486aac11`](https://sepolia.uniscan.xyz/address/0xe79235e20ACa6b5045d01655Db903Cb8486aac11) |
| Unichain Sepolia | Control book, no bet delay | [`0x221e3F6F8f4D2d6bDfc663FdB686B707135Cf3aa`](https://sepolia.uniscan.xyz/address/0x221e3F6F8f4D2d6bDfc663FdB686B707135Cf3aa) |
| Unichain Sepolia | Control vault | [`0xf3c80A94a252b9CEeD2553004F87e029492F3fd9`](https://sepolia.uniscan.xyz/address/0xf3c80A94a252b9CEeD2553004F87e029492F3fd9) |
| Reactive Lasna | Reactive system contract | [`0x8888888888888888888888888888888888888888`](https://lasna.reactscan.net/address/0x8888888888888888888888888888888888888888) |
| Base Sepolia | Reactive callback proxy | [`0x476F44b11F5C942c58f4c8E3d0300E5710743585`](https://sepolia.basescan.org/address/0x476F44b11F5C942c58f4c8E3d0300E5710743585) |
| Unichain Sepolia | Reactive callback proxy | [`0x775c9B990ADe401060B78D0e98684eEf8d2466C1`](https://sepolia.uniscan.xyz/address/0x775c9B990ADe401060B78D0e98684eEf8d2466C1) |
| Base Sepolia | Circle testnet USDC | [`0x036CbD53842c5426634e7929541eC2318f3dCF7e`](https://sepolia.basescan.org/address/0x036CbD53842c5426634e7929541eC2318f3dCF7e) |
| Unichain Sepolia | Circle testnet USDC | [`0x31d0220469e10c4E71834a79b1f276d740d3768F`](https://sepolia.uniscan.xyz/address/0x31d0220469e10c4E71834a79b1f276d740d3768F) |
<!-- /evidence:contracts -->
