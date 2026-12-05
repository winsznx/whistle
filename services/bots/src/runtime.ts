import type { Logger } from "pino";
import { isAddress, isHex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { botAccounts, CHAIN, errorText, type Deployments, type MarketChainId, type TruthMessage } from "@whistle/shared";
import type { Db } from "@whistle/shared/db";
import { BotsStore } from "./bots-store.js";
import { ChainClient } from "./chain-client.js";
import type { BotsConfig } from "./config.js";
import { Courtside } from "./courtside.js";
import { GuidedActor } from "./guided.js";
import { HonestBettor } from "./honest.js";
import { Maker } from "./maker.js";
import { Refunder } from "./refunder.js";
import type { ChainMarkets, MarketOps } from "./market-ops.js";
import { TruthClient } from "./truth-client.js";

const RECONCILE_MS = 10_000;
const BALANCE_REFRESH_MS = 30_000;

function addr(value: string | undefined): Address | null {
  return value && isAddress(value) ? value : null;
}

/** Market addresses per chain from the deployments manifest; a chain without a relay is skipped. */
export function chainMarkets(deployments: Deployments): Map<MarketChainId, ChainMarkets> {
  const out = new Map<MarketChainId, ChainMarkets>();
  for (const [chainId, key] of [
    [CHAIN.baseSepolia, "84532"],
    [CHAIN.unichainSepolia, "1301"],
  ] as const) {
    const d = deployments.chains[key];
    const relay = addr(d.relay);
    const usdc = addr(d.usdc);
    if (!relay || !usdc) continue;
    out.set(chainId, { relay, usdc, book: addr(d.book), controlBook: addr(d.controlBook), exchange: addr(d.exchange) });
  }
  return out;
}

export interface RuntimeOptions {
  config: BotsConfig;
  deployments: Deployments;
  db: Db;
  log: Logger;
  /** CLI `start --run <id>`: only react to truth events of this run and tag snipes with it; no guided runs. */
  runId?: string;
}

/** Wires the honest, courtside and maker bots plus the guided-run actions to the chains and the truth channel. */
export class BotsRuntime {
  private readonly timers: NodeJS.Timeout[] = [];
  private honest: HonestBettor | null = null;
  private maker: Maker | null = null;
  private courtside: Courtside | null = null;
  private refunder: Refunder | null = null;
  private guided: GuidedActor | null = null;
  private truth: TruthClient | null = null;
  readonly store: BotsStore;

  constructor(private readonly opts: RuntimeOptions) {
    this.store = new BotsStore(opts.db);
  }

  /** Returns false (and logs why) when there is nothing to run yet. */
  start(): boolean {
    const { config, log } = this.opts;
    const markets = chainMarkets(this.opts.deployments);
    if (markets.size === 0) {
      log.info("deployments manifest has no relay addresses yet, bots are idle");
      return false;
    }
    if (!config.BOTS_MNEMONIC.trim()) {
      log.warn("BOTS_MNEMONIC is empty, bots are idle");
      return false;
    }
    const accounts = botAccounts(config.BOTS_MNEMONIC);
    const ops = new Map<MarketChainId, MarketOps>();
    for (const [chainId, m] of markets) {
      const rpc = chainId === CHAIN.baseSepolia ? config.BASE_SEPOLIA_RPC : config.UNICHAIN_SEPOLIA_RPC;
      ops.set(chainId, new ChainClient(chainId, rpc, m, log));
    }
    log.info(
      { honest: accounts.honest.address, courtside: accounts.courtside.address, maker: accounts.maker.address, chains: [...ops.keys()] },
      "bot wallets",
    );
    if (config.HONEST_ENABLED) {
      this.honest = new HonestBettor({ ops, account: accounts.honest, store: this.store, log, meanIntervalMs: config.HONEST_MEAN_INTERVAL_MS });
      this.honest.start();
    }
    if (config.MAKER_ENABLED) {
      this.maker = new Maker({ ops, account: accounts.maker, store: this.store, log, size: config.MAKER_SIZE, spreadBps: config.MAKER_SPREAD_BPS });
      this.maker.start();
    }
    if (config.COURTSIDE_ENABLED) {
      const courtside = new Courtside({
        ops,
        account: accounts.courtside,
        store: this.store,
        log,
        delayMs: config.COURTSIDE_DELAY_MS,
        stake: config.COURTSIDE_STAKE,
        ...(this.opts.runId ? { runId: this.opts.runId } : {}),
      });
      this.courtside = courtside;
      courtside.prepare().catch((err: unknown) => log.warn({ err: errorText(err) }, "courtside approvals failed"));
      const refresh = (): void => {
        courtside.refreshBalances().catch((err: unknown) => log.warn({ err: errorText(err) }, "courtside balance refresh failed"));
      };
      refresh();
      this.timers.push(setInterval(refresh, BALANCE_REFRESH_MS));
    }
    if (config.REFUNDER_ENABLED) {
      this.refunder = new Refunder({ ops, account: accounts.honest, store: this.store, log });
      this.refunder.start();
    }
    const demoKey = config.DEMO_PRIVATE_KEY.trim();
    if (!this.opts.runId && isHex(demoKey) && demoKey.length === 66) {
      const demo = privateKeyToAccount(demoKey);
      log.info({ demo: demo.address }, "guided-run wallet");
      this.guided = new GuidedActor({ ops, demo, maker: accounts.maker, store: this.store, log });
    } else if (!this.opts.runId) {
      log.warn("DEMO_PRIVATE_KEY is empty or malformed, guided-run actions are off");
    }
    if (config.TRUTH_WS_TOKEN) {
      this.truth = new TruthClient(config.TRUTH_WS_URL, config.TRUTH_WS_TOKEN, (m) => this.handleTruth(m), log);
      this.truth.start();
    } else {
      log.warn("TRUTH_WS_TOKEN is empty, courtside bot and guided actions cannot hear real events");
    }
    this.timers.push(
      setInterval(() => {
        try {
          this.store.reconcileSnipes();
        } catch (err) {
          log.warn({ err: errorText(err) }, "snipe reconcile failed");
        }
      }, RECONCILE_MS),
    );
    return true;
  }

  handleTruth(message: TruthMessage): void {
    const { log } = this.opts;
    const fail = (what: string) => (err: unknown) => log.error({ err: errorText(err), what }, "truth handler failed");
    switch (message.type) {
      case "truth":
        if (this.opts.runId && message.runId !== this.opts.runId) return;
        this.courtside?.onTruth(message).catch(fail("courtside"));
        return;
      case "guided_start":
        this.courtside?.onGuidedStart(message);
        this.guided?.onStart(message).catch(fail("guided_start"));
        return;
      case "guided_full_time":
        this.courtside?.onGuidedEnd(message.guidedId);
        this.guided?.onFullTime(message).catch(fail("guided_full_time"));
        return;
      default:
        return;
    }
  }

  stop(): void {
    this.honest?.stop();
    this.maker?.stop();
    this.refunder?.stop();
    this.truth?.stop();
    for (const t of this.timers) clearInterval(t);
    this.timers.length = 0;
  }
}
