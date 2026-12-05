import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { DeploymentsError } from "@whistle/shared";
import { loadConfig } from "./config.js";
import { REPLAY_MATCH_ID_RANGE } from "./engine/replay-runner.js";
import { createLogger } from "./log.js";
import { findReplayMatch, loadReplaySet } from "./replay/replay-set.js";
import type { ReplayMode } from "./replay/timeline.js";
import { Runtime } from "./runtime.js";

const USAGE = `Usage: pnpm publisher <command> [options]

Commands:
  serve                                   internal HTTP, truth WS, scheduler, guided runs (container entrypoint)
  replay --match <statsbombId> [--mode full|windows] [--feed-lag <seconds>]
  schedule                                loop the replay set in windows mode within DAILY_LREACT_BUDGET
  list-match --match <statsbombId> [--kickoff-in <seconds>]   list one replay-set match on the feed
  replay-set                              print the committed replay set

Run only one process per publisher key: two publishers would fight over nonces.`;

const DEPLOYMENTS_RETRY_MS = 30_000;

/** The container starts before contracts exist; idle until the manifest names them instead of crash-looping. */
async function waitForDeployments<T>(create: () => T, log: { warn: (obj: object, msg: string) => void }): Promise<T> {
  for (;;) {
    try {
      return create();
    } catch (err) {
      if (!(err instanceof DeploymentsError)) throw err;
      log.warn({ reason: err.message, retryMs: DEPLOYMENTS_RETRY_MS }, "waiting for deployments");
      await sleep(DEPLOYMENTS_RETRY_MS);
    }
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      match: { type: "string" },
      mode: { type: "string", default: "windows" },
      "feed-lag": { type: "string" },
      "kickoff-in": { type: "string", default: "600" },
    },
    allowPositionals: false,
  });
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);

  if (command === "replay-set") {
    const set = loadReplaySet(config.DATA_DIR);
    for (const m of set.matches) {
      console.log(`${m.statsbombId}  ${m.date}  ${m.home} ${m.homeGoals}-${m.awayGoals} ${m.away}  (${m.why})`);
    }
    return;
  }

  const statsbombId = (): number => {
    const id = Number(values.match);
    if (!Number.isInteger(id)) throw new Error("--match <statsbombId> is required");
    return id;
  };

  switch (command) {
    case "serve": {
      const runtime = await waitForDeployments(() => new Runtime(config, log), log);
      const stop = (): void => {
        log.info("shutting down");
        runtime.shutdown().finally(() => process.exit(0));
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      await runtime.serve();
      return;
    }
    case "replay": {
      const mode = values.mode as ReplayMode;
      if (mode !== "full" && mode !== "windows") throw new Error("--mode must be full or windows");
      const feedLagMs = values["feed-lag"] === undefined ? config.FEED_LAG_MS : Math.round(Number(values["feed-lag"]) * 1000);
      if (!Number.isFinite(feedLagMs) || feedLagMs < 0) throw new Error("--feed-lag must be a non-negative number of seconds");
      const runtime = new Runtime(config, log);
      const match = findReplayMatch(runtime.replaySet, statsbombId());
      await runtime.startTruth();
      await runtime.init();
      const result = await runtime.replay(match, mode, feedLagMs);
      log.info(result, "replay complete");
      await runtime.shutdown();
      return;
    }
    case "schedule": {
      const runtime = new Runtime(config, log);
      await runtime.startTruth();
      await runtime.init();
      await runtime.makeScheduler().start();
      process.once("SIGINT", () => runtime.shutdown().finally(() => process.exit(0)));
      return;
    }
    case "list-match": {
      const runtime = new Runtime(config, log);
      const match = findReplayMatch(runtime.replaySet, statsbombId());
      await runtime.init();
      runtime.publisher.stopTicking();
      const matchId = runtime.publisher.allocateMatchId(...REPLAY_MATCH_ID_RANGE);
      const outcome = await runtime.publisher.listMatch({
        matchId,
        runId: "manual",
        isGuided: false,
        home: match.home,
        away: match.away,
        kickoffMs: Date.now() + Number(values["kickoff-in"]) * 1000,
        sourceRef: `statsbomb:${match.statsbombId}`,
        closingOdds: match.closingOdds,
        statsbombId: match.statsbombId,
        source: "statsbomb",
        label: null,
        feedLagMs: null,
        mode: "windows",
      });
      log.info({ matchId, tx: outcome.hash, block: Number(outcome.blockNumber) }, "match listed");
      await runtime.shutdown();
      return;
    }
    default:
      console.log(USAGE);
      process.exitCode = command ? 1 : 0;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
