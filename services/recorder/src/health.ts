import type { Logger } from "pino";
import type { Address, PublicClient } from "viem";
import { CHAIN, SYSTEM_CONTRACT } from "@whistle/shared";
import { callbackProxyAbi, systemContractAbi, whistleFeedAbi, whistleRelayAbi } from "@whistle/shared/abi";
import type { WatchedContract } from "./contracts.js";
import type { HealthRow, RecorderStore } from "./store.js";

export interface HealthSamplerOptions {
  clients: ReadonlyMap<number, PublicClient>;
  contracts: readonly WatchedContract[];
  proxies: ReadonlyMap<number, Address>;
  store: RecorderStore;
  log: Logger;
  now?: () => number;
}

function settled<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

/** Samples reactive contract and relay funding plus relay heartbeat age every interval (PRD 15.2). */
export class HealthSampler {
  constructor(private readonly opts: HealthSamplerOptions) {}

  async sampleOnce(): Promise<HealthRow[]> {
    const now = this.opts.now ?? Date.now;
    const rows: HealthRow[] = [];
    const tasks: Promise<HealthRow | null>[] = [];
    for (const c of this.opts.contracts) {
      if (c.role === "reactive") tasks.push(this.sampleReactive(c, now));
      if (c.role === "relay") tasks.push(this.sampleRelay(c, now));
      if (c.role === "feed") tasks.push(this.samplePublisher(c, now));
    }
    for (const result of await Promise.allSettled(tasks)) {
      const row = settled(result);
      if (row) rows.push(row);
      else if (result.status === "rejected") this.opts.log.warn({ err: String(result.reason) }, "health sample failed");
    }
    for (const row of rows) this.opts.store.insertHealth(row);
    return rows;
  }

  private client(chainId: number): PublicClient {
    const client = this.opts.clients.get(chainId);
    if (!client) throw new Error(`no client for chain ${chainId}`);
    return client;
  }

  private async sampleReactive(c: WatchedContract, now: () => number): Promise<HealthRow> {
    const client = this.client(c.chainId);
    const [debt, reserves, balance] = await Promise.allSettled([
      client.readContract({ address: SYSTEM_CONTRACT, abi: systemContractAbi, functionName: "debt", args: [c.address] }),
      client.readContract({ address: SYSTEM_CONTRACT, abi: systemContractAbi, functionName: "reserves", args: [c.address] }),
      client.getBalance({ address: c.address }),
    ]);
    return {
      atMs: now(),
      target: "reactive",
      chainId: CHAIN.lasna,
      debt: settled(debt)?.toString() ?? null,
      reserves: settled(reserves)?.toString() ?? null,
      balance: settled(balance)?.toString() ?? null,
      heartbeatAgeMs: null,
    };
  }

  private async sampleRelay(c: WatchedContract, now: () => number): Promise<HealthRow> {
    const client = this.client(c.chainId);
    const proxy = this.opts.proxies.get(c.chainId);
    const [debt, reserves, balance, lastTick, chainNow] = await Promise.allSettled([
      proxy
        ? client.readContract({ address: proxy, abi: callbackProxyAbi, functionName: "debt", args: [c.address] })
        : Promise.reject(new Error("no proxy")),
      proxy
        ? client.readContract({ address: proxy, abi: callbackProxyAbi, functionName: "reserves", args: [c.address] })
        : Promise.reject(new Error("no proxy")),
      client.getBalance({ address: c.address }),
      client.readContract({ address: c.address, abi: whistleRelayAbi, functionName: "lastAnyTickLocalMs" }),
      client.readContract({ address: c.address, abi: whistleRelayAbi, functionName: "nowMs" }),
    ]);
    const last = settled(lastTick);
    const nowOnChain = settled(chainNow);
    const age = last !== null && last > 0n && nowOnChain !== null ? Number(nowOnChain - last) : null;
    return {
      atMs: now(),
      target: "relay",
      chainId: c.chainId,
      debt: settled(debt)?.toString() ?? null,
      reserves: settled(reserves)?.toString() ?? null,
      balance: settled(balance)?.toString() ?? null,
      heartbeatAgeMs: age,
    };
  }

  private async samplePublisher(c: WatchedContract, now: () => number): Promise<HealthRow> {
    const client = this.client(c.chainId);
    const publisher = await client.readContract({ address: c.address, abi: whistleFeedAbi, functionName: "publisher" });
    const balance = await client.getBalance({ address: publisher });
    return {
      atMs: now(),
      target: "publisher",
      chainId: c.chainId,
      debt: null,
      reserves: null,
      balance: balance.toString(),
      heartbeatAgeMs: null,
    };
  }
}
