import { resolveFromAncestors } from "@whistle/shared";
import { z } from "zod";

const flag = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? fallback : ["1", "true", "yes", "on"].includes(v.trim().toLowerCase())));

const privateKey = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "must be a 0x-prefixed 32-byte hex key")
  .optional()
  .or(z.literal("").transform(() => undefined));

const baseUnits = (fallback: bigint) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? fallback.toString() : v.trim()))
    .pipe(z.string().regex(/^[1-9]\d*$/, "must be a positive amount in base units").transform(BigInt));

const envSchema = z.object({
  UNICHAIN_SEPOLIA_RPC: z.string().url().default("https://sepolia.unichain.org"),
  BASE_SEPOLIA_RPC: z.string().url().default("https://sepolia.base.org"),
  LASNA_RPC: z.string().url().default("https://lasna-rpc.rnk.dev/"),
  PUBLISHER_PRIVATE_KEY: privateKey,
  DEPLOYER_PRIVATE_KEY: privateKey,
  DATABASE_PATH: z.string().default("/data/whistle.sqlite"),
  DEPLOYMENTS_PATH: z.string().default("deployments/testnet.json"),
  DATA_DIR: z.string().default("data"),
  INTERNAL_TOKEN: z.string().default(""),
  TRUTH_WS_TOKEN: z.string().default(""),
  PUBLISHER_BIND_HOST: z.string().default("127.0.0.1"),
  TRUTH_WS_PORT: z.coerce.number().int().positive().default(8787),
  INTERNAL_PORT: z.coerce.number().int().positive().default(8788),
  FEED_LAG_MS: z.coerce.number().int().nonnegative().default(1500),
  TICK_INTERVAL_MS: z.coerce.number().int().min(250).default(1000),
  REOPEN_DELAY_MS: z.coerce.number().int().nonnegative().default(4000),
  BET_DELAY_MS: z.coerce.number().int().nonnegative().default(3000),
  SKEW_MS: z.coerce.number().int().nonnegative().default(500),
  GUIDED_BET_STAKE: baseUnits(500_000n),
  GUIDED_SNIPE_STAKE: baseUnits(1_000_000n),
  REPLAY_SCHEDULE_ENABLED: flag(true),
  SCHEDULE_GAP_MS: z.coerce.number().int().nonnegative().default(180_000),
  DAILY_LREACT_BUDGET: z.coerce.number().nonnegative().default(150),
  LIVE_ADAPTER_ENABLED: flag(false),
  FOOTBALL_DATA_API_KEY: z.string().default(""),
  LIVE_COMPETITIONS: z.string().default("PL"),
  LIVE_MAX_MATCHES: z.coerce.number().int().min(1).max(8).default(4),
  GIT_COMMIT: z.string().default(""),
  LOG_LEVEL: z.string().default("info"),
});

export type PublisherConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): PublisherConfig {
  const config = envSchema.parse(env);
  return { ...config, DATA_DIR: resolveFromAncestors(config.DATA_DIR) };
}

/** Commit of the running code, for `runs.git_commit`. Prefers `GIT_COMMIT`, then the checkout's HEAD. */
export function gitCommit(config: PublisherConfig): string | null {
  if (config.GIT_COMMIT) return config.GIT_COMMIT;
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const gitDir = resolveFromAncestors(".git");
  try {
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head;
    const ref = head.slice(5);
    const refFile = path.join(gitDir, ref);
    if (fs.existsSync(refFile)) return fs.readFileSync(refFile, "utf8").trim();
    const packed = fs.readFileSync(path.join(gitDir, "packed-refs"), "utf8");
    return packed.split("\n").find((line) => line.endsWith(` ${ref}`))?.split(" ")[0] ?? null;
  } catch {
    return null;
  }
}
