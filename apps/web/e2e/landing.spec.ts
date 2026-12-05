import { DEPLOYED_APP, EMPTY_APP, expect, test } from "./support/setup";
import { GUIDED_STEPS_DONE, GUIDED_STEPS_RUNNING, MATCH_ID, NOW, TX, bet, guidedMatch, guidedRun, matchSummary } from "./support/world";

const BANNER = "Testnet only. Lasna · Base Sepolia · Unichain Sepolia. Test USDC has no value.";

test.describe("landing and live board", () => {
  test("live: hero, banner, board, stage and attribution", async ({ page, setup }) => {
    await setup();
    await page.goto(`${EMPTY_APP}/`);
    await expect(page.getByText(BANNER)).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Goal at 67'. Bets stop on every chain.");
    await expect(page.getByRole("button", { name: "Start the guided run" }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "See every transaction" })).toHaveAttribute("href", "/evidence");
    await expect(page.getByRole("link", { name: "Add Whistle to your market" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Live and upcoming" })).toBeVisible();
    const cards = page.getByTestId("match-card");
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toContainText("Bayer Leverkusen");
    await expect(cards.first()).toContainText("2–1");
    await expect(cards.first()).toContainText("Open");
    await expect(cards.nth(1)).toContainText("Half-time");
    await expect(page.getByTestId("live-strip")).toContainText("Last bet stop: Goal 67'");
    await expect(page.getByTestId("live-strip")).toContainText("Unichain feed → Base market in 1.3 s");
    await expect(page.getByTestId("live-market")).toBeVisible();
    await expect(page.getByTestId("stepper").locator('[aria-current="step"]')).toHaveCount(1);
    await expect(page.getByText("Whistle is open source (MIT). Match data: StatsBomb. Pre-match odds: football-data.co.uk. Settlement: Reactive Network.")).toBeVisible();
    await expect(page.getByRole("img", { name: "StatsBomb" })).toBeAttached();
    await expect(page.getByTestId("proof-figures")).toContainText("1.3 s");
    await expect(page.getByTestId("proof-figures")).toContainText("173/183");
  });

  test("loading: skeleton cards and feed copy", async ({ page, setup }) => {
    await setup();
    await page.route("**://127.0.0.1:8099/v1/matches", () => new Promise(() => undefined));
    await page.goto(`${EMPTY_APP}/`);
    await expect(page.getByTestId("board-loading")).toBeVisible();
    await expect(page.getByTestId("board-loading")).toContainText("Reading the feed on Unichain…");
  });

  test("empty: next replay time and notify button", async ({ page, setup, world }) => {
    world.matches = [matchSummary({ status: "FINISHED", open: false, nextStartMs: NOW + 12 * 60_000 })];
    await setup();
    await page.goto(`${EMPTY_APP}/`);
    const empty = page.getByTestId("board-empty");
    await expect(empty).toContainText("No match is live right now.");
    await expect(empty).toContainText(/The next replay starts in 1[12] min\./);
    await expect(empty).toContainText("Replays use real match events at real speed.");
    await expect(empty.getByRole("button", { name: "Notify me here" })).toBeVisible();
    await expect(page.getByTestId("stage-empty")).toContainText("No match is live right now.");
  });

  test("API error: retry countdown and retry now", async ({ page, setup, world }) => {
    world.apiDown = true;
    await setup();
    await page.goto(`${EMPTY_APP}/`);
    const alert = page.getByRole("alert").filter({ hasText: "Can't reach the Whistle data service" }).first();
    await expect(alert).toContainText("Markets on-chain are unaffected.");
    await expect(alert).toContainText(/Retrying in \d+ s\./);
    world.apiDown = false;
    await alert.getByRole("button", { name: "Retry now" }).click();
    await expect(page.getByTestId("match-card").first()).toBeVisible();
  });

  test("RPC error: last known state", async ({ page, setup, chain }) => {
    chain.rpcDown.base = true;
    await setup();
    await page.goto(`${DEPLOYED_APP}/`);
    await expect(page.getByRole("alert").filter({ hasText: "Can't read Base Sepolia." }).first()).toBeVisible();
  });

  test("guided run: start, running steps, outcomes", async ({ page, setup, world }) => {
    world.matches = [guidedMatch(), ...world.matches];
    world.guidedStart = { status: 200, body: guidedRun("running", GUIDED_STEPS_RUNNING, NOW - 31_000) };
    world.bets.push(
      bet({ matchId: MATCH_ID, betId: 21, botTag: "courtside", state: "VOIDED", voidReason: "PLAY_CHANGED", finalTx: TX(700) }),
      bet({ matchId: MATCH_ID, betId: 22, botTag: "courtside", isControl: true, state: "MATCHED", finalTx: TX(701) }),
    );
    await setup();
    await page.goto(`${DEPLOYED_APP}/`);
    await expect(page.getByTestId("guided-idle")).toBeVisible();
    await page.getByRole("button", { name: "Start the guided run" }).first().click();
    const panel = page.getByTestId("guided-panel");
    await expect(panel).toHaveAttribute("data-phase", "running");
    await expect(panel).toContainText("Courtside bot bets before the feed knows");
    await expect(panel).toContainText("Feed posts the goal. Bet stop");
    await expect(panel.getByRole("progressbar", { name: "Guided run progress" })).toHaveAttribute("aria-valuenow", /\d+/);
    await expect(page.getByTestId("snipe-outcomes")).toContainText("Voided (Play changed)");
    await expect(page.getByTestId("snipe-outcomes")).toContainText("Control, no bet delay");
    await expect(page.getByTestId("live-market")).toHaveAttribute("data-match-id", String(MATCH_ID));
    await expect(page.getByTestId("live-market")).toContainText("Condensed replay of a real match");
    await expect(page.getByRole("button", { name: "Watch the guided run" }).first()).toBeVisible();
  });

  test("guided run: finished", async ({ page, setup, world }) => {
    world.matches = [guidedMatch(), ...world.matches];
    world.guidedCurrent = guidedRun("done", GUIDED_STEPS_DONE);
    await setup();
    await page.goto(`${DEPLOYED_APP}/`);
    const panel = page.getByTestId("guided-panel");
    await expect(panel).toHaveAttribute("data-phase", "done");
    await expect(panel).toContainText("Run complete");
    await expect(panel.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  test("guided run: cooldown after a run", async ({ page, setup, world }) => {
    world.guidedStart = { status: 429, body: { error: { code: "rate_limited", message: "cooldown" }, retryAfterMs: 42_000 } };
    await setup();
    await page.goto(`${EMPTY_APP}/`);
    await page.getByRole("button", { name: "Start the guided run" }).first().click();
    await expect(page.getByRole("button", { name: /Next run in \d+ s/ }).first()).toBeDisabled();
    await expect(page.getByTestId("guided-idle")).toContainText(/Next run in \d+ s/);
  });

  test("live SSE events become floating cards", async ({ page, setup, world }) => {
    world.sse.push(
      { type: "play", data: { matchId: 3_754_058, seq: 11, kind: "GOAL", team: 2, homeGoals: 2, awayGoals: 2, minute: 74, open: false, status: "LIVE", trueMs: NOW, postedMs: NOW + 1_500, feedTx: TX(800) } },
      { type: "mirrored", data: { originTx: TX(800), kind: "play", hop: "relay_base", chainId: 84532, tx: TX(801), blockMs: NOW + 2_800, deltaMs: 1_300, matchId: 3_754_058, seq: 11 } },
    );
    await setup();
    await page.goto(`${EMPTY_APP}/`);
    const cards = page.getByTestId("event-cards");
    await expect(cards).toContainText("Goal 74'");
    await expect(cards).toContainText("Base market");
    await expect(page.getByTestId("live-strip")).toContainText("Last bet stop: Goal 74'");
  });
});
