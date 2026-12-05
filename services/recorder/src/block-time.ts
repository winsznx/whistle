import type { Logger } from "pino";
import type { ChainRpc } from "./json-rpc.js";
import { hexToNumberSafe, type RawLog } from "./raw-log.js";

const CACHE_LIMIT = 512;

/**
 * Resolves a log's block time in Unix ms.
 * Base Sepolia: `blockTimestampMs` on the log, else `timestampMs` on the block header.
 * Other chains: `blockTimestamp * 1000` on the log, else the header timestamp.
 */
export class BlockTimeResolver {
  private readonly cache = new Map<number, number>();
  private warnedSecondsOnly = false;

  constructor(
    private readonly rpc: ChainRpc,
    private readonly hasMsTimestamps: boolean,
    private readonly log: Logger,
  ) {}

  async blockMs(entry: RawLog): Promise<number> {
    if (this.hasMsTimestamps) {
      const fromLog = hexToNumberSafe(entry.blockTimestampMs);
      if (fromLog) return fromLog;
    } else {
      // Lasna returns `blockTimestamp: "0x0"` on every log, so zero means absent and the header is read instead.
      const seconds = hexToNumberSafe(entry.blockTimestamp);
      if (seconds) return seconds * 1000;
    }
    const blockNumber = Number.parseInt(entry.blockNumber, 16);
    return this.headerMs(blockNumber);
  }

  async headerMs(blockNumber: number): Promise<number> {
    const cached = this.cache.get(blockNumber);
    if (cached !== undefined) return cached;
    const header = await this.rpc.getBlockHeader(blockNumber);
    if (!header) throw new Error(`block ${blockNumber} not found on chain ${this.rpc.chainId}`);
    let ms: number;
    const precise = hexToNumberSafe(header.timestampMs);
    if (this.hasMsTimestamps && precise !== null) {
      ms = precise;
    } else {
      if (this.hasMsTimestamps && !this.warnedSecondsOnly) {
        this.warnedSecondsOnly = true;
        this.log.warn({ chainId: this.rpc.chainId }, "RPC returned no ms block time, Base hop precision is 1 s");
      }
      ms = Number.parseInt(header.timestamp, 16) * 1000;
    }
    this.cache.set(blockNumber, ms);
    if (this.cache.size > CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return ms;
  }
}
