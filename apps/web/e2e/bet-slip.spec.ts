import { DEPLOYED_APP, connectWallet, expect, test } from "./support/setup";
import { WALLET } from "./support/mock-chain";
import { NOW, OTHER_MATCH_ID, TX } from "./support/world";

const URL = `${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`;
const BOOK = "0x0000000000000000000000000000000000000104";

test.describe("bet slip", () => {
  test("needs approval, approving, then ready", async ({ page, setup, chain }) => {
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    const slip = page.getByTestId("bet-slip");
    await expect(slip).toContainText("Min 0.50 · Max 5.00 · House can cover 46.00 USDC on this outcome");
    await expect(slip).toContainText("Returns 2.35 USDC if Bayer Leverkusen wins");
    await slip.getByRole("button", { name: "Approve USDC" }).click();
    await expect(slip.getByRole("button", { name: "Place bet" })).toBeEnabled();
    expect(chain.sent.map((s) => s.functionName)).toContain("approve");
  });

  test("placing, queued with progress, matched toast", async ({ page, setup, chain }) => {
    chain.markets.base.allowance[BOOK] = 10_000_000n;
    chain.markets.base.settleAfterPolls = 6;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    const slip = page.getByTestId("bet-slip");
    await slip.getByRole("button", { name: "Place bet" }).click();
    const queued = page.getByTestId("queued-card");
    await expect(queued).toContainText(/Queued · (matched in \d\.\d s unless play changes|waiting for a heartbeat)/);
    await expect(queued.getByRole("progressbar", { name: "Bet delay" })).toHaveAttribute("aria-valuenow", /\d+/);
    await expect(slip.getByRole("button", { name: "Queued" })).toHaveCount(0);
    const toast = page.locator('[aria-live="polite"]').filter({ hasText: "Matched at 2.35." });
    await expect(toast).toContainText("Matched at 2.35. Returns 2.35 USDC if Bayer Leverkusen wins.");
    await expect(page.getByTestId("result-card")).toHaveAttribute("data-result", "matched");
  });

  test("voided by a goal during the bet delay", async ({ page, setup, chain, world }) => {
    chain.markets.base.allowance[BOOK] = 10_000_000n;
    chain.markets.base.nextBetResult = "VOIDED_PLAY";
    chain.markets.base.settleAfterPolls = 8;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.getByTestId("queued-card")).toBeVisible();
    world.sse.push({ type: "play", data: { matchId: OTHER_MATCH_ID, seq: 11, kind: "GOAL", team: 2, homeGoals: 2, awayGoals: 2, minute: 71, open: false, status: "LIVE", trueMs: NOW, postedMs: NOW + 1_500, feedTx: TX(910) } });
    await expect(page.locator('[aria-live="polite"]')).toContainText("Voided. Goal at 71' during your bet delay. 1.00 USDC returned.", { timeout: 15_000 });
    await expect(page.getByTestId("result-card")).toHaveAttribute("data-result", "voided");
  });

  test("voided by timeout when the feed goes quiet", async ({ page, setup, chain }) => {
    chain.markets.base.allowance[BOOK] = 10_000_000n;
    chain.markets.base.nextBetResult = "VOIDED_TIMEOUT";
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("Voided. The feed went quiet, so nothing was matched. 1.00 USDC returned.");
  });

  test("refund now sends an explicit gas limit of at least 3,000,000", async ({ page, setup, chain }) => {
    const m = chain.markets.base;
    m.allowance[BOOK] = 10_000_000n;
    m.nextBetResult = "QUEUED";
    m.params.maxWaitMs = 1n;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await page.getByTestId("queued-card").getByRole("button", { name: "Refund now" }).click({ timeout: 15_000 });
    await expect.poll(() => chain.sent.find((s) => s.functionName === "processQueue")?.gas ?? 0n).toBeGreaterThanOrEqual(3_000_000n);
  });

  test("disabled: per-account queue limit reached", async ({ page, setup, chain }) => {
    chain.markets.base.allowance[BOOK] = 10_000_000n;
    chain.markets.base.queuedBy.book = 5n;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    const slip = page.getByTestId("bet-slip");
    await expect(slip.getByRole("button", { name: "Queue limit reached" })).toBeDisabled();
    await expect(slip).toContainText("You have 5 bets queued on this match. Wait for them to settle.");
  });

  test("reverted with TooManyQueued is explained", async ({ page, setup, chain }) => {
    chain.markets.base.allowance[BOOK] = 10_000_000n;
    chain.revertNext = "TooManyQueued";
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("The bet didn't go through: you already have the most bets allowed queued on this match. No USDC moved.");
  });

  test("disabled: a finished mirror closes the market even if it still reads open", async ({ page, setup, chain }) => {
    Object.assign(chain.markets.base.mirror, { status: 4, open: true });
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await expect(page.getByTestId("bet-slip").getByRole("button", { name: "Market closed" })).toBeDisabled();
  });

  test("rejected in the wallet", async ({ page, setup, chain }) => {
    chain.markets.base.allowance[BOOK] = 10_000_000n;
    chain.rejectNext = true;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("You rejected the transaction. Nothing was sent.");
    await expect(page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" })).toBeEnabled();
  });

  test("reverted with a decoded reason", async ({ page, setup, chain }) => {
    chain.markets.base.allowance[BOOK] = 10_000_000n;
    chain.revertNext = "OddsBelowMin";
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByTestId("bet-slip").getByRole("button", { name: "Place bet" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("The bet didn't go through: the odds moved below your minimum. No USDC moved.");
  });

  test("disabled: prices updating", async ({ page, setup, chain }) => {
    chain.markets.base.quotes = chain.markets.base.quotes.map(([b, f, , o]) => [b, f, 9_000n, o]);
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    const slip = page.getByTestId("bet-slip");
    await expect(slip.getByRole("button", { name: "Prices updating" })).toBeDisabled();
    await expect(slip).toContainText("Prices are updating. Try again in a moment.");
  });

  test("disabled: stake above the house limit", async ({ page, setup, chain }) => {
    chain.markets.base.vault.freeAssets = 500_000n;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    const slip = page.getByTestId("bet-slip");
    await slip.getByLabel("Stake (USDC)").fill("5.00");
    await expect(slip.getByRole("button", { name: "Above house limit" })).toBeDisabled();
    await expect(slip).toContainText("Stake above the house limit.");
  });

  test("disabled: stake out of range", async ({ page, setup }) => {
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    const slip = page.getByTestId("bet-slip");
    await slip.getByLabel("Stake (USDC)").fill("9");
    await expect(slip.getByRole("button", { name: "Check the stake" })).toBeDisabled();
    await expect(slip.getByLabel("Stake (USDC)")).toHaveAttribute("aria-invalid", "true");
  });

  test("disabled: market closed by a bet stop", async ({ page, setup, chain }) => {
    chain.markets.base.mirror.open = false;
    chain.markets.base.quotes = chain.markets.base.quotes.map(([b, f, a]) => [b, f, a, false]);
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await expect(page.getByTestId("bet-slip").getByRole("button", { name: "Market closed (bet stop)" })).toBeDisabled();
  });

  test("odds floor follows the slider", async ({ page, setup }) => {
    await setup({ wallet: true });
    await page.goto(URL);
    const slider = page.getByLabel("Accept odds down to");
    await expect(page.getByTestId("bet-slip")).toContainText("2.30");
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuetext", "3% below current odds");
    expect(WALLET).toMatch(/^0x/);
  });
});
