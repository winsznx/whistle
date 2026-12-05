import type { Page } from "@playwright/test";
import { WALLET, type ChainMock, type MockBet, type MockOffer } from "./mock-chain";
import { connectWallet, DEPLOYED_APP, EMPTY_APP, expect } from "./setup";
import { GUIDED_STEPS_DONE, GUIDED_STEPS_RUNNING, MATCH_ID, NOW, OTHER_MATCH_ID, TX, bet, emptyEvidence, guidedMatch, guidedRun, health, matchSummary, timeline, type World } from "./world";

/** One screen in one state, arranged on the fixtures and opened until it is ready. */
export interface Scenario {
  name: string;
  arrange?: (world: World, chain: ChainMock) => void;
  /** Runs after the API and chain mocks are installed, so its routes take precedence. */
  intercept?: (page: Page) => Promise<void>;
  wallet?: boolean;
  url: string;
  ready: (page: Page) => Promise<void>;
}

const MATCH = `/match/${OTHER_MATCH_ID}`;
const BOOK = "0x0000000000000000000000000000000000000104";

function chainBet(over: Partial<MockBet>): MockBet {
  return { bettor: WALLET, matchId: OTHER_MATCH_ID, outcome: 0, state: 2, voidReason: 0, seq: 10, odds: 23_500, stake: 2_000_000n, queuedAtMs: 0n, delayPlusSkewMs: 3_500n, maxWaitMs: 15_000n, settledAtMs: 0n, ...over };
}

function offer(over: Partial<MockOffer>): MockOffer {
  return { maker: "0x0000000000000000000000000000000000000b07", matchId: OTHER_MATCH_ID, outcome: 0, side: 1, persistence: 0, state: 1, odds: 24_000, seqPosted: 10, sizeRemaining: 5_000_000n, sizeReserved: 0n, escrow: 7_000_000n, sizeMatched: 0n, live: true, ...over };
}

function guided(world: World, status: "running" | "done") {
  world.matches = [guidedMatch(), ...world.matches];
  world.guidedCurrent = guidedRun(status, status === "done" ? GUIDED_STEPS_DONE : GUIDED_STEPS_RUNNING);
  world.bets.push(
    bet({ matchId: MATCH_ID, betId: 11, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", finalTx: TX(500) }),
    bet({ matchId: MATCH_ID, betId: 13, botTag: "courtside", isControl: true, state: "MATCHED", finalTx: TX(502) }),
  );
}

const phase = (value: string) => async (page: Page) => {
  await expect(page.getByTestId("status-strip")).toHaveAttribute("data-phase", value);
};
const visible = (testId: string) => async (page: Page) => {
  await expect(page.getByTestId(testId).first()).toBeVisible();
};
const connected = (then: (page: Page) => Promise<void>) => async (page: Page) => {
  await connectWallet(page);
  await then(page);
};

export const SCENARIOS: Scenario[] = [
  { name: "landing live", url: `${DEPLOYED_APP}/`, ready: visible("live-market") },
  { name: "landing guided running", arrange: (w) => guided(w, "running"), url: `${DEPLOYED_APP}/`, ready: visible("guided-panel") },
  { name: "landing guided done", arrange: (w) => guided(w, "done"), url: `${DEPLOYED_APP}/`, ready: visible("guided-panel") },
  {
    name: "landing loading",
    intercept: async (page) => {
      await page.route("**://127.0.0.1:8099/v1/matches", () => new Promise(() => undefined));
    },
    url: `${EMPTY_APP}/`,
    ready: visible("board-loading"),
  },
  { name: "landing api error", arrange: (w) => void (w.apiDown = true), url: `${EMPTY_APP}/`, ready: async (page) => expect(page.getByText(/Retrying in \d+ s/).first()).toBeVisible() },
  {
    name: "landing empty",
    arrange: (w) => void (w.matches = [matchSummary({ status: "FINISHED", open: false, nextStartMs: NOW + 12 * 60_000 })]),
    url: `${EMPTY_APP}/`,
    ready: visible("board-empty"),
  },
  { name: "match open", url: `${DEPLOYED_APP}${MATCH}`, ready: phase("open") },
  {
    name: "match bet stop",
    arrange: (w, c) => {
      c.markets.base.mirror.open = false;
      w.timeline[OTHER_MATCH_ID] = timeline().slice(0, -1);
    },
    url: `${DEPLOYED_APP}${MATCH}`,
    ready: phase("stop"),
  },
  { name: "match stale", arrange: (_w, c) => void (c.markets.base.heartbeatAgeMs = 6_200n), url: `${DEPLOYED_APP}${MATCH}`, ready: phase("stale") },
  { name: "match half-time", arrange: (_w, c) => void Object.assign(c.markets.base.mirror, { status: 3, open: false }), url: `${DEPLOYED_APP}${MATCH}`, ready: phase("half-time") },
  { name: "match full-time", arrange: (_w, c) => void Object.assign(c.markets.base.mirror, { status: 4, open: false }), url: `${DEPLOYED_APP}${MATCH}`, ready: phase("full-time") },
  { name: "match abandoned", arrange: (_w, c) => void Object.assign(c.markets.base.mirror, { status: 5, open: false }), url: `${DEPLOYED_APP}${MATCH}`, ready: phase("abandoned") },
  {
    name: "match wrong network",
    arrange: (_w, c) => void (c.walletChainId = 1301),
    wallet: true,
    url: `${DEPLOYED_APP}${MATCH}`,
    ready: connected(async (page) => expect(page.getByText("Your wallet is on another network.")).toBeVisible()),
  },
  { name: "match not found", url: `${EMPTY_APP}/match/424242`, ready: async (page) => expect(page.getByRole("heading", { name: "This match doesn't exist." })).toBeVisible() },
  { name: "match not deployed", url: `${EMPTY_APP}${MATCH}`, ready: async (page) => expect(page.getByText("Contracts not deployed yet on Base Sepolia.")).toBeVisible() },
  {
    name: "bet slip needs approval",
    wallet: true,
    url: `${DEPLOYED_APP}${MATCH}`,
    ready: connected(async (page) => expect(page.getByTestId("bet-slip").getByRole("button", { name: "Approve USDC" })).toBeVisible()),
  },
  {
    name: "bet slip queued",
    arrange: (_w, c) => {
      c.markets.base.allowance[BOOK] = 10_000_000n;
      c.markets.base.nextBetResult = "QUEUED";
    },
    wallet: true,
    url: `${DEPLOYED_APP}${MATCH}`,
    ready: connected(async (page) => {
      await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
      await expect(page.getByTestId("queued-card")).toBeVisible();
    }),
  },
  {
    name: "bet slip matched",
    arrange: (_w, c) => {
      c.markets.base.allowance[BOOK] = 10_000_000n;
      c.markets.base.settleAfterPolls = 2;
    },
    wallet: true,
    url: `${DEPLOYED_APP}${MATCH}`,
    ready: connected(async (page) => {
      await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
      await expect(page.getByTestId("result-card")).toHaveAttribute("data-result", "matched");
    }),
  },
  {
    name: "exchange ladder and offers",
    arrange: (_w, c) => {
      const m = c.markets.base;
      m.offers.set(1n, offer({}));
      m.offers.set(2n, offer({ odds: 23_600, persistence: 1 }));
      m.offers.set(3n, offer({ side: 0, odds: 25_000 }));
      m.offers.set(11n, offer({ maker: WALLET }));
      m.offers.set(12n, offer({ maker: WALLET, seqPosted: 8, live: false }));
      m.offers.set(13n, offer({ maker: WALLET, persistence: 1, sizeRemaining: 3_000_000n, sizeMatched: 2_000_000n }));
      m.offers.set(14n, offer({ maker: WALLET, state: 2, live: false }));
      m.reclaimable = 4_000_000n;
    },
    wallet: true,
    url: `${DEPLOYED_APP}${MATCH}`,
    ready: connected(async (page) => {
      await page.getByRole("tab", { name: "Exchange" }).click();
      await expect(page.getByTestId("my-offer")).toHaveCount(4);
    }),
  },
  {
    name: "exchange empty",
    url: `${DEPLOYED_APP}${MATCH}`,
    ready: async (page) => {
      await page.getByRole("tab", { name: "Exchange" }).click();
      await expect(page.getByText("No offers yet on this outcome.")).toBeVisible();
    },
  },
  { name: "bets disconnected", url: `${DEPLOYED_APP}/bets`, ready: visible("bets-disconnected") },
  {
    name: "bets list and claimable",
    arrange: (w, c) => {
      w.bets = [];
      const m = c.markets.base;
      m.bets.set(101n, chainBet({ state: 4 }));
      m.bets.set(102n, chainBet({ state: 3, voidReason: 1, outcome: 2, odds: 31_000 }));
      m.bets.set(103n, chainBet({ state: 1, outcome: 1, odds: 34_000 }));
      m.bets.set(104n, chainBet({ state: 5, stake: 1_000_000n }));
      m.betsOf = [101n, 102n, 103n, 104n];
    },
    wallet: true,
    url: `${DEPLOYED_APP}/bets`,
    ready: connected(async (page) => expect(page.getByTestId("bet-row")).toHaveCount(4)),
  },
  { name: "bets empty", arrange: (w) => void (w.bets = []), wallet: true, url: `${DEPLOYED_APP}/bets`, ready: connected(visible("bets-empty")) },
  { name: "house stats", url: `${DEPLOYED_APP}/house`, ready: visible("control-card") },
  {
    name: "house withdraw limit",
    arrange: (_w, c) => {
      c.markets.base.vault.shares = 3_000_000_000_000n;
      c.markets.base.vault.maxWithdraw = 3_000_000n;
    },
    wallet: true,
    url: `${DEPLOYED_APP}/house`,
    ready: connected(async (page) => {
      await page.getByLabel("Withdraw (USDC)").fill("5");
      await expect(page.getByText("Withdrawals above free balance wait until open bets settle.")).toBeVisible();
    }),
  },
  {
    name: "house empty",
    arrange: (_w, c) => void (c.markets.base.vault = { totalAssets: 0n, reserved: 0n, freeAssets: 0n, totalSupply: 0n, shares: 0n, maxWithdraw: 0n }),
    url: `${DEPLOYED_APP}/house`,
    ready: visible("house-empty"),
  },
  { name: "proof full", url: `${EMPTY_APP}/evidence`, ready: visible("proof-full") },
  {
    name: "proof empty",
    arrange: (w) => {
      w.evidence = emptyEvidence();
      w.transactions = { items: [], next: null };
    },
    url: `${EMPTY_APP}/evidence`,
    ready: visible("proof-empty"),
  },
  { name: "health active", url: `${DEPLOYED_APP}/health`, ready: async (page) => expect(page.getByTestId("health-row")).toHaveCount(4) },
  { name: "health inactive", arrange: (_w, c) => void (c.lasna.debt = 2_500_000_000_000_000_000n), url: `${DEPLOYED_APP}/health`, ready: visible("inactive-banner") },
  {
    name: "health relay debt and feed quiet",
    arrange: (w, c) => {
      c.markets.base.proxyDebt = 10_000_000_000_000_000n;
      w.health = health({ lastTickAgoMs: 25_000 });
    },
    url: `${DEPLOYED_APP}/health`,
    ready: async (page) => expect(page.getByText(/The feed is quiet/)).toBeVisible(),
  },
  { name: "integrate", url: `${DEPLOYED_APP}/integrate`, ready: async (page) => expect(page.getByRole("heading", { level: 1 })).toBeVisible() },
  { name: "integrate not deployed", url: `${EMPTY_APP}/integrate`, ready: async (page) => expect(page.getByRole("heading", { level: 1 })).toBeVisible() },
  { name: "how it works", url: `${DEPLOYED_APP}/how`, ready: visible("limits") },
  { name: "not found", url: `${DEPLOYED_APP}/nope`, ready: async (page) => expect(page.getByRole("heading", { level: 1 })).toBeVisible() },
];
