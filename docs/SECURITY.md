# Security

Whistle runs on testnets with test USDC. This page states who is trusted for what, the threats the contracts are built against and the control for each as it exists in the code, the risks that remain, and the static analysis results with a disposition for every finding.

To report a problem, open an issue on the repository or contact the maintainers privately through GitHub.

## Trust model

- The feed publisher is trusted for scores and odds, the way every sportsbook trusts its data provider. The publisher key is a single EOA on the ops host, separate from the deployer. The owner can rotate it (`WhistleFeed.setPublisher`) and pause the feed (`pause`). The feed limits what a compromised or faulty publisher can do to timing: play numbers only go up by one per Play, goals only go up (except a VAR decision removing exactly one goal), publisher time must increase strictly across all calls, and it must stay within `maxDriftMs` (2,000 ms by default, bounded 500 to 10,000) of Unichain Sepolia chain time.
- Reactive Network is trusted to deliver callbacks authentically. Every relay callback checks both `onlyServiceProvider` (the caller is the pinned callback proxy) and `onlyCallbackSender(rvm)` (the reactive contract address the proxy injects is `WhistleReactive`). Both are immutable in the relay.
- Liveness is never trusted. No heartbeat, no match: queued bets wait, new bets are refused once the price is older than `maxPriceAgeMs`, and anyone can trigger a timeout refund.
- Off-chain services (recorder, API, bots, web app) are not in the matching path. They read and display, and the bots bet like any other wallet.

## Threats and controls

| Threat | Control as implemented | Where |
|---|---|---|
| Spoofed callback | `onlyServiceProvider` and `onlyCallbackSender(rvm)` on `onPlay` and `onTick`; proxy and sender immutable | `WhistleRelay` |
| Wrong proxy or reactive address at deploy | Scripts pin the callback proxy, system contract and USDC per chain and revert if `deployments/testnet.json` disagrees; `DeployDestination` reads `_SERVICE_PROVIDER`, `_CALLBACK_SENDER`, clock, vault bindings, delay flags and market registration back before recording. A mismatch means redeploying the relay | `script/base/WhistleScript.sol`, `DeployDestination.s.sol` |
| Sniping (courtsiding) | The safety rule: a queued item matches only on a heartbeat with the same play number posted at least `W + S` after it was queued. Bound published: a snipe can match only if feed lag `L > W + S` | `WhistleRelay.isClear`, `WhistleMarketBase` |
| Stale mirror from a lost or late Play | Heartbeats carry `seq`; a newer `seq` in a heartbeat is adopted (`SeqAdoptedFromTick`) and voids older items; older Plays and entries are ignored (`StaleIgnored`) | `WhistleRelay` |
| Heartbeat from before a Play clearing a bet | `isClear` also requires the last heartbeat to be newer than the last Play; new bets require the same (`PriceNotUpdated`) | `WhistleRelay`, `WhistleMarketBase` |
| Reactive outage, reactive contract or relay in debt | Fail closed: no heartbeat, no match; `PriceStale` on new bets; `TIMEOUT` refunds after `W + S + maxWaitMs` via permissionless `processQueue`; Health page and `pnpm ops topup` | markets, `services/publisher/src/ops.ts` |
| One market blocking the others or the callback | Each market call is a low-level call with a fixed gas cap (`marketCallGas`, 300,000 default), return data never decoded, revert data copied up to 256 bytes, failure emitted as `MarketCallFailed`; calls are skipped, not attempted, when gas is short | `WhistleRelay._callMarket` |
| Reentrancy on payouts | `nonReentrant` on every state-changing user and relay entry point of the book and exchange; effects before token transfers; `SafeERC20`; vault functions callable only by its bound book | markets, `LiquidityVault` |
| Gas griefing with many tiny bets | `minStake` and `minSize` (0.5 USDC default); per-match queue cap `MAX_QUEUE = 500`; processing bounded by `maxItems` and a 90,000 gas reserve per item; processing is permissionless | `WhistleMarketBase`, `WhistleBook`, `WhistleExchange` |
| Vault inflation attack | `_decimalsOffset() = 6`; the team seeds each vault before bets open | `LiquidityVault` |
| House over-commitment | Liability reserved in the vault when a bet is queued (`HouseCannotCover`); `maxExposurePerOutcome` per match (50 USDC default, `ExposureLimit`); `maxStake` (5 USDC default); reserved assets excluded from `maxWithdraw` and `maxRedeem` | `WhistleBook`, `LiquidityVault` |
| Rounding | Liabilities round up, winnings and payouts round down; boundary tests | `OddsMath` |
| Clock skew between chains | `skewMs` on every item; feed rejects publisher drift beyond `maxDriftMs`; Base Sepolia time includes the BaseTime sub-second part, and `BaseClock` refuses to deploy where the predeploy is missing | markets, `WhistleFeed`, `BaseClock` |
| Parameter abuse | Every owner setter is bounded; timing and commission are snapshotted per item; `Ownable2Step` on the feed, reactive contract, relay, markets and vaults; `LiquidityVault.setBook` works once | all contracts |
| USDC blacklist on a recipient | Refunds, payouts and reclaims use `trySafeTransfer`; a refused transfer is credited to `owed[to]` and withdrawn with `withdrawOwed()` | `WhistleMarketBase._pay` |
| Front-running at placement | `minOdds` on book bets (`OddsBelowMin`); `expectedOdds` must equal the offer's odds on takes (`OddsChanged`) | `WhistleBook`, `WhistleExchange` |
| Malformed or foreign logs reaching the reactive contract | `react()` checks chain, emitter, topic and data shape and emits `Ignored` instead of reverting, since reverted reactive transactions are billed in full | `WhistleReactive` |
| Key leakage | Keys only in `.env` (gitignored, uploaded to the VPS with mode 600); `.env.example` has placeholders; CI holds no secrets and fork tests use public RPCs; gitleaks runs on every push with `.gitleaks.toml`; the web deploy uploads a staged copy that can't contain `.env` | `.github/workflows/ci.yml`, `scripts/` |
| Internal endpoints | The publisher's internal HTTP and truth WebSocket refuse to start without `INTERNAL_TOKEN` and `TRUTH_WS_TOKEN` and are reachable only on the Compose network; the API is the only public container, behind Caddy TLS, with CORS limited to the web origin and rate limits | `services/publisher/src/server`, `services/api`, `ops/` |
| Frontend supply chain | Frozen lockfile; `pnpm audit --prod --audit-level high` in CI; Content-Security-Policy header set by the web app (`script-src 'self' 'unsafe-inline'`) | `apps/web/next.config.ts` |

## Residual risks

- A snipe still matches if the feed posts the event more than `W + S` after it happened. In replays the feed lag is a modelled 1.5 s against `W + S = 3.5 s`.
- Publisher time is compared with destination time in `isClear`. A publisher clock running ahead of true time, within the feed's `maxDriftMs`, clears bets earlier by that amount. The publisher is trusted for this, and the drift bound caps it.
- Match status reaches the relay only through Play callbacks. A heartbeat can carry the newer play number of a lost Play, but not its status. If the FULL_TIME or ABANDONED callback is lost, queued bets still void (the play number moved), but matched bets on that match can't settle: the feed refuses further Plays on a finished match and no contract can set the result another way. This shows up as a `MISSING_CALLBACK` or `CALLBACK_FAILURE` miss on the Proof page.
- One owner key per deployment holds every owner role on testnet. A production deployment would put these behind a multisig.
- A heartbeat carries at most 8 matches (`MAX_TICKS`), so at most 8 matches can be live at once on one feed.

## Static analysis

CI runs Slither 0.11.6 through `crytic/slither-action` with [`contracts/slither.config.json`](../contracts/slither.config.json) (`lib`, `test` and `script` filtered out, `fail-on: medium`), plus `forge lint` and `forge fmt --check`.

Local run on 5 December 2026 with Slither 0.11.5 and the same config, after `forge build --build-info --skip "./test/**" "./script/**"`: 54 contracts, 117 detectors, 39 results. None is high. Every one is listed with its disposition.

| Impact | Detector | Count | Where | Disposition |
|---|---|---|---|---|
| Medium | `arsia-anti-patterns` | 2 | `BaseClock`, `IBaseTime` ("hardcoded basefee floor") | False positive. Neither file reads `block.basefee` or sets a fee: `BaseClock` only reads `timestampMillisPart()` from the BaseTime predeploy. Not yet excluded in `slither.config.json`, so with `fail-on: medium` the CI Slither job fails if 0.11.6 reports it too. Fix: add `arsia-anti-patterns` to `detectors_to_exclude` with this note. |
| Low | `calls-loop` | 8 | Market queue and settlement loops calling `RELAY.isClear` and `RELAY.nowMs`; `WhistleReactive._fanOut` calling the system contract | Accepted. The callee is the immutable relay or the Reactive system contract, loops are bounded by `maxItems`, a gas reserve, or at most 4 relays. |
| Low | `reentrancy-benign` | 1 | `WhistleBook.claim` (vault `release` and `payout` before the transfer) | Accepted. `claim` is `nonReentrant`, bet states are written before any call, and the vault is the immutable bound vault. |
| Low | `reentrancy-events` | 1 | `WhistleReactive._fanOut` (`Forwarded` after `requestCallbackV_1_0`) | Accepted. The callee is the system contract; event order after the request is intended. |
| Low | `timestamp` | 1 | `WhistleFeed._advanceClock` | Intended. Comparing publisher time with chain time is the drift bound. |
| Low | `operator-fee-outlier` | 10 | Functions with loops and storage writes (`tick`, queue processing, settlement, `claim`, `onTick`, removals) | Accepted. A cost heuristic for OP-stack operator fees; every loop is bounded, and costs are measured on testnet. |
| Informational | `assembly` | 2 | `WhistleRelay._callMarket` (gas-capped call, bounded revert copy), `WhistleExchange.liveOfferIds` (array length trim) | Reviewed, both `memory-safe` and covered by tests. |
| Informational | `costly-loop` | 2 | `WhistleReactive.removeRelay`, `WhistleRelay.removeMarket` | Accepted. Owner-only, at most 4 and 8 entries. |
| Informational | `naming-convention` | 9 | Immutables `RELAY`, `USDC`, `DELAY_ENABLED`, `VAULT`, `CLOCK`, `FEED`, `FEED_CHAIN_ID`, `PLAY_TOPIC0`, `TICK_TOPIC0` | Accepted. Immutables use constant-style names on purpose. |
| Informational | `unindexed-event-address` | 2 | `LiquidityVault.BookSet`, `WhistleReactive.Ignored` | Accepted. Both are emitted rarely and never filtered by address. |
| Informational | `unused-state` | 1 | `WhistleReactive.PLAY_FORWARDED_BYTES` | False positive. It bounds the calldata slice `log_.data[:PLAY_FORWARDED_BYTES]` in `_forwardPlay`; Slither doesn't count slice bounds as uses. |

Reproduce from `contracts/`:

```bash
forge build --build-info --skip "./test/**" "./script/**"
slither . --config-file slither.config.json --ignore-compile
```
