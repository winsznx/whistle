import { z } from "zod";

const envSchema = z.object({
  DATABASE_PATH: z.string().default("/data/whistle.sqlite"),
  DEPLOYMENTS_PATH: z.string().optional(),
  UNICHAIN_SEPOLIA_RPC: z.string().url().default("https://sepolia.unichain.org"),
  BASE_SEPOLIA_RPC: z.string().url().default("https://sepolia.base.org"),
  LASNA_RPC: z.string().url().default("https://lasna-rpc.rnk.dev/"),
  RECORDER_BASE_POLL_MS: z.coerce.number().int().positive().default(250),
  RECORDER_OTHER_POLL_MS: z.coerce.number().int().positive().default(500),
  RECORDER_HEALTH_MS: z.coerce.number().int().positive().default(10_000),
  RECORDER_MISS_AFTER_MS: z.coerce.number().int().positive().default(30_000),
  RECORDER_MAX_RANGE: z.coerce.number().int().positive().default(500),
  LOG_LEVEL: z.string().default("info"),
});

export type RecorderConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RecorderConfig {
  return envSchema.parse(env);
}
