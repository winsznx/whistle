# Operations runbook

How to run Whistle on testnet: check health, run replays, top up Reactive reserves, rotate the publisher, pause the feed or the books, redeploy a relay, and rebuild the evidence. Host setup, Caddy, backups and restore are in [ops/README.md](../ops/README.md).

Commands assume the repo root with the env loaded (`set -a; . ./.env; set +a`) unless they start with `ssh`. On the VPS the stack lives in `/home/ubuntu/whistle` and every Compose command is `docker compose -f ops/docker-compose.yml …`. Contract addresses come from `deployments/testnet.json`:

```bash
D=deployments/testnet.json
FEED=$(jq -r '.chains["1301"].feed' $D)
RC=$(jq -r '.chains["5318007"].reactive' $D)
BASE_RELAY=$(jq -r '.chains["84532"].relay' $D);   UNI_RELAY=$(jq -r '.chains["1301"].relay' $D)
BASE_BOOK=$(jq -r '.chains["84532"].book' $D);     UNI_BOOK=$(jq -r '.chains["1301"].book' $D)
```

## What runs where

| Process | Started by | Notes |
|---|---|---|
| `whistle-publisher` | `pnpm publisher serve` (container entrypoint) | Internal HTTP on 8788, truth WebSocket on 8787, the replay scheduler and the guided-run conductor. The only process allowed to use `PUBLISHER_PRIVATE_KEY`: two publishers on one key fight over nonces. |
| `whistle-recorder` | `services/recorder` start | Polls logs on all three chains into SQLite |
| `whistle-bots` | `pnpm bots serve` | Honest, courtside and maker bots, plus guided-run actions with `DEMO_PRIVATE_KEY`. Reloads when `deployments/testnet.json` changes |
| `whistle-api` | `services/api` start | Public, behind Caddy at `https://whistle-api.158.220.85.120.sslip.io/v1` |
| `whistle-backup` | nightly at 03:30 UTC | `sqlite3 .backup`, 7 days kept |

## Health check

```bash
pnpm ops status
curl -fsS https://whistle-api.158.220.85.120.sslip.io/v1/healthz
ssh kordaen 'cd /home/ubuntu/whistle && docker compose -f ops/docker-compose.yml ps'
```

`pnpm ops status` prints reserves, debt and balance for the reactive contract on Lasna and both relays at their callback proxies (`INACTIVE (in debt)` when debt is above zero), the feed's publisher and its ETH balance, the last publisher timestamp, and the last heartbeat each relay mirrored. The web app's Health page shows the same, read from chain.

A contract in debt stops receiving executions. For Whistle that means no heartbeats reach the markets and nothing matches until it is topped up.

## Top up Reactive reserves

```bash
pnpm ops topup --target reactive --amount 10          # lREACT, depositTo(RC) on the Lasna system contract
pnpm ops topup --target relay-base --amount 0.05      # ETH, depositTo(relay) on the Base Sepolia callback proxy
pnpm ops topup --target relay-unichain --amount 0.05  # ETH, depositTo(relay) on the Unichain Sepolia callback proxy
```

Signed with `DEPLOYER_PRIVATE_KEY`. A deposit pays any debt first, then adds to reserves, and the command prints both afterwards. The same from Foundry, from `contracts/`:

```bash
FUND_AMOUNT=10000000000000000000 forge script script/Fund.s.sol --rpc-url lasna --broadcast --private-key $DEPLOYER_PRIVATE_KEY
```

Anyone can top up the reactive contract from the Health page with a wallet on Lasna (Top up 10 lREACT).

## Seed the house vaults

Each Whistle book and control book needs USDC in its vault before it can take bets (`HouseCannotCover` otherwise). Amounts are USDC base units (6 decimals); this deposits 100 USDC into the Base Sepolia Whistle vault:

```bash
USDC=$(jq -r '.chains["84532"].usdc' $D); VAULT=$(jq -r '.chains["84532"].vault' $D)
ME=$(cast wallet address --private-key $DEPLOYER_PRIVATE_KEY)
cast send $USDC "approve(address,uint256)" $VAULT 100000000 --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
cast send $VAULT "deposit(uint256,address)" 100000000 $ME --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
```

Repeat with `controlVault`, and on Unichain Sepolia (`.chains["1301"]`, `$UNICHAIN_SEPOLIA_RPC`). The House page also deposits from a connected wallet.

## Replays

The scheduler inside `whistle-publisher` loops the replay set (`data/replay-set.json`) in condensed windows mode, one match after another with `SCHEDULE_GAP_MS` (180 s) between them, while `REPLAY_SCHEDULE_ENABLED=true` and the lREACT spent in the last 24 h, estimated from the reactive contract's reserves, stays under `DAILY_LREACT_BUDGET` (150).

Stop or resume scheduled replays: set `REPLAY_SCHEDULE_ENABLED` in the VPS `.env`, then recreate the publisher so it reads the file again (a plain `restart` keeps the old environment):

```bash
ssh kordaen 'cd /home/ubuntu/whistle && docker compose -f ops/docker-compose.yml up -d --force-recreate whistle-publisher'
```

Run one replay by hand, for example a full-length match for the evidence. Stop the serving publisher first, because only one process may use the publisher key, and start it again afterwards:

```bash
ssh kordaen
cd /home/ubuntu/whistle
docker compose -f ops/docker-compose.yml stop whistle-publisher
docker compose -f ops/docker-compose.yml run --rm -e WHISTLE_SCRIPT=cli whistle-publisher replay --match 3754131 --mode full --feed-lag 1.5
docker compose -f ops/docker-compose.yml start whistle-publisher
```

`pnpm publisher replay-set` lists the ten matches. Guided runs need the serving publisher, so the site's button answers "not reachable" while it is stopped. The bots connect to the truth WebSocket at `whistle-publisher:8787`; check their logs show the connection during a manual replay, or the courtside bot won't fire for that run.

## Fail-closed tests

Each test is bracketed by an outage record that the evidence builder reads from `docs/evidence/outages.json`:

```bash
pnpm evidence outage start --kind publisher_stopped --notes "publisher stopped 30 s during a live replay"
ssh kordaen 'cd /home/ubuntu/whistle && docker compose -f ops/docker-compose.yml stop whistle-publisher'
# wait at least 30 s, longer than W + S + maxWaitMs (18.5 s) if timeout refunds are part of the test
ssh kordaen 'cd /home/ubuntu/whistle && docker compose -f ops/docker-compose.yml start whistle-publisher'
pnpm evidence outage end
```

The other two kinds are `rc_debt` (stop topping up the reactive contract until `pnpm ops status` shows it in debt, then top up) and `relay_debt` with `--chain 84532` or `--chain 1301` (the same for one relay). During an outage nothing may match. Timed-out bets refund only when someone calls `processQueue`, since the relay stops calling it without heartbeats:

```bash
cast send $BASE_BOOK "processQueue(uint32,uint16)" <matchId> 25 --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
```

The bet slip shows the same action as Refund now.

## Rotate the publisher key

```bash
cast wallet new                                        # new key; fund its address with Unichain Sepolia ETH
cast send $FEED "setPublisher(address)" <new address> --rpc-url $UNICHAIN_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
cast call $FEED "publisher()(address)" --rpc-url $UNICHAIN_SEPOLIA_RPC
```

Put the new key in `.env` as `PUBLISHER_PRIVATE_KEY`, then `scripts/deploy-vps.sh` (uploads the env and recreates the containers). The old key stops working the moment `setPublisher` is mined, so live matches see a gap in heartbeats until the new publisher starts. Do it between matches.

## Pause the feed

```bash
cast send $FEED "pause()" --rpc-url $UNICHAIN_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
cast send $FEED "unpause()" --rpc-url $UNICHAIN_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
```

While paused every `listMatch`, `postPlay` and `tick` reverts, so markets fail closed: new bets revert `PriceStale` after `maxPriceAgeMs`, queued bets wait and then refund on `processQueue`. Stop the publisher container too, or it keeps sending failing transactions.

## Emergency: pause the books

Stops new bets, offers and takes on one market. Queued bets keep processing and voiding, and settlement, claims, `reclaim` and `withdrawOwed` keep working.

```bash
for M in book controlBook exchange; do
  cast send $(jq -r ".chains[\"84532\"].$M" $D) "pause()" --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
  cast send $(jq -r ".chains[\"1301\"].$M" $D) "pause()" --rpc-url $UNICHAIN_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
done
```

`unpause()` the same way.

## Tune parameters

All setters are owner-only and bounded. Items already queued keep the timing they were queued with.

```bash
# book: marginBps, minStake, maxStake, maxExposure, betDelayMs, skewMs, maxWaitMs, maxPriceAgeMs
cast send $BASE_BOOK "setParams(uint16,uint128,uint128,uint128,uint64,uint64,uint64,uint64)" \
  300 500000 5000000 50000000 3000 500 15000 4000 --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
# exchange: commissionBps, minSize, betDelayMs, skewMs, maxWaitMs, maxPriceAgeMs
cast send <exchange> "setParams(uint16,uint128,uint64,uint64,uint64,uint64)" 0 500000 3000 500 15000 4000 --rpc-url <rpc> --private-key $DEPLOYER_PRIVATE_KEY
# relay: items per market call (1 to 100), gas per market call (50,000 to 3,000,000)
cast send $BASE_RELAY "setMaxItemsPerCall(uint16)" 25 --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
cast send $BASE_RELAY "setMarketCallGas(uint32)" 300000 --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
# reactive contract: callback gas for onPlay and onTick (100,000 to 10,000,000)
cast send $RC "setGasLimits(uint64,uint64)" 1500000 1500000 --rpc-url $LASNA_RPC --private-key $DEPLOYER_PRIVATE_KEY
# feed: publisher clock drift bound (500 to 10,000 ms)
cast send $FEED "setMaxDriftMs(uint64)" 2000 --rpc-url $UNICHAIN_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
```

Keep the publisher's `BET_DELAY_MS` and `SKEW_MS` in `.env` equal to the on-chain values: the publisher records them on each run for the evidence tables.

## Redeploy a relay

The relay's callback proxy, reactive contract and clock are immutable, so a wrong address or a relay fix means a new relay. `DeployDestination` always deploys a full destination: clock, relay, both vaults and books, and the exchange, registered with each other.

1. Between matches, pause the old markets on that chain (above).
2. `RELAY_FUNDING=<wei> forge script script/DeployDestination.s.sol --rpc-url <base_sepolia|unichain_sepolia> --broadcast --private-key $DEPLOYER_PRIVATE_KEY` from `contracts/`. It overwrites that chain's addresses in `deployments/testnet.json`.
3. `forge script script/WireReactive.s.sol --rpc-url lasna --broadcast --private-key $DEPLOYER_PRIVATE_KEY`. It replaces the relay for that chain and leaves the other one as it is.
4. Fund the new relay if `RELAY_FUNDING` was zero (`pnpm ops topup --target relay-base|relay-unichain`) and seed the new vaults.
5. `scripts/deploy-vps.sh --skip-env` so the services pick up the new addresses, and `scripts/deploy-web.sh`, since the web app reads addresses at build time.

After step 3 the old relay gets no more callbacks. Bets still queued on the old markets refund through `processQueue` after their timeout; matched bets on a match that hadn't finished can't settle there.

## Rebuild the evidence and the docs

The evidence is built from the production SQLite file. Take a consistent copy and pull it down:

```bash
ssh kordaen 'cd /home/ubuntu/whistle && docker compose -f ops/docker-compose.yml run --rm whistle-backup --now'
scp kordaen:/home/ubuntu/whistle/backups/whistle-<stamp>.sqlite.gz /tmp/
gunzip -c /tmp/whistle-<stamp>.sqlite.gz > /tmp/whistle-evidence.sqlite
pnpm evidence build --runs all --db /tmp/whistle-evidence.sqlite
WHISTLE_LIVE_URL=<live app URL> WHISTLE_VIDEO_URL=<YouTube URL> node --experimental-strip-types scripts/fill-docs.ts
```

`pnpm evidence build` writes `docs/EVIDENCE.md`, `docs/TRANSACTIONS.md`, `docs/evidence/*.csv` and `apps/web/public/evidence.json`. `--runs <id,id>` limits it to chosen runs. `fill-docs.ts` then rewrites the `<!-- evidence:… -->` blocks in the README, `JUDGES.md` and these docs from `evidence.json`, `docs/evidence/hop_latency.csv` and `deployments/testnet.json`; `--check` exits 1 if any block is out of date. Redeploy the web app afterwards so the Proof page serves the new `evidence.json`.

## Deploy

| What | Command |
|---|---|
| Backend to the VPS | `scripts/deploy-vps.sh` (or `--skip-env` to keep the VPS `.env`) |
| Web app to Vercel | `scripts/deploy-web.sh` |
| Contracts | The forge scripts in the README, in order |

## Addresses in use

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
