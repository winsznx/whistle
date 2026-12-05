import { z } from "zod";

const flag = z
  .enum(["true", "false", "1", "0"])
  .default("true")
  .transform((v) => v === "true" || v === "1");

const envSchema = z.object({
  DATABASE_PATH: z.string().default("/data/whistle.sqlite"),
  DEPLOYMENTS_PATH: z.string().optional(),
  BASE_SEPOLIA_RPC: z.string().url().default("https://sepolia.base.org"),
  UNICHAIN_SEPOLIA_RPC: z.string().url().default("https://sepolia.unichain.org"),
  BOTS_MNEMONIC: z.string().default(""),
  DEMO_PRIVATE_KEY: z.string().default(""),
  TRUTH_WS_URL: z.string().default("ws://whistle-publisher:8787/truth"),
  TRUTH_WS_TOKEN: z.string().default(""),
  HONEST_ENABLED: flag,
  COURTSIDE_ENABLED: flag,
  MAKER_ENABLED: flag,
  REFUNDER_ENABLED: flag,
  HONEST_MEAN_INTERVAL_MS: z.coerce.number().int().positive().default(20_000),
  COURTSIDE_DELAY_MS: z.coerce.number().int().nonnegative().default(300),
  COURTSIDE_STAKE: z.coerce.bigint().default(2_000_000n),
  MAKER_SIZE: z.coerce.bigint().default(5_000_000n),
  MAKER_SPREAD_BPS: z.coerce.number().int().min(0).max(2_000).default(300),
  LOG_LEVEL: z.string().default("info"),
});

export type BotsConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BotsConfig {
  return envSchema.parse(env);
}
