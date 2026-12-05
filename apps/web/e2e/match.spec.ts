import { DEPLOYED_APP, EMPTY_APP, connectWallet, expect, test } from "./support/setup";
import { NOW, OTHER_MATCH_ID, TX, timeline } from "./support/world";

const URL_DEPLOYED = `${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`;

test.describe("match centre", () => {
  test("open: header, strip, prices, replay label", async ({ page, setup }) => {
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Bayer Leverkusen");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("2–1");
    await expect(page.getByText("Replay of a real match · StatsBomb data · real event timing · feed lag modelled at 1.5 s")).toBeVisible();
    const strip = page.getByTestId("status-strip");
    await expect(strip).toHaveAttribute("data-phase", "open");
    await expect(strip).toContainText("Open · bet delay 3.0 s · heartbeat 0.8 s ago");
    const prices = page.getByRole("radiogroup", { name: "Match Odds" });
    await expect(prices.getByRole("radio")).toHaveCount(3);
    await expect(prices.getByRole("radio").first()).toContainText("2.35");
    await page.getByLabel("Show fair odds").check();
    await expect(prices.getByRole("radio").first()).toContainText("fair 2.42");
    await expect(page.getByRole("group", { name: "Venue" }).getByRole("button", { name: "Base Sepolia" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("tab", { name: "Book" })).toHaveAttribute("aria-selected", "true");
  });

  test("bet stop with reason", async ({ page, setup, chain, world }) => {
    chain.markets.base.mirror.open = false;
    world.timeline[OTHER_MATCH_ID] = timeline().slice(0, -1);
    await setup();
    await page.goto(URL_DEPLOYED);
    const strip = page.getByTestId("status-strip");
    await expect(strip).toHaveAttribute("data-phase", "stop");
    await expect(strip).toContainText("Bet stop · Goal · bets queued now will be voided");
  });

  test("stale heartbeat", async ({ page, setup, chain }) => {
    chain.markets.base.heartbeatAgeMs = 6_200n;
    await setup();
    await page.goto(URL_DEPLOYED);
    const strip = page.getByTestId("status-strip");
    await expect(strip).toHaveAttribute("data-phase", "stale");
    await expect(strip).toContainText("Waiting for the feed · no heartbeat for 6.2 s · bets placed now won't be matched until it returns");
  });

  test("half-time", async ({ page, setup, chain }) => {
    chain.markets.base.mirror.status = 3;
    chain.markets.base.mirror.open = false;
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByTestId("status-strip")).toContainText("Half-time · market closed");
  });

  test("full-time", async ({ page, setup, chain }) => {
    chain.markets.base.mirror.status = 4;
    chain.markets.base.mirror.open = false;
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByTestId("status-strip")).toContainText("Full-time · 2–1 · winners can claim");
  });

  test("abandoned", async ({ page, setup, chain }) => {
    chain.markets.base.mirror.status = 5;
    chain.markets.base.mirror.open = false;
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByTestId("status-strip")).toContainText("Abandoned · all bets voided and refunded");
  });

  test("not connected", async ({ page, setup }) => {
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByTestId("bet-slip").getByRole("button", { name: "Connect wallet" })).toBeEnabled();
    await expect(page.getByTestId("bet-slip")).toContainText("Connect a wallet on Base Sepolia or Unichain Sepolia");
  });

  test("wrong network: switch button", async ({ page, setup, chain }) => {
    chain.walletChainId = 1301;
    await setup({ wallet: true });
    await page.goto(URL_DEPLOYED);
    await connectWallet(page);
    await expect(page.getByText("Your wallet is on another network. This market is on Base Sepolia.")).toBeVisible();
    await page.getByTestId("bet-slip").getByRole("button", { name: "Switch to Base Sepolia" }).click();
    await expect(page.getByText("Your wallet is on another network.")).toHaveCount(0);
    await expect(page.getByTestId("bet-slip").getByRole("button", { name: "Approve USDC" })).toBeVisible();
  });

  test("not found", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/match/424242`);
    await expect(page.getByRole("heading", { name: "This match doesn't exist." })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the live board" })).toHaveAttribute("href", "/");
  });

  test("loading skeleton", async ({ page, setup }) => {
    await setup();
    await page.route(`**://127.0.0.1:8099/v1/matches/${OTHER_MATCH_ID}`, () => new Promise(() => undefined));
    await page.goto(`${EMPTY_APP}/match/${OTHER_MATCH_ID}`);
    await expect(page.getByTestId("market-loading")).toContainText("Reading the feed on Unichain…");
  });

  test("contracts not deployed: honest state with feed odds", async ({ page, setup, world }) => {
    world.sse.push({ type: "tick", data: { publisherMs: NOW, feedTx: TX(900), matches: [{ matchId: OTHER_MATCH_ID, seq: 10, open: true, fairOdds: [24_200, 35_000, 31_900] }] } });
    await setup();
    await page.goto(`${EMPTY_APP}/match/${OTHER_MATCH_ID}`);
    await expect(page.getByText("Contracts not deployed yet on Base Sepolia.")).toBeVisible();
    await expect(page.getByTestId("bet-slip").getByRole("button", { name: "Not deployed yet" })).toBeDisabled();
    await expect(page.getByText("Feed fair odds. Book prices appear once the markets are deployed.")).toBeVisible();
  });

  test("RPC error: last known state", async ({ page, setup, chain }) => {
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByTestId("status-strip")).toHaveAttribute("data-phase", "open");
    chain.rpcDown.base = true;
    await expect(page.getByRole("alert").filter({ hasText: "Can't read Base Sepolia. Showing the last known state from" }).first()).toBeVisible({ timeout: 12_000 });
  });

  test("API error with retry countdown", async ({ page, setup, world }) => {
    world.apiDown = true;
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByRole("alert").filter({ hasText: /Retrying in \d+ s\./ }).first()).toBeVisible();
  });

  test("plays timeline: expandable hop timings with tx links", async ({ page, setup }) => {
    await setup();
    await page.goto(URL_DEPLOYED);
    const timelineEl = page.getByTestId("plays-timeline");
    const row = timelineEl.getByRole("button", { name: /67'.*Goal.*Bayer Leverkusen/ });
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await expect(row).toContainText("bet stop → bet start at 67' (+4.1 s)");
    await row.click();
    await expect(row).toHaveAttribute("aria-expanded", "true");
    const panel = timelineEl.locator("#play-9");
    await expect(panel).toContainText("Posted on Unichain");
    await expect(panel).toContainText("+0.9 s");
    await expect(panel).toContainText("+1.3 s");
    await expect(panel).toContainText("+1.1 s");
    await expect(panel.getByRole("link")).toHaveCount(4);
  });

  test("activity panel: bot and control labels", async ({ page, setup }) => {
    await setup();
    await page.goto(URL_DEPLOYED);
    const activity = page.getByTestId("activity-panel");
    await expect(activity.getByRole("heading")).toHaveText("Live on Base Sepolia");
    await expect(activity).toContainText("Voided (Play changed)");
    await expect(activity.getByText("bot", { exact: true }).first()).toBeVisible();
    await expect(activity).toContainText("Control, no bet delay");
    await expect(activity).toContainText("Bet queued");
  });

  test("activity panel: empty", async ({ page, setup, world }) => {
    world.bets = [];
    await setup();
    await page.goto(URL_DEPLOYED);
    await expect(page.getByTestId("activity-panel")).toContainText("No bets yet on this match.");
  });

  test("venue switch to Unichain", async ({ page, setup, chain }) => {
    chain.markets.unichain.mirror.open = false;
    await setup();
    await page.goto(URL_DEPLOYED);
    await page.getByRole("group", { name: "Venue" }).getByRole("button", { name: "Unichain Sepolia" }).click();
    await expect(page.getByTestId("status-strip")).toHaveAttribute("data-phase", "stop");
    await expect(page.getByTestId("activity-panel").getByRole("heading")).toHaveText("Live on Unichain Sepolia");
  });
});
