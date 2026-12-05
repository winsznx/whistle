# Judging Whistle in two minutes

You need a browser. No wallet, no tokens, no second person. Every network here is a testnet.

<!-- evidence:live-url -->
The live link is added here once the web app is deployed.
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
Not recorded yet. Picked from `docs/evidence/hop_latency.csv` once a Play has gone through every hop.
<!-- /evidence:full-loop -->

## 3. Where the numbers and the rest of the proof are

- Proof page (`/evidence` on the live site): hop latency with N, p50, p95, p99, max and missing; bet stop latency; honest bettor wait; snipes per market with bot and house PnL; fail-closed tests; the legacy ~7 s model, labelled modelled, not measured; and every miss with its transaction. The same tables are in [docs/EVIDENCE.md](docs/EVIDENCE.md).
- Every transaction: [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md), plus `docs/evidence/transactions.csv` for heartbeats.
- Health page (`/health`): debt and reserves of the reactive contract on Lasna and of both relays at their callback proxies, and the last heartbeat each relay mirrored. If a Reactive contract is in debt, Whistle stops matching instead of matching stale bets.
- How it works (`/how`): the safety rule, the trust model and the limits.

## 4. Contract addresses

<!-- evidence:contracts -->
Whistle contracts: not deployed yet. The forge scripts record every address in `deployments/testnet.json`.

| Chain | Contract | Address |
|---|---|---|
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
