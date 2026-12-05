import { DEPLOYED_APP, EMPTY_APP, connectWallet, expect, test } from "./support/setup";
import { WALLET, type MockBet } from "./support/mock-chain";
import { emptyEvidence, evidence, health, NOW, OTHER_MATCH_ID, TX } from "./support/world";

function chainBet(over: Partial<MockBet>): MockBet {
  return { bettor: WALLET, matchId: OTHER_MATCH_ID, outcome: 0, state: 2, voidReason: 0, seq: 10, odds: 23_500, stake: 2_000_000n, queuedAtMs: 0n, delayPlusSkewMs: 3_500n, maxWaitMs: 15_000n, settledAtMs: 0n, ...over };
}

test.describe("my bets", () => {
  test("not connected", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/bets`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("My bets");
    await expect(page.getByTestId("bets-disconnected")).toContainText("Connect a wallet to see your bets.");
  });

  test("connected, empty", async ({ page, setup, world }) => {
    world.bets = [];
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/bets`);
    await connectWallet(page);
    await expect(page.getByTestId("bets-empty")).toContainText("No bets yet. Open a live match to place one.");
  });

  test("list with filters and claimable bets", async ({ page, setup, world, chain }) => {
    world.bets = [];
    const m = chain.markets.base;
    m.bets.set(101n, chainBet({ state: 4 }));
    m.bets.set(102n, chainBet({ state: 3, voidReason: 1, outcome: 2, odds: 31_000 }));
    m.bets.set(103n, chainBet({ state: 1, outcome: 1, odds: 34_000 }));
    m.bets.set(104n, chainBet({ state: 5, stake: 1_000_000n }));
    m.betsOf = [101n, 102n, 103n, 104n];
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/bets`);
    await connectWallet(page);
    const rows = page.getByTestId("bet-row");
    await expect(rows).toHaveCount(4);
    await expect(rows.filter({ hasText: "Voided (Play changed)" })).toHaveCount(1);
    await expect(page.getByTestId("claim-all")).toContainText("Claim all · 4.70 USDC");
    await page.getByRole("group", { name: "Filter by state" }).getByRole("button", { name: "Queued" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Draw @ 3.40");
    await page.getByRole("group", { name: "Filter by state" }).getByRole("button", { name: "Won" }).click();
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole("button", { name: "Claim 4.70 USDC" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("Claimed on Base Sepolia.");
    await page.getByRole("group", { name: "Filter by chain" }).getByRole("button", { name: "Unichain Sepolia" }).click();
    await expect(page.getByText("No bets match this filter.")).toBeVisible();
  });
});

test.describe("house", () => {
  test("stats, control comparison", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/house`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Be the other side of every book bet");
    const house = page.getByTestId("house");
    await expect(house).toContainText("Vault value112.40 USDC");
    await expect(house).toContainText("Reserved for open bets18.25 USDC");
    await expect(house).toContainText("Free cash94.15 USDC");
    await expect(house).toContainText("Snipes voided on this vault58");
    await expect(house).toContainText("PnL since launch+1.20 USDC");
    await expect(page.getByTestId("control-card")).toContainText("PnL −98.40 USDC · 62 snipes matched");
  });

  test("empty vault", async ({ page, setup, chain }) => {
    chain.markets.base.vault = { totalAssets: 0n, reserved: 0n, freeAssets: 0n, totalSupply: 0n, shares: 0n, maxWithdraw: 0n };
    await setup();
    await page.goto(`${DEPLOYED_APP}/house`);
    await expect(page.getByTestId("house-empty")).toHaveText("No deposits yet. The house is seeded by the Whistle team for the demo.");
  });

  test("deposit flow: approve then deposit", async ({ page, setup, chain }) => {
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/house`);
    await connectWallet(page);
    await page.getByRole("button", { name: "Approve USDC" }).click();
    await page.getByRole("button", { name: "Deposit", exact: true }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("Deposited 10.00 USDC into the house on Base Sepolia.");
    expect(chain.sent.map((s) => s.functionName)).toEqual(["approve", "deposit"]);
  });

  test("withdraw flow and free-balance limit", async ({ page, setup, chain }) => {
    chain.markets.base.vault.shares = 3_000_000_000_000n;
    chain.markets.base.vault.maxWithdraw = 3_000_000n;
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/house`);
    await connectWallet(page);
    const input = page.getByLabel("Withdraw (USDC)");
    await expect(page.getByText("You can withdraw up to 3.00 USDC now.")).toBeVisible();
    await expect(page.getByTestId("house")).toContainText("Your position3.01 USDC");
    await expect(page.getByTestId("house")).toContainText("You can withdraw3.00 USDC");
    await input.fill("5");
    await expect(page.getByText("Withdrawals above free balance wait until open bets settle.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Withdraw", exact: true })).toBeDisabled();
    await input.fill("2");
    await page.getByRole("button", { name: "Withdraw", exact: true }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("Withdrew 2.00 USDC from the house on Base Sepolia.");
  });

  test("not deployed", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/house`);
    await expect(page.getByText("Contracts not deployed yet on Base Sepolia.")).toBeVisible();
  });
});

test.describe("proof", () => {
  test("full: tables, misses, legacy model, transactions", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Proof: every loop, every miss");
    await expect(page.getByTestId("proof-intro")).toContainText("Runs: 12. Plays forwarded: 214. Heartbeats forwarded: 5,120. Bets: 540.");
    await expect(page.getByRole("heading", { name: "From the feed to each market" })).toBeVisible();
    await expect(page.getByTestId("latency-table").getByRole("columnheader")).toHaveText(["Hop", "N", "p50", "p95", "p99", "max", "missing"]);
    await expect(page.getByTestId("snipe-table").getByRole("columnheader")).toHaveText(["Market", "Snipes", "Voided", "Matched", "Bot PnL", "House PnL"]);
    await expect(page.getByTestId("snipe-table")).toContainText("Control book, no bet delay (Base Sepolia)");
    await expect(page.getByTestId("legacy-card")).toContainText("Modelled, not measured.");
    await expect(page.getByTestId("legacy-card")).toContainText("The honest bettor waits 7.4 s instead of 4.4 s.");
    await expect(page.getByTestId("misses")).toContainText("Feed lag 4.1 s");
    await expect(page.getByTestId("transactions").getByRole("row")).toHaveCount(5);
    await page.getByRole("button", { name: "Load more" }).click();
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  });

  test("transaction links ignore unsafe explorer URLs from the API", async ({ page, setup, world }) => {
    world.transactions = {
      items: [
        { kind: "relay_base", chainId: 84532, tx: TX(95), blockMs: NOW, originTx: null, explorerUrl: "javascript:alert(document.domain)" },
        { kind: "relay_other", chainId: 999_999, tx: TX(96), blockMs: NOW, originTx: null, explorerUrl: "javascript:alert(document.domain)" },
        { kind: "relay_other", chainId: 999_998, tx: TX(97), blockMs: NOW, originTx: null, explorerUrl: `https://explorer.example/tx/${TX(97)}` },
      ],
      next: null,
    };
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    const rows = page.getByTestId("transactions").getByRole("row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1).getByRole("link")).toHaveAttribute("href", `https://sepolia.basescan.org/tx/${TX(95)}`);
    await expect(rows.nth(2).getByRole("link")).toHaveCount(0);
    await expect(rows.nth(3).getByRole("link")).toHaveAttribute("href", `https://explorer.example/tx/${TX(97)}`);
    const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? ""));
    expect(hrefs.filter((h) => /^\s*javascript:/i.test(h))).toEqual([]);
  });

  test("CSV download", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
    expect(download.suggestedFilename()).toBe("whistle-evidence-fixture.csv");
  });

  test("empty", async ({ page, setup, world }) => {
    world.evidence = emptyEvidence();
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    await expect(page.getByTestId("proof-empty")).toHaveText("No runs recorded yet.");
  });

  test("loading", async ({ page, setup }) => {
    await setup();
    await page.route("**://127.0.0.1:8099/v1/evidence", () => new Promise(() => undefined));
    await page.goto(`${EMPTY_APP}/evidence`);
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
  });

  test("API down falls back to the published evidence file", async ({ page, setup, world }) => {
    world.evidence = null;
    world.staticEvidence = evidence();
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    await expect(page.getByText("Showing the published evidence file. The live data service is unreachable.")).toBeVisible();
  });

  test("API down and no file: retry notice", async ({ page, setup, world }) => {
    world.apiDown = true;
    await setup();
    await page.goto(`${EMPTY_APP}/evidence`);
    await expect(page.getByRole("alert").filter({ hasText: /Retrying in \d+ s\./ }).first()).toBeVisible();
  });
});

test.describe("health", () => {
  test("all active", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/health`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("System health");
    const rows = page.getByTestId("health-row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText("Feed (Unichain Sepolia)");
    await expect(rows.nth(0)).toContainText("last heartbeat");
    await expect(rows.nth(1)).toContainText("Reactive contract (Lasna)");
    await expect(rows.nth(1)).toContainText("Active");
    await expect(rows.nth(1)).toContainText("reserves 41.20 lREACT");
    await expect(rows.nth(2)).toContainText("Relay (Base Sepolia)");
    await expect(page.getByTestId("inactive-banner")).toHaveCount(0);
    await expect(page.getByText('Ask your AI agent: "Diagnose')).toBeVisible();
    await expect(page.getByText("https://mcp.rnk.dev/mcp")).toBeVisible();
  });

  test("reactive inactive: banner and top-up", async ({ page, setup, chain }) => {
    chain.lasna.debt = 2_500_000_000_000_000_000n;
    await setup({ wallet: true });
    await page.goto(`${DEPLOYED_APP}/health`);
    const banner = page.getByTestId("inactive-banner");
    await expect(banner).toContainText("The reactive contract is inactive (debt 2.50 lREACT). Markets have stopped matching bets. This is fail-closed by design. Anyone can top it up.");
    await connectWallet(page);
    await banner.getByRole("button", { name: "Switch to Lasna" }).click();
    await banner.getByRole("button", { name: "Top up 10 lREACT" }).click();
    await expect(page.locator('[aria-live="polite"]')).toContainText("Topped up 10 lREACT.");
    await expect(banner).toHaveCount(0);
  });

  test("relay in debt", async ({ page, setup, chain }) => {
    chain.markets.base.proxyDebt = 10_000_000_000_000_000n;
    await setup();
    await page.goto(`${DEPLOYED_APP}/health`);
    await expect(page.getByTestId("health-row").nth(2)).toContainText("In debt");
    await expect(page.getByText("A relay is in debt at its callback proxy")).toBeVisible();
  });

  test("feed quiet", async ({ page, setup, world }) => {
    world.health = health({ lastTickAgoMs: 25_000 });
    await setup();
    await page.goto(`${DEPLOYED_APP}/health`);
    await expect(page.getByText(/The feed is quiet: no heartbeat for \d+\.\d s/)).toBeVisible();
    await expect(page.getByTestId("health-row").nth(0)).toContainText("Quiet");
  });
});

test.describe("static pages", () => {
  test("integrate: interface, deploy command, addresses", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/integrate`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add bet delay and bet stop to your market");
    await expect(page.getByText("interface IWhistleMarket")).toBeVisible();
    await expect(page.getByText("relay.isClear(matchId, item.seq")).toBeVisible();
    await expect(page.getByText("script/DeployVenueMarket.s.sol")).toBeVisible();
    await expect(page.getByTestId("addresses")).toContainText("0x0000000000000000000000000000000000000102");
  });

  test("integrate before deployment", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/integrate`);
    await expect(page.getByTestId("addresses").getByText("Not deployed yet").first()).toBeVisible();
  });

  test("how it works: steps, diagram, limits", async ({ page, setup }) => {
    await setup();
    await page.goto(`${DEPLOYED_APP}/how`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("How Whistle works");
    await expect(page.getByTestId("how-steps").getByRole("listitem")).toHaveCount(5);
    await expect(page.getByRole("img", { name: "How a Play travels through Whistle" })).toBeVisible();
    await expect(page.getByTestId("limits")).toContainText("more than 3.5 s after it happens");
    await expect(page.getByTestId("limits")).toContainText("read from the Base Sepolia book");
  });

  test("unknown route", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/nope`);
    await expect(page.getByRole("heading", { name: "This page doesn't exist." })).toBeVisible();
  });

  test("CSP header allows only the API and RPC origins", async ({ page }) => {
    const res = await page.goto(`${EMPTY_APP}/how`);
    const csp = res?.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("connect-src 'self' http://127.0.0.1:8099 http://127.0.0.1:8545");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });
});
