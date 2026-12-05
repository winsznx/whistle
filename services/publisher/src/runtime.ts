import { join } from "node:path";
import {
  CHAIN,
  CHAINS,
  errorText,
  loadDeployments,
  requireAddress,
  type Deployments,
  type MarketChainDeployment,
  type PublisherStatus,
} from "@whistle/shared";
import { systemContractAbi } from "@whistle/shared/abi";
import { endRun, openDb, setMatchStatus, type Db, type MatchRow } from "@whistle/shared/db";
import type { Address, Hex, PublicClient } from "viem";
import { ViemChainReader, type ChainReader, type HouseTarget } from "./chain/feed.js";
import { NonceManager } from "./chain/nonce-manager.js";
import { makeChain, makePublicClient, ViemChainIo } from "./chain/viem-io.js";
import { gitCommit, type PublisherConfig } from "./config.js";
import { Publisher } from "./engine/publisher.js";
import { estimateTxCount, ReplayRunner, type ReplayResult, type RunParams, type TruthSink } from "./engine/replay-runner.js";
import { GuidedConductor } from "./guided/conductor.js";
import { LiveAdapter } from "./live/adapter.js";
import type { Logger } from "./log.js";
import { loadReplaySet, type ReplayMatch, type ReplaySet } from "./replay/replay-set.js";
import { buildTimeline, DEFAULT_TIMELINE_OPTIONS, type ReplayMode } from "./replay/timeline.js";
import { BudgetTracker, lreactToWei } from "./scheduler/budget.js";
import { ReplayScheduler } from "./scheduler/scheduler.js";
import { InternalHttpServer } from "./server/internal-http.js";
import { LoggingTruthSink, TruthServer } from "./server/truth-ws.js";
import { mapEvents, type MappedMatch } from "./statsbomb/mapper.js";
import { StatsBombSource } from "./statsbomb/source.js";

export interface ChainClients {
  unichain: PublicClient;
  base: PublicClient;
  lasna: PublicClient;
}

export function makeClients(config: PublisherConfig): ChainClients {
  return {
    unichain: makePublicClient(makeChain(CHAIN.unichainSepolia, CHAINS[CHAIN.unichainSepolia].name, config.UNICHAIN_SEPOLIA_RPC, "ETH")),
    base: makePublicClient(makeChain(CHAIN.baseSepolia, CHAINS[CHAIN.baseSepolia].name, config.BASE_SEPOLIA_RPC, "ETH")),
    lasna: makePublicClient(makeChain(CHAIN.lasna, CHAINS[CHAIN.lasna].name, config.LASNA_RPC, "lREACT")),
  };
}

function optionalAddress(value: string | undefined): Address | null {
  return value && /^0x[0-9a-fA-F]{40}$/.test(value) ? (value as Address) : null;
}

function houseTargets(chainId: number, client: PublicClient, chain: MarketChainDeployment): HouseTarget[] {
  return [
    { chainId, label: "Whistle book", client, vault: optionalAddress(chain.vault), book: optionalAddress(chain.book) },
    { chainId, label: "Control book", client, vault: optionalAddress(chain.controlVault), book: optionalAddress(chain.controlBook) },
  ];
}

/** Everything the publisher process runs, wired from config. Chain access needs the feed deployed and the key set. */
export class Runtime {
  readonly db: Db;
  readonly deployments: Deployments;
  readonly clients: ChainClients;
  readonly reader: ChainReader;
  readonly nonceManager: NonceManager;
  readonly publisher: Publisher;
  readonly replaySet: ReplaySet;
  readonly params: RunParams;
  readonly source: StatsBombSource;
  truth: TruthSink;
  truthServer: TruthServer | null = null;
  conductor: GuidedConductor;
  scheduler: ReplayScheduler | null = null;
  live: LiveAdapter | null = null;
  internal: InternalHttpServer | null = null;
  private readonly replays = new Set<ReplayRunner>();

  constructor(
    readonly config: PublisherConfig,
    readonly log: Logger,
  ) {
    if (!config.PUBLISHER_PRIVATE_KEY) throw new Error("PUBLISHER_PRIVATE_KEY is not set");
    this.deployments = loadDeployments(config.DEPLOYMENTS_PATH);
    const feed = requireAddress(this.deployments.chains["1301"].feed, "deployments chains.1301.feed");
    this.db = openDb(config.DATABASE_PATH);
    this.clients = makeClients(config);
    const relays = new Map<number, { client: PublicClient; relay: Address }>();
    const baseRelay = optionalAddress(this.deployments.chains["84532"].relay);
    const uniRelay = optionalAddress(this.deployments.chains["1301"].relay);
    if (baseRelay) relays.set(CHAIN.baseSepolia, { client: this.clients.base, relay: baseRelay });
    if (uniRelay) relays.set(CHAIN.unichainSepolia, { client: this.clients.unichain, relay: uniRelay });
    const houses = [
      ...houseTargets(CHAIN.baseSepolia, this.clients.base, this.deployments.chains["84532"]),
      ...houseTargets(CHAIN.unichainSepolia, this.clients.unichain, this.deployments.chains["1301"]),
    ];
    this.reader = new ViemChainReader(this.clients.unichain, feed, relays, houses);
    const io = new ViemChainIo(this.clients.unichain, CHAIN.unichainSepolia, config.PUBLISHER_PRIVATE_KEY as Hex);
    this.nonceManager = new NonceManager(
      io,
      undefined,
      undefined,
      log.child({ component: "nonce" }),
      (label, nonce, hashes) => log.error({ alert: "publisher_tx_stuck", label, nonce, hashes }, "ALERT publisher transaction stuck after 3 replacements"),
      (resolution, label, nonce) => {
        log.warn({ resolution, label, nonce }, "stuck nonce resolved; reconciling match state from the feed");
        this.publisher
          .reconcileFromChain()
          .catch((err: unknown) => log.error({ err: errorText(err) }, "could not reconcile match state from the feed"));
      },
    );
    this.publisher = new Publisher({
      submitter: this.nonceManager,
      feed,
      db: this.db,
      reader: this.reader,
      log: log.child({ component: "publisher" }),
      tickIntervalMs: config.TICK_INTERVAL_MS,
    });
    this.replaySet = loadReplaySet(config.DATA_DIR);
    this.source = new StatsBombSource(join(config.DATA_DIR, "raw"));
    this.params = {
      feedLagMs: config.FEED_LAG_MS,
      tickIntervalMs: config.TICK_INTERVAL_MS,
      betDelayMs: config.BET_DELAY_MS,
      skewMs: config.SKEW_MS,
      reopenDelayMs: config.REOPEN_DELAY_MS,
      gitCommit: gitCommit(config),
    };
    this.truth = new LoggingTruthSink(log.child({ component: "truth" }));
    this.conductor = this.makeConductor();
  }

  private makeConductor(): GuidedConductor {
    return new GuidedConductor({
      publisher: this.publisher,
      truth: this.truth,
      db: this.db,
      reader: this.reader,
      replaySet: this.replaySet,
      params: this.params,
      log: this.log,
      timings: { feedLagMs: 1_500, reopenDelayMs: this.config.REOPEN_DELAY_MS },
      stakes: { guided: this.config.GUIDED_BET_STAKE, snipe: this.config.GUIDED_SNIPE_STAKE },
    });
  }

  async loadMapped(match: ReplayMatch): Promise<MappedMatch> {
    const mapped = mapEvents(await this.source.events(match.statsbombId), match.home, match.away);
    if (mapped.finalScore.home !== match.homeGoals || mapped.finalScore.away !== match.awayGoals) {
      throw new Error(`mapped score for ${match.statsbombId} does not match the replay set`);
    }
    return mapped;
  }

  /** Starts the truth WebSocket when a token is configured; otherwise truth messages are only logged. */
  async startTruth(): Promise<void> {
    if (!this.config.TRUTH_WS_TOKEN) {
      this.log.warn("TRUTH_WS_TOKEN not set: truth messages are logged, not served");
      return;
    }
    this.truthServer = new TruthServer(
      { host: this.config.PUBLISHER_BIND_HOST, port: this.config.TRUTH_WS_PORT, token: this.config.TRUTH_WS_TOKEN },
      this.log.child({ component: "truth" }),
    );
    await this.truthServer.start();
    this.truth = this.truthServer;
    this.conductor = this.makeConductor();
  }

  async init(): Promise<void> {
    await this.publisher.init();
    this.publisher.startTicking();
  }

  async replay(match: ReplayMatch, mode: ReplayMode, feedLagMs = this.config.FEED_LAG_MS): Promise<ReplayResult> {
    const runner = new ReplayRunner(
      { publisher: this.publisher, truth: this.truth, db: this.db, log: this.log },
      match,
      await this.loadMapped(match),
      mode,
      { ...this.params, feedLagMs },
    );
    this.replays.add(runner);
    try {
      return await runner.run();
    } finally {
      this.replays.delete(runner);
    }
  }

  /** Re-attaches to matches a previous process left live, from the feed's on-chain state (PRD 20). */
  async resume(): Promise<void> {
    const stale = this.conductor.failStale("publisher restarted during the guided run");
    if (stale.length > 0) this.log.warn({ stale }, "marked interrupted guided runs failed");
    const rows = this.db
      .prepare(
        `SELECT m.* FROM matches m JOIN runs r ON r.id = m.run_id
         WHERE r.ended_ms IS NULL AND (m.status IS NULL OR m.status NOT IN ('FINISHED', 'ABANDONED'))`,
      )
      .all() as MatchRow[];
    for (const row of rows) {
      try {
        await this.resumeMatch(row);
      } catch (err) {
        this.log.error({ err: errorText(err), matchId: row.id }, "could not resume match");
      }
    }
  }

  private async resumeMatch(row: MatchRow): Promise<void> {
    const chain = await this.reader.matchState(row.id);
    const runId = row.run_id ?? "";
    if (chain.status === "NONE" || chain.status === "FINISHED" || chain.status === "ABANDONED") {
      setMatchStatus(this.db, row.id, chain.status);
      endRun(this.db, runId, Date.now());
      return;
    }
    const replayMatch = this.replaySet.matches.find((m) => m.statsbombId === row.statsbomb_id);
    const closing: [number, number, number] = replayMatch?.closingOdds ?? [
      (row.pre_home ?? 25_000) / 10_000,
      (row.pre_draw ?? 34_000) / 10_000,
      (row.pre_away ?? 30_000) / 10_000,
    ];
    const plays = this.db.prepare("SELECT kind, team, source_ref FROM plays WHERE match_id = ? ORDER BY seq").all(row.id) as Array<{
      kind: string;
      team: number;
      source_ref: string | null;
    }>;
    this.publisher.adopt({
      matchId: row.id,
      runId,
      isGuided: row.is_guided === 1,
      home: row.home,
      away: row.away,
      rates: this.publisher.preMatchOdds(closing).rates,
      status: chain.status,
      seq: chain.seq,
      open: chain.open,
      homeGoals: chain.homeGoals,
      awayGoals: chain.awayGoals,
      minute: chain.minute,
      redCardsHome: plays.filter((p) => p.kind === "RED_CARD" && p.team === 1).length,
      redCardsAway: plays.filter((p) => p.kind === "RED_CARD" && p.team === 2).length,
      secondHalf: plays.some((p) => p.kind === "HALF_TIME" || p.kind === "SECOND_HALF"),
      minuteNow: null,
    });
    const resumable = !row.is_guided && replayMatch && (row.mode === "full" || row.mode === "windows");
    if (!resumable) {
      this.log.warn({ matchId: row.id }, "match cannot be resumed; abandoning so queued bets refund");
      await this.publisher.postPlay(row.id, {
        kind: "ABANDONED",
        team: 0,
        homeGoals: chain.homeGoals,
        awayGoals: chain.awayGoals,
        minute: chain.minute,
        open: false,
        sourceRef: `synthetic:abandoned:restart:${row.id}`,
        trueMs: null,
        intendedPostMs: Date.now(),
      });
      await this.publisher.whenDropped(row.id);
      endRun(this.db, runId, Date.now());
      return;
    }
    const runner = new ReplayRunner(
      { publisher: this.publisher, truth: this.truth, db: this.db, log: this.log },
      replayMatch,
      await this.loadMapped(replayMatch),
      row.mode as ReplayMode,
      { ...this.params, feedLagMs: row.feed_lag_ms ?? this.params.feedLagMs },
    );
    this.replays.add(runner);
    const last = plays.at(-1)?.source_ref ?? "";
    void runner
      .resume({ runId, matchId: row.id, lastSourceRef: last })
      .catch((err: unknown) => this.log.error({ err: errorText(err), matchId: row.id }, "resumed replay failed"))
      .finally(() => this.replays.delete(runner));
  }

  async readReactiveReserves(): Promise<bigint | null> {
    const rc = optionalAddress(this.deployments.chains["5318007"].reactive);
    if (!rc) return null;
    return this.clients.lasna.readContract({
      address: this.deployments.chains["5318007"].system,
      abi: systemContractAbi,
      functionName: "reserves",
      args: [rc],
    });
  }

  makeScheduler(): ReplayScheduler {
    const estimates = new Map<number, number>();
    this.scheduler = new ReplayScheduler({
      db: this.db,
      replaySet: this.replaySet,
      budget: new BudgetTracker(lreactToWei(this.config.DAILY_LREACT_BUDGET)),
      readReserves: () => this.readReactiveReserves(),
      runReplay: (match) => this.replay(match, "windows"),
      estimateTxs: (match) => estimates.get(match.statsbombId) ?? 3_000,
      enabled: this.config.REPLAY_SCHEDULE_ENABLED,
      gapMs: this.config.SCHEDULE_GAP_MS,
      log: this.log,
    });
    void Promise.all(
      this.replaySet.matches.map(async (match) => {
        const timeline = buildTimeline(await this.loadMapped(match), { ...DEFAULT_TIMELINE_OPTIONS, mode: "windows" });
        estimates.set(match.statsbombId, estimateTxCount(timeline, this.config.TICK_INTERVAL_MS));
      }),
    ).catch((err: unknown) => this.log.warn({ err: errorText(err) }, "could not precompute replay estimates"));
    return this.scheduler;
  }

  status(): PublisherStatus {
    const tx = this.nonceManager.snapshot();
    const guidedId = this.conductor.current;
    return {
      ok: !tx.halted,
      publisher: this.nonceManager.address,
      nowMs: Date.now(),
      liveMatches: this.publisher.liveMatches().map((m) => ({
        matchId: m.matchId,
        runId: m.runId,
        status: m.status,
        seq: m.seq,
        open: m.open,
        homeGoals: m.homeGoals,
        awayGoals: m.awayGoals,
        minute: m.minuteNow ? Math.max(m.minute, m.minuteNow()) : m.minute,
        isGuided: m.isGuided,
      })),
      guided: guidedId ? this.conductor.view(guidedId) : null,
      scheduler: this.scheduler?.status() ?? {
        enabled: false,
        nextStartMs: null,
        nextStatsbombId: null,
        spentTodayWei: null,
        budgetWei: lreactToWei(this.config.DAILY_LREACT_BUDGET).toString(),
        paused: "scheduler not running in this process",
      },
      txQueue: tx,
      lastTickMs: this.publisher.lastTickMs,
    };
  }

  async serve(): Promise<void> {
    await this.startTruth();
    await this.init();
    await this.resume();
    this.internal = new InternalHttpServer(
      { host: this.config.PUBLISHER_BIND_HOST, port: this.config.INTERNAL_PORT, token: this.config.INTERNAL_TOKEN },
      { startGuided: () => this.conductor.start(), status: () => this.status() },
      this.log.child({ component: "internal" }),
    );
    await this.internal.start();
    await this.makeScheduler().start();
    if (this.config.LIVE_ADAPTER_ENABLED) {
      if (!this.config.FOOTBALL_DATA_API_KEY) throw new Error("LIVE_ADAPTER_ENABLED needs FOOTBALL_DATA_API_KEY");
      this.live = new LiveAdapter({
        publisher: this.publisher,
        truth: this.truth,
        db: this.db,
        client: {
          apiKey: this.config.FOOTBALL_DATA_API_KEY,
          competitions: this.config.LIVE_COMPETITIONS.split(",").map((c) => c.trim()).filter(Boolean),
        },
        params: this.params,
        maxMatches: this.config.LIVE_MAX_MATCHES,
        log: this.log,
      });
      this.live.start();
    }
    this.log.info({ publisher: this.nonceManager.address }, "publisher serving");
  }

  async shutdown(): Promise<void> {
    this.scheduler?.stop();
    this.live?.stop();
    this.publisher.stopTicking();
    await this.internal?.stop();
    await this.truthServer?.stop();
    this.db.close();
  }
}
