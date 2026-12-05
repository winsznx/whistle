import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  DATABASE_PATH: z.string().default("/data/whistle.sqlite"),
  DEPLOYMENTS_PATH: z.string().optional(),
  API_PORT: z.coerce.number().int().positive().default(8080),
  API_HOST: z.string().default("0.0.0.0"),
  WEB_ORIGIN: z.string().default(""),
  PUBLISHER_INTERNAL_URL: z.string().url().default("http://whistle-publisher:8788"),
  INTERNAL_TOKEN: z.string().default(""),
  BASE_SEPOLIA_RPC: z.string().url().default("https://sepolia.base.org"),
  UNICHAIN_SEPOLIA_RPC: z.string().url().default("https://sepolia.unichain.org"),
  GIT_COMMIT: z.string().optional(),
  OUTAGES_PATH: z.string().default("docs/evidence/outages.json"),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(60),
  MAX_STREAMS_PER_IP: z.coerce.number().int().positive().default(5),
  MAX_STREAMS_TOTAL: z.coerce.number().int().positive().default(200),
  STREAM_CONNECTS_PER_MIN: z.coerce.number().int().positive().default(20),
  GUIDED_COOLDOWN_MS: z.coerce.number().int().nonnegative().default(90_000),
  GUIDED_PER_IP_MS: z.coerce.number().int().nonnegative().default(180_000),
  LOG_LEVEL: z.string().default("info"),
});

export type ApiConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return envSchema.parse(env);
}

/** `WEB_ORIGIN` is a comma list; localhost:3000 is added outside production. */
export function allowedOrigins(config: Pick<ApiConfig, "WEB_ORIGIN" | "NODE_ENV">): string[] {
  const list = config.WEB_ORIGIN.split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
  if (config.NODE_ENV !== "production") list.push("http://localhost:3000", "http://127.0.0.1:3000");
  return [...new Set(list)];
}
