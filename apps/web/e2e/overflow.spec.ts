import type { Page } from "@playwright/test";
import { expect, test } from "./support/setup";
import { SCENARIOS } from "./support/scenarios";

const WIDTH = 390;

/** Elements that stick out past the viewport and are not clipped by a scrolling ancestor, innermost first. */
async function overflowingElements(page: Page): Promise<string[]> {
  return page.evaluate((width) => {
    const clipped = (el: Element): boolean => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const x = getComputedStyle(p).overflowX;
        if (x === "auto" || x === "scroll" || x === "hidden" || x === "clip") return true;
      }
      return false;
    };
    const describe = (el: Element) => {
      const id = el.getAttribute("data-testid");
      return `${el.tagName.toLowerCase()}${id ? `[data-testid=${id}]` : ""}.${(el.getAttribute("class") ?? "").split(/\s+/).slice(0, 4).join(".")} → ${Math.round(el.getBoundingClientRect().right)}px "${(el.textContent ?? "").trim().slice(0, 40)}"`;
    };
    const out = [...document.body.querySelectorAll("*")].filter((el) => el.getBoundingClientRect().right > width + 0.5 && !clipped(el));
    return out.filter((el) => !out.some((other) => other !== el && el.contains(other))).slice(0, 6).map(describe);
  }, WIDTH);
}

for (const theme of ["light", "dark"] as const) {
  for (const s of SCENARIOS) {
    test(`no sideways scroll at ${WIDTH}${theme === "dark" ? " dark" : ""}: ${s.name}`, async ({ page, setup, world, chain }) => {
      s.arrange?.(world, chain);
      await setup({ wallet: s.wallet });
      await s.intercept?.(page);
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: WIDTH, height: 844 });
      await page.goto(s.url);
      await s.ready(page);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth, (await overflowingElements(page)).join("\n")).toBeLessThanOrEqual(WIDTH);
    });
  }
}
