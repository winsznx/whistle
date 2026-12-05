import { readFileSync } from "node:fs";
import type { Logger } from "pino";
import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { CHAIN, botTagFor, errorText, loadDeployments, resolveFromAncestors, type Deployments } from "@whistle/shared";
import { openDb } from "@whistle/shared/db";
import { BlockTimeResolver } from "./block-time.js";
import { loadConfig, type RecorderConfig } from "./config.js";
import { deployBlockFor, watchedContracts, type WatchedContract } from "./contracts.js";
import { EventRecorder } from "./event-recorder.js";
import { HealthSampler } from "./health.js";
import { HttpChainRpc } from "./json-rpc.js";
import { createLogger } from "./logger.js";
import { HOP_CHAIN, MissTracker, type DestinationHop } from "./misses.js";
import { LogPoller } from "./poller.js";
import { RecorderStore } from "./store.js";

const MISS_CHECK_MS = 5_000;
const CURSOR_SAVE_MS = 2_000;
const DEPLOYMENTS_RECHECK_MS = 30_000;
const RESTORE_WINDOW_MS = 10 * 60_000;
const LIVE_HEAD_LAG_BLOCKS = 2;

interface ChainSetup {
  chainId: number;
  rpcUrl: string;
  intervalMs: number;
  reorgDepth: number;
  hasMsTimestamps: boolean;
  /** Largest eth_getLogs block range the public RPC accepts; Base Sepolia answers HTTP 413 above about 250 blocks. */
  maxRange: number;
}

function chainSetups(config: RecorderConfig): ChainSetup[] {
  return [
    {
      chainId: CHAIN.baseSepolia,
      rpcUrl: config.BASE_SEPOLIA_RPC,
      intervalMs: config.RECORDER_BASE_POLL_MS,
      reorgDepth: 20,
      hasMsTimestamps: true,
      maxRange: Math.min(config.RECORDER_MAX_RANGE, 200),
    },
    {
      chainId: CHAIN.unichainSepolia,
      rpcUrl: config.UNICHAIN_SEPOLIA_RPC,
      intervalMs: config.RECORDER_OTHER_POLL_MS,
      reorgDepth: 5,
      hasMsTimestamps: false,
      maxRange: config.RECORDER_MAX_RANGE,
    },
    {
      chainId: CHAIN.lasna,
      rpcUrl: config.LASNA_RPC,
      intervalMs: config.RECORDER_OTHER_POLL_MS,
      reorgDepth: 5,
      hasMsTimestamps: false,
      maxRange: config.RECORDER_MAX_RANGE,
    },
  ];
}

function expectedHops(contracts: readonly WatchedContract[]): DestinationHop[] {
  const has = (chainId: number, role: WatchedContract["role"]): boolean =>
    contracts.some((c) => c.chainId === chainId && c.role === role);
  const hops: DestinationHop[] = [];
  if (has(CHAIN.lasna, "reactive")) hops.push("reactive");
  if (has(CHAIN.baseSepolia, "relay")) hops.push("relay_base");
  if (has(CHAIN.unichainSepolia, "relay")) hops.push("relay_unichain");
  return hops;
}

function proxiesOf(deployments: Deployments): Map<number, Address> {
  return new Map<number, Address>([
    [CHAIN.baseSepolia, deployments.chains["84532"].callbackProxy],
    [CHAIN.unichainSepolia, deployments.chains["1301"].callbackProxy],
  ]);
}

/** One running recorder for one deployments manifest. */
class RecorderRuntime {
  private readonly pollers = new Map<number, LogPoller>();
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly config: RecorderConfig,
    private readonly store: RecorderStore,
    private readonly deployments: Deployments,
    private readonly log: Logger,
  ) {}

  start(): void {
    const contracts = watchedContracts(this.deployments);
    if (contracts.length === 0) {
      this.log.info("deployments manifest has no contract addresses yet, recorder is idle");
      return;
    }
    const setups = chainSetups(this.config);
    const clients = new Map<number, PublicClient>();
    const clocks = new Map<number, BlockTimeResolver>();
    const rpcs = new Map<number, HttpChainRpc>();
    for (const s of setups) {
      const rpc = new HttpChainRpc(s.chainId, s.rpcUrl);
      rpcs.set(s.chainId, rpc);
      clocks.set(s.chainId, new BlockTimeResolver(rpc, s.hasMsTimestamps, this.log));
      clients.set(s.chainId, createPublicClient({ transport: http(s.rpcUrl, { timeout: 8_000 }) }));
    }

    const scannedHeadMs = new Map<number, number>();
    const misses = new MissTracker({
      store: this.store,
      expectedHops: expectedHops(contracts),
      missAfterMs: this.config.RECORDER_MISS_AFTER_MS,
      scannedHeadMs: (hop) => scannedHeadMs.get(HOP_CHAIN[hop]) ?? null,
      log: this.log,
    });
    misses.restore(Date.now() - RESTORE_WINDOW_MS);
    const recorder = new EventRecorder(
      this.store,
      clocks,
      contracts,
      (address) => botTagFor(address, process.env),
      misses,
      this.log,
    );

    for (const s of setups) {
      const addresses = contracts.filter((c) => c.chainId === s.chainId).map((c) => c.address);
      const rpc = rpcs.get(s.chainId);
      if (addresses.length === 0 || !rpc) {
        this.log.info({ chainId: s.chainId }, "no contracts to watch on this chain");
        continue;
      }
      let lastSave = 0;
      const poller = new LogPoller({
        rpc,
        addresses,
        intervalMs: s.intervalMs,
        reorgDepth: s.reorgDepth,
        maxRange: s.maxRange,
        headLagBlocks: LIVE_HEAD_LAG_BLOCKS,
        deployBlock: deployBlockFor(this.deployments, s.chainId),
        savedCursor: this.store.loadCursor(s.chainId),
        onLogs: (logs, seenMs) => recorder.handleLogs(s.chainId, logs, seenMs),
        onCursor: (block, atMs) => {
          if (atMs - lastSave < CURSOR_SAVE_MS) return;
          lastSave = atMs;
          this.store.saveCursor(s.chainId, block, atMs);
        },
        log: this.log,
      });
      this.pollers.set(s.chainId, poller);
      poller.start();
      this.log.info({ chainId: s.chainId, contracts: addresses.length, intervalMs: s.intervalMs }, "polling logs");
    }

    const refreshScannedHeads = async (): Promise<void> => {
      for (const [chainId, poller] of this.pollers) {
        const clock = clocks.get(chainId);
        if (poller.scannedToBlock === null || !clock) continue;
        scannedHeadMs.set(chainId, await clock.headerMs(poller.scannedToBlock));
      }
    };
    this.timers.push(
      setInterval(() => {
        refreshScannedHeads()
          .then(() => misses.check(Date.now()))
          .catch((err: unknown) => this.log.error({ err: errorText(err) }, "miss check failed"));
      }, MISS_CHECK_MS),
    );
    const sampler = new HealthSampler({
      clients,
      contracts,
      proxies: proxiesOf(this.deployments),
      store: this.store,
      log: this.log,
    });
    const sample = (): void => {
      sampler.sampleOnce().catch((err: unknown) => this.log.warn({ err: errorText(err) }, "health sampler failed"));
    };
    sample();
    this.timers.push(setInterval(sample, this.config.RECORDER_HEALTH_MS));
  }

  stop(): void {
    for (const p of this.pollers.values()) p.stop();
    this.pollers.clear();
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
  }
}

function readManifest(path: string | undefined): string {
  try {
    return readFileSync(resolveFromAncestors(path ?? "deployments/testnet.json"), "utf8");
  } catch {
    return "";
  }
}

function main(): void {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);
  const store = new RecorderStore(openDb(resolveFromAncestors(config.DATABASE_PATH)));
  let manifest = readManifest(config.DEPLOYMENTS_PATH);
  let runtime = new RecorderRuntime(config, store, loadDeployments(config.DEPLOYMENTS_PATH), log);
  runtime.start();

  const recheck = setInterval(() => {
    const next = readManifest(config.DEPLOYMENTS_PATH);
    if (next === manifest || next === "") return;
    manifest = next;
    log.info("deployments manifest changed, restarting pollers");
    runtime.stop();
    runtime = new RecorderRuntime(config, store, loadDeployments(config.DEPLOYMENTS_PATH), log);
    runtime.start();
  }, DEPLOYMENTS_RECHECK_MS);

  const shutdown = (signal: string): void => {
    log.info({ signal }, "recorder stopping");
    clearInterval(recheck);
    runtime.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main();
