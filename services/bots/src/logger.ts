import { pino, type Logger } from "pino";

export function createLogger(level: string): Logger {
  return pino({
    name: "bots",
    level,
    redact: { paths: ["*.privateKey", "*.mnemonic", "*.BOTS_MNEMONIC", "*.DEMO_PRIVATE_KEY", "*.token"], censor: "[redacted]" },
  });
}
