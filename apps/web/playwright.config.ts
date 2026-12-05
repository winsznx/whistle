import { defineConfig, devices } from "@playwright/test";

const TEST_ENV = {
  NEXT_PUBLIC_API_URL: "http://127.0.0.1:8099/v1",
  NEXT_PUBLIC_BASE_SEPOLIA_RPC: "http://127.0.0.1:8545/base",
  NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC: "http://127.0.0.1:8545/unichain",
  NEXT_PUBLIC_LASNA_RPC: "http://127.0.0.1:8545/lasna",
};

function server(port: number, distDir: string, env: Record<string, string>) {
  return {
    command: `pnpm exec next build --webpack && pnpm exec next start --port ${port}`,
    port,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: { NEXT_TELEMETRY_DISABLED: "1", NEXT_DISABLE_WEBPACK_CACHE: "1", NEXT_DIST_DIR: distDir, ...env },
  };
}

function devServer(port: number, distDir: string, env: Record<string, string>) {
  return {
    command: `pnpm exec next dev --webpack --port ${port}`,
    port,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { NEXT_TELEMETRY_DISABLED: "1", NEXT_DIST_DIR: distDir, ...env },
  };
}

/** The production configuration (real API and RPCs, real deployments file), only for `pnpm screenshots`. */
const REAL_ENV = {
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? "https://whistle-api.158.220.85.120.sslip.io/v1",
  DEPLOYMENTS_PATH: "deployments/testnet.json",
};

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "e2e", testIgnore: /screenshots\.spec\.ts/ },
    { name: "screenshots", testMatch: /screenshots\.spec\.ts/ },
  ],
  webServer: [
    server(3100, ".next-e2e-empty", { ...TEST_ENV, DEPLOYMENTS_PATH: "apps/web/e2e/fixtures/deployments.empty.json" }),
    server(3101, ".next-e2e-deployed", { ...TEST_ENV, DEPLOYMENTS_PATH: "apps/web/e2e/fixtures/deployments.json" }),
    devServer(3103, ".next-e2e-dev", { ...TEST_ENV, DEPLOYMENTS_PATH: "apps/web/e2e/fixtures/deployments.json" }),
    ...(process.env.WHISTLE_SCREENS === "1" ? [server(3102, ".next-e2e-real", REAL_ENV)] : []),
  ],
});
