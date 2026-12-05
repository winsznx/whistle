import { test as base, expect, type Page } from "@playwright/test";
import { defaultChain, mockChain, type ChainMock } from "./mock-chain";
import { mockApi } from "./mock-api";
import { baseWorld, type World } from "./world";

export const EMPTY_APP = "http://localhost:3100";
export const DEPLOYED_APP = "http://localhost:3101";
/** `next dev` on the deployed fixtures, for checks that need React's development warnings. */
export const DEV_APP = "http://localhost:3103";

interface Fixtures {
  world: World;
  chain: ChainMock;
  setup: (opts?: { wallet?: boolean }) => Promise<void>;
}

export const test = base.extend<Fixtures>({
  world: async ({}, use) => {
    await use(baseWorld());
  },
  chain: async ({}, use) => {
    await use(defaultChain());
  },
  setup: async ({ page, world, chain }, use) => {
    await use(async (opts = {}) => {
      await mockApi(page, world);
      await mockChain(page, chain, opts);
    });
  },
});

export { expect };

export async function connectWallet(page: Page): Promise<void> {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByRole("banner").getByRole("button", { name: /0x00…0c01/i })).toBeVisible();
}
