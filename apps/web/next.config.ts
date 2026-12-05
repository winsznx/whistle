import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(appDir, "../..");
const isDev = process.env.NODE_ENV === "development";

const DEFAULT_API_URL = "http://localhost:8080/v1";
const DEFAULT_RPC = {
  base: "https://sepolia.base.org",
  unichain: "https://sepolia.unichain.org",
  lasna: "https://lasna-rpc.rnk.dev/",
};

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? DEFAULT_API_URL;
const rpcUrls = [
  process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC ?? DEFAULT_RPC.base,
  process.env.NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC ?? DEFAULT_RPC.unichain,
  process.env.NEXT_PUBLIC_LASNA_RPC ?? DEFAULT_RPC.lasna,
];
const walletConnectEnabled = Boolean(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID);

const deploymentsPath = path.resolve(repoRoot, process.env.DEPLOYMENTS_PATH ?? "deployments/testnet.json");
const deploymentsJson = JSON.stringify(JSON.parse(readFileSync(deploymentsPath, "utf8")));

function origin(url: string): string {
  return new URL(url).origin;
}

const WALLETCONNECT_CONNECT = [
  "https://rpc.walletconnect.com",
  "https://rpc.walletconnect.org",
  "wss://relay.walletconnect.com",
  "wss://relay.walletconnect.org",
  "https://pulse.walletconnect.org",
  "https://api.web3modal.org",
];
const WALLETCONNECT_FRAME = ["https://verify.walletconnect.com", "https://verify.walletconnect.org"];

const connectSrc = [
  "'self'",
  origin(apiUrl),
  ...rpcUrls.map(origin),
  ...(walletConnectEnabled ? WALLETCONNECT_CONNECT : []),
  ...(isDev ? ["ws:"] : []),
];

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob:${walletConnectEnabled ? " https://api.web3modal.org" : ""}`,
  "font-src 'self'",
  `connect-src ${[...new Set(connectSrc)].join(" ")}`,
  `frame-src ${walletConnectEnabled ? WALLETCONNECT_FRAME.join(" ") : "'none'"}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

/** Optional peers of wallet connectors that wagmi/connectors re-exports (React Native storage, log prettifier, x402). Never loaded in the browser app. */
const UNUSED_OPTIONAL_MODULES = ["@react-native-async-storage/async-storage", "pino-pretty", "@x402/core/client", "@x402/evm", "@x402/evm/exact/client", "@x402/evm/upto/client", "@x402/svm/exact/client"];

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  reactStrictMode: true,
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
  transpilePackages: ["@whistle/shared"],
  outputFileTracingRoot: repoRoot,
  webpack(config: { cache?: unknown; resolve: { extensionAlias?: Record<string, string[]>; alias?: Record<string, string | false | string[]> } }) {
    if (process.env.NEXT_DISABLE_WEBPACK_CACHE === "1") config.cache = false;
    config.resolve.extensionAlias = { ...config.resolve.extensionAlias, ".js": [".ts", ".tsx", ".js"] };
    config.resolve.alias = { ...config.resolve.alias, ...Object.fromEntries(UNUSED_OPTIONAL_MODULES.map((m) => [m, false])) };
    return config;
  },
  env: {
    NEXT_PUBLIC_DEPLOYMENTS: deploymentsJson,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
        ],
      },
    ];
  },
};

export default nextConfig;
