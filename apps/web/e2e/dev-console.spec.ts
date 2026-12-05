import { DEV_APP, expect, test } from "./support/setup";
import { OTHER_MATCH_ID, TX, bet, type SseEvent, type World } from "./support/world";

/**
 * Runs against `next dev`, where React's development checks (Strict Mode double effects, update-depth limits,
 * hydration diffs) are on. Production builds hide loops that only terminate because renders happen to be fast.
 */
const PAGES = [
  { path: "/", ready: "live-market" },
  { path: `/match/${OTHER_MATCH_ID}`, ready: "status-strip" },
  { path: "/health", ready: "health-row" },
] as const;

const STREAM_FOR_MS = 10_000;

function liveEvents(n: number): SseEvent[] {
  const now = Date.now();
  return [
    { type: "tick", data: { publisherMs: now, feedTx: TX(1_000 + n), matches: [{ matchId: OTHER_MATCH_ID, seq: 10, open: true, fairOdds: [24_200, 35_000, 31_900] }] } },
    { type: "mirrored", data: { originTx: TX(1_000 + n), kind: "tick", hop: "relay_base", chainId: 84532, tx: TX(2_000 + n), blockMs: now, deltaMs: 1_200, matchId: OTHER_MATCH_ID, seq: 10 } },
    { type: "bet", data: bet({ matchId: OTHER_MATCH_ID, betId: 500 + n, botTag: "courtside", state: "QUEUED", queueTx: TX(3_000 + n), finalTx: null }) },
    { type: "health", data: { ok: true, feed: { lastPlayMs: now - 60_000, lastTickMs: now }, reactive: { address: "0x0000000000000000000000000000000000000309", status: "active", reserves: "41200000000000000000", debt: "0" }, relays: [], updatedMs: now } },
  ];
}

function streamEvents(world: World): () => void {
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    world.sse.push(...liveEvents(n));
  }, 500);
  return () => clearInterval(timer);
}

test.describe("development build", () => {
  test.describe.configure({ timeout: 120_000 });

  for (const { path, ready } of PAGES) {
    test(`no console errors on ${path} while SSE streams for 10 s`, async ({ page, setup, world }) => {
      const errors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
      });
      await setup();
      await page.goto(`${DEV_APP}${path}`);
      await expect(page.getByTestId(ready).first()).toBeVisible({ timeout: 60_000 });

      const stop = streamEvents(world);
      await page.waitForTimeout(STREAM_FOR_MS);
      stop();

      await expect(page.getByRole("heading", { name: "This page couldn’t load" })).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
});
