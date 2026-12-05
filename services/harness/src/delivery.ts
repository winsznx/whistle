import type { Logger } from "pino";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  http,
  pad,
  parseAbi,
  parseEventLogs,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import { SYSTEM_CONTRACT } from "@whistle/shared";
import { systemStubAbi } from "./stubs.js";

/** `IReactive.react` from reactive-lib-omni (src/interfaces/IReactive.sol). */
export const reactAbi = parseAbi([
  "struct LogRecord { uint256 chainId; address contractAddress; uint256 topic0; uint256 topic1; uint256 topic2; uint256 topic3; bytes data; uint256 blockNumber; uint256 opCode; uint256 blockHash; uint256 txHash; uint256 logIndex; }",
  "function react(LogRecord log_)",
]);

/** reactive-lib-omni `AbstractReactive.REACTIVE_IGNORE`: matches any topic value. */
export const REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn;
/** Reactive transactions are capped at 900,000 gas (PRD 18); the harness enforces the same cap. */
export const REACT_GAS_LIMIT = 900_000n;
/** Anvil mines instantly; viem's default 4 s block-number cache and receipt polling would hide new blocks. */
const POLL_MS = 50;

export interface Subscription {
  reactive: Address;
  chainId: bigint;
  origin: Address;
  topics: [bigint, bigint, bigint, bigint];
}

export interface CallbackDelivery {
  chainId: number;
  recipient: Address;
  gasLimit: bigint;
  tx: Hex | null;
  ok: boolean;
  error: string | null;
}

interface CallbackRequest {
  chainId: bigint;
  recipient: Address;
  gasLimit: bigint;
  payload: Hex;
}

export interface DeliveryRecord {
  originChainId: number;
  originTx: Hex;
  logIndex: number;
  reactive: Address;
  reactTx: Hex | null;
  reactOk: boolean;
  callbacks: CallbackDelivery[];
}

export interface DeliveryOptions {
  lasnaRpc: string;
  /** Chains whose logs are delivered to subscribers, by chain id. */
  originRpcs: Record<number, string>;
  /** Chains that receive callbacks, by chain id. */
  destinationRpcs: Record<number, string>;
  /** Callback proxy impersonated on each destination chain (the relay checks `msg.sender` against it). */
  proxies: Record<number, Address>;
  log: Logger;
}

function topicMatches(want: bigint, got: bigint | undefined): boolean {
  return want === REACTIVE_IGNORE || (got !== undefined && want === got);
}

function subKey(s: Subscription): string {
  return [s.reactive, s.chainId, s.origin, ...s.topics].join(":");
}

export function matches(sub: Subscription, chainId: number, log: Pick<Log, "address" | "topics">): boolean {
  if (sub.chainId !== 0n && sub.chainId !== BigInt(chainId)) return false;
  if (BigInt(sub.origin) !== 0n && getAddress(sub.origin) !== getAddress(log.address)) return false;
  const topics = log.topics.map((t) => (t ? BigInt(t) : undefined));
  return sub.topics.every((want, i) => topicMatches(want, topics[i]));
}

/**
 * Replaces the first ABI argument of a callback payload with the reactive contract's address, as the Reactive network
 * does before delivery, so `onlyCallbackSender(rvm)` sees the sender it expects.
 */
export function withSender(payload: Hex, reactive: Address): Hex {
  if (payload.length < 2 + 8 + 64) return payload;
  return `0x${payload.slice(2, 10)}${pad(reactive).slice(2)}${payload.slice(74)}`;
}

/**
 * Local three-chain delivery process (PRD 21.3). Reads origin logs, calls `react()` on each subscribed reactive
 * contract while impersonating the system contract, decodes the callbacks the stub system contract recorded, and calls
 * each recipient while impersonating that chain's callback proxy. Test harness only: never used for evidence or the demo.
 */
export class DeliveryHarness {
  private readonly lasna: PublicClient;
  private readonly origins = new Map<number, PublicClient>();
  private readonly destinations = new Map<number, string>();
  private readonly cursors = new Map<number, bigint>();
  private subs: Subscription[] = [];
  private subsCursor = -1n;
  private readonly impersonated = new Set<string>();

  constructor(private readonly opts: DeliveryOptions) {
    this.lasna = createPublicClient({ transport: http(opts.lasnaRpc), cacheTime: 0, pollingInterval: POLL_MS });
    for (const [id, url] of Object.entries(opts.originRpcs)) this.origins.set(Number(id), createPublicClient({ transport: http(url), cacheTime: 0, pollingInterval: POLL_MS }));
    for (const [id, url] of Object.entries(opts.destinationRpcs)) this.destinations.set(Number(id), url);
  }

  get subscriptions(): readonly Subscription[] {
    return this.subs;
  }

  /** Starts delivery at the current head of every origin chain, as a restarted network would, instead of replaying history. */
  async skipHistory(): Promise<void> {
    for (const [chainId, client] of this.origins) this.cursors.set(chainId, await client.getBlockNumber());
  }

  async refreshSubscriptions(): Promise<void> {
    const head = await this.lasna.getBlockNumber();
    if (head <= this.subsCursor) return;
    const logs = await this.lasna.getLogs({ address: SYSTEM_CONTRACT, fromBlock: this.subsCursor + 1n, toBlock: head });
    for (const ev of parseEventLogs({ abi: systemStubAbi, logs })) {
      if (ev.eventName !== "Subscribed" && ev.eventName !== "Unsubscribed") continue;
      const sub: Subscription = {
        reactive: getAddress(ev.args.reactive),
        chainId: ev.args.chainId,
        origin: getAddress(ev.args.origin),
        topics: [ev.args.topic0, ev.args.topic1, ev.args.topic2, ev.args.topic3],
      };
      const key = subKey(sub);
      this.subs = this.subs.filter((s) => subKey(s) !== key);
      if (ev.eventName === "Subscribed") this.subs.push(sub);
    }
    this.subsCursor = head;
  }

  /**
   * One pass: every new origin log since the last pass is delivered. Work is batched per pass so throughput does not
   * depend on block time: all `react()` calls are sent in log order and mined together, then every callback is sent in
   * the same order (one impersonated sender per chain keeps nonce order) and mined together.
   */
  async step(): Promise<DeliveryRecord[]> {
    await this.refreshSubscriptions();
    const pending: Array<{ chainId: number; reactive: Address; log: Log }> = [];
    for (const [chainId, client] of this.origins) {
      const head = await client.getBlockNumber();
      const from = (this.cursors.get(chainId) ?? -1n) + 1n;
      if (from > head) continue;
      const logs = await client.getLogs({ fromBlock: from, toBlock: head });
      this.cursors.set(chainId, head);
      for (const log of logs) {
        for (const sub of this.subs.filter((s) => matches(s, chainId, log))) pending.push({ chainId, reactive: sub.reactive, log });
      }
    }
    if (pending.length === 0) return [];

    const records: DeliveryRecord[] = [];
    for (const p of pending) records.push(await this.sendReact(p.chainId, p.reactive, p.log));
    const requests = await Promise.all(records.map((r) => this.callbackRequests(r)));

    const settling: Promise<void>[] = [];
    for (const [i, record] of records.entries()) {
      for (const req of requests[i] ?? []) {
        const { delivery, settled } = await this.sendCallback(record.reactive, req);
        record.callbacks.push(delivery);
        settling.push(settled);
      }
    }
    await Promise.all(settling);
    return records;
  }

  private async impersonate(url: string, address: Address): Promise<void> {
    const key = `${url}:${address}`;
    if (this.impersonated.has(key)) return;
    const tester = createTestClient({ mode: "anvil", transport: http(url) });
    await tester.impersonateAccount({ address });
    await tester.setBalance({ address, value: 10n ** 22n });
    this.impersonated.add(key);
  }

  private async sendReact(chainId: number, reactive: Address, log: Log): Promise<DeliveryRecord> {
    const record: DeliveryRecord = {
      originChainId: chainId,
      originTx: log.transactionHash ?? "0x",
      logIndex: log.logIndex ?? 0,
      reactive,
      reactTx: null,
      reactOk: false,
      callbacks: [],
    };
    const topic = (i: number): bigint => (log.topics[i] ? BigInt(log.topics[i]) : 0n);
    await this.impersonate(this.opts.lasnaRpc, SYSTEM_CONTRACT);
    const system = createWalletClient({ account: SYSTEM_CONTRACT, transport: http(this.opts.lasnaRpc) });
    try {
      record.reactTx = await system.writeContract({
        chain: null,
        address: reactive,
        abi: reactAbi,
        functionName: "react",
        gas: REACT_GAS_LIMIT,
        args: [
          {
            chainId: BigInt(chainId),
            contractAddress: log.address,
            topic0: topic(0),
            topic1: topic(1),
            topic2: topic(2),
            topic3: topic(3),
            data: log.data,
            blockNumber: log.blockNumber ?? 0n,
            opCode: BigInt(log.topics.length),
            blockHash: log.blockHash ? BigInt(log.blockHash) : 0n,
            txHash: log.transactionHash ? BigInt(log.transactionHash) : 0n,
            logIndex: BigInt(log.logIndex ?? 0),
          },
        ],
      });
    } catch (err) {
      this.opts.log.warn({ err: String(err), reactive }, "react() send failed");
    }
    return record;
  }

  private async callbackRequests(record: DeliveryRecord): Promise<CallbackRequest[]> {
    if (!record.reactTx) return [];
    const receipt = await this.lasna.waitForTransactionReceipt({ hash: record.reactTx });
    record.reactOk = receipt.status === "success";
    if (!record.reactOk) {
      this.opts.log.warn({ tx: record.reactTx }, "react() reverted");
      return [];
    }
    return parseEventLogs({ abi: systemStubAbi, logs: receipt.logs, eventName: "CallbackRequested" })
      .filter((ev) => getAddress(ev.address) === getAddress(SYSTEM_CONTRACT) && getAddress(ev.args.reactive) === getAddress(record.reactive))
      .map((ev) => ev.args);
  }

  private async sendCallback(reactive: Address, req: CallbackRequest): Promise<{ delivery: CallbackDelivery; settled: Promise<void> }> {
    const chainId = Number(req.chainId);
    const delivery: CallbackDelivery = { chainId, recipient: req.recipient, gasLimit: req.gasLimit, tx: null, ok: false, error: null };
    const fail = (error: string): { delivery: CallbackDelivery; settled: Promise<void> } => {
      delivery.error = error;
      this.opts.log.warn({ chainId, recipient: req.recipient, tx: delivery.tx, error }, "callback failed");
      return { delivery, settled: Promise.resolve() };
    };
    const url = this.destinations.get(chainId);
    const proxy = this.opts.proxies[chainId];
    if (!url || !proxy) return fail(`no destination chain ${chainId} configured`);
    try {
      await this.impersonate(url, proxy);
      const wallet = createWalletClient({ account: proxy, transport: http(url) });
      delivery.tx = await wallet.sendTransaction({ chain: null, to: req.recipient, data: withSender(req.payload, reactive), gas: req.gasLimit });
    } catch (err) {
      return fail(String(err));
    }
    const client = createPublicClient({ transport: http(url), cacheTime: 0, pollingInterval: POLL_MS });
    const settled = client
      .waitForTransactionReceipt({ hash: delivery.tx })
      .then((receipt) => {
        delivery.ok = receipt.status === "success";
        if (!delivery.ok) fail("callback reverted (CallbackFailure on a real proxy)");
      })
      .catch((err: unknown) => {
        fail(String(err));
      });
    return { delivery, settled };
  }
}
