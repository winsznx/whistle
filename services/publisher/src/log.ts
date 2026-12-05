import { pino, type Logger } from "pino";

export type { Logger };

/** JSON logs to stdout. Key material is redacted by path even though it is never passed to the logger. */
export function createLogger(level = process.env.LOG_LEVEL ?? "info"): Logger {
  return pino({
    level,
    base: { service: "publisher" },
    redact: { paths: ["*.privateKey", "*.PUBLISHER_PRIVATE_KEY", "*.DEPLOYER_PRIVATE_KEY", "*.token"], censor: "[redacted]" },
  });
}

export const silentLogger: Logger = pino({ level: "silent" });
