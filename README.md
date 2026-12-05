# Whistle

**Bet delay and bet stop for on-chain in-play markets, on every chain, with no bot.**

[![ci](https://github.com/winsznx/whistle/actions/workflows/ci.yml/badge.svg)](https://github.com/winsznx/whistle/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE) ![Solidity 0.8.30](https://img.shields.io/badge/solidity-0.8.30-black.svg) ![Reactive Lasna · Base Sepolia · Unichain Sepolia](https://img.shields.io/badge/testnet-Lasna%20%C2%B7%20Base%20Sepolia%20%C2%B7%20Unichain%20Sepolia-black.svg)

When a goal goes in, whoever sees it first can bet at the old price. Live sportsbooks stop this with a short bet delay and an automatic bet stop. On-chain markets have had no shared way to do it. Whistle gives them one.

A score feed on Unichain Sepolia posts every change in play and a heartbeat every second. A reactive contract on Reactive Network forwards both to markets on Base Sepolia and Unichain Sepolia. Your bet waits out a short bet delay and is matched only if a heartbeat proves play didn't change. If it did, your bet is voided and your stake comes back. If the heartbeats stop, nothing is matched. Whistle fails closed.

<!-- evidence:live-links -->
Live app: [whistle-ruby-one.vercel.app](https://whistle-ruby-one.vercel.app) · Video (3 min): [YouTube](https://youtu.be/9UuhV8SQ8ok) · Every transaction: [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md)
<!-- /evidence:live-links -->

<!-- evidence:latency -->
N = 84 Plays and 3,307 heartbeats forwarded. Testnet, 2026-12-05 19:00:19 UTC to 2026-12-05 23:08:15 UTC, contracts at `c7f2f0e88976`. Bet delay W = 3,000 ms, clock allowance S = 500 ms, modelled feed lag L = 1,500 ms, heartbeat every 1,000 ms.

| From the feed to the market (block time to block time, ms) | Event | N | p50 | p95 | p99 | max | missing |
|---|---|---|---|---|---|---|---|
| Unichain feed → Base Sepolia market | Play | 84 | 1,400 | 1,800 | 2,000 | 2,000 | 0 |
| Unichain feed → Base Sepolia market | Heartbeat | 3,307 | 1,400 | 2,000 | 2,200 | 6,600 | 0 |
| Unichain feed → Unichain Sepolia market | Play | 84 | 2,000 | 3,000 | 4,000 | 4,000 | 0 |
| Unichain feed → Unichain Sepolia market | Heartbeat | 3,307 | 2,000 | 3,000 | 3,000 | 7,000 | 0 |
<!-- /evidence:latency -->

<!-- evidence:snipes -->
N = 86 snipe attempts, settled bets only in PnL (USDC).

| Courtside bot, same matches | snipes | voided | matched | pending | bot PnL | house or maker PnL |
|---|---|---|---|---|---|---|
| Whistle book (Base Sepolia) | 19 | 14 | 0 | 0 | 0.00 | 0.00 |
| Whistle book (Unichain Sepolia) | 19 | 14 | 0 | 0 | 0.00 | 0.00 |
| Whistle exchange (Base Sepolia) | 10 | 9 | 0 | 0 | 0.00 | 0.00 |
| Control book, no bet delay (Base Sepolia) | 19 | 2 | 11 | 0 | +19.55 | -19.55 |
| Control book, no bet delay (Unichain Sepolia) | 19 | 2 | 12 | 0 | +19.55 | -19.55 |
<!-- /evidence:snipes -->

Judging alone, with no wallet? [JUDGES.md](JUDGES.md) walks the whole loop on the live site in two minutes.

## Who it's for

- House LPs in fixed-odds books: earn the margin without being courtsided on a goal.
- Exchange makers: keep offers up in-play and let them lapse on the next Play instead of racing to cancel.
- Bettors: bet in-play at a current price and get a clear Matched or Voided, with the reason.
- Venue integrators: add bet delay and bet stop to your own market with one interface and no keeper.

## The problem

1. Polymarket holds marketable orders on some sports markets for a 1-second matching delay before they can match ([order lifecycle](https://docs.polymarket.com/concepts/order-lifecycle)).
2. Crypto.com puts a three-second delay on every sports wager from regular users ([report](https://www.mexc.com/news/243368)). Betfair's in-play markets usually carry a 1 to 12 second bet delay ([write-up](https://techyorker.com/the-engineering-behind-live-in-play-odds/)).
3. The UK Gambling Commission describes courtsiding: a spectator bets on real-time information before the operator receives it ([UKGC](https://www.gamblingcommission.gov.uk/licensees-and-businesses/print/in-play-or-in-running-betting)). Books that suspend too slowly get picked off ([analysis](https://tech-insider.org/why-live-football-odds-freeze/)).
4. On-chain stale windows cost real money: Bitquery found $23.1M won on Polymarket short crypto markets in the gap between close and the chain being told, median gap 26 s ([investigation](https://bitquery.io/investigations/polymarket-oracle-race)).
5. Those delays live inside one company's matching engine. An on-chain venue can't borrow them, and a score posted on one chain doesn't reach a market on another without a relayer and its private key.

## How it works

The safety rule: a queued bet placed at destination time `q` under play number `s` is matched only if the relay holds a heartbeat with play number `s` whose source time `T ≥ q + W + S`, where `W` is the bet delay (3,000 ms by default) and `S` the clock allowance (500 ms). Every Play increments `s`, and every later heartbeat carries the new `s`, so a bet placed before a Play that the feed posts within `W + S` of the bet can never be matched. A snipe can only win if the feed lag `L` is larger than `W + S`, and the evidence reports every snipe that did.

```mermaid
flowchart LR
  subgraph OFF[Off-chain · Whistle VPS]
    SB[(StatsBomb events<br/>football-data.co.uk odds)]
    PUB[Publisher<br/>replays · guided run · odds model]
    REC[Recorder]
    DB[(SQLite)]
    API[API + SSE]
    BOTS[Bots: honest · courtside · maker · guided]
  end
  subgraph UNI[Unichain Sepolia · 1301]
    FEED[WhistleFeed]
    RELU[WhistleRelay]
    MKU[WhistleBook + vault<br/>WhistleExchange<br/>Control book + vault]
  end
  subgraph LAS[Reactive Lasna · 5318007]
    SYS[System contract]
    RC[WhistleReactive]
  end
  subgraph BASE[Base Sepolia · 84532]
    RELB[WhistleRelay]
    MKB[WhistleBook + vault<br/>WhistleExchange<br/>Control book + vault]
  end
  SB --> PUB -->|listMatch · postPlay · tick| FEED
  FEED -.Play and Tick logs.-> SYS --> RC
  RC -->|requestCallbackV_1_0 × 2| SYS
  SYS -->|onPlay · onTick via callback proxy| RELU & RELB
  RELU -->|onPlay · processQueue| MKU
  RELB -->|onPlay · processQueue| MKB
  BOTS -->|bets · offers · snipes| MKU & MKB
  FEED & RC & RELU & RELB & MKU & MKB -.logs.-> REC --> DB --> API
  WEB[Web app] --> API
  WEB -->|wallet txs| MKU & MKB
```

1. The publisher replays a real match from StatsBomb event data at real event timing and posts each Play to `WhistleFeed` on Unichain Sepolia, plus one `Tick` per second for every live match with its play number, open flag and fair odds.
2. `WhistleReactive` on Lasna subscribes to both events and, for each log, requests one callback per destination chain.
3. `WhistleRelay` on each destination accepts callbacks only from the callback proxy and only when the injected sender is the reactive contract. It mirrors the feed and calls every registered market.
4. A Play voids every queued bet with an older play number and lapses exchange offers set to lapse. A heartbeat lets each market match the bets whose bet delay has passed under the safety rule.
5. No heartbeat, no match. New bets are refused once the price is older than `maxPriceAgeMs` (4,000 ms), and queued bets refund after `W + S + maxWaitMs` (15,000 ms).

Sequences for a matched bet, a voided bet and the fail-closed path are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Why Reactive Omni

An honest bettor waits one bet delay plus one Reactive loop: `wait ≈ W + S + (feed block → reactive tx → destination callback)`. At Omni's ~1 s blocks with instant finality that loop fits inside the delays live venues already use. Remove Reactive and the Base Sepolia market never learns a score posted on Unichain Sepolia, so no bet can ever match.

<!-- evidence:omni -->
Testnet, 2026-12-05 19:00:19 UTC to 2026-12-05 23:08:15 UTC, contracts at `c7f2f0e88976`. Bet delay W = 3,000 ms, clock allowance S = 500 ms, modelled feed lag L = 1,500 ms, heartbeat every 1,000 ms.

| Honest bettor wait, queued to matched (ms) | N | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| Base Sepolia | 4 | 6,000 | 7,200 | 7,200 | 7,200 |
| Unichain Sepolia | 4 | 7,000 | 8,000 | 8,000 | 8,000 |
| All chains | 8 | 7,000 | 8,000 | 8,000 | 8,000 |

| Bet stop, true event to market closed (ms) | N | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| True event to bet stop on Base Sepolia | 21 | 3,809 | 4,950 | 4,975 | 4,975 |
| True event to bet stop on Unichain Sepolia | 21 | 4,457 | 6,408 | 7,408 | 7,408 |

| Same loop at ~7 s Reactive blocks (modelled, not measured) | Omni, measured p50 | Legacy, modelled |
|---|---|---|
| Feed → Base Sepolia relay | 1,400 | 4,400 |
| Honest bettor wait (Base Sepolia) | 6,000 | 9,000 |
| Bet stop (Base Sepolia) | 3,809 | 6,809 |

Model: legacy = measured p50 + (B_legacy - B_omni) / 2, with B_legacy = 7000 ms and B_omni = 1000 ms.
<!-- /evidence:omni -->

## Contracts and addresses

All testnet. Explorer links open Uniscan, Basescan and Reactscan.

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

Every deployed contract is verified with an exact source match on [Sourcify](https://sourcify.dev): the feed, reactive contract, both relays, both clocks, both books, both control books, all four vaults and both exchanges. The verified source shows on Reactscan for Lasna ([WhistleReactive](https://lasna.reactscan.net/address/0x19502Bc1499375bFaEBDE4eb585b02173E71882B)) and on Blockscout for [Base Sepolia](https://base-sepolia.blockscout.com/address/0x222cd4F43a07A9D2B233172516827a9c5A084554?tab=contract) and [Unichain Sepolia](https://unichain-sepolia.blockscout.com/address/0x6ceCe1f7cf2Cc920a87F5b99fe02F85EC2733f05?tab=contract).

| Contract | What it does |
|---|---|
| [`WhistleFeed`](contracts/src/feed/WhistleFeed.sol) | Source of truth. Lists matches, posts Plays (each one increments `seq`) and heartbeats for up to 8 matches. Rejects publisher clocks that go backwards or drift more than `maxDriftMs` from chain time. |
| [`WhistleReactive`](contracts/src/reactive/WhistleReactive.sol) | Subscribes to `Play` and `Tick`, forwards each to every registered relay. Never reverts in `react()`; foreign or malformed logs emit `Ignored`. |
| [`WhistleRelay`](contracts/src/relay/WhistleRelay.sol) | Mirror of the feed per destination. Play numbers never go back; a heartbeat with a newer `seq` than the mirror adopts it. Calls each market with a fixed gas cap so one market can't block the others. |
| [`BaseClock`](contracts/src/relay/BaseClock.sol), [`BlockClock`](contracts/src/relay/BlockClock.sol) | Millisecond time. Base Sepolia adds the BaseTime predeploy's sub-second part to `block.timestamp`; no timer anywhere uses block numbers. |
| [`WhistleBook`](contracts/src/markets/WhistleBook.sol) | Fixed-odds Match Odds book. With `DELAY_ENABLED = false` it is the control market. |
| [`LiquidityVault`](contracts/src/markets/LiquidityVault.sol) | ERC-4626 house vault. Liability for open bets is reserved and can't be withdrawn. |
| [`WhistleExchange`](contracts/src/markets/WhistleExchange.sol) | Back/lay exchange. Offers are Lapse on bet stop or Keep; takes wait out the bet delay under the same rule. |
| [`WhistleMarketBase`](contracts/src/markets/WhistleMarketBase.sol) | What a market needs to take bet delay and bet stop from a relay. Start here to integrate. |

## A full loop, hop by hop

One Play, from the feed transaction to both relays.

<!-- evidence:full-loop -->
| Hop | Chain | Transaction | Block time | ms after the feed block |
|---|---|---|---|---|
| Feed posts the Play | Unichain Sepolia | [`0xa4b03817…dfceb6`](https://sepolia.uniscan.xyz/tx/0xa4b038179cb496ae941d77268043440555cd0d20d923e2e6d839392157dfceb6) | 2026-12-05 19:00:19.000 UTC | +0 |
| Reactive contract forwards it | Reactive Lasna | [`0xb6827278…3b2399`](https://lasna.reactscan.net/tx/0xb68272782dcb1ac612e7876836cc29c11ef704b725e3f727acbfd9e3d83b2399) | 2026-12-05 19:00:18.000 UTC | +-1,000 |
| Relay mirrors it, markets react | Base Sepolia | [`0x8e8c3184…7af860`](https://sepolia.basescan.org/tx/0x8e8c3184567a13943b47853dbbafa99618acda9c4e2b199174d65334777af860) | 2026-12-05 19:00:20.600 UTC | +1,600 |
| Relay mirrors it, markets react | Unichain Sepolia | [`0x538651df…c5fabe`](https://sepolia.uniscan.xyz/tx/0x538651df63363ddbedf3c0ebcf18069a8e00987690c24b55fbc540b0edc5fabe) | 2026-12-05 19:00:21.000 UTC | +2,000 |
<!-- /evidence:full-loop -->

## Proof

The full tables (hop latency, bet stop latency, honest wait, snipes per market, fail-closed tests, the legacy model and every miss) are in [docs/EVIDENCE.md](docs/EVIDENCE.md) and on the live site's Proof page. Every transaction is in [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md).

<!-- evidence:proof -->
Generated 2026-12-05 23:21:04 UTC from 13 runs: 84 Plays and 3,307 heartbeats forwarded, 99 bets and takes, 3 fail-closed tests.

1 misses: 1 TICK_OUT_OF_ORDER. Each one is listed with its transaction and cause in [docs/EVIDENCE.md](docs/EVIDENCE.md).
<!-- /evidence:proof -->

## Run it locally

Needs Node 22+, pnpm 10, Foundry 1.7.1 (`forge`, `cast`, `anvil`) and `jq`. Clone with submodules: `git clone --recurse-submodules https://github.com/winsznx/whistle && cd whistle`.

```bash
pnpm i
pnpm data:fetch          # StatsBomb events and football-data.co.uk odds into data/raw/ (not committed)
pnpm local:up            # three Anvil chains (1301, 5318007, 84532), every contract deployed, callback harness running
set -a; . "${TMPDIR:-/tmp}/whistle-local/local.env"; set +a; pnpm dev
open http://localhost:3000
```

`pnpm local:up` prints the next commands for a local replay (`pnpm publisher replay --match 3754131 --mode windows --feed-lag 1.5`) and the API (`pnpm --filter @whistle/api start`). The local stack has no Reactive Network: `services/harness` reads the callback requests the stub system contract records and delivers them to the relays. It tests wiring only and is never used for evidence. `bash scripts/local-down.sh` stops it.

Tests: `cd contracts && forge test`, `pnpm -r test`, and `pnpm --filter @whistle/web test:e2e` against the local stack.

## Reproduce on testnet

1. Copy `.env.example` to `.env` and fill the RPCs, `DEPLOYER_PRIVATE_KEY`, `PUBLISHER_PRIVATE_KEY`, `DEMO_PRIVATE_KEY` and `BOTS_MNEMONIC`. Fund the deployer with Unichain Sepolia and Base Sepolia ETH and Lasna lREACT, and the bot and demo wallets with Circle testnet USDC on both chains.
2. Deploy in this order from `contracts/`, with the env loaded (`set -a; . ../.env; set +a`). Each script checks the chain id and the pinned Reactive addresses, and records what it deploys in `deployments/testnet.json`.

```bash
forge script script/DeployFeed.s.sol --rpc-url unichain_sepolia --broadcast --private-key $DEPLOYER_PRIVATE_KEY
REACTIVE_FUNDING=<wei of lREACT> forge script script/DeployReactive.s.sol --rpc-url lasna --broadcast --private-key $DEPLOYER_PRIVATE_KEY
RELAY_FUNDING=<wei> forge script script/DeployDestination.s.sol --rpc-url base_sepolia --broadcast --private-key $DEPLOYER_PRIVATE_KEY
RELAY_FUNDING=<wei> forge script script/DeployDestination.s.sol --rpc-url unichain_sepolia --broadcast --private-key $DEPLOYER_PRIVATE_KEY
forge script script/WireReactive.s.sol --rpc-url lasna --broadcast --private-key $DEPLOYER_PRIVATE_KEY
FUND_AMOUNT=<wei> forge script script/Fund.s.sol --rpc-url <lasna|base_sepolia|unichain_sepolia> --broadcast --private-key $DEPLOYER_PRIVATE_KEY
```

`DeployFeed` sets the publisher to `PUBLISHER_ADDRESS`, or the address of `PUBLISHER_PRIVATE_KEY`. `DeployDestination` deploys the clock, relay, Whistle vault and book, control vault and book, and exchange, binds each vault to its book, registers all three markets with the relay, then reads every wiring getter back. `Fund` calls `depositTo` on the Lasna system contract for the reactive contract, or on the callback proxy for that chain's relay.

3. Seed the four house vaults with USDC (`approve` then ERC-4626 `deposit`; the steps are in [docs/OPERATIONS.md](docs/OPERATIONS.md)).
4. Start the backend: `scripts/deploy-vps.sh` builds and starts the publisher, recorder, API, bots and backup containers ([ops/README.md](ops/README.md)). To run one replay by hand instead: `pnpm publisher replay --match 3754131 --mode windows --feed-lag 1.5`.
5. Build the evidence and fill these docs: `pnpm evidence build --runs all`, then `node --experimental-strip-types scripts/fill-docs.ts`.

## Add Whistle to your market

Implement `IWhistleMarket` (or extend `WhistleMarketBase`), deploy against the relay on your chain with `DeployVenueMarket.s.sol`, and ask the relay owner to call `registerMarket`. The guide is [docs/INTEGRATE.md](docs/INTEGRATE.md).

## Built during the Reactive Omni Buildathon

All code in this repository was written on 2026-12-05 (first commit 14:38 UTC), inside the event window (2026-11-05 12:00 UTC to 2026-12-05 20:00 UTC). The git history shows every step. Libraries come in as dependencies: OpenZeppelin Contracts, `reactive-lib-omni` and `forge-std` as submodules, npm packages pinned in `pnpm-lock.yaml`.

## Things we ran into on Omni

What we checked, how, and what we found, including what is still open until the live loop runs: [docs/OMNI_NOTES.md](docs/OMNI_NOTES.md).

## Documentation

| Doc | What's in it |
|---|---|
| [JUDGES.md](JUDGES.md) | The full loop on the live site in two minutes, no wallet |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System, sequences, state machines, deployment order |
| [docs/INTEGRATE.md](docs/INTEGRATE.md) | Adding bet delay and bet stop to your own market |
| [docs/SECURITY.md](docs/SECURITY.md) | Trust model, threats and controls, Slither results |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Runbook: replays, top-ups, key rotation, pausing, recovery |
| [docs/ODDS_MODEL.md](docs/ODDS_MODEL.md) | The published in-play odds model |
| [docs/OMNI_NOTES.md](docs/OMNI_NOTES.md) | Things we ran into on Omni |
| [docs/EVIDENCE.md](docs/EVIDENCE.md), [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md) | Measured results and every transaction, generated |
| [data/README.md](data/README.md) | The replay set, data sources and licence checks |

## Limits

- The feed is trusted for scores, as every sportsbook trusts its data provider.
- A snipe can match if feed lag exceeds bet delay plus clock allowance (`L > W + S`). The bound is published.
- Testnet only, test USDC.

## Credits

[<img src="https://raw.githubusercontent.com/statsbomb/open-data/master/img/SB%20-%20Icon%20Lockup%20-%20Colour%20positive.png" alt="StatsBomb" height="40">](https://github.com/statsbomb/open-data)

- Match event data: [StatsBomb open data](https://github.com/statsbomb/open-data). Replays use real event timing; the feed lag is a modelled value.
- Pre-match odds: [football-data.co.uk](https://www.football-data.co.uk/) (Pinnacle closing odds).
- Cross-chain execution: [Reactive Network](https://reactive.network/) (Omni, Lasna testnet).
- Settlement token: [Circle](https://developers.circle.com/stablecoins/usdc-contract-addresses) testnet USDC on Base Sepolia and Unichain Sepolia.

## Licence

[MIT](LICENSE)
