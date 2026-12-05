import type { Hex } from "viem";

/** `eth_getLogs` entry as returned by the node, keeping the non-standard block time fields. */
export interface RawLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: Hex;
  removed?: boolean;
  blockTimestamp?: Hex;
  /** Base Sepolia (Denim) only: block time in ms. */
  blockTimestampMs?: Hex;
}

export interface RawBlockHeader {
  number: Hex;
  timestamp: Hex;
  /** Base Sepolia (Denim) only. */
  timestampMs?: Hex;
}

export function hexToNumberSafe(value: Hex | undefined): number | null {
  if (value === undefined || value === null) return null;
  const n = Number.parseInt(value, 16);
  return Number.isFinite(n) ? n : null;
}

export function compareLogs(a: RawLog, b: RawLog): number {
  const byBlock = Number.parseInt(a.blockNumber, 16) - Number.parseInt(b.blockNumber, 16);
  if (byBlock !== 0) return byBlock;
  return Number.parseInt(a.logIndex, 16) - Number.parseInt(b.logIndex, 16);
}
