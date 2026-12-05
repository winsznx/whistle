import { beforeEach, describe, expect, it } from "vitest";
import { encodeFunctionData, getAddress, hexToBigInt, toFunctionSelector, type Address, type Hex } from "viem";
import { CHAIN } from "@whistle/shared";
import {
  callbackProxyAbi,
  whistleBookAbi,
  whistleExchangeAbi,
  whistleFeedAbi,
  whistleReactiveAbi,
  whistleRelayAbi,
} from "@whistle/shared/abi";
import { openDb, type Db } from "@whistle/shared/db";
import { BlockTimeResolver } from "../src/block-time.js";
import type { WatchedContract } from "../src/contracts.js";
import { EventRecorder, takerStake } from "../src/event-recorder.js";
import { MissTracker, type DestinationHop } from "../src/misses.js";
import { RecorderStore } from "../src/store.js";
import { FakeChainRpc, makeLog, silentLog, txHash } from "./helpers.js";

const FEED = getAddress("0x00000000000000000000000000000000000000f1");
const RC = getAddress("0x00000000000000000000000000000000000000c1");
const RELAY_BASE = getAddress("0x00000000000000000000000000000000000000b1");
const RELAY_UNI = getAddress("0x00000000000000000000000000000000000000a1");
const BOOK_BASE = getAddress("0x00000000000000000000000000000000000000b2");
const CONTROL_BASE = getAddress("0x00000000000000000000000000000000000000b3");
const EXCHANGE_BASE = getAddress("0x00000000000000000000000000000000000000b4");
const PROXY_BASE = getAddress("0x476F44b11F5C942c58f4c8E3d0300E5710743585");
const HONEST = getAddress("0x0000000000000000000000000000000000000a01");
const MAKER = getAddress("0x0000000000000000000000000000000000000a02");

const CONTRACTS: WatchedContract[] = [
  { chainId: CHAIN.unichainSepolia, address: FEED, role: "feed" },
  { chainId: CHAIN.unichainSepolia, address: RELAY_UNI, role: "relay" },
  { chainId: CHAIN.lasna, address: RC, role: "reactive" },
  { chainId: CHAIN.baseSepolia, address: RELAY_BASE, role: "relay" },
  { chainId: CHAIN.baseSepolia, address: BOOK_BASE, role: "book" },
  { chainId: CHAIN.baseSepolia, address: CONTROL_BASE, role: "controlBook" },
  { chainId: CHAIN.baseSepolia, address: EXCHANGE_BASE, role: "exchange" },
  { chainId: CHAIN.baseSepolia, address: PROXY_BASE, role: "proxy" },
];

const ON_PLAY = toFunctionSelector(
  "onPlay(address,uint32,uint32,uint8,uint8,uint8,uint8,uint16,bool,uint8,uint64,uint256,uint256)",
);
const ON_TICK = toFunctionSelector("onTick(address,uint64,(uint32,uint32,bool,uint32[3])[],uint256,uint256)");

interface Rig {
  db: Db;
  store: RecorderStore;
  recorder: EventRecorder;
  misses: MissTracker;
  scanned: Map<DestinationHop, number>;
  rpcs: Map<number, FakeChainRpc>;
}

function rig(): Rig {
  const db = openDb(":memory:");
  const store = new RecorderStore(db);
  const scanned = new Map<DestinationHop, number>();
  const misses = new MissTracker({
    store,
    expectedHops: ["reactive", "relay_base", "relay_unichain"],
    missAfterMs: 30_000,
    scannedHeadMs: (hop) => scanned.get(hop) ?? null,
    log: silentLog,
  });
  const rpcs = new Map<number, FakeChainRpc>();
  const clocks = new Map<number, BlockTimeResolver>();
  for (const id of [CHAIN.unichainSepolia, CHAIN.baseSepolia, CHAIN.lasna]) {
    const rpc = new FakeChainRpc(id);
    rpcs.set(id, rpc);
    clocks.set(id, new BlockTimeResolver(rpc, id === CHAIN.baseSepolia, silentLog));
  }
  const tags = new Map<string, string>([
    [HONEST.toLowerCase(), "honest"],
    [MAKER.toLowerCase(), "maker"],
  ]);
  const recorder = new EventRecorder(store, clocks, CONTRACTS, (a) => tags.get(a.toLowerCase()) ?? null, misses, silentLog);
  return { db, store, recorder, misses, scanned, rpcs };
}

function playLog(tx: Hex, block: number, blockMs: number, seq: number): ReturnType<typeof makeLog> {
  return makeLog(
    whistleFeedAbi,
    "Play",
    {
      matchId: 7,
      seq,
      kind: 2,
      team: 1,
      homeGoals: 1,
      awayGoals: 0,
      minute: 23,
      open: false,
      status: 2,
      publisherTsMs: BigInt(blockMs - 300),
      sourceRef: txHash("statsbomb-event"),
    },
    { address: FEED, block, tx, blockMs },
  );
}

function forwarded(originTx: Hex, dest: number, selector: Hex, block: number, blockMs: number, logIndex: number) {
  return makeLog(
    whistleReactiveAbi,
    "Forwarded",
    {
      destChainId: BigInt(dest),
      originTxHash: hexToBigInt(originTx),
      selector,
      matchId: 7,
      seq: 3,
      originBlock: 100n,
    },
    { address: RC, block, tx: txHash(`react-${originTx}`), blockMs, logIndex },
  );
}

function playMirrored(relay: Address, originTx: Hex, block: number, blockMs: number, msField: boolean) {
  return makeLog(
    whistleRelayAbi,
    "PlayMirrored",
    {
      matchId: 7,
      seq: 3,
      kind: 2,
      open: false,
      status: 2,
      homeGoals: 1,
      awayGoals: 0,
      publisherTsMs: 0n,
      localMs: BigInt(blockMs),
      originTxHash: hexToBigInt(originTx),
    },
    { address: relay, block, tx: txHash(`mirror-${relay}-${originTx}`), blockMs, msField },
  );
}

describe("hop correlation by origin tx", () => {
  let r: Rig;
  beforeEach(() => {
    r = rig();
  });

  it("joins feed, reactive and relay hops on the feed tx hash with ms block times", async () => {
    const origin = txHash("play-1");
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [playLog(origin, 100, 1_000_000, 3)], 1_000_050);
    await r.recorder.handleLogs(
      CHAIN.lasna,
      [
        forwarded(origin, CHAIN.baseSepolia, ON_PLAY, 50, 1_002_000, 0),
        forwarded(origin, CHAIN.unichainSepolia, ON_PLAY, 50, 1_002_000, 1),
      ],
      1_002_100,
    );
    await r.recorder.handleLogs(CHAIN.baseSepolia, [playMirrored(RELAY_BASE, origin, 900, 1_003_400, true)], 1_003_450);
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [playMirrored(RELAY_UNI, origin, 103, 1_004_000, false)], 1_004_100);

    const hops = r.db
      .prepare("SELECT hop, kind, chain_id, block_ms, seen_ms FROM hops WHERE origin_tx = ? ORDER BY block_ms")
      .all(origin);
    expect(hops).toEqual([
      { hop: "feed", kind: "play", chain_id: 1301, block_ms: 1_000_000, seen_ms: 1_000_050 },
      { hop: "reactive", kind: "play", chain_id: 5318007, block_ms: 1_002_000, seen_ms: 1_002_100 },
      { hop: "relay_base", kind: "play", chain_id: 84532, block_ms: 1_003_400, seen_ms: 1_003_450 },
      { hop: "relay_unichain", kind: "play", chain_id: 1301, block_ms: 1_004_000, seen_ms: 1_004_100 },
    ]);
    const play = r.db.prepare("SELECT feed_tx, feed_block, feed_block_ms, kind, status, open FROM plays WHERE match_id = 7").get();
    expect(play).toEqual({ feed_tx: origin, feed_block: 100, feed_block_ms: 1_000_000, kind: "GOAL", status: "LIVE", open: 0 });
    expect(r.misses.size).toBe(0);
  });

  it("records tick entries and correlates TickMirrored", async () => {
    const origin = txHash("tick-1");
    const tick = makeLog(
      whistleFeedAbi,
      "Tick",
      {
        publisherTsMs: 5_000n,
        ticks: [{ matchId: 7, seq: 3, open: true, fairOdds: [21_000, 34_000, 41_000] }],
      },
      { address: FEED, block: 10, tx: origin, blockMs: 10_000 },
    );
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [tick], 10_010);
    const mirrored = makeLog(
      whistleRelayAbi,
      "TickMirrored",
      { publisherTsMs: 5_000n, localMs: 11_200n, count: 1, originTxHash: hexToBigInt(origin) },
      { address: RELAY_BASE, block: 500, tx: txHash("tm"), blockMs: 11_200, msField: true },
    );
    await r.recorder.handleLogs(CHAIN.baseSepolia, [mirrored], 11_250);
    const row = r.db.prepare("SELECT publisher_ms, match_count, entries, feed_block_ms FROM ticks WHERE feed_tx = ?").get(origin) as {
      entries: string;
    };
    expect(row).toMatchObject({ publisher_ms: 5_000, match_count: 1, feed_block_ms: 10_000 });
    expect(JSON.parse(row.entries)).toEqual([{ matchId: 7, seq: 3, open: true, fairOdds: [21_000, 34_000, 41_000] }]);
    const hop = r.db.prepare("SELECT kind, block_ms FROM hops WHERE origin_tx = ? AND hop = 'relay_base'").get(origin);
    expect(hop).toEqual({ kind: "tick", block_ms: 11_200 });
  });

  it("falls back to the Base header timestampMs when the log has no blockTimestampMs", async () => {
    const origin = txHash("play-2");
    r.rpcs.get(CHAIN.baseSepolia)?.headers.set(901, { number: "0x385", timestamp: "0x3e8", timestampMs: "0xf4628" });
    const entry = playMirrored(RELAY_BASE, origin, 901, 0, false);
    delete entry.blockTimestamp;
    await r.recorder.handleLogs(CHAIN.baseSepolia, [entry], 2);
    const hop = r.db.prepare("SELECT block_ms FROM hops WHERE origin_tx = ?").get(origin);
    expect(hop).toEqual({ block_ms: 0xf4628 });
  });
});

describe("miss detection", () => {
  it("reports a missing callback only after the destination is scanned past 30 s, then marks it late", async () => {
    const r = rig();
    const origin = txHash("play-miss");
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [playLog(origin, 100, 1_000_000, 3)], 1_000_050);
    await r.recorder.handleLogs(CHAIN.lasna, [forwarded(origin, CHAIN.baseSepolia, ON_PLAY, 50, 1_002_000, 0)], 1_002_100);
    await r.recorder.handleLogs(CHAIN.baseSepolia, [playMirrored(RELAY_BASE, origin, 900, 1_003_400, true)], 1_003_450);

    r.scanned.set("relay_unichain", 1_020_000);
    expect(r.misses.check(1_040_000)).toBe(0);
    r.scanned.set("relay_unichain", 1_031_000);
    expect(r.misses.check(1_040_000)).toBe(1);
    expect(r.misses.check(1_041_000)).toBe(0);

    const miss = r.db.prepare("SELECT origin_tx, chain_id, kind, detail FROM misses").get() as Record<string, unknown>;
    expect(miss).toMatchObject({ origin_tx: origin, chain_id: 1301, kind: "MISSING_CALLBACK" });
    expect(String(miss.detail)).toContain("Unichain Sepolia");

    await r.recorder.handleLogs(CHAIN.unichainSepolia, [playMirrored(RELAY_UNI, origin, 150, 1_045_000, false)], 1_045_100);
    const late = r.db.prepare("SELECT kind, detail FROM misses").get() as { kind: string; detail: string };
    expect(late.kind).toBe("LATE_CALLBACK");
    expect(late.detail).toContain("45.0 s after the feed block, outside the 30 s window");
  });

  it("judges the deadline on the destination chain's scanned block time, not the local clock", async () => {
    const r = rig();
    const origin = txHash("play-clock");
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [playLog(origin, 100, 1_000_000, 3)], 1_000_050);
    await r.recorder.handleLogs(CHAIN.lasna, [forwarded(origin, CHAIN.baseSepolia, ON_PLAY, 50, 1_002_000, 0)], 1_002_100);
    await r.recorder.handleLogs(CHAIN.baseSepolia, [playMirrored(RELAY_BASE, origin, 900, 1_003_400, true)], 1_003_450);

    r.scanned.set("relay_unichain", 1_029_000);
    const localClockFarAhead = r.misses.check(9_000_000);
    r.scanned.set("relay_unichain", 1_030_000);
    const localClockBehind = r.misses.check(1_010_000);

    expect({ localClockFarAhead, localClockBehind }).toEqual({ localClockFarAhead: 0, localClockBehind: 1 });
  });

  it("records TickOutOfOrder as an informational miss without reporting the callback missing", async () => {
    const r = rig();
    const origin = txHash("tick-out-of-order");
    const tick = makeLog(whistleFeedAbi, "Tick", { publisherTsMs: 5_000n, ticks: [] }, { address: FEED, block: 10, tx: origin, blockMs: 10_000 });
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [tick], 10_010);
    const relayTx = txHash("relay-ooo");
    const skipped = makeLog(
      whistleRelayAbi,
      "TickOutOfOrder",
      { matchId: 7, seq: 3, lastTickPublisherMs: 6_000n, gotPublisherMs: 5_000n, originTxHash: hexToBigInt(origin) },
      { address: RELAY_BASE, block: 500, tx: relayTx, blockMs: 11_200, msField: true, logIndex: 0 },
    );
    const mirrored = makeLog(
      whistleRelayAbi,
      "TickMirrored",
      { publisherTsMs: 5_000n, localMs: 11_200n, count: 1, originTxHash: hexToBigInt(origin) },
      { address: RELAY_BASE, block: 500, tx: relayTx, blockMs: 11_200, msField: true, logIndex: 1 },
    );
    await r.recorder.handleLogs(CHAIN.baseSepolia, [skipped, mirrored], 11_250);
    r.scanned.set("relay_base", 100_000);
    r.misses.check(100_000);
    const rows = r.db.prepare("SELECT chain_id, kind, origin_tx FROM misses WHERE chain_id = 84532 ORDER BY id").all();
    expect(rows).toEqual([{ chain_id: 84532, kind: "TICK_OUT_OF_ORDER", origin_tx: origin }]);
  });

  it("does not report a hop that was recorded before the feed transaction itself", async () => {
    const r = rig();
    const origin = txHash("play-early");
    await r.recorder.handleLogs(CHAIN.lasna, [forwarded(origin, CHAIN.baseSepolia, ON_PLAY, 50, 1_001_000, 0)], 1_001_100);
    await r.recorder.handleLogs(CHAIN.baseSepolia, [playMirrored(RELAY_BASE, origin, 900, 1_002_000, true)], 1_002_050);
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [playLog(origin, 100, 1_000_000, 3), playMirrored(RELAY_UNI, origin, 100, 1_000_000, false)], 1_003_000);

    for (const hop of ["reactive", "relay_base", "relay_unichain"] as const) r.scanned.set(hop, 1_040_000);
    expect([r.misses.check(1_040_000), r.misses.size, r.db.prepare("SELECT COUNT(*) FROM misses").pluck().get()]).toEqual([0, 0, 0]);
  });

  it("records CallbackFailure from the proxy with the decoded origin and does not double count it as missing", async () => {
    const r = rig();
    const origin = txHash("tick-fail");
    const tick = makeLog(
      whistleFeedAbi,
      "Tick",
      { publisherTsMs: 1n, ticks: [] },
      { address: FEED, block: 10, tx: origin, blockMs: 10_000 },
    );
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [tick], 10_001);
    const payload = encodeFunctionData({
      abi: whistleRelayAbi,
      functionName: "onTick",
      args: [RC, 1n, [], hexToBigInt(origin), 10n],
    });
    expect(payload.slice(0, 10)).toBe(ON_TICK);
    const failure = makeLog(
      callbackProxyAbi,
      "CallbackFailure",
      { target_: RELAY_BASE, payload_: payload },
      { address: PROXY_BASE, block: 600, tx: txHash("deliver"), blockMs: 12_000, msField: true },
    );
    await r.recorder.handleLogs(CHAIN.baseSepolia, [failure], 12_001);
    r.scanned.set("relay_base", 100_000);
    r.scanned.set("relay_unichain", 100_000);
    r.scanned.set("reactive", 100_000);
    r.misses.check(100_000);
    const rows = r.db.prepare("SELECT chain_id, kind, origin_tx FROM misses ORDER BY id").all();
    expect(rows).toEqual([
      { chain_id: 84532, kind: "CALLBACK_FAILURE", origin_tx: origin },
      { chain_id: 5318007, kind: "MISSING_REACTIVE", origin_tx: origin },
      { chain_id: 1301, kind: "MISSING_CALLBACK", origin_tx: origin },
    ]);
  });

  it("rebuilds pending origins from the database after a restart", async () => {
    const r = rig();
    const origin = txHash("restart");
    await r.recorder.handleLogs(CHAIN.unichainSepolia, [playLog(origin, 100, 1_000_000, 3)], 1_000_050);
    const fresh = new MissTracker({
      store: r.store,
      expectedHops: ["reactive", "relay_base", "relay_unichain"],
      missAfterMs: 30_000,
      scannedHeadMs: () => 2_000_000,
      log: silentLog,
    });
    fresh.restore(0);
    expect(fresh.size).toBe(1);
    expect(fresh.check(2_000_000)).toBe(3);
  });
});

describe("bets and offers", () => {
  it("tracks a book bet through queue, match, settle and claim without moving backwards", async () => {
    const r = rig();
    const at = { address: BOOK_BASE, msField: true };
    const queued = makeLog(
      whistleBookAbi,
      "BetQueued",
      {
        betId: 1n,
        bettor: HONEST,
        matchId: 7,
        outcome: 0,
        stake: 2_000_000n,
        odds: 25_000,
        seq: 3,
        queuedAtMs: 5_000n,
        dueAtMs: 8_500n,
      },
      { ...at, block: 10, tx: txHash("q") },
    );
    const matched = makeLog(
      whistleBookAbi,
      "BetMatched",
      { betId: 1n, matchId: 7, matchedAtMs: 9_100n, clearingTickMs: 8_600n },
      { ...at, block: 12, tx: txHash("m") },
    );
    await r.recorder.handleLogs(CHAIN.baseSepolia, [queued, matched], 1);
    await r.recorder.handleLogs(CHAIN.baseSepolia, [{ ...queued, blockHash: txHash("reorg") }], 2);
    let bet = r.db.prepare("SELECT * FROM bets").get() as Record<string, unknown>;
    expect(bet).toMatchObject({
      chain_id: 84532,
      market: BOOK_BASE.toLowerCase(),
      bet_id: 1,
      kind: "book",
      is_control: 0,
      bot_tag: "honest",
      state: "MATCHED",
      stake: 2_000_000,
      queued_ms: 5_000,
      due_ms: 8_500,
      matched_ms: 9_100,
      clearing_tick_ms: 8_600,
      final_tx: txHash("m"),
    });
    const settled = makeLog(
      whistleBookAbi,
      "BetSettled",
      { betId: 1n, matchId: 7, won: true, atMs: 20_000n },
      { ...at, block: 30, tx: txHash("s") },
    );
    const claimed = makeLog(
      whistleBookAbi,
      "Claimed",
      { betId: 1n, bettor: HONEST, amount: 5_000_000n },
      { ...at, block: 31, tx: txHash("c") },
    );
    await r.recorder.handleLogs(CHAIN.baseSepolia, [settled], 3);
    bet = r.db.prepare("SELECT state, payout, settled_ms FROM bets").get() as Record<string, unknown>;
    expect(bet).toEqual({ state: "WON", payout: 5_000_000, settled_ms: 20_000 });
    await r.recorder.handleLogs(CHAIN.baseSepolia, [claimed, { ...matched, blockHash: txHash("again") }], 4);
    bet = r.db.prepare("SELECT state, final_tx FROM bets").get() as Record<string, unknown>;
    expect(bet).toEqual({ state: "CLAIMED", final_tx: txHash("c") });
  });

  it("marks control bets and voids with reasons", async () => {
    const r = rig();
    const tx = txHash("control");
    const logs = [
      makeLog(
        whistleBookAbi,
        "BetQueued",
        { betId: 4n, bettor: HONEST, matchId: 7, outcome: 2, stake: 1n, odds: 30_000, seq: 3, queuedAtMs: 1n, dueAtMs: 1n },
        { address: CONTROL_BASE, block: 5, tx, logIndex: 0, msField: true },
      ),
      makeLog(
        whistleBookAbi,
        "BetMatched",
        { betId: 4n, matchId: 7, matchedAtMs: 1n, clearingTickMs: 0n },
        { address: CONTROL_BASE, block: 5, tx, logIndex: 1, msField: true },
      ),
      makeLog(
        whistleBookAbi,
        "BetQueued",
        { betId: 4n, bettor: HONEST, matchId: 7, outcome: 2, stake: 1n, odds: 30_000, seq: 3, queuedAtMs: 1n, dueAtMs: 4n },
        { address: BOOK_BASE, block: 5, tx: txHash("w"), logIndex: 2, msField: true },
      ),
      makeLog(
        whistleBookAbi,
        "BetVoided",
        { betId: 4n, matchId: 7, reason: 1, atMs: 3n },
        { address: BOOK_BASE, block: 6, tx: txHash("v"), msField: true },
      ),
    ];
    await r.recorder.handleLogs(CHAIN.baseSepolia, logs, 1);
    const rows = r.db.prepare("SELECT market, is_control, state, void_reason FROM bets ORDER BY market").all();
    expect(rows).toEqual([
      { market: BOOK_BASE.toLowerCase(), is_control: 0, state: "VOIDED", void_reason: "PLAY_CHANGED" },
      { market: CONTROL_BASE.toLowerCase(), is_control: 1, state: "MATCHED", void_reason: null },
    ]);
  });

  it("records offers with bot tags and takes priced from the offer", async () => {
    const r = rig();
    const at = { address: EXCHANGE_BASE, msField: true };
    const logs = [
      makeLog(
        whistleExchangeAbi,
        "OfferPosted",
        { offerId: 2n, maker: MAKER, matchId: 7, outcome: 1, side: 1, odds: 32_000, size: 5_000_000n, persistence: 0, seqPosted: 3 },
        { ...at, block: 1, tx: txHash("post") },
      ),
      makeLog(
        whistleExchangeAbi,
        "TakeQueued",
        { takeId: 9n, offerId: 2n, taker: HONEST, size: 1_000_000n, seq: 3, queuedAtMs: 10n, dueAtMs: 3_510n },
        { ...at, block: 2, tx: txHash("take") },
      ),
      makeLog(whistleExchangeAbi, "OfferLapsed", { offerId: 2n, matchId: 7, atSeq: 4 }, { ...at, block: 3, tx: txHash("lapse") }),
      makeLog(whistleExchangeAbi, "TakeVoided", { takeId: 9n, reason: 4, atMs: 3_600n }, { ...at, block: 4, tx: txHash("tv") }),
    ];
    await r.recorder.handleLogs(CHAIN.baseSepolia, logs, 1);
    expect(r.db.prepare("SELECT bot_tag, side, persistence, state, lapsed_seq, size FROM offers").get()).toEqual({
      bot_tag: "maker",
      side: "LAY",
      persistence: "LAPSE",
      state: "LAPSED",
      lapsed_seq: 4,
      size: 5_000_000,
    });
    expect(r.db.prepare("SELECT kind, match_id, outcome, odds, stake, state, void_reason FROM bets").get()).toEqual({
      kind: "exchange_take",
      match_id: 7,
      outcome: 1,
      odds: 32_000,
      stake: 1_000_000,
      state: "VOIDED",
      void_reason: "OFFER_GONE",
    });
  });

  it("prices a lay take as size x (odds - 1) rounded up", () => {
    expect(takerStake("LAY", 1_000_000n, 32_000)).toBe(1_000_000n);
    expect(takerStake("BACK", 1_000_000n, 32_000)).toBe(2_200_000n);
    expect(takerStake("BACK", 3n, 15_001)).toBe(2n);
  });
});
