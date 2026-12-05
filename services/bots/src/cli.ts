import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadDeployments, resolveFromAncestors, type Deployments } from "@whistle/shared";
import { openDb } from "@whistle/shared/db";
import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { BotsStore } from "./bots-store.js";
import { BotsRuntime } from "./runtime.js";

const USAGE = `Usage:
  bots serve                 run every bot and the guided-run actions (container entrypoint)
  bots start --run <runId>   run the honest, courtside and maker bots for one run until it ends`;

const RECHECK_MS = 30_000;
const RUN_END_POLL_MS = 5_000;

function manifestText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function tryLoad(path: string | undefined): Deployments | null {
  try {
    return loadDeployments(path);
  } catch {
    return null;
  }
}

function main(argv: string[]): void {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: { run: { type: "string" } } });
  if (command !== "serve" && !(command === "start" && values.run)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);
  const db = openDb(resolveFromAncestors(config.DATABASE_PATH));
  const manifestPath = resolveFromAncestors(config.DEPLOYMENTS_PATH ?? "deployments/testnet.json");
  const runId = command === "start" ? values.run : undefined;
  let manifest = manifestText(manifestPath);
  let runtime: BotsRuntime | null = null;

  const boot = (): void => {
    const deployments = tryLoad(config.DEPLOYMENTS_PATH);
    if (!deployments) {
      log.warn({ path: manifestPath }, "deployments manifest not readable, bots are idle");
      return;
    }
    runtime = new BotsRuntime({ config, deployments, db, log, ...(runId ? { runId } : {}) });
    if (!runtime.start()) runtime = null;
  };
  boot();

  const recheck = setInterval(() => {
    const next = manifestText(manifestPath);
    if (next === manifest) return;
    manifest = next;
    log.info("deployments manifest changed, restarting bots");
    runtime?.stop();
    boot();
  }, RECHECK_MS);

  const stop = (reason: string): void => {
    log.info({ reason }, "bots stopping");
    clearInterval(recheck);
    runtime?.stop();
    db.close();
    process.exit(0);
  };
  if (runId) {
    const store = new BotsStore(db);
    setInterval(() => {
      if (store.runEnded(runId)) stop(`run ${runId} ended`);
    }, RUN_END_POLL_MS);
  }
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
}

main(process.argv.slice(2));
