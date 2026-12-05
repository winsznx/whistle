import { mkdirSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { mockApi } from "./support/mock-api";
import { connectWallet, DEPLOYED_APP, EMPTY_APP, expect, test } from "./support/setup";
import { WALLET, type ChainMock } from "./support/mock-chain";
import { GUIDED_STEPS_DONE, GUIDED_STEPS_RUNNING, MATCH_ID, NOW, OTHER_MATCH_ID, TX, bet, emptyEvidence, guidedMatch, guidedRun, health, matchSummary, timeline, type World } from "./support/world";

const OUT = process.env.SCREENS_DIR ?? "/private/tmp/claude-501/s/037080329038/scratchpad/screens";
const REAL_APP = "http://localhost:3102";
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
] as const;

const written: string[] = [];

async function shoot(page: Page, name: string) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(400);
    const file = `${OUT}/${name}--${vp.name}.png`;
    await page.screenshot({ path: file, fullPage: true, animations: "disabled" });
    written.push(file);
  }
}

function guidedWorld(world: World, status: "running" | "done") {
  world.matches = [guidedMatch(), ...world.matches];
  world.guidedCurrent = guidedRun(status, status === "done" ? GUIDED_STEPS_DONE : GUIDED_STEPS_RUNNING);
  world.bets.push(
    bet({ matchId: MATCH_ID, betId: 11, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", outcome: "HOME", odds: 21_000, stake: "2000000", finalTx: TX(500) }),
    bet({ matchId: MATCH_ID, betId: 12, chainId: 1301, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", outcome: "HOME", odds: 21_000, stake: "2000000", finalTx: TX(501) }),
    bet({ matchId: MATCH_ID, betId: 13, botTag: "courtside", isControl: true, state: "MATCHED", outcome: "HOME", odds: 21_000, stake: "2000000", finalTx: TX(502) }),
  );
  world.sse.push(
    { type: "bet", data: bet({ matchId: MATCH_ID, betId: 14, botTag: "guided", state: "QUEUED", outcome: "HOME", odds: 19_500, stake: "1000000", queueTx: TX(503), finalTx: null }) },
    { type: "play", data: { matchId: MATCH_ID, seq: 5, kind: "GOAL", team: 1, homeGoals: 3, awayGoals: 2, minute: 71, open: false, status: "LIVE", trueMs: NOW - 2_000, postedMs: NOW - 500, feedTx: TX(600) } },
    { type: "mirrored", data: { originTx: TX(600), kind: "play", hop: "relay_base", chainId: 84532, tx: TX(602), blockMs: NOW, deltaMs: 1300, matchId: MATCH_ID, seq: 5 } },
    { type: "bet", data: bet({ matchId: MATCH_ID, betId: 11, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", outcome: "HOME", odds: 21_000, stake: "2000000", finalTx: TX(500) }) },
  );
}

function emptyWorld(world: World) {
  world.matches = [];
  world.match = {};
  world.timeline = {};
  world.evidence = emptyEvidence();
  world.health = null;
  world.guidedCurrent = null;
  world.bets = [];
  world.transactions = { items: [], next: null };
}

test.describe.configure({ mode: "serial" });

test.afterAll(() => {
  writeFileSync(`${OUT}/INDEX.txt`, `${new Date().toISOString()}\nfx-* use Playwright fixtures (synthetic values: commit "fixture", addresses 0x0000…0101). empty-* use an API that answers with no data and no deployed contracts. real-* use the production configuration with no interception. dark-* are fixture screens in the dark theme.\n\n${written.map((f) => f.split("/").pop()).join("\n")}\n`);
});

test.describe("fixture data", () => {
  test("landing live", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/`);
    await expect(page.getByTestId("live-market")).toBeVisible();
    await shoot(page, "fx-01-landing-live");
  });

  test("landing guided running", async ({ page, setup, world }) => {
    guidedWorld(world, "running");
    await setup();
    await page.goto(`${DEPLOYED_APP}/`);
    await expect(page.getByTestId("guided-panel")).toBeVisible();
    await expect(page.getByTestId("event-cards").locator("li")).toHaveCount(4);
    await shoot(page, "fx-02-landing-guided-running");
  });

  test("landing guided done", async ({ page, setup, world }) => {
    guidedWorld(world, "done");
    await setup();
    await page.goto(`${DEPLOYED_APP}/`);
    await expect(page.getByTestId("guided-panel")).toHaveAttribute("data-phase", "done");
    await shoot(page, "fx-03-landing-guided-done");
  });

  test("landing loading", async ({ page, setup }) => {
    await setup();
    await page.route("**://127.0.0.1:8099/v1/matches", () => new Promise(() => undefined));
    await page.route("**://127.0.0.1:8099/v1/evidence", () => new Promise(() => undefined));
    await page.goto(`${EMPTY_APP}/`);
    await expect(page.getByTestId("board-loading")).toBeVisible();
    await shoot(page, "fx-04-landing-loading");
  });

  test("landing api error", async ({ page, setup, world }) => {
    world.apiDown = true;
    await setup();
    await page.goto(`${EMPTY_APP}/`);
    await expect(page.getByText(/Retrying in \d+ s/).first()).toBeVisible();
    await shoot(page, "fx-05-landing-api-error");
  });

  test("landing empty with next replay", async ({ page, setup, world }) => {
    world.matches = [matchSummary({ status: "FINISHED", open: false, nextStartMs: NOW + 12 * 60_000 })];
    await setup();
    await page.goto(`${EMPTY_APP}/`);
    await expect(page.getByTestId("board-empty")).toBeVisible();
    await shoot(page, "fx-06-landing-empty");
  });

  const matchStates: { name: string; apply: (w: World, c: ChainMock) => void; phase: string }[] = [
    { name: "fx-10-match-open", apply: () => undefined, phase: "open" },
    {
      name: "fx-11-match-bet-stop",
      apply: (w, c) => {
        c.markets.base.mirror.open = false;
        w.timeline[OTHER_MATCH_ID] = timeline().slice(0, -1);
      },
      phase: "stop",
    },
    { name: "fx-12-match-stale-heartbeat", apply: (_w, c) => void (c.markets.base.heartbeatAgeMs = 6_200n), phase: "stale" },
    { name: "fx-13-match-half-time", apply: (_w, c) => Object.assign(c.markets.base.mirror, { status: 3, open: false }), phase: "half-time" },
    { name: "fx-14-match-full-time", apply: (_w, c) => Object.assign(c.markets.base.mirror, { status: 4, open: false }), phase: "full-time" },
    { name: "fx-15-match-abandoned", apply: (_w, c) => Object.assign(c.markets.base.mirror, { status: 5, open: false }), phase: "abandoned" },
  ];
  for (const s of matchStates) {
    test(s.name, async ({ page, setup, world, chain }) => {
      s.apply(world, chain);
      await setup();
      await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
      await expect(page.getByTestId("status-strip")).toHaveAttribute("data-phase", s.phase);
      await shoot(page, s.name);
    });
  }

  test("match wrong network", async ({ page, setup, chain }) => {
    chain.walletChainId = 1301;
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await connectWallet(page);
    await expect(page.getByText("Your wallet is on another network.")).toBeVisible();
    await shoot(page, "fx-16-match-wrong-network");
  });

  test("match not found", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/match/424242`);
    await expect(page.getByRole("heading", { name: "This match doesn't exist." })).toBeVisible();
    await shoot(page, "fx-17-match-not-found");
  });

  test("match rpc error and plays expanded", async ({ page, setup, chain }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await expect(page.getByTestId("status-strip")).toHaveAttribute("data-phase", "open");
    await page.getByTestId("plays-timeline").getByRole("button").first().click();
    chain.rpcDown.base = true;
    await expect(page.getByText("Can't read Base Sepolia.").first()).toBeVisible({ timeout: 12_000 });
    await shoot(page, "fx-18-match-rpc-error-plays-expanded");
  });

  test("match not deployed", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/match/${OTHER_MATCH_ID}`);
    await expect(page.getByText("Contracts not deployed yet on Base Sepolia.")).toBeVisible();
    await shoot(page, "fx-19-match-not-deployed");
  });

  test("bet slip queued", async ({ page, setup, chain }) => {
    chain.markets.base.allowance["0x0000000000000000000000000000000000000104"] = 10_000_000n;
    chain.markets.base.nextBetResult = "QUEUED";
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.getByTestId("queued-card")).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: `${OUT}/fx-20-betslip-queued--1440.png`, fullPage: true, animations: "disabled" });
    written.push(`${OUT}/fx-20-betslip-queued--1440.png`);
  });

  test("bet slip matched and voided", async ({ page, setup, chain }) => {
    chain.markets.base.allowance["0x0000000000000000000000000000000000000104"] = 10_000_000n;
    chain.markets.base.settleAfterPolls = 2;
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.getByTestId("result-card")).toHaveAttribute("data-result", "matched");
    await shoot(page, "fx-21-betslip-matched");
    chain.markets.base.nextBetResult = "VOIDED_TIMEOUT";
    await page.getByRole("button", { name: "New bet" }).click();
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.getByTestId("result-card")).toHaveAttribute("data-result", "voided");
    await shoot(page, "fx-22-betslip-voided");
  });

  test("bet slip approval needed", async ({ page, setup }) => {
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await connectWallet(page);
    await expect(page.getByTestId("bet-slip").getByRole("button", { name: "Approve USDC" })).toBeVisible();
    await shoot(page, "fx-23-betslip-needs-approval");
  });

  test("exchange ladder and offers", async ({ page, setup, chain }) => {
    const base = { maker: "0x0000000000000000000000000000000000000b07" as `0x${string}`, matchId: OTHER_MATCH_ID, outcome: 0, side: 1, persistence: 0, state: 1, odds: 24_000, seqPosted: 10, sizeRemaining: 5_000_000n, sizeReserved: 0n, escrow: 7_000_000n, sizeMatched: 0n, live: true };
    const m = chain.markets.base;
    m.offers.set(1n, { ...base });
    m.offers.set(2n, { ...base, odds: 23_600, persistence: 1 });
    m.offers.set(3n, { ...base, side: 0, odds: 25_000 });
    m.offers.set(11n, { ...base, maker: WALLET });
    m.offers.set(12n, { ...base, maker: WALLET, seqPosted: 8, live: false });
    m.offers.set(13n, { ...base, maker: WALLET, persistence: 1, sizeRemaining: 3_000_000n, sizeMatched: 2_000_000n });
    m.offers.set(14n, { ...base, maker: WALLET, state: 2, live: false });
    m.reclaimable = 4_000_000n;
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await connectWallet(page);
    await page.getByRole("tab", { name: "Exchange" }).click();
    await expect(page.getByTestId("my-offer")).toHaveCount(4);
    await page.getByRole("group", { name: /Ladder for/ }).getByRole("button").first().click();
    await shoot(page, "fx-30-exchange-ladder-offers");
  });

  test("exchange empty", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await page.getByRole("tab", { name: "Exchange" }).click();
    await expect(page.getByText("No offers yet on this outcome.")).toBeVisible();
    await shoot(page, "fx-31-exchange-empty");
  });

  test("bets disconnected", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/bets`);
    await expect(page.getByTestId("bets-disconnected")).toBeVisible();
    await shoot(page, "fx-40-bets-disconnected");
  });

  test("bets list and claim", async ({ page, setup, chain, world }) => {
    world.bets = [];
    const m = chain.markets.base;
    const b = { bettor: WALLET, matchId: OTHER_MATCH_ID, outcome: 0, state: 2, voidReason: 0, seq: 10, odds: 23_500, stake: 2_000_000n, queuedAtMs: 0n, delayPlusSkewMs: 3_500n, maxWaitMs: 15_000n, settledAtMs: 0n };
    m.bets.set(101n, { ...b, state: 4 });
    m.bets.set(102n, { ...b, state: 3, voidReason: 1, outcome: 2, odds: 31_000 });
    m.bets.set(103n, { ...b, state: 1, outcome: 1, odds: 34_000 });
    m.bets.set(104n, { ...b, state: 5, stake: 1_000_000n });
    m.betsOf = [101n, 102n, 103n, 104n];
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/bets`);
    await connectWallet(page);
    await expect(page.getByTestId("bet-row")).toHaveCount(4);
    await shoot(page, "fx-41-bets-list-claimable");
  });

  test("bets empty", async ({ page, setup, world }) => {
    world.bets = [];
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/bets`);
    await connectWallet(page);
    await expect(page.getByTestId("bets-empty")).toBeVisible();
    await shoot(page, "fx-42-bets-empty");
  });

  test("house stats", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/house`);
    await expect(page.getByTestId("control-card")).toContainText("snipes matched");
    await shoot(page, "fx-50-house-stats");
  });

  test("house withdraw limit", async ({ page, setup, chain }) => {
    chain.markets.base.vault.shares = 3_000_000_000_000n;
    chain.markets.base.vault.maxWithdraw = 3_000_000n;
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/house`);
    await connectWallet(page);
    await page.getByLabel("Withdraw (USDC)").fill("5");
    await expect(page.getByText("Withdrawals above free balance wait until open bets settle.")).toBeVisible();
    await shoot(page, "fx-51-house-withdraw-limit");
  });

  test("house empty", async ({ page, setup, chain }) => {
    chain.markets.base.vault = { totalAssets: 0n, reserved: 0n, freeAssets: 0n, totalSupply: 0n, shares: 0n, maxWithdraw: 0n };
    await setup();
    await page.goto(`${DEPLOYED_APP}/house`);
    await expect(page.getByTestId("house-empty")).toBeVisible();
    await shoot(page, "fx-52-house-empty");
  });

  test("proof full", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    await expect(page.getByTestId("proof-full")).toBeVisible();
    await shoot(page, "fx-60-proof-full");
  });

  test("proof empty", async ({ page, setup, world }) => {
    world.evidence = emptyEvidence();
    world.transactions = { items: [], next: null };
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    await expect(page.getByTestId("proof-empty")).toBeVisible();
    await shoot(page, "fx-61-proof-empty");
  });

  test("health active", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/health`);
    await expect(page.getByTestId("health-row")).toHaveCount(4);
    await shoot(page, "fx-70-health-active");
  });

  test("health inactive", async ({ page, setup, chain }) => {
    chain.lasna.debt = 2_500_000_000_000_000_000n;
    await setup();
    await page.goto(`${DEPLOYED_APP}/health`);
    await expect(page.getByTestId("inactive-banner")).toBeVisible();
    await shoot(page, "fx-71-health-reactive-inactive");
  });

  test("health relay debt and feed quiet", async ({ page, setup, chain, world }) => {
    chain.markets.base.proxyDebt = 10_000_000_000_000_000n;
    world.health = health({ lastTickAgoMs: 25_000 });
    await setup();
    await page.goto(`${DEPLOYED_APP}/health`);
    await expect(page.getByText(/The feed is quiet/)).toBeVisible();
    await shoot(page, "fx-72-health-relay-debt-feed-quiet");
  });

  test("integrate and how", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/integrate`);
    await shoot(page, "fx-80-integrate");
    await page.goto(`${DEPLOYED_APP}/how`);
    await expect(page.getByTestId("limits")).toBeVisible();
    await shoot(page, "fx-81-how");
    await page.goto(`${DEPLOYED_APP}/nope`);
    await shoot(page, "fx-90-not-found");
  });
});

test.describe("dark theme, fixture data", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
  });

  test("dark landing", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByTestId("live-market")).toBeVisible();
    await shoot(page, "dark-01-landing");
  });

  test("dark match centre open", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await expect(page.getByTestId("status-strip")).toHaveAttribute("data-phase", "open");
    await shoot(page, "dark-02-match-open");
  });

  test("dark match centre bet stop", async ({ page, setup, world, chain }) => {
    chain.markets.base.mirror.open = false;
    world.timeline[OTHER_MATCH_ID] = timeline().slice(0, -1);
    await setup();
    await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
    await expect(page.getByTestId("status-strip")).toHaveAttribute("data-phase", "stop");
    await shoot(page, "dark-03-match-bet-stop");
  });
});

test.describe("empty API, contracts not deployed", () => {
  const routes = [
    ["/", "landing"],
    [`/match/${OTHER_MATCH_ID}`, "match"],
    ["/bets", "bets"],
    ["/house", "house"],
    ["/evidence", "proof"],
    ["/health", "health"],
    ["/integrate", "integrate"],
    ["/how", "how"],
  ] as const;
  routes.forEach(([path, name], i) => {
    test(`empty ${name}`, async ({ page, world }) => {
      emptyWorld(world);
      await mockApi(page, world);
      await page.goto(`${EMPTY_APP}${path}`);
      await page.waitForTimeout(1500);
      await shoot(page, `empty-${String(i + 1).padStart(2, "0")}-${name}`);
    });
  });
});

test.describe("real configuration, no interception", () => {
  const routes = [
    ["/", "landing"],
    ["/bets", "bets"],
    ["/house", "house"],
    ["/evidence", "proof"],
    ["/health", "health"],
    ["/integrate", "integrate"],
    ["/how", "how"],
  ] as const;
  routes.forEach(([path, name], i) => {
    test(`real ${name}`, async ({ page }) => {
      test.skip(process.env.WHISTLE_SCREENS !== "1", "real server only runs for pnpm screenshots");
      await page.goto(`${REAL_APP}${path}`);
      await page.waitForTimeout(3000);
      await shoot(page, `real-${String(i + 1).padStart(2, "0")}-${name}`);
    });
  });
});
