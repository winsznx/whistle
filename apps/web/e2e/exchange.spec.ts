import { DEPLOYED_APP, connectWallet, expect, test } from "./support/setup";
import { WALLET, type MockOffer } from "./support/mock-chain";
import { OTHER_MATCH_ID } from "./support/world";

const URL = `${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`;
const EXCHANGE = "0x0000000000000000000000000000000000000105";
const MAKER_BOT = "0x0000000000000000000000000000000000000b07";

function offer(over: Partial<MockOffer>): MockOffer {
  return {
    maker: MAKER_BOT,
    matchId: OTHER_MATCH_ID,
    outcome: 0,
    side: 1,
    persistence: 0,
    state: 1,
    odds: 24_000,
    seqPosted: 10,
    sizeRemaining: 5_000_000n,
    sizeReserved: 0n,
    escrow: 7_000_000n,
    sizeMatched: 0n,
    live: true,
    ...over,
  };
}

test.describe("exchange panel", () => {
  test("empty ladder", async ({ page, setup }) => {
    await setup();
    await page.goto(URL);
    await page.getByRole("tab", { name: "Exchange" }).click();
    await expect(page.getByTestId("exchange-panel")).toContainText("No offers yet on this outcome. Post the first one.");
    await expect(page.getByRole("heading", { name: "Offer to Lay Bayer Leverkusen" })).toBeVisible();
    await expect(page.getByText("Your offer is withdrawn automatically on the next goal, card, penalty or VAR check.")).toBeVisible();
  });

  test("take is disabled at the per-account queue limit", async ({ page, setup, chain }) => {
    chain.markets.base.offers.set(1n, offer({ odds: 24_000 }));
    chain.markets.base.queuedBy.exchange = 5n;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByRole("tab", { name: "Exchange" }).click();
    await page.getByRole("group", { name: "Ladder for Bayer Leverkusen" }).getByRole("button", { name: /2\.40/ }).click();
    const take = page.getByTestId("take-form");
    await expect(take.getByRole("button", { name: "Queue limit reached" })).toBeDisabled();
    await expect(take).toContainText("You have 5 takes queued on this match. Wait for them to settle.");
  });

  test("live ladder and take form", async ({ page, setup, chain }) => {
    chain.markets.base.offers.set(1n, offer({ odds: 24_000 }));
    chain.markets.base.offers.set(2n, offer({ odds: 23_600, persistence: 1 }));
    chain.markets.base.offers.set(3n, offer({ side: 0, odds: 25_000 }));
    await setup();
    await page.goto(URL);
    await page.getByRole("tab", { name: "Exchange" }).click();
    const ladder = page.getByRole("group", { name: "Ladder for Bayer Leverkusen" });
    await expect(ladder.getByRole("button")).toHaveCount(3);
    await ladder.getByRole("button", { name: /2\.40/ }).click();
    const take = page.getByTestId("take-form");
    await expect(take).toContainText("Back Bayer Leverkusen at 2.40");
    await expect(take).toContainText("You pay 1.00 USDC now. Queued for the bet delay.");
  });

  test("posting an offer approves then posts", async ({ page, setup, chain }) => {
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByRole("tab", { name: "Exchange" }).click();
    const panel = page.getByTestId("exchange-panel");
    await expect(panel).toContainText("Escrow 5.00 USDC");
    await panel.getByRole("button", { name: "Approve USDC" }).click();
    await expect(panel.getByRole("button", { name: "Post offer" })).toBeEnabled();
    await panel.getByRole("button", { name: "Post offer" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("Offer posted: Lay Bayer Leverkusen at 2.00.");
    await expect(panel.getByTestId("my-offer").first()).toHaveAttribute("data-state", "Live");
    expect(chain.markets.base.allowance[EXCHANGE]).toBe(5_000_000n);
  });

  test("offer states: live, lapsed, partly matched, cancelled, reclaim", async ({ page, setup, chain }) => {
    const m = chain.markets.base;
    m.offers.set(11n, offer({ maker: WALLET }));
    m.offers.set(12n, offer({ maker: WALLET, seqPosted: 8, live: false }));
    m.offers.set(13n, offer({ maker: WALLET, persistence: 1, sizeRemaining: 3_000_000n, sizeMatched: 2_000_000n }));
    m.offers.set(14n, offer({ maker: WALLET, state: 2, live: false }));
    m.reclaimable = 4_000_000n;
    await setup({ wallet: true });
    await page.goto(URL);
    await connectWallet(page);
    await page.getByRole("tab", { name: "Exchange" }).click();
    const rows = page.getByTestId("my-offer");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText("Live");
    await expect(rows.nth(1)).toContainText("Lapsed at Goal 67'");
    await expect(rows.nth(2)).toContainText("Partly matched 2.00/5.00");
    await expect(rows.nth(3)).toContainText("Cancelled");
    await rows.nth(0).getByRole("button", { name: "Cancel offer" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("Offer cancelled.");
    await page.getByRole("button", { name: "Reclaim 4.00 USDC" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("4.00 USDC reclaimed.");
  });
});
