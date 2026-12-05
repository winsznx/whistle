# Judging Whistle in two minutes

You need a browser. No wallet, no tokens, no second person. Every network here is a testnet.

<!-- evidence:live-url -->
[https://whistle-ruby-one.vercel.app](https://whistle-ruby-one.vercel.app)
<!-- /evidence:live-url -->

## 1. Start the guided run (about 1 minute)

1. Open the live site. The home page headline is "Goal at 67'. Bets stop on every chain."
2. Press Start the guided run. The page scrolls to the live market. If someone else started a run a moment ago, the button says Watch the guided run and you join theirs. If one just finished, it counts down to the next (about 90 s).
3. Watch the Guided run panel under the market. It plays the last goal of a real Premier League 2015/16 match from StatsBomb event data, condensed to about 55 seconds, with server-side wallets doing the betting. Every line with a link is a real testnet transaction.

What happens, in order, with the time from the start of the run:

| Time | Line in the Guided run panel | What to look for |
|---|---|---|
| 0 s | Match listed on the Unichain feed | `listMatch` on `WhistleFeed`, Unichain Sepolia |
| 2 s | Kick-off. Markets open | `postPlay(KICK_OFF)`. From here the feed posts a heartbeat every second |
| once the market opens | Maker bot posts a lapse and a keep offer | Two offers on the Base Sepolia exchange, one set to Lapse on bet stop, one to Keep |
| ~6 s, ~8 s | Guided bet queued on Base Sepolia, then on Unichain Sepolia | An honest bet backing the eventual winner. In the market it goes Queued, then Matched after the 3.5 s bet delay and allowance |
| 30 s | Goal in the real match | The real event time. The feed doesn't know yet |
| ~30.3 s | Courtside bot bets before the feed knows (five lines) | The same bet sent to the Whistle book on both chains, the Whistle exchange on Base Sepolia, and the control book on both chains |
| 31.5 s | Feed posts the goal. Bet stop | The feed posts the goal 1.5 s after it happened (the modelled feed lag). The market strip shows Bet stop |
| ~35.5 s | Bet start. Markets reopen | Plays and heartbeats keep flowing |
| 50 s | Full-time with the real score | `postPlay(FULL_TIME)` |
| after full time | Bets settled on each chain, then Guided bet claimed | Once each relay has mirrored full time: `settleMatched` on the Whistle and control books, `settle` on the Base Sepolia exchange, then `claim` from the demo wallet |

## 2. What proves the loop works

Under the steps, the Courtside bot box lists each snipe and its result:

- Whistle book, Base and Unichain: Voided (play changed). The snipe was queued under the old play number. The goal raised the play number before any heartbeat could clear the bet, so it was voided and the stake came back.
- Whistle exchange, Base: Voided. The take waited under the old play number, so the goal voided it. On the same Play the maker's lapse offer was withdrawn and its keep offer stayed up.
- Control book, Base and Unichain, tagged Control, no bet delay: Matched. Same bet, same moment, on a real book with the bet delay switched off. That is the loss Whistle prevents.

Open the links to follow one Play through every hop:

1. The Feed posts the goal link opens the feed transaction on Uniscan (Unichain Sepolia). Its `Play` event carries the new play number.
2. Open the reactive contract on Reactscan (address below). The reactive transaction for that Play emits `Forwarded` twice, once for Base Sepolia (84532) and once for Unichain Sepolia (1301), with the feed transaction hash as `originTxHash`.
3. Open either relay on Basescan or Uniscan. The callback transaction from the Reactive callback proxy emits `PlayMirrored` with the same `originTxHash`, followed by `BetVoided` events from the books.
4. A snipe's link opens its bet. The Whistle book transaction emits `BetQueued`; the control book transaction emits `BetQueued` and `BetMatched` in the same transaction.

One Play recorded on testnet, hop by hop:

<!-- evidence:full-loop -->
| Hop | Chain | Transaction | Block time | ms after the feed block |
|---|---|---|---|---|
| Feed posts the Play | Unichain Sepolia | [`0xa4b03817…dfceb6`](https://sepolia.uniscan.xyz/tx/0xa4b038179cb496ae941d77268043440555cd0d20d923e2e6d839392157dfceb6) | 2026-12-05 19:00:19.000 UTC | +0 |
| Reactive contract forwards it | Reactive Lasna | [`0xb6827278…3b2399`](https://lasna.reactscan.net/tx/0xb68272782dcb1ac612e7876836cc29c11ef704b725e3f727acbfd9e3d83b2399) | 2026-12-05 19:00:18.000 UTC | +-1,000 |
| Relay mirrors it, markets react | Base Sepolia | [`0x8e8c3184…7af860`](https://sepolia.basescan.org/tx/0x8e8c3184567a13943b47853dbbafa99618acda9c4e2b199174d65334777af860) | 2026-12-05 19:00:20.600 UTC | +1,600 |
| Relay mirrors it, markets react | Unichain Sepolia | [`0x538651df…c5fabe`](https://sepolia.uniscan.xyz/tx/0x538651df63363ddbedf3c0ebcf18069a8e00987690c24b55fbc540b0edc5fabe) | 2026-12-05 19:00:21.000 UTC | +2,000 |
<!-- /evidence:full-loop -->

## 3. Where the numbers and the rest of the proof are

- Proof page (`/evidence` on the live site): hop latency with N, p50, p95, p99, max and missing; bet stop latency; honest bettor wait; snipes per market with bot and house PnL; fail-closed tests; the legacy ~7 s model, labelled modelled, not measured; and every miss with its transaction. The same tables are in [docs/EVIDENCE.md](docs/EVIDENCE.md).
- Every transaction: [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md), plus `docs/evidence/transactions.csv` for heartbeats.
- Health page (`/health`): debt and reserves of the reactive contract on Lasna and of both relays at their callback proxies, and the last heartbeat each relay mirrored. If a Reactive contract is in debt, Whistle stops matching instead of matching stale bets.
- How it works (`/how`): the safety rule, the trust model and the limits.

## 4. Contract addresses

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

## 5. Code worth reading first

- [`WhistleReactive.react()`](contracts/src/reactive/WhistleReactive.sol): one subscribed log in, one callback per destination chain out, no reverts.
- [`WhistleRelay.isClear()`](contracts/src/relay/WhistleRelay.sol): the safety rule in three comparisons.
- [`WhistleBook._verdict()`](contracts/src/markets/WhistleBook.sol): why a queued bet is matched, voided or still waiting.

## If something looks off

- The button is disabled with a countdown: a run just ended. The next one starts after the cooldown.
- "Can't reach the Whistle data service right now": the API at `https://whistle-api.158.220.85.120.sslip.io/v1` is down. Its health check is `/v1/healthz`.
- "Run stopped" with a reason: a transaction failed. The conductor abandons the feed match so queued bets refund, and the reason stays on screen. Start another run after the cooldown.
- No run at all: the Proof page and [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md) still link every transaction from earlier runs.
