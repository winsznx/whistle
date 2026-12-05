import AxeBuilder from "@axe-core/playwright";
import { DEPLOYED_APP, expect, test } from "./support/setup";
import { OTHER_MATCH_ID } from "./support/world";

const SCREENS = ["/", `/match/${OTHER_MATCH_ID}`, "/bets", "/house", "/evidence", "/health", "/integrate", "/how"];

for (const theme of ["light", "dark"] as const) {
  for (const path of SCREENS) {
    for (const width of [1440, 390]) {
      test(`axe${theme === "dark" ? " dark" : ""}: ${path} at ${width}`, async ({ page, setup }) => {
        await setup();
        await page.emulateMedia({ colorScheme: theme });
        await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
        await page.goto(`${DEPLOYED_APP}${path}`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.waitForLoadState("networkidle").catch(() => undefined);
        await page.waitForTimeout(800);
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
      });
    }
  }
}

test("keyboard: skip link and focusable controls", async ({ page, setup }) => {
  await setup();
  await page.goto(`${DEPLOYED_APP}/match/${OTHER_MATCH_ID}`);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
});

test("reduced motion disables animations", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(`${DEPLOYED_APP}/how`);
  const duration = await page.evaluate(() => {
    const el = document.createElement("div");
    el.className = "skeleton";
    document.body.append(el);
    return getComputedStyle(el).animationDuration;
  });
  expect(parseFloat(duration)).toBeLessThan(0.01);
  await context.close();
});
