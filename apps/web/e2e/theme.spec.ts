import { DEPLOYED_APP, expect, test } from "./support/setup";

const STORAGE_KEY = "whistle-theme";

declare global {
  interface Window {
    __themeAtBody?: string;
  }
}

test.describe("theme", () => {
  test("first visit follows a light system preference", async ({ page, setup }) => {
    await setup();
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`${DEPLOYED_APP}/how`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.getByRole("button", { name: "Dark mode" })).toHaveAttribute("aria-pressed", "false");
  });

  test("first visit follows a dark system preference", async ({ page, setup }) => {
    await setup();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`${DEPLOYED_APP}/how`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("button", { name: "Dark mode" })).toHaveAttribute("aria-pressed", "true");
  });

  test("the toggle is keyboard reachable and the choice survives a reload", async ({ page, setup }) => {
    await setup();
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`${DEPLOYED_APP}/how`);
    const toggle = page.getByRole("button", { name: "Dark mode" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe("dark");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("button", { name: "Dark mode" })).toHaveAttribute("aria-pressed", "true");
  });

  test("at 390 the toggle lives in the menu and the header does not overflow", async ({ page, setup }) => {
    await setup();
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${DEPLOYED_APP}/how`);
    await expect(page.getByRole("button", { name: "Dark mode" })).toBeHidden();
    await page.getByRole("button", { name: "Open menu" }).click();
    const toggle = page.locator("#mobile-nav").getByRole("button", { name: "Dark mode" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const headerOverflow = await page.getByRole("banner").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(headerOverflow).toBe(0);
  });

  test("a stored choice wins over the system preference", async ({ page, setup }) => {
    await setup();
    await page.addInitScript((key) => localStorage.setItem(key, "light"), STORAGE_KEY);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`${DEPLOYED_APP}/how`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  test("the stored theme is applied before the body is parsed, so there is no flash", async ({ page, setup }) => {
    await setup();
    await page.addInitScript((key) => {
      localStorage.setItem(key, "dark");
      const observer = new MutationObserver(() => {
        if (!document.body) return;
        window.__themeAtBody = document.documentElement.dataset.theme;
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    }, STORAGE_KEY);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`${DEPLOYED_APP}/`);
    expect(await page.evaluate(() => window.__themeAtBody)).toBe("dark");
    const canvas = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    expect(canvas).toBe("rgb(15, 17, 16)");
  });
});
