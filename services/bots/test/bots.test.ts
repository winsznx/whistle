import { describe, expect, it } from "vitest";
import { insertGuidedRun } from "@whistle/shared/db";
import { BotsStore } from "../src/bots-store.js";
import { Courtside } from "../src/courtside.js";
import { GuidedActor } from "../src/guided.js";
import { HonestBettor } from "../src/honest.js";
import { Maker } from "../src/maker.js";
import { Refunder } from "../src/refunder.js";
import { PERSISTENCE, SIDE } from "../src/strategy.js";
import { BASE, UNI, accounts, fakeChains, liveDb, seqRand, silentLog } from "./fake-ops.js";

const NOW = 1_800_000_000_000;

describe("honest bettor", () => {
  it("places a checked book bet on a live open match at quote - 2%", async () => {
    // #given
    const { ops, base } = fakeChains();
    const bettor = new HonestBettor({ ops, account: accounts.honest, store: new BotsStore(liveDb(NOW)), log: silentLog, rand: seqRand([0, 0.4, 0.1]), now: () => NOW });

    // #when
    const result = await bettor.arrival(84532, "book");

    // #then
    expect({ status: result.status, call: base.sent[0] }).toEqual({
      status: "sent",
      call: { fn: "placeBet", from: accounts.honest.address, to: BASE.book, args: { matchId: 7, outcome: 0, stake: 1_100_000n, minOdds: 19_012 }, mode: "checked" },
    });
  });

  it("never bets on the guided match", async () => {
    const { ops, base } = fakeChains();
    const db = liveDb(NOW);
    db.prepare("DELETE FROM plays WHERE match_id = 7").run();
    const bettor = new HonestBettor({ ops, account: accounts.honest, store: new BotsStore(db), log: silentLog, now: () => NOW });
    expect([await bettor.arrival(84532, "book"), base.sent.length]).toEqual([{ status: "skipped", reason: "no live match" }, 0]);
  });

  it("waits out bet stops and stale heartbeats", async () => {
    const { ops, base } = fakeChains();
    const bettor = new HonestBettor({ ops, account: accounts.honest, store: new BotsStore(liveDb(NOW)), log: silentLog, now: () => NOW });
    base.mirrorView = { ...base.mirrorView, open: false };
    const closed = await bettor.arrival(84532, "book");
    base.mirrorView = { ...base.mirrorView, open: true };
    base.ageMs = 9_000;
    const stale = await bettor.arrival(84532, "book");
    expect([closed, stale]).toEqual([
      { status: "skipped", reason: "market closed" },
      { status: "skipped", reason: "heartbeat stale" },
    ]);
  });

  it("takes the best back offer on the exchange, sized to what is left", async () => {
    const { ops, uni } = fakeChains();
    uni.offers = [
      { offerId: 11n, maker: accounts.maker.address, outcome: 0, side: SIDE.LAY, odds: 19_000, sizeRemaining: 700_000n, live: true },
      { offerId: 12n, maker: accounts.maker.address, outcome: 0, side: SIDE.LAY, odds: 18_000, sizeRemaining: 9_000_000n, live: true },
    ];
    const bettor = new HonestBettor({ ops, account: accounts.honest, store: new BotsStore(liveDb(NOW)), log: silentLog, rand: seqRand([0, 0.9, 0.1]), now: () => NOW });
    await bettor.arrival(1301, "exchange");
    expect(uni.sent[0]?.args).toEqual({ offerId: 11n, size: 700_000n, expectedOdds: 19_000 });
  });

  it("skips a market where it already has the most queued items allowed for the match", async () => {
    const { ops, base } = fakeChains();
    base.room.set(`${BASE.book!.toLowerCase()}:7`, 0);
    const bettor = new HonestBettor({ ops, account: accounts.honest, store: new BotsStore(liveDb(NOW)), log: silentLog, rand: seqRand([0, 0.4, 0.1]), now: () => NOW });
    expect([await bettor.arrival(84532, "book"), base.sent.length]).toEqual([{ status: "skipped", reason: "queue limit per account reached" }, 0]);
  });

  it("skips when the wallet cannot pay the minimum stake", async () => {
    const { ops, base } = fakeChains();
    base.balance = 600_000n;
    const bettor = new HonestBettor({ ops, account: accounts.honest, store: new BotsStore(liveDb(NOW)), log: silentLog, now: () => NOW });
    expect(await bettor.arrival(84532, "book")).toEqual({ status: "skipped", reason: "balance too low" });
  });

  it("reports a bet the chain would reject without sending it", async () => {
    const { ops, base } = fakeChains();
    base.reject = "PriceStale(5000)";
    const bettor = new HonestBettor({ ops, account: accounts.honest, store: new BotsStore(liveDb(NOW)), log: silentLog, now: () => NOW });
    expect(await bettor.arrival(84532, "book")).toEqual({ status: "skipped", reason: "rejected: PriceStale(5000)" });
  });
});

describe("courtside bot", () => {
  function setup(): { courtside: Courtside; store: BotsStore; db: ReturnType<typeof liveDb>; base: ReturnType<typeof fakeChains>["base"]; uni: ReturnType<typeof fakeChains>["uni"]; slept: number[] } {
    const { ops, base, uni } = fakeChains();
    const db = liveDb(NOW);
    db.prepare(
      `INSERT INTO offers (chain_id, offer_id, maker, match_id, outcome, side, odds, size, persistence, seq_posted, state)
       VALUES (84532, 5, ?, 7, 2, 'LAY', 40000, 5000000, 'KEEP', 2, 'LIVE'), (84532, 6, ?, 7, 2, 'LAY', 41000, 1000000, 'LAPSE', 2, 'LIVE')`,
    ).run(accounts.maker.address, accounts.maker.address);
    const store = new BotsStore(db);
    const slept: number[] = [];
    const courtside = new Courtside({
      ops,
      account: accounts.courtside,
      store,
      log: silentLog,
      now: () => NOW,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    return { courtside, store, db, base, uni, slept };
  }

  it("sends the same bet to all five markets 300 ms after a favourable event and records each snipe", async () => {
    // #given
    const { courtside, db, base, uni, slept } = setup();

    // #when
    const outcomes = await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "GOAL", team: 2, trueMs: NOW - 100 });

    // #then
    const snipes = db.prepare("SELECT run_id, chain_id, market, is_control, bet_id, result, true_ms, sent_ms FROM snipes ORDER BY id").all();
    expect({
      slept,
      base: base.sent.map((c) => [c.fn, c.to, c.mode]),
      uni: uni.sent.map((c) => [c.fn, c.to]),
      take: base.sent.find((c) => c.fn === "take")?.args,
      book: base.sent.find((c) => c.fn === "placeBet")?.args,
      results: outcomes.map((o) => o.result),
      snipes: snipes.length,
      first: snipes[0],
    }).toEqual({
      slept: [200],
      base: [
        ["placeBet", BASE.book, "fast"],
        ["take", BASE.exchange, "fast"],
        ["placeBet", BASE.controlBook, "fast"],
      ],
      uni: [
        ["placeBet", UNI.book],
        ["placeBet", UNI.controlBook],
      ],
      take: { offerId: 6n, size: 1_000_000n, expectedOdds: 41_000 },
      book: { matchId: 7, outcome: 2, stake: 2_000_000n, minOdds: 10_100 },
      results: ["QUEUED", "QUEUED", "QUEUED", "QUEUED", "QUEUED"],
      snipes: 5,
      first: { run_id: "run-1", chain_id: 84532, market: BASE.book?.toLowerCase(), is_control: 0, bet_id: 1, result: "QUEUED", true_ms: NOW - 100, sent_ms: NOW },
    });
  });

  it("skips only the markets where it is at the per-account queue limit", async () => {
    const { courtside, base, uni } = setup();
    base.room.set(`${BASE.book!.toLowerCase()}:7`, 0);
    base.room.set(`${BASE.exchange!.toLowerCase()}:7`, 0);
    const outcomes = await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "GOAL", team: 2, trueMs: NOW - 100 });
    expect({ base: base.sent.map((c) => c.to), uni: uni.sent.length, outcomes: outcomes.length }).toEqual({ base: [BASE.controlBook], uni: 2, outcomes: 3 });
  });

  it("ignores events that favour no outcome", async () => {
    const { courtside, base } = setup();
    const out = await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "HALF_TIME", team: 0, trueMs: NOW });
    expect([out, base.sent.length]).toEqual([[], 0]);
  });

  it("records a snipe the chain refused as rejected, with no bet", async () => {
    const { courtside, db, uni } = setup();
    uni.reject = "MarketClosed(7)";
    await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "RED_CARD", team: 1, trueMs: NOW - 400 });
    const rows = db.prepare("SELECT result, bet_id FROM snipes WHERE chain_id = 1301").all();
    expect(rows).toEqual([
      { result: "REJECTED", bet_id: null },
      { result: "REJECTED", bet_id: null },
    ]);
  });

  it("writes a snipe_sent step per market during a guided run", async () => {
    const { courtside, db } = setup();
    await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "GOAL", team: 2, trueMs: NOW - 400, guidedId: "g-1" });
    const steps = db.prepare("SELECT step, chain_id, detail FROM guided_steps WHERE guided_id = 'g-1' ORDER BY id").all() as Array<{ step: string; detail: string }>;
    expect([steps.length, steps.every((s) => s.step === "snipe_sent"), steps.map((s) => s.detail)[1]]).toEqual([5, true, "Courtside bot: Whistle exchange (Base Sepolia)"]);
  });

  it("snipes the guided goal with the stake from guided_start and regular goals with 2 USDC", async () => {
    const { courtside, base, uni } = setup();
    courtside.onGuidedStart({ type: "guided_start", guidedId: "g-1", matchId: 7, scorer: "away", winner: "AWAY", guidedStake: "500000", snipeStake: "1000000" });
    await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "GOAL", team: 2, trueMs: NOW - 400, guidedId: "g-1" });
    const stakes = () => [...base.sent, ...uni.sent].filter((c) => c.fn === "placeBet").map((c) => (c.args as { stake: bigint }).stake);
    expect(stakes()).toEqual(Array(4).fill(1_000_000n));

    base.sent.length = 0;
    uni.sent.length = 0;
    courtside.onGuidedEnd("g-1");
    await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "GOAL", team: 2, trueMs: NOW - 400, guidedId: "g-1" });
    await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "GOAL", team: 2, trueMs: NOW - 400 });
    expect(stakes()).toEqual(Array(8).fill(2_000_000n));
  });

  it("links snipes to recorded bets and the sniped Play when reconciling", async () => {
    const { courtside, db, store } = setup();
    await courtside.onTruth({ type: "truth", runId: "run-1", matchId: 7, playKind: "GOAL", team: 2, trueMs: NOW - 100 });
    db.prepare(`INSERT INTO plays (run_id, match_id, seq, kind, team, home_goals, away_goals, minute, open, true_ms) VALUES ('run-1', 7, 3, 'GOAL', 2, 0, 1, 10, 0, ?)`).run(NOW - 100);
    db.prepare(
      `INSERT INTO bets (chain_id, market, bet_id, kind, is_control, bettor, match_id, outcome, stake, odds, seq, state, void_reason, payout)
       VALUES (84532, ?, 1, 'book', 0, ?, 7, 2, 2000000, 40000, 2, 'VOIDED', 'PLAY_CHANGED', NULL),
              (84532, ?, 3, 'book', 1, ?, 7, 2, 2000000, 40000, 2, 'WON', NULL, 8000000)`,
    ).run(BASE.book?.toLowerCase(), accounts.courtside.address, BASE.controlBook?.toLowerCase(), accounts.courtside.address);
    store.reconcileSnipes();
    const rows = db.prepare("SELECT market, result, pnl, play_seq FROM snipes WHERE chain_id = 84532 AND bet_id IN (1, 3) ORDER BY bet_id").all();
    expect(rows).toEqual([
      { market: BASE.book?.toLowerCase(), result: "VOIDED", pnl: 0, play_seq: 3 },
      { market: BASE.controlBook?.toLowerCase(), result: "WON", pnl: 6_000_000, play_seq: 3 },
    ]);
  });
});

describe("maker bot", () => {
  it("posts both sides of every outcome on each chain's exchange and keeps them on the next pass", async () => {
    // #given
    const { ops, base, uni } = fakeChains();
    const maker = new Maker({ ops, account: accounts.maker, store: new BotsStore(liveDb(NOW)), log: silentLog, now: () => NOW });

    // #when
    const first = await maker.maintainOnce();
    await Promise.resolve();
    const second = await maker.maintainOnce();

    // #then
    expect({
      first: first.posted,
      second: [second.posted, second.kept],
      persistence: base.sent.map((c) => (c.args as { persistence: number }).persistence),
      uniCount: uni.sent.length,
    }).toEqual({
      first: 12,
      second: [0, 12],
      persistence: [PERSISTENCE.LAPSE, PERSISTENCE.KEEP, PERSISTENCE.KEEP, PERSISTENCE.LAPSE, PERSISTENCE.LAPSE, PERSISTENCE.KEEP],
      uniCount: 6,
    });
  });

  it("reposts an offer after it lapses", async () => {
    const { ops, base } = fakeChains();
    const maker = new Maker({ ops, account: accounts.maker, store: new BotsStore(liveDb(NOW)), log: silentLog, now: () => NOW });
    await maker.maintainOnce();
    await Promise.resolve();
    base.offers = [{ offerId: 1n, maker: accounts.maker.address, outcome: 0, side: SIDE.LAY, odds: 19_400, sizeRemaining: 5_000_000n, live: false }];
    const again = await maker.maintainOnce();
    expect([again.posted, base.sent.at(-1)?.args]).toEqual([1, { matchId: 7, outcome: 0, side: SIDE.LAY, odds: 19_400, size: 5_000_000n, persistence: PERSISTENCE.LAPSE }]);
  });

  it("stays out of closed markets and reclaims lapsed escrow", async () => {
    const { ops, base, uni } = fakeChains();
    base.mirrorView = { ...base.mirrorView, open: false };
    uni.mirrorView = { ...uni.mirrorView, open: false };
    base.reclaimableAmount = 3_000_000n;
    const maker = new Maker({ ops, account: accounts.maker, store: new BotsStore(liveDb(NOW)), log: silentLog, now: () => NOW });
    const result = await maker.maintainOnce();
    expect([result.posted, base.sent.map((c) => c.fn)]).toEqual([0, ["reclaim"]]);
  });
});

describe("guided run actions", () => {
  it("posts a LAPSE and a KEEP offer and backs the winner on both books after kickoff", async () => {
    // #given
    const { ops, base, uni } = fakeChains();
    const db = liveDb(NOW);
    insertGuidedRun(db, { id: "g-1", run_id: null, match_id: 900001, requested_ms: NOW, started_ms: NOW, ended_ms: null, status: "running", step: null, detail: null });
    const slept: number[] = [];
    const actor = new GuidedActor({ ops, demo: accounts.demo, maker: accounts.maker, store: new BotsStore(db), log: silentLog, now: () => NOW, sleep: async (ms) => void slept.push(ms) });

    // #when
    await actor.onStart({ type: "guided_start", guidedId: "g-1", matchId: 900001, scorer: "away", winner: "AWAY", kickoffMs: NOW + 2_000 });

    // #then
    const steps = db.prepare("SELECT step, chain_id, tx IS NOT NULL AS has_tx, detail FROM guided_steps WHERE guided_id = 'g-1' ORDER BY id").all();
    expect({
      offers: base.sent.filter((c) => c.fn === "postOffer").map((c) => c.args),
      bets: [...base.sent, ...uni.sent].filter((c) => c.fn === "placeBet").map((c) => [c.to, c.from, (c.args as { outcome: number }).outcome]),
      slept: slept.sort((x, y) => x - y),
      steps: steps.length,
    }).toEqual({
      offers: [
        { matchId: 900001, outcome: 2, side: SIDE.LAY, odds: 38_800, size: 5_000_000n, persistence: PERSISTENCE.LAPSE },
        { matchId: 900001, outcome: 2, side: SIDE.LAY, odds: 38_800, size: 5_000_000n, persistence: PERSISTENCE.KEEP },
      ],
      bets: [
        [BASE.book, accounts.demo.address, 2],
        [UNI.book, accounts.demo.address, 2],
      ],
      slept: [6_000, 8_000],
      steps: 4,
    });
  });

  it("places the guided bet with the stake from guided_start", async () => {
    const { ops, base, uni } = fakeChains();
    const db = liveDb(NOW);
    const actor = new GuidedActor({ ops, demo: accounts.demo, maker: accounts.maker, store: new BotsStore(db), log: silentLog, now: () => NOW, sleep: async () => undefined });
    await actor.onStart({ type: "guided_start", guidedId: "g-3", matchId: 900001, scorer: "away", winner: "AWAY", kickoffMs: NOW, guidedStake: "500000", snipeStake: "1000000" });
    const stakes = [...base.sent, ...uni.sent].filter((c) => c.fn === "placeBet").map((c) => (c.args as { stake: bigint }).stake);
    expect(stakes).toEqual([500_000n, 500_000n]);
  });

  it("does not place the guided bet on a book where the demo wallet is at the queue limit", async () => {
    const { ops, base, uni } = fakeChains();
    base.room.set(`${BASE.book!.toLowerCase()}:900001`, 0);
    const db = liveDb(NOW);
    const actor = new GuidedActor({ ops, demo: accounts.demo, maker: accounts.maker, store: new BotsStore(db), log: silentLog, now: () => NOW, sleep: async () => undefined });
    await actor.onStart({ type: "guided_start", guidedId: "g-4", matchId: 900001, scorer: "away", winner: "AWAY", kickoffMs: NOW, guidedStake: "500000", snipeStake: "1000000" });
    const bets = (c: { fn: string }[]) => c.filter((x) => x.fn === "placeBet").length;
    const step = db.prepare("SELECT detail FROM guided_steps WHERE guided_id = 'g-4' AND step = 'honest_bet_queued' AND chain_id = 84532").pluck().get();
    expect({ base: bets(base.sent), uni: bets(uni.sent), step }).toEqual({
      base: 0,
      uni: 1,
      step: "Guided bet not placed on Base Sepolia: demo wallet at the queue limit for this match",
    });
  });

  it("settles all four books and the exchange after full time, then claims the winning bet", async () => {
    const { ops, base, uni } = fakeChains();
    const db = liveDb(NOW);
    const actor = new GuidedActor({ ops, demo: accounts.demo, maker: accounts.maker, store: new BotsStore(db), log: silentLog, now: () => NOW, sleep: async () => undefined });
    await actor.onStart({ type: "guided_start", guidedId: "g-2", matchId: 900001, scorer: "home", winner: "HOME", kickoffMs: NOW });
    base.mirrorView = { ...base.mirrorView, status: 4, open: false };
    uni.mirrorView = { ...uni.mirrorView, status: 4, open: false };
    const baseBetId = BigInt(base.sent.findIndex((c) => c.fn === "placeBet") + 1);
    base.betStates.set(baseBetId, 4);
    await actor.onFullTime({ type: "guided_full_time", guidedId: "g-2", matchId: 900001 });
    const steps = db.prepare("SELECT step, chain_id FROM guided_steps WHERE guided_id = 'g-2' AND step IN ('settled','claimed') ORDER BY id").all();
    expect({
      base: base.sent.filter((c) => c.fn !== "postOffer" && c.fn !== "placeBet").map((c) => [c.fn, c.to]),
      uni: uni.sent.filter((c) => c.fn !== "placeBet").map((c) => [c.fn, c.to]),
      steps,
    }).toEqual({
      base: [
        ["settleMatched", BASE.book],
        ["settleMatched", BASE.controlBook],
        ["settle", BASE.exchange],
        ["claim", BASE.book],
      ],
      uni: [
        ["settleMatched", UNI.book],
        ["settleMatched", UNI.controlBook],
      ],
      steps: [
        { step: "settled", chain_id: 84532 },
        { step: "settled", chain_id: 84532 },
        { step: "settled", chain_id: 84532 },
        { step: "claimed", chain_id: 84532 },
        { step: "settled", chain_id: 1301 },
        { step: "settled", chain_id: 1301 },
        { step: "claimed", chain_id: 1301 },
      ],
    });
  });
});

describe("refunder", () => {
  function withQueuedBet(dueMs: number, state = "QUEUED", cursorMs: number | null = NOW - 1_000) {
    const db = liveDb(NOW);
    db.prepare(
      `INSERT INTO bets (chain_id, market, bet_id, kind, is_control, bettor, match_id, outcome, stake, odds, seq, queued_ms, due_ms, state)
       VALUES (84532, lower(?), 1, 'book', 0, '0xabc', 7, 0, 1000000, 20000, 2, ?, ?, ?)`,
    ).run(BASE.book, dueMs - 3_500, dueMs, state);
    if (cursorMs !== null) db.prepare("INSERT INTO recorder_cursors (chain_id, block, updated_ms) VALUES (84532, 1, ?)").run(cursorMs);
    return db;
  }

  it("does nothing while the recorder cursor for the chain is older than 30 s", async () => {
    const { ops, base } = fakeChains();
    base.queued.set(`${BASE.book!.toLowerCase()}:7`, 1);
    const stale = new Refunder({ ops, account: accounts.honest, store: new BotsStore(withQueuedBet(NOW - 60_000, "QUEUED", NOW - 31_000)), log: silentLog, now: () => NOW });
    const never = new Refunder({ ops, account: accounts.honest, store: new BotsStore(withQueuedBet(NOW - 60_000, "QUEUED", null)), log: silentLog, now: () => NOW });
    expect([await stale.sweep(), await never.sweep(), base.sent.length]).toEqual([0, 0, 0]);
  });

  it("waits 30 s before repeating a processQueue that cleared nothing", async () => {
    const { ops, base } = fakeChains();
    base.queued.set(`${BASE.book!.toLowerCase()}:7`, 2);
    let now = NOW;
    const refunder = new Refunder({ ops, account: accounts.honest, store: new BotsStore(withQueuedBet(NOW - 60_000, "QUEUED", NOW + 60_000)), log: silentLog, now: () => now });
    const first = await refunder.sweep();
    now = NOW + 20_000;
    const backedOff = await refunder.sweep();
    now = NOW + 31_000;
    const retried = await refunder.sweep();
    expect([first, backedOff, retried, base.sent.length]).toEqual([1, 0, 1, 2]);
  });

  it("calls processQueue on a book whose oldest queued bet is past its maximum wait", async () => {
    const { ops, base } = fakeChains();
    base.queued.set(`${BASE.book!.toLowerCase()}:7`, 1);
    const refunder = new Refunder({ ops, account: accounts.honest, store: new BotsStore(withQueuedBet(NOW - 16_500)), log: silentLog, now: () => NOW });

    const sent = await refunder.sweep();

    expect([sent, base.sent]).toEqual([1, [{ fn: "processQueue", from: accounts.honest.address, to: BASE.book, args: { kind: "book", matchId: 7, maxItems: 25 } }]]);
  });

  it("leaves bets alone until the maximum wait and the grace period have passed", async () => {
    const { ops, base } = fakeChains();
    base.queued.set(`${BASE.book!.toLowerCase()}:7`, 1);
    const refunder = new Refunder({ ops, account: accounts.honest, store: new BotsStore(withQueuedBet(NOW - 15_500)), log: silentLog, now: () => NOW });
    expect([await refunder.sweep(), base.sent.length]).toEqual([0, 0]);
  });

  it("skips queues already emptied on-chain and bets no longer queued", async () => {
    const { ops, base } = fakeChains();
    const emptied = new Refunder({ ops, account: accounts.honest, store: new BotsStore(withQueuedBet(NOW - 60_000)), log: silentLog, now: () => NOW });
    const emptiedSent = await emptied.sweep();
    base.queued.set(`${BASE.book!.toLowerCase()}:7`, 1);
    const voided = new Refunder({ ops, account: accounts.honest, store: new BotsStore(withQueuedBet(NOW - 60_000, "VOIDED")), log: silentLog, now: () => NOW });
    expect([emptiedSent, await voided.sweep(), base.sent.length]).toEqual([0, 0, 0]);
  });
});
