import { pino } from "pino";
import {
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  toHex,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
} from "viem";
import type { ChainRpc } from "../src/json-rpc.js";
import type { RawBlockHeader, RawLog } from "../src/raw-log.js";

export const silentLog = pino({ level: "silent" });

export function txHash(label: string): Hex {
  return keccak256(toHex(label));
}

export interface LogPlacement {
  address: Address;
  block: number;
  tx: Hex;
  logIndex?: number;
  blockMs?: number;
  /** When true the log carries `blockTimestampMs` (Base Sepolia); otherwise `blockTimestamp` in seconds. */
  msField?: boolean;
  blockHash?: Hex;
}

/** Encodes an event exactly as a node would return it from `eth_getLogs`. */
export function makeLog(abi: Abi, eventName: string, args: Record<string, unknown>, at: LogPlacement): RawLog {
  const event = abi.find((e): e is AbiEvent => e.type === "event" && e.name === eventName);
  if (!event) throw new Error(`no event ${eventName}`);
  const indexedArgs = Object.fromEntries(
    event.inputs.filter((i) => i.indexed && i.name).map((i) => [i.name as string, args[i.name as string]]),
  );
  const topics = encodeEventTopics({ abi: [event], eventName: event.name, args: indexedArgs });
  const dataInputs = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(
    dataInputs,
    dataInputs.map((i) => args[i.name as string]),
  );
  const blockMs = at.blockMs ?? at.block * 1000;
  return {
    address: at.address,
    topics: topics.filter((t): t is Hex => t !== null),
    data,
    blockNumber: toHex(at.block),
    blockHash: at.blockHash ?? keccak256(toHex(`block-${at.block}`)),
    transactionHash: at.tx,
    logIndex: toHex(at.logIndex ?? 0),
    ...(at.msField
      ? { blockTimestampMs: toHex(blockMs), blockTimestamp: toHex(Math.floor(blockMs / 1000)) }
      : { blockTimestamp: toHex(Math.floor(blockMs / 1000)) }),
  };
}

/** In-memory chain: logs and headers are pushed by the test. */
export class FakeChainRpc implements ChainRpc {
  logs: RawLog[] = [];
  headers = new Map<number, RawBlockHeader>();
  head = 0;
  getLogsCalls: Array<{ from: number; to: number }> = [];

  constructor(readonly chainId: number) {}

  async blockNumber(): Promise<number> {
    return this.head;
  }

  async getLogs(addresses: readonly Hex[], fromBlock: number, toBlock: number): Promise<RawLog[]> {
    this.getLogsCalls.push({ from: fromBlock, to: toBlock });
    const wanted = new Set(addresses.map((a) => a.toLowerCase()));
    return this.logs.filter((l) => {
      const n = Number.parseInt(l.blockNumber, 16);
      return n >= fromBlock && n <= toBlock && wanted.has(l.address.toLowerCase());
    });
  }

  async getBlockHeader(blockNumber: number): Promise<RawBlockHeader | null> {
    return this.headers.get(blockNumber) ?? null;
  }
}
