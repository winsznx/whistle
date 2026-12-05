# Evidence

Every number on this page comes from transactions you can open.
Runs: 6. Plays forwarded: 30. Heartbeats forwarded: 296. Bets: 41.
Conditions: Reactive Lasna, Base Sepolia, Unichain Sepolia, 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC, contracts at aa764fe818f4.

Generated 2026-12-05 19:34:24 UTC by `pnpm evidence build` from the recorder database. Percentiles are nearest-rank on raw samples. Times are block times in ms: Base Sepolia blocks carry ms timestamps, Unichain Sepolia and Lasna blocks carry whole seconds. All networks are testnets.

## 1. From the feed to each market

| Hop | Kind | N | p50 | p95 | p99 | max | missing | Precision |
|---|---|---|---|---|---|---|---|---|
| Feed (Unichain Sepolia) to reactive contract (Lasna) | Play | 30 | -1,000 ms | 0 ms | 0 ms | 0 ms | 0 | 1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias |
| Reactive contract to Base Sepolia relay | Play | 30 | 2,200 ms | 2,600 ms | 2,800 ms | 2,800 ms | 0 | 1 s: start is a whole-second block time, so values read 0 to 1 s high |
| Reactive contract to Unichain Sepolia relay | Play | 30 | 3,000 ms | 3,000 ms | 4,000 ms | 4,000 ms | 0 | 1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias |
| Feed to Base Sepolia relay (full loop) | Play | 30 | 1,400 ms | 1,800 ms | 2,000 ms | 2,000 ms | 0 | 1 s: start is a whole-second block time, so values read 0 to 1 s high |
| Feed to Unichain Sepolia relay (full loop) | Play | 30 | 2,000 ms | 3,000 ms | 3,000 ms | 3,000 ms | 0 | 1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias |
| Feed (Unichain Sepolia) to reactive contract (Lasna) | Heartbeat | 296 | -1,000 ms | 0 ms | 0 ms | 0 ms | 0 | 1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias |
| Reactive contract to Base Sepolia relay | Heartbeat | 296 | 2,200 ms | 2,600 ms | 2,600 ms | 2,800 ms | 0 | 1 s: start is a whole-second block time, so values read 0 to 1 s high |
| Reactive contract to Unichain Sepolia relay | Heartbeat | 296 | 3,000 ms | 3,000 ms | 4,000 ms | 4,000 ms | 0 | 1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias |
| Feed to Base Sepolia relay (full loop) | Heartbeat | 296 | 1,400 ms | 1,800 ms | 2,000 ms | 2,000 ms | 0 | 1 s: start is a whole-second block time, so values read 0 to 1 s high |
| Feed to Unichain Sepolia relay (full loop) | Heartbeat | 296 | 2,000 ms | 3,000 ms | 3,000 ms | 3,000 ms | 0 | 1 s: both ends are whole-second block times, each value is within 1 s either way, no net bias |

Unichain Sepolia and Lasna block times are whole seconds (recorded as second x 1000, never refined to ms); Base Sepolia block times are ms. A whole-second start makes a value read up to 1 s high, a whole-second end up to 1 s low.

_N = 326 · 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC · chains: Reactive Lasna, Base Sepolia, Unichain Sepolia · contracts at aa764fe818f4 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_

## 2. Bet stop latency

| Market chain | N | p50 | p95 | p99 | max | Precision |
|---|---|---|---|---|---|---|
| Base Sepolia | 6 | 3,539 ms | 4,950 ms | 4,950 ms | 4,950 ms | 1 ms |
| Unichain Sepolia | 6 | 4,339 ms | 5,350 ms | 5,350 ms | 5,350 ms | 1 s: end is a whole-second block time, so values read 0 to 1 s low |

True event time to the relay mirroring the closing Play (feed lag L plus the loop). The true event time is the publisher's ms clock; the end is the relay's block time. Unichain Sepolia and Lasna block times are whole seconds (recorded as second x 1000, never refined to ms); Base Sepolia block times are ms. A whole-second start makes a value read up to 1 s high, a whole-second end up to 1 s low.

_N = 12 · 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC · chains: Reactive Lasna, Base Sepolia, Unichain Sepolia · contracts at aa764fe818f4 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_

## 3. Honest bettor wait

| Chain | Bets | Matched (N) | p50 | p95 | p99 | max | Voided | Still queued |
|---|---|---|---|---|---|---|---|---|
| Base Sepolia | 0 | 0 | n/a | n/a | n/a | n/a | 0 | 0 |
| Unichain Sepolia | 0 | 0 | n/a | n/a | n/a | n/a | 0 | 0 |
| All | 0 | 0 | n/a | n/a | n/a | n/a | 0 | 0 |

Queued and matched times both come from the market's own clock: ms on Base Sepolia; on Unichain Sepolia the block second x 1000 + 999 at both ends, so the offset cancels and waits there have 1 s resolution.

_N = 0 · 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC · chains: Reactive Lasna, Base Sepolia, Unichain Sepolia · contracts at aa764fe818f4 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_

## 4. Courtside bot vs Whistle and the control market

| Market | Snipes | Rejected | Voided | Matched | Pending | Bot PnL | House PnL |
|---|---|---|---|---|---|---|---|
| Whistle book (Base Sepolia) | 6 | 0 | 6 | 0 | 0 | 0.00 USDC | 0.00 USDC |
| Whistle book (Unichain Sepolia) | 6 | 0 | 6 | 0 | 0 | 0.00 USDC | 0.00 USDC |
| Whistle exchange (Base Sepolia) | 5 | 0 | 5 | 0 | 0 | 0.00 USDC | 0.00 USDC |
| Control book, no bet delay (Base Sepolia) | 6 | 0 | 0 | 6 | 0 | 14.87 USDC | -14.87 USDC |
| Control book, no bet delay (Unichain Sepolia) | 6 | 0 | 0 | 6 | 0 | 14.87 USDC | -14.87 USDC |

Rejected: the transaction reverted, so no bet exists (for example the market was already closed). House PnL is the house vault for books and the maker for the exchange. PnL counts settled bets only.

_N = 29 · 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC · chains: Reactive Lasna, Base Sepolia, Unichain Sepolia · contracts at aa764fe818f4 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_

## 5. Fail-closed tests

No fail-closed tests recorded yet.

_N = 0 · 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC · chains: Reactive Lasna, Base Sepolia, Unichain Sepolia · contracts at aa764fe818f4 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_

## 6. Legacy model (modelled, not measured)



| Quantity (Base Sepolia, p50) | Measured on Omni | Modelled at legacy blocks |
|---|---|---|
| Full loop, feed to relay | 1,400 ms | 4,400 ms |
| Bet stop latency | 3,539 ms | 6,539 ms |
| Honest bettor wait | n/a | n/a |

Formula: legacy = measured p50 + (B_legacy - B_omni) / 2, with B_legacy = 7000 ms and B_omni = 1000 ms.

- Only the Reactive block time changes; feed inclusion, callback inclusion, W, S and the tick interval stay as measured.
- A feed log waits on average half a Reactive block before its react() is included.
- Base Sepolia figures are used as the reference chain.
- The measured full loop starts at a whole-second Unichain Sepolia block time and ends at a ms Base Sepolia block time, so it reads 0 to 1 s high.

_N = 1 · 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC · chains: Reactive Lasna, Base Sepolia, Unichain Sepolia · contracts at aa764fe818f4 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_

## 7. What we got wrong

No misses recorded in these runs.

_N = 0 · 2026-12-05 19:00:19 UTC to 2026-12-05 19:28:18 UTC · chains: Reactive Lasna, Base Sepolia, Unichain Sepolia · contracts at aa764fe818f4 · W = 3,000 ms · S = 500 ms · L = 1,500 ms · tick interval = 1,000 ms_

## Downloads

Raw samples and every transaction: `docs/evidence/*.csv`. Transaction list: [TRANSACTIONS.md](TRANSACTIONS.md).
Feed transactions are on Unichain Sepolia, reactive transactions on Reactive Lasna, callbacks on Base Sepolia and Unichain Sepolia.
