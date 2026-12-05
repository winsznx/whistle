import type { Logger } from "pino";
import type { Hex } from "viem";
import { errorText } from "@whistle/shared";
import type { ChainRpc } from "./json-rpc.js";
import { compareLogs, type RawLog } from "./raw-log.js";

export interface PollerOptions {
  rpc: ChainRpc;
  addresses: readonly Hex[];
  intervalMs: number;
  /** Blocks re-read on every poll so a reorg within this depth is corrected. */
  reorgDepth: number;
  maxRange: number;
  /**
   * Blocks to stay behind the reported head. Public RPCs behind load balancers report a head that the node answering
   * eth_getLogs may not have yet ("block range extends beyond current head block" on Unichain Sepolia). Recorded times
   * are block timestamps, so the lag changes no measured figure.
   */
  headLagBlocks?: number;
  deployBlock: number;
  savedCursor: number | null;
  onLogs: (logs: RawLog[], seenMs: number) => Promise<void>;
  onCursor: (block: number, scannedToMs: number) => void;
  log: Logger;
  now?: () => number;
}

const MAX_BACKOFF_MS = 10_000;

function seenKey(entry: RawLog): string {
  return `${entry.blockHash}:${entry.logIndex}`;
}

/**
 * Polls `eth_getLogs` for a fixed address set with block range tracking.
 * Each poll re-reads the last `reorgDepth` blocks; logs already seen with the same block hash are skipped,
 * so handlers only see a log again when its block changed.
 */
export class LogPoller {
  private cursor: number | null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private failures = 0;
  private readonly seen = new Map<string, number>();
  /** Local time at which the poller last scanned up to the chain head. */
  scannedToMs: number | null = null;
  /** Head block number the poller last scanned up to. */
  scannedToBlock: number | null = null;
  readonly startedFromBlock: { block: number | null; ms: number | null } = { block: null, ms: null };

  constructor(private readonly opts: PollerOptions) {
    this.cursor = opts.savedCursor;
  }

  get chainId(): number {
    return this.opts.rpc.chainId;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.pollOnce()
        .then(() => {
          this.failures = 0;
          this.schedule(this.opts.intervalMs);
        })
        .catch((err: unknown) => {
          this.failures += 1;
          const backoff = Math.min(MAX_BACKOFF_MS, this.opts.intervalMs * 2 ** this.failures);
          this.opts.log.warn({ chainId: this.chainId, err: errorText(err), backoffMs: backoff }, "log poll failed");
          this.schedule(backoff);
        });
    }, delayMs);
  }

  async pollOnce(): Promise<void> {
    const now = this.opts.now ?? Date.now;
    const { rpc, reorgDepth, maxRange, deployBlock } = this.opts;
    const head = (await rpc.blockNumber()) - (this.opts.headLagBlocks ?? 0);
    const polledAtMs = now();
    if (this.cursor === null) {
      this.cursor = deployBlock > 0 ? deployBlock - 1 : Math.max(0, head - reorgDepth);
    }
    if (this.startedFromBlock.block === null) {
      this.startedFromBlock.block = this.cursor + 1;
      this.startedFromBlock.ms = polledAtMs;
    }
    let from = Math.max(deployBlock, this.cursor - reorgDepth + 1, 0);
    while (from <= head) {
      const to = Math.min(head, from + maxRange - 1);
      const logs = await rpc.getLogs(this.opts.addresses, from, to);
      const seenMs = now();
      const fresh = this.unseen(logs).sort(compareLogs);
      if (fresh.length > 0) {
        await this.opts.onLogs(fresh, seenMs);
        for (const entry of fresh) this.seen.set(seenKey(entry), Number.parseInt(entry.blockNumber, 16));
      }
      this.cursor = Math.max(this.cursor, to);
      from = to + 1;
    }
    this.pruneSeen(head - reorgDepth * 2);
    this.scannedToMs = polledAtMs;
    this.scannedToBlock = this.cursor;
    this.opts.onCursor(this.cursor, polledAtMs);
  }

  /** Logs are marked seen only after the handler succeeds, so a failed batch is handed over again on retry. */
  private unseen(logs: readonly RawLog[]): RawLog[] {
    const batch = new Set<string>();
    return logs.filter((entry) => {
      if (entry.removed) return false;
      const key = seenKey(entry);
      if (this.seen.has(key) || batch.has(key)) return false;
      batch.add(key);
      return true;
    });
  }

  private pruneSeen(belowBlock: number): void {
    for (const [key, block] of this.seen) {
      if (block < belowBlock) this.seen.delete(key);
    }
  }
}
