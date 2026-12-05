# Architecture

Whistle has one source of truth (the feed on Unichain Sepolia), one reactive contract on Reactive Lasna that fans every feed event out to two chains, and on each destination chain a relay that mirrors the feed and drives the markets registered with it. Off-chain services replay real matches into the feed, record every hop, run the evidence bots and serve the web app. Nothing off-chain is in the path that decides whether a bet is matched.

## System

```mermaid
flowchart LR
  subgraph OFF[Off-chain · VPS, Docker Compose project whistle]
    SB[(StatsBomb events<br/>football-data.co.uk closing odds)]
    PUB[whistle-publisher<br/>replays · scheduler · guided runs<br/>odds model · truth WS]
    REC[whistle-recorder]
    DB[(SQLite, WAL)]
    API[whistle-api<br/>REST + SSE]
    BOTS[whistle-bots<br/>honest · courtside · maker · guided]
  end
  subgraph UNI[Unichain Sepolia · 1301]
    FEED[WhistleFeed]
    RELU[WhistleRelay + BlockClock]
    BOOKU[WhistleBook + LiquidityVault]
    EXU[WhistleExchange]
    CTRLU[Control book + vault]
  end
  subgraph LAS[Reactive Lasna · 5318007]
    SYS[System contract 0x8888…8888]
    RC[WhistleReactive]
  end
  subgraph BASE[Base Sepolia · 84532]
    RELB[WhistleRelay + BaseClock]
    BOOKB[WhistleBook + LiquidityVault]
    EXB[WhistleExchange]
    CTRLB[Control book + vault]
  end
  SB --> PUB -->|listMatch · postPlay · tick| FEED
  FEED -.Play and Tick logs.-> SYS --> RC
  RC -->|requestCallbackV_1_0, one per chain| SYS
  SYS -->|onPlay · onTick via proxy 0x775c…66C1| RELU
  SYS -->|onPlay · onTick via proxy 0x476F…3585| RELB
  RELU -->|onPlay · processQueue| BOOKU & EXU & CTRLU
  RELB -->|onPlay · processQueue| BOOKB & EXB & CTRLB
  PUB -->|truth WS: real event times| BOTS
  BOTS -->|bets · offers · snipes| BOOKB & EXB & CTRLB & BOOKU & CTRLU
  FEED & RC & RELU & RELB & BOOKU & BOOKB & EXU & EXB & CTRLU & CTRLB -.logs.-> REC --> DB
  PUB & BOTS --> DB
  DB --> API
  API -->|guided-run requests| PUB
  WEB[Web app on Vercel] -->|REST · SSE| API
  WEB -->|wallet txs and reads| BOOKB & EXB & BOOKU & EXU
```

What each part does:

| Part | Where | Job |
|---|---|---|
| `WhistleFeed` | Unichain Sepolia | Lists matches, posts Plays and heartbeats. Each Play increments the match's play number. A heartbeat must carry the current play number and open flag of every match it names, for up to 8 matches. Publisher time must increase strictly and stay within `maxDriftMs` (2,000 ms default, bounded 500 to 10,000) of chain time. |
| `WhistleReactive` | Lasna | Subscribed in its constructor to the feed's `Play` and `Tick` topics. For every log it builds the relay call and requests one callback per registered relay (up to 4). Play callbacks copy the log's non-indexed fields verbatim, minus `sourceRef`; tick callbacks re-encode the decoded `MatchTick[]`. Gas per callback is 1,500,000 by default, settable within 100,000 to 10,000,000. |
| `WhistleRelay` | Base Sepolia, Unichain Sepolia | Accepts `onPlay` and `onTick` only from the callback proxy (`onlyServiceProvider`) with the reactive contract as the injected sender (`onlyCallbackSender`). Keeps a per-match mirror whose play number never decreases. Calls up to 8 registered markets, each with a fixed gas cap (300,000 default) and a copy of at most 256 bytes of revert data, so a failing market emits `MarketCallFailed` and the callback carries on. |
| `BaseClock` / `BlockClock` | destinations | Millisecond time. On Base Sepolia, `1000 * block.timestamp + BaseTime.timestampMillisPart()` from the predeploy at `0x4200…0030`. On Unichain Sepolia, `1000 * block.timestamp + 999`, the end of the block second, so a queue time is never earlier than real time and the bet delay is never shorter than published. |
| `WhistleBook` | destinations | Fixed-odds Match Odds book over a `LiquidityVault`. Book odds are fair odds from the last heartbeat less the margin (300 bps default). Liability is reserved in the vault when a bet is queued. |
| Control book | destinations | The same `WhistleBook` contract with `DELAY_ENABLED = false`: bets match at placement and Plays never void them. Used only to measure what Whistle prevents. |
| `WhistleExchange` | destinations | Back/lay offers with Lapse on bet stop or Keep. Takes wait out the bet delay under the same rule as book bets. Commission on net winnings, at most 500 bps. |
| Publisher | VPS | Replays StatsBomb matches at real event timing (full or condensed windows), runs the scheduler under a daily lREACT budget, conducts guided runs, posts one heartbeat per second for every live match through a single nonce manager, and broadcasts real event times on the truth WebSocket. |
| Recorder | VPS | Polls logs on all three chains, stores each hop with its block time in ms (Base Sepolia from `timestampMs`, the others from whole-second timestamps), correlates hops by the origin transaction hash, tracks bets and offers, and writes misses (missing, late or failed callbacks). |
| Bots | VPS | Honest bettor, courtside bot (bets 300 ms after a real event, before the feed posts it) and maker, all labelled `bot`; plus the guided-run actions with a demo wallet. |
| API | VPS | Read-only over SQLite, plus the guided-run gate (one run at a time, 90 s cooldown, one start per IP every 3 minutes) that forwards to the publisher with an internal token. SSE by tailing SQLite every 250 ms. |
| Evidence builder | run on demand | Turns the SQLite file into `docs/EVIDENCE.md`, `docs/TRANSACTIONS.md`, CSVs and the web app's `evidence.json`. |

## The safety rule in code

`WhistleRelay.isClear(matchId, seq, queuedAtMs, delayPlusSkewMs)` returns true only when all three hold:

1. `mirror.seq == seq`: no Play since the bet was queued.
2. `mirror.lastTickPublisherMs > mirror.lastPlayPublisherMs`: the heartbeat is newer than the last mirrored Play.
3. `mirror.lastTickPublisherMs >= queuedAtMs + delayPlusSkewMs`: the heartbeat was posted at least one bet delay plus clock allowance after the bet.

Markets snapshot `betDelayMs + skewMs` and `maxWaitMs` on each item when it is queued, so a parameter change never affects bets already waiting. On each `processQueue` the head of the queue is voided (`PLAY_CHANGED`) if the mirror's play number moved past it, voided (`TIMEOUT`) if `now > queuedAtMs + delayPlusSkewMs + maxWaitMs`, matched if `isClear`, and otherwise left waiting. Queues are processed in order and stop at the first item that is not yet due.

## Bet matched

```mermaid
sequenceDiagram
  participant B as Bettor (Base Sepolia)
  participant BK as WhistleBook (Base Sepolia)
  participant P as Publisher
  participant F as WhistleFeed (Unichain Sepolia)
  participant R as WhistleReactive (Lasna)
  participant RL as WhistleRelay (Base Sepolia)
  B->>BK: placeBet(matchId, HOME, stake, minOdds)
  Note over BK: market open, heartbeat age ≤ maxPriceAgeMs,<br/>liability reserved in the vault
  BK-->>B: BetQueued(seq = s, queuedAtMs = q, dueAtMs = q + W + S)
  loop every second
    P->>F: tick(T, [matchId, s, open, fairOdds])
    F-->>R: Tick log
    R->>RL: onTick(rvm, T, ticks, originTxHash, originBlock)
    RL->>BK: processQueue(matchId, maxItems)
    BK->>RL: isClear(matchId, s, q, W + S)
  end
  Note over BK: first heartbeat with seq = s and T ≥ q + W + S
  BK-->>B: BetMatched(betId, matchedAtMs, clearingTickMs = T)
```

## Bet voided by a Play

```mermaid
sequenceDiagram
  participant S as Courtside bot (Base Sepolia)
  participant BK as WhistleBook (Base Sepolia)
  participant P as Publisher
  participant F as WhistleFeed (Unichain Sepolia)
  participant R as WhistleReactive (Lasna)
  participant RL as WhistleRelay (Base Sepolia)
  Note over S: real goal at t, bot bets at t + 300 ms
  S->>BK: placeBet → BetQueued(seq = s, q)
  P->>F: postPlay(GOAL) at t + L → seq = s + 1, open = false
  F-->>R: Play log
  R->>RL: onPlay(rvm, matchId, s + 1, GOAL, …, open = false, …)
  RL-->>RL: PlayMirrored(seq = s + 1)
  RL->>BK: onPlay(matchId, s + 1, false, LIVE, …, maxItems)
  BK-->>S: BetVoided(PLAY_CHANGED), stake refunded
```

If the Play callback is lost or late, the next heartbeat carries `seq = s + 1`; the relay adopts it (`SeqAdoptedFromTick`) and the next `processQueue` voids the bet the same way.

## Fail closed

```mermaid
sequenceDiagram
  participant BK as WhistleBook
  participant RL as WhistleRelay
  participant Any as Anyone
  Note over RL: no onTick arrives (publisher stopped, feed paused,<br/>reactive contract or relay in debt)
  BK->>BK: queued bets stay QUEUED (isClear is false)
  Note over BK: new placeBet reverts PriceStale(age) once age > maxPriceAgeMs
  Any->>BK: processQueue(matchId, maxItems) after q + W + S + maxWaitMs
  BK-->>Any: BetVoided(TIMEOUT), stake refunded
```

Without heartbeats the relay never calls `processQueue`, so a timeout refund needs someone to call it. It is permissionless; the bet slip shows a Refund now button when a bet has timed out.

## Bet state machine (`WhistleBook`)

```mermaid
stateDiagram-v2
  [*] --> QUEUED: placeBet (Whistle book)
  [*] --> MATCHED: placeBet (control book, no bet delay)
  QUEUED --> MATCHED: isClear
  QUEUED --> VOIDED: PLAY_CHANGED · TIMEOUT · MATCH_ABANDONED
  MATCHED --> WON: settleMatched, outcome won
  MATCHED --> LOST: settleMatched, outcome lost
  MATCHED --> CLAIMED: claim on a resolved match, outcome won
  MATCHED --> VOIDED: MATCH_ABANDONED
  WON --> CLAIMED: claim
  VOIDED --> [*]
  LOST --> [*]
  CLAIMED --> [*]
```

A bet still queued when the match resolves is voided with `PLAY_CHANGED`. Refunds and payouts that the token refuses (for example a blacklisted address) are credited to `owed` and withdrawn with `withdrawOwed()`.

## Exchange offer and take state machines (`WhistleExchange`)

```mermaid
stateDiagram-v2
  [*] --> LIVE: postOffer (escrow maker side)
  LIVE --> LIVE: take queued (size reserved) · take voided (size restored)
  LIVE --> LAPSED: Play after posting and persistence = LAPSE
  LIVE --> CANCELLED: cancelOffer (unreserved size freed)
  LIVE --> FILLED: remaining = 0 and reserved = 0
  LAPSED --> [*]: freed escrow to reclaimable
  CANCELLED --> [*]: reclaim (automatic in cancelOffer)
  FILLED --> [*]
```

```mermaid
stateDiagram-v2
  [*] --> QUEUED: take(offerId, size, expectedOdds)
  QUEUED --> MATCHED: isClear
  QUEUED --> VOIDED: PLAY_CHANGED · TIMEOUT · OFFER_GONE · MATCH_ABANDONED
  MATCHED --> SETTLED: settle, pot paid to the winner less commission
  MATCHED --> VOIDED: MATCH_ABANDONED, both sides refunded
  SETTLED --> [*]
  VOIDED --> [*]
```

A lapse offer is treated as gone the moment the mirror's play number passes the one it was posted under, even before `sweepLapsed` or `onPlay` marks it `LAPSED`: `take` refuses it and queued takes on it void with `OFFER_GONE`.

## Guided run

```mermaid
sequenceDiagram
  participant W as Web app
  participant A as API
  participant P as Publisher (conductor)
  participant F as WhistleFeed
  participant Bo as Bots
  participant M as Markets (Base, Unichain)
  W->>A: POST /v1/guided-run
  A->>P: POST /internal/guided (x-internal-token)
  P->>F: t = 0 listMatch (pre-match odds)
  P-->>Bo: guided_start (scorer, winner, guidedStake, snipeStake)
  P->>F: t = 2 s postPlay(KICK_OFF), heartbeats every second
  Bo->>M: maker posts a lapse and a keep offer (Base exchange)
  Bo->>M: kick-off + 4 s and + 6 s, demo wallet backs the winner (Base, Unichain books)
  P-->>Bo: t = 30 s truth: the real goal
  Bo->>M: t + 300 ms courtside snipes: Whistle books, Base exchange, control books
  P->>F: t = 31.5 s postPlay(GOAL), bet stop
  P->>F: t = 35.5 s postPlay(BET_START)
  P->>F: t = 50 s postPlay(FULL_TIME) with the real score
  P-->>Bo: guided_full_time
  Bo->>M: settleMatched / settle, then claim
  W->>A: GET /v1/stream (play, mirrored, bet, offer, guided events)
```

The guided match id is `900000 + n`. The goal is the last goal of a real match, so the score after it is the real final score. The conductor marks a run failed with the reason and abandons the feed match if any of its transactions fails, so queued bets refund.

## Deployment order

```mermaid
flowchart TD
  A[1 DeployFeed on Unichain Sepolia<br/>publisher set] --> B[2 DeployReactive on Lasna<br/>feed address, REACTIVE_FUNDING lREACT<br/>subscriptions in the constructor]
  B --> C[3 to 7 DeployDestination on Base Sepolia<br/>BaseClock, relay with proxy 0x476F…3585 and RC address,<br/>vaults, books, control, exchange, setBook, registerMarket]
  B --> D[3 to 7 DeployDestination on Unichain Sepolia<br/>BlockClock, relay with proxy 0x775c…66C1 and RC address,<br/>vaults, books, control, exchange, setBook, registerMarket]
  C & D --> G[8 WireReactive on Lasna<br/>setRelay 84532 and 1301]
  G --> H[9 Fund: depositTo for the RC on Lasna<br/>and for each relay at its callback proxy]
  H --> I[10 seed vaults, start the backend, first replay]
```

The relay's proxy and reactive contract are immutable, so a wrong address means redeploying the relay. The scripts pin the proxy, system contract and USDC address per chain and refuse a deployments file that disagrees, and `DeployDestination` reads every wiring getter back before recording addresses.

## Data model and API

One SQLite file in WAL mode (`packages/shared/src/db/schema.sql`). Writers: the publisher (runs, matches, plays, ticks, guided runs and steps), the recorder (hops, bets, offers, misses, health) and the bots (snipes, guided steps). The API only reads, apart from forwarding guided-run requests.

| Endpoint | What it returns |
|---|---|
| `GET /v1/healthz` | Liveness |
| `GET /v1/health` | Feed, reactive contract and relay health: last Play, last heartbeat, debt and reserves |
| `GET /v1/matches`, `/v1/matches/:id`, `/v1/matches/:id/timeline` | Live board, match centre, Plays with every hop |
| `GET /v1/latency`, `/v1/evidence`, `/v1/transactions`, `/v1/runs`, `/v1/runs/:id` | Proof page data |
| `GET /v1/bets` | Bets and takes with their transactions |
| `POST /v1/guided-run`, `GET /v1/guided-run/current`, `GET /v1/guided-run/:id` | Guided run |
| `GET /v1/stream` | SSE: `play`, `tick`, `mirrored`, `bet`, `offer`, `health`, `run`, `guided` |

Amounts are strings of USDC base units (6 decimals). Times are Unix ms.
