# Things we ran into on Omni

Notes from building Whistle on Reactive Omni (Lasna testnet) with Base Sepolia and Unichain Sepolia, December 2026.
Each item says what we checked, how, and what we found. Items still open are marked open.

## Checks before writing contracts

| ID | What | How we checked | Result |
|---|---|---|---|
| V-01 | `reactive-lib-omni` layout and compiler | Added as a submodule at commit `3ade0dc`, read `src/` | Sources are `src/base/{AbstractReactive,AbstractCallback,AbstractPayer}.sol` and `src/interfaces/*`, pragma `^0.8.29`. No remappings file ships, so we map `@reactive/=lib/reactive-lib-omni/`. Compiled with solc 0.8.30. |
| V-02 | Callback base contract | Read `AbstractCallback.sol` | `constructor(IPayable callbackProxy_, address callbackSender_)`, modifiers `onlyServiceProvider` and `onlyCallbackSender(address)`. The sender check reverts `CallbackNotAuthorized`. |
| V-06 | Explorer for Omni Lasna | Requested both hosts | `https://lasna.reactscan.net/` serves Reactscan. `lasna-omni.reactscan.net` does not resolve. |
| V-10 | BaseTime on Base Sepolia | `cast call 0x4200000000000000000000000000000000000030 "timestampMillisPart()(uint16)"` | Returns values in {0, 200, 400, 600, 800}. `BaseClock` uses it. |
| V-11 | Millisecond block time on Base Sepolia RPC | `eth_getBlockByNumber latest` on `https://sepolia.base.org` | Blocks carry `timestampMs` next to `timestamp`. |
| V-13 | Circle USDC addresses | `symbol()` and `decimals()` on both chains | Base Sepolia `0x036CbD53842c5426634e7929541eC2318f3dCF7e` and Unichain Sepolia `0x31d0220469e10c4E71834a79b1f276d740d3768F` are both `USDC` with 6 decimals. |
| V-31 | USDC permit | `DOMAIN_SEPARATOR()` on Base Sepolia USDC | Present, so `placeBetWithPermit` is offered. |
| | Lasna basics | `cast chain-id`, `cast gas-price` | Chain id 5318007, gas price 112 gwei on 5 Dec 2026. |
| | Callback proxies and system contract | `cast codesize` | Proxies on Base Sepolia (`0x476F…3585`) and Unichain Sepolia (`0x775c…66C1`) and the Lasna system contract (`0x8888…8888`) all have code. |

## Things we ran into while building

### A 13-argument callback needs via-IR, and that changes coverage

The relay's `onPlay` callback takes 13 arguments: the RVM address the proxy injects, the Play's eight non-indexed fields, the match id and play number from the topics, and the origin transaction hash and block. Its ABI decoder doesn't fit the legacy pipeline's stack ("stack too deep"). We didn't want via-IR for every contract, so `contracts/foundry.toml` turns it on for `src/relay/WhistleRelay.sol` alone:

```toml
additional_compiler_profiles = [{ name = "via-ir", via_ir = true }]
compilation_restrictions = [{ paths = "src/relay/WhistleRelay.sol", via_ir = true }]
```

The side effect: plain `forge coverage` reports meaningless numbers for a project compiled this way, so CI runs `forge coverage --ir-minimum`.

### Solidity `try/catch` doesn't protect a callback from a bad market

`try` only catches a revert from a call that actually happened and returned something decodable. A call to an address with no code, or a call whose return data doesn't decode to the declared types, reverts in the caller, outside the `catch`. Inside a Reactive callback that would revert the whole callback and every other market with it. `WhistleRelay._callMarket` uses a low-level `call` instead, with a fixed gas cap (`marketCallGas`, 300,000 by default), no decoding of return data, and at most 256 bytes of revert data copied into `MarketCallFailed`. It also checks there is enough gas left before calling, and skips the call with `InsufficientCallbackGas` rather than letting the 63/64 rule starve it.

### What the callback proxy does

Read from the Reactive system contracts source: the callback proxy passes the payload through to the target unchanged, and if the target reverts it emits `CallbackFailure(target, payload)` on the destination chain. Before delivering it can revert with `InDebt`, `NotAContract` or `InsufficientGas`, so a relay in debt or a wrong recipient address never reaches our code. The recorder watches for `CallbackFailure` and records it as a miss.

### Reserves, debt and `depositTo`

`depositTo(address)` on the Lasna system contract and on each callback proxy pays the target's debt first and adds the rest to its reserves. A contract that is in debt has `pay(debt)` called on it to settle. `pnpm ops topup` and `contracts/script/Fund.s.sol` use `depositTo`; `pnpm ops status` reads `debt(address)` and `reserves(address)`.

### `getCallbacks`

`getCallbacks(uint256)` on the system contract returns `(block_number, rvm_id, callback_ix, dest_chain_id, dest_txhash, err)[]`. It links a reactive transaction to the destination transactions it caused, which is useful when an explorer doesn't show the callback.

### Gas

| What | Gas |
|---|---|
| `react()` for a heartbeat with 1 match, 2 relays | ~42,000 |
| `react()` for a heartbeat with 8 matches (the feed's maximum), 2 relays | ~76,000 |
| Simulated `WhistleReactive` deploy on Lasna, with the real `subscribe` calls | ~2,240,000 |

Both `react()` figures are far under the 900,000 gas limit for a reactive transaction (V-09). Callbacks request 1,500,000 gas by default (`setGasLimits` on the reactive contract), above Reactive's 100,000 minimum.

## Open until the live loop runs

These depend on real traffic on Lasna, Base Sepolia and Unichain Sepolia. Each one gets its result here and in `docs/EVIDENCE.md` once measured.

| ID | Question | Check |
|---|---|---|
| V-03 | Largest callback gas limit the proxies deliver, and their `_extraGas` and `_maxChargeGas` on 84532 and 1301 | Read the getters on both proxies with `cast call`; confirm a heartbeat callback with the 1,500,000 default is delivered. If not, lower `setGasLimits` and `setMaxItemsPerCall` to what is delivered |
| V-04 | Lasna gas price and the real fee per `react()` | `cast gas-price --rpc-url $LASNA_RPC`; compare the reactive contract's reserves before and after 100 heartbeats (`pnpm ops status`) |
| V-07 | How many Unichain Sepolia confirmations Reactive waits for before reacting | The feed to reactive hop distribution on the Proof page (feed block time to Lasna block time) |
| V-08 | Whether reacts for one reactive contract run in origin log order | Post numbered Plays in quick succession and compare the order of `Forwarded` events. Safety doesn't depend on it: the relay ignores older play numbers |
| V-18 | Clock skew between Base Sepolia and Unichain Sepolia block times | Compare block `timestampMs` on Base Sepolia and block timestamps on Unichain Sepolia against an NTP-synced clock; set `skewMs` to the p99 rounded up to 100 ms, at least 300 |
| V-20 | The Lasna faucet on Base Sepolia accepts `request(address)` with value at 1 ETH to 100 lREACT | Send 0.05 ETH and check the lREACT balance on Lasna |
| V-22 | One `react()` can request two callbacks to different chains | A feed Play produces `PlayMirrored` on both relays from one reactive transaction (two `Forwarded` events with the same `originTxHash`) |
| V-23 | A payload with a dynamic `MatchTick[]` arrives intact, with the RVM id in the first argument | `TickMirrored` with the right count and matching fair odds in the relay mirror; callbacks pass `onlyCallbackSender(rvm)` instead of reverting `CallbackNotAuthorized` |
