/**
 * Test-only fixtures. These shapes follow `packages/shared/src/schemas/api.ts` and `sse.ts` and the evidence builder's
 * `EvidenceJson`. Nothing here ships in the app.
 */

export const MATCH_ID = 900_001;
export const OTHER_MATCH_ID = 3_754_058;
export const NOW = Date.now();

export const TX = (n: number): string => `0x${n.toString(16).padStart(64, "0")}`;

export interface SseEvent {
  type: "play" | "tick" | "mirrored" | "bet" | "offer" | "health" | "run" | "guided";
  data: unknown;
}

export interface World {
  apiDown: boolean;
  matches: unknown[];
  match: Record<number, unknown>;
  timeline: Record<number, unknown[]>;
  evidence: unknown | null;
  staticEvidence: unknown | null;
  health: unknown | null;
  guidedCurrent: unknown | null;
  guidedStart: { status: number; body: unknown };
  bets: unknown[];
  transactions: { items: unknown[]; next: string | null };
  sse: SseEvent[];
}

export const REPLAY_LABEL = "Replay of a real match · StatsBomb data · real event timing · feed lag modelled at 1.5 s";
export const GUIDED_LABEL = "Condensed replay of a real match · StatsBomb data · real event timing · feed lag modelled at 1.5 s";

export function matchSummary(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: OTHER_MATCH_ID,
    home: "Bayer Leverkusen",
    away: "Werder Bremen",
    status: "LIVE",
    minute: 67,
    homeGoals: 2,
    awayGoals: 1,
    open: true,
    isReplay: true,
    isGuided: false,
    replayLabel: REPLAY_LABEL,
    nextStartMs: null,
    chains: [84532, 1301],
    ...over,
  };
}

export function matchDetail(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    ...matchSummary(over),
    kickoffMs: NOW - 70 * 60_000,
    preMatchOdds: [18_500, 39_000, 42_000],
    source: "statsbomb",
    statsbombId: 3_895_302,
    params: { betDelayMs: 3_000, skewMs: 500, maxWaitMs: 15_000, feedLagMs: 1_500 },
    contracts: {},
    ...over,
  };
}

function hop(n: number, delta: number, base: number) {
  return { tx: TX(n), blockMs: base + delta, deltaMs: delta };
}

export function timeline(): unknown[] {
  const t0 = NOW - 40 * 60_000;
  return [
    { seq: 2, kind: "KICK_OFF", team: 0, score: [0, 0], minute: 0, open: true, trueMs: t0, postedMs: t0 + 1_500, feedTx: TX(20), hops: { reactive: hop(21, 900, t0 + 1_500), relay_base: hop(22, 1_300, t0 + 1_500), relay_unichain: hop(23, 1_100, t0 + 1_500) } },
    { seq: 3, kind: "GOAL", team: 1, score: [1, 0], minute: 23, open: false, trueMs: t0 + 600_000, postedMs: t0 + 601_500, feedTx: TX(30), hops: { reactive: hop(31, 880, t0 + 601_500), relay_base: hop(32, 1_260, t0 + 601_500), relay_unichain: hop(33, 1_140, t0 + 601_500) } },
    { seq: 4, kind: "BET_START", team: 0, score: [1, 0], minute: 23, open: true, trueMs: null, postedMs: t0 + 605_600, feedTx: TX(40), hops: { reactive: null, relay_base: null, relay_unichain: null } },
    { seq: 5, kind: "RED_CARD", team: 2, score: [1, 0], minute: 51, open: false, trueMs: t0 + 1_300_000, postedMs: t0 + 1_301_500, feedTx: TX(50), hops: { reactive: hop(51, 910, t0 + 1_301_500), relay_base: hop(52, 1_340, t0 + 1_301_500), relay_unichain: null } },
    { seq: 6, kind: "BET_START", team: 0, score: [1, 0], minute: 51, open: true, trueMs: null, postedMs: t0 + 1_305_500, feedTx: TX(60), hops: { reactive: null, relay_base: null, relay_unichain: null } },
    { seq: 7, kind: "GOAL", team: 2, score: [1, 1], minute: 58, open: false, trueMs: t0 + 1_700_000, postedMs: t0 + 1_701_500, feedTx: TX(70), hops: { reactive: hop(71, 870, t0 + 1_701_500), relay_base: hop(72, 1_290, t0 + 1_701_500), relay_unichain: hop(73, 1_120, t0 + 1_701_500) } },
    { seq: 8, kind: "BET_START", team: 0, score: [1, 1], minute: 58, open: true, trueMs: null, postedMs: t0 + 1_705_600, feedTx: TX(80), hops: { reactive: null, relay_base: null, relay_unichain: null } },
    { seq: 9, kind: "GOAL", team: 1, score: [2, 1], minute: 67, open: false, trueMs: t0 + 2_300_000, postedMs: t0 + 2_301_500, feedTx: TX(90), hops: { reactive: hop(91, 900, t0 + 2_301_500), relay_base: hop(92, 1_300, t0 + 2_301_500), relay_unichain: hop(93, 1_100, t0 + 2_301_500) } },
    { seq: 10, kind: "BET_START", team: 0, score: [2, 1], minute: 67, open: true, trueMs: null, postedMs: t0 + 2_305_600, feedTx: TX(100), hops: { reactive: null, relay_base: null, relay_unichain: null } },
  ];
}

export function bet(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    chainId: 84532,
    market: "0x0000000000000000000000000000000000000104",
    betId: 1,
    kind: "book",
    isControl: false,
    bettor: "0x0000000000000000000000000000000000000c01",
    botTag: "honest",
    matchId: OTHER_MATCH_ID,
    outcome: "HOME",
    stake: "1500000",
    odds: 23_500,
    seq: 10,
    state: "MATCHED",
    voidReason: null,
    queuedMs: NOW - 120_000,
    dueMs: NOW - 116_500,
    matchedMs: NOW - 116_000,
    settledMs: null,
    payout: null,
    queueTx: TX(200),
    finalTx: TX(201),
    ...over,
  };
}

export function evidence(): Record<string, unknown> {
  const lat = (id: string, label: string, n: number, p50: number, p95: number, p99: number, max: number, missing: number) => ({ id, label, kind: "play", n, p50, p95, p99, max, missing });
  return {
    generatedMs: NOW - 3_600_000,
    commit: "fixture",
    empty: false,
    emptyMessage: null,
    conditions: {
      runIds: ["r1", "r2"],
      dateRange: { fromMs: NOW - 86_400_000, toMs: NOW - 3_600_000 },
      chains: ["Reactive Lasna", "Base Sepolia", "Unichain Sepolia"],
      commit: "fixture",
      params: { betDelayMs: [3_000], skewMs: [500], feedLagMs: [1_500], tickIntervalMs: [1_000] },
    },
    totals: { runs: 12, playsForwarded: 214, heartbeatsForwarded: 5_120, bets: 540 },
    hopLatency: {
      title: "From the feed to each market",
      n: 214,
      rows: [
        lat("feed_to_reactive", "Feed (Unichain Sepolia) to reactive contract (Lasna)", 214, 880, 1_420, 1_900, 2_600, 0),
        lat("reactive_to_relay_base", "Reactive contract to Base Sepolia relay", 214, 420, 760, 980, 1_400, 1),
        lat("reactive_to_relay_unichain", "Reactive contract to Unichain Sepolia relay", 214, 260, 610, 880, 1_210, 0),
        lat("feed_to_relay_base", "Feed to Base Sepolia relay (full loop)", 213, 1_300, 2_100, 2_700, 3_900, 1),
        lat("feed_to_relay_unichain", "Feed to Unichain Sepolia relay (full loop)", 214, 1_140, 1_980, 2_540, 3_300, 0),
      ],
      note: null,
    },
    betStop: { title: "True event to bet stop", n: 2, rows: [{ chainId: 84532, label: "True event to bet stop on Base Sepolia", n: 60, p50: 2_800, p95: 3_600, p99: 4_100, max: 5_200 }], note: null },
    honestWait: { title: "Honest bettor wait", n: 1, rows: [{ chainId: 84532, label: "Base Sepolia", bets: 300, n: 288, p50: 4_400, p95: 5_300, p99: 6_100, max: 7_900, voided: { PLAY_CHANGED: 12 }, pending: 0 }], note: null },
    snipes: {
      title: "Courtside bot vs Whistle and the control market",
      n: 6,
      rows: [
        { market: "whistle_book_base", label: "Whistle book (Base Sepolia)", chainId: 84532, isControl: false, attempted: 62, rejected: 3, voided: 58, matched: 1, pending: 0, botPnl: "-1200000", housePnl: "1200000" },
        { market: "whistle_book_unichain", label: "Whistle book (Unichain Sepolia)", chainId: 1301, isControl: false, attempted: 61, rejected: 2, voided: 59, matched: 0, pending: 0, botPnl: "0", housePnl: "0" },
        { market: "whistle_exchange_base", label: "Whistle exchange (Base Sepolia)", chainId: 84532, isControl: false, attempted: 60, rejected: 4, voided: 56, matched: 0, pending: 0, botPnl: "0", housePnl: "0" },
        { market: "control_book_base", label: "Control book, no bet delay (Base Sepolia)", chainId: 84532, isControl: true, attempted: 62, rejected: 0, voided: 0, matched: 62, pending: 0, botPnl: "98400000", housePnl: "-98400000" },
        { market: "control_book_unichain", label: "Control book, no bet delay (Unichain Sepolia)", chainId: 1301, isControl: true, attempted: 61, rejected: 0, voided: 0, matched: 61, pending: 0, botPnl: "95100000", housePnl: "-95100000" },
      ],
      note: null,
    },
    failClosed: { title: "Fail-closed tests", n: 1, rows: [{ id: "o1", kind: "publisher_stopped", label: "Publisher stopped 30 s", chainId: null, fromMs: NOW - 7_200_000, toMs: NOW - 7_170_000, queuedDuringOutage: 4, matchedDuringOutage: 0, refundsAfterTimeout: 4, recoveryMs: 2_100 }], note: null },
    legacyModel: {
      title: "Legacy model",
      n: 1,
      rows: [{ label: "modelled, not measured", formula: "legacy = measured p50 + (B_legacy - B_omni) / 2", assumptions: ["Reactive block 7 s"], reactiveBlockMsOmni: 1_000, reactiveBlockMsLegacy: 7_000, honestWaitMeasuredMs: 4_400, honestWaitLegacyMs: 7_400, betStopMeasuredMs: 2_800, betStopLegacyMs: 5_800, loopMeasuredMs: 1_300, loopLegacyMs: 4_300 }],
      note: null,
    },
    misses: {
      title: "What we got wrong",
      n: 2,
      rows: [
        { kind: "MATCHED_SNIPE", chainId: 84532, atMs: NOW - 9_000_000, originTx: TX(300), originUrl: null, tx: TX(301), txUrl: null, cause: "Feed lag 4.1 s on a congested Unichain block, above bet delay plus clock allowance." },
        { kind: "MISSING_CALLBACK", chainId: 84532, atMs: NOW - 8_000_000, originTx: TX(310), originUrl: null, tx: null, txUrl: null, cause: "No Base callback within 30 s. The next heartbeat carried the new play number." },
      ],
      note: null,
    },
  };
}

export function emptyEvidence(): Record<string, unknown> {
  return {
    generatedMs: NOW,
    commit: "",
    empty: true,
    emptyMessage: "No runs recorded yet.",
    conditions: null,
    totals: { runs: 0, playsForwarded: 0, heartbeatsForwarded: 0, bets: 0 },
    hopLatency: { title: "", n: 0, rows: [], note: null },
    betStop: { title: "", n: 0, rows: [], note: null },
    honestWait: { title: "", n: 0, rows: [], note: null },
    snipes: { title: "", n: 0, rows: [], note: null },
    failClosed: { title: "", n: 0, rows: [], note: null },
    legacyModel: { title: "", n: 0, rows: [], note: null },
    misses: { title: "", n: 0, rows: [], note: null },
  };
}

export function health(over: { reactiveStatus?: string; reactiveDebt?: string; relayDebt?: string; lastTickAgoMs?: number } = {}): Record<string, unknown> {
  return {
    ok: (over.reactiveStatus ?? "active") === "active",
    feed: { lastPlayMs: NOW - 90_000, lastTickMs: NOW - (over.lastTickAgoMs ?? 800) },
    reactive: { address: "0x0000000000000000000000000000000000000309", status: over.reactiveStatus ?? "active", reserves: "41200000000000000000", debt: over.reactiveDebt ?? "0" },
    relays: [
      { chainId: 84532, address: "0x0000000000000000000000000000000000000102", reserves: "61000000000000000", debt: over.relayDebt ?? "0", lastTickLocalMs: NOW - (over.lastTickAgoMs ?? 1_300) },
      { chainId: 1301, address: "0x0000000000000000000000000000000000000202", reserves: "52000000000000000", debt: "0", lastTickLocalMs: NOW - (over.lastTickAgoMs ?? 1_100) },
    ],
    updatedMs: NOW - 2_000,
  };
}

export function guidedRun(status: string, steps: { step: string; offset: number; chainId?: number; tx?: string; detail?: string }[], startedMs = NOW - 32_000): Record<string, unknown> {
  return {
    id: "g-7",
    matchId: MATCH_ID,
    status,
    startedMs,
    endedMs: status === "done" ? startedMs + 56_000 : null,
    steps: steps.map((s) => ({ step: s.step, atMs: startedMs + s.offset, chainId: s.chainId ?? null, tx: s.tx ?? null, detail: s.detail ?? null })),
  };
}

export const GUIDED_STEPS_RUNNING = [
  { step: "listed", offset: 0, chainId: 1301, tx: TX(400) },
  { step: "kickoff", offset: 2_000, chainId: 1301, tx: TX(401) },
  { step: "offer_posted", offset: 3_100, chainId: 84532, tx: TX(402) },
  { step: "honest_bet_queued", offset: 6_000, chainId: 84532, tx: TX(403) },
  { step: "honest_bet_queued", offset: 8_000, chainId: 1301, tx: TX(404) },
  { step: "goal_true", offset: 30_000 },
  { step: "snipe_sent", offset: 30_300, chainId: 84532, tx: TX(405) },
  { step: "snipe_sent", offset: 30_350, chainId: 1301, tx: TX(406) },
  { step: "goal_posted", offset: 31_500, chainId: 1301, tx: TX(407) },
];

export const GUIDED_STEPS_DONE = [
  ...GUIDED_STEPS_RUNNING,
  { step: "bet_start", offset: 35_600, chainId: 1301, tx: TX(408) },
  { step: "full_time", offset: 50_000, chainId: 1301, tx: TX(409) },
  { step: "settled", offset: 53_000, chainId: 84532, tx: TX(410) },
  { step: "claimed", offset: 55_000, chainId: 84532, tx: TX(411) },
  { step: "done", offset: 56_000 },
];

export function guidedMatch(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return matchSummary({ id: MATCH_ID, home: "Barcelona", away: "Real Madrid", minute: 70, homeGoals: 3, awayGoals: 2, isGuided: true, replayLabel: GUIDED_LABEL, ...over });
}

export function baseWorld(): World {
  const live = matchSummary();
  return {
    apiDown: false,
    matches: [
      live,
      matchSummary({ id: 3_754_100, home: "Arsenal", away: "Brighton", status: "HALF_TIME", minute: 45, homeGoals: 0, awayGoals: 0, open: false }),
      matchSummary({ id: 3_754_200, home: "Inter", away: "Napoli", status: "SCHEDULED", minute: 0, homeGoals: 0, awayGoals: 0, open: true, nextStartMs: NOW + 12 * 60_000 }),
    ],
    match: { [OTHER_MATCH_ID]: matchDetail(), [MATCH_ID]: matchDetail(guidedMatch()) },
    timeline: { [OTHER_MATCH_ID]: timeline(), [MATCH_ID]: timeline() },
    evidence: evidence(),
    staticEvidence: null,
    health: health(),
    guidedCurrent: null,
    guidedStart: { status: 200, body: guidedRun("running", GUIDED_STEPS_RUNNING.slice(0, 1), NOW) },
    bets: [
      bet(),
      bet({ betId: 2, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", outcome: "AWAY", odds: 31_000, stake: "2000000", queuedMs: NOW - 60_000, matchedMs: null, finalTx: TX(203) }),
      bet({ betId: 3, botTag: "courtside", isControl: true, market: "0x0000000000000000000000000000000000000107", state: "MATCHED", outcome: "AWAY", odds: 31_000, stake: "2000000", queuedMs: NOW - 60_000, matchedMs: NOW - 60_000, queueTx: TX(204), finalTx: TX(204) }),
      bet({ betId: 4, botTag: null, state: "QUEUED", outcome: "DRAW", odds: 34_000, stake: "1000000", queuedMs: NOW - 2_000, matchedMs: null, finalTx: null, queueTx: TX(205) }),
    ],
    transactions: {
      items: [
        { kind: "feed_play", chainId: 1301, tx: TX(90), blockMs: NOW - 600_000, originTx: TX(90), explorerUrl: `https://sepolia.uniscan.xyz/tx/${TX(90)}` },
        { kind: "reactive", chainId: 5318007, tx: TX(91), blockMs: NOW - 599_100, originTx: TX(90), explorerUrl: `https://lasna.reactscan.net/tx/${TX(91)}` },
        { kind: "relay_base", chainId: 84532, tx: TX(92), blockMs: NOW - 598_700, originTx: TX(90), explorerUrl: `https://sepolia.basescan.org/tx/${TX(92)}` },
        { kind: "relay_unichain", chainId: 1301, tx: TX(93), blockMs: NOW - 598_900, originTx: TX(90), explorerUrl: `https://sepolia.uniscan.xyz/tx/${TX(93)}` },
      ],
      next: "cursor-2",
    },
    sse: [],
  };
}
